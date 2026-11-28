import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import WebSocket from "ws";
import { barSchema, type Bar, type MarketSource } from "../core/contracts";

const host = "wss://data.tradingview.com/socket.io/websocket?from=chart&type=chart";
const frameLimit = 2 * 1024 * 1024;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const validSymbol = (s: string) => /^[A-Z0-9_]{1,24}:[A-Z0-9_.!/-]{1,60}$/.test(s);
export function encodeFrame(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return `~m~${text.length}~m~${text}`;
}
export class FrameDecoder {
  private buffer = "";
  read(chunk: string): string[] {
    this.buffer += chunk;
    if (this.buffer.length > frameLimit) throw new Error("MARKET_PROTOCOL_FAILED");
    const frames: string[] = [];
    while (this.buffer.length) {
      if (this.buffer.length < 3 && "~m~".startsWith(this.buffer)) break;
      if (!this.buffer.startsWith("~m~")) throw new Error("MARKET_PROTOCOL_FAILED");
      const end = this.buffer.indexOf("~m~", 3);
      if (end < 0) {
        if (this.buffer.length > 16) throw new Error("MARKET_PROTOCOL_FAILED");
        break;
      }
      const digits = this.buffer.slice(3, end);
      if (!/^\d{1,7}$/.test(digits) || Number(digits) > frameLimit) throw new Error("MARKET_PROTOCOL_FAILED");
      const length = Number(digits);
      if (this.buffer.length < end + 3 + length) break;
      frames.push(this.buffer.slice(end + 3, end + 3 + length));
      this.buffer = this.buffer.slice(end + 3 + length);
    }
    return frames;
  }
}
export type MarketData = { bars: Bar[]; source: MarketSource };
export async function loadTradingViewToken(options: {
  token?: string;
  tokenFile?: string;
}): Promise<string | undefined> {
  let token = options.token;
  if (!token && options.tokenFile) {
    try {
      const bytes = await readFile(options.tokenFile);
      if (bytes.length > 16000) throw new Error();
      token = bytes.toString("utf8").trim();
    } catch {
      throw new Error("MARKET_TOKEN_FILE_INVALID");
    }
  }
  if (
    (options.token || options.tokenFile) &&
    (!token || token === "unauthorized_user_token" || !/^[\x21-\x7e]{1,16000}$/.test(token))
  )
    throw new Error("MARKET_TOKEN_INVALID");
  return token;
}
export interface MarketPort {
  readonly defaultSymbol: string;
  readonly authMode: "anonymous" | "authenticated";
  load(symbol: string, count: number): Promise<MarketData>;
  close(): Promise<void>;
}
export class TradingViewMarket implements MarketPort {
  readonly defaultSymbol: string;
  readonly authMode: "anonymous" | "authenticated";
  private stop = new AbortController();
  private active = 0;
  constructor(
    private options: {
      symbol?: string;
      token?: string;
      tokenFile?: string;
      url?: string;
      timeoutMs?: number;
      now?: () => number;
    } = {},
  ) {
    this.defaultSymbol = options.symbol ?? "COMEX_MINI:MGC1!";
    if (!validSymbol(this.defaultSymbol)) throw new Error("MARKET_INVALID_SYMBOL_CONFIGURATION");
    this.authMode = options.token || options.tokenFile ? "authenticated" : "anonymous";
  }
  async close() {
    this.stop.abort();
  }
  async load(symbol: string, count: number): Promise<MarketData> {
    if (!validSymbol(symbol) || !Number.isInteger(count) || count < 50 || count > 1000)
      throw new Error("MARKET_INVALID_REQUEST");
    if (this.stop.signal.aborted) throw new Error("MARKET_CANCELLED");
    if (this.active >= 3) throw new Error("MARKET_BUSY");
    this.active++;
    try {
      const token = await loadTradingViewToken(this.options);
      this.stop.signal.throwIfAborted();
      return await this.fetch(symbol, count, token ?? "unauthorized_user_token");
    } catch (error) {
      if (this.stop.signal.aborted) throw new Error("MARKET_CANCELLED", { cause: error });
      throw error;
    } finally {
      this.active--;
    }
  }
  private fetch(symbol: string, count: number, token: string): Promise<MarketData> {
    return new Promise((resolve, reject) => {
      const now = this.options.now ?? Date.now,
        session = `cs_${randomBytes(8).toString("hex")}`;
      const decoder = new FrameDecoder(),
        bars = new Map<number, Bar>();
      let finished = false,
        delaySeconds: number | null = null,
        serverTime: number | null = null;
      let resolvedSymbol = symbol;
      const socket = new WebSocket(this.options.url ?? host, {
        origin: "https://www.tradingview.com",
        followRedirects: false,
        perMessageDeflate: false,
        handshakeTimeout: 10000,
        maxPayload: frameLimit,
      });
      const abort = () => finish("MARKET_CANCELLED");
      const timer = setTimeout(() => finish("MARKET_TIMEOUT"), this.options.timeoutMs ?? 20000);
      const finish = (error?: string, result?: MarketData) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        this.stop.signal.removeEventListener("abort", abort);
        socket.removeAllListeners();
        socket.on("error", () => undefined);
        socket.terminate();
        if (error) reject(new Error(error));
        else resolve(result!);
      };
      this.stop.signal.addEventListener("abort", abort, { once: true });
      if (this.stop.signal.aborted) {
        abort();
        return;
      }
      socket.on("open", () => {
        const send = (m: string, p: unknown[]) => socket.send(encodeFrame({ m, p }));
        send("set_auth_token", [token]);
        send("chart_create_session", [session, ""]);
        send("resolve_symbol", [
          session,
          "symbol_1",
          "=" + JSON.stringify({ symbol, adjustment: "splits", session: "extended" }),
        ]);
        send("create_series", [session, "s1", "s1", "symbol_1", "5", count + 1]);
        send("switch_timezone", [session, "Etc/UTC"]);
      });
      socket.on("message", (bytes) => {
        try {
          for (const text of decoder.read(bytes.toString())) {
            if (text.startsWith("~h~")) {
              socket.send(encodeFrame(text));
              continue;
            }
            const value: unknown = JSON.parse(text);
            if (!object(value) || typeof value.m !== "string" || !Array.isArray(value.p)) continue;
            const { m, p } = value;
            if (m === "auth_error" || m === "auth_token_error") {
              finish("MARKET_AUTH_FAILED");
              return;
            }
            if (["critical_error", "protocol_error", "symbol_error", "series_error"].includes(m)) {
              finish("MARKET_SUBSCRIPTION_REJECTED");
              return;
            }
            if (m === "symbol_resolved" && p[0] === session && object(p[2])) {
              if (
                typeof p[2].delay === "number" &&
                Number.isFinite(p[2].delay) &&
                p[2].delay >= 0 &&
                p[2].delay <= 86400
              )
                delaySeconds = p[2].delay;
              if (typeof p[2].name === "string" && validSymbol(p[2].name)) resolvedSymbol = p[2].name;
            }
            if ((m === "timescale_update" || m === "du") && p[0] === session && object(p[1])) {
              if (typeof p[2] === "number" && p[2] > 1000000000 && p[2] < 100000000000)
                serverTime = Math.floor(p[2] * 1000);
              const series = p[1].s1;
              if (object(series) && Array.isArray(series.s))
                for (const item of series.s) {
                  if (!object(item) || !Array.isArray(item.v) || item.v.length < 5) {
                    finish("MARKET_INVALID_DATA");
                    return;
                  }
                  const [time, open, high, low, close, volume] = item.v;
                  const parsed = barSchema.safeParse({
                    time: typeof time === "number" ? time * 1000 : time,
                    open,
                    high,
                    low,
                    close,
                    volume: volume ?? 0,
                  });
                  if (!parsed.success || parsed.data.time % 300000 !== 0) {
                    finish("MARKET_INVALID_DATA");
                    return;
                  }
                  bars.set(parsed.data.time, parsed.data);
                  if (bars.size > count + 10) {
                    finish("MARKET_INVALID_DATA");
                    return;
                  }
                }
            }
            if (m === "series_completed" && p[0] === session && p[1] === "s1") {
              const all = [...bars.values()].sort((a, b) => a.time - b.time),
                fetchedAt = now();
              const latest = all.at(-1)?.time;
              const feedClock =
                serverTime !== null && delaySeconds !== null
                  ? Math.min(serverTime, fetchedAt) - delaySeconds * 1000
                  : null;
              const closed = all
                .filter(
                  (b) =>
                    b.time + 300000 <= fetchedAt &&
                    (b.time !== latest || (feedClock !== null && b.time + 300000 <= feedClock)),
                )
                .slice(-count);
              if (!closed.length) {
                finish("MARKET_NO_CLOSED_BARS");
                return;
              }
              finish(undefined, {
                bars: closed,
                source: {
                  provider: "tradingview",
                  symbol: resolvedSymbol,
                  requestedSymbol: symbol,
                  timeframeMs: 300000,
                  authMode: this.authMode,
                  delaySeconds,
                  fetchedAt,
                  serverTime,
                  closedBarPolicy: "successor-or-feed-clock",
                },
              });
              return;
            }
          }
        } catch {
          finish("MARKET_PROTOCOL_FAILED");
        }
      });
      socket.on("error", () => finish("MARKET_CONNECTION_FAILED"));
      socket.on("close", () => finish("MARKET_CONNECTION_CLOSED"));
    });
  }
}
