import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import { barSchema, type Bar } from "../core/contracts";
import type { LiveFeed } from "../core/workbench";
import { encodeFrame, FrameDecoder, loadTradingViewToken } from "./tradingview";
import type { LiveFeedPort } from "./live-session";

const symbol = "COMEX_MINI:MGC1!";
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export class TradingViewLive implements LiveFeedPort {
  constructor(
    private options: {
      token?: string;
      tokenFile?: string;
      url?: string;
      now?: () => number;
      reconnectMs?: number;
      maxReconnects?: number;
      timeoutMs?: number;
    } = {},
  ) {}
  subscribe(
    onFeed: (feed: LiveFeed) => void,
    onStatus: (status: "connecting" | "reconnecting" | "error", message: string) => void,
  ) {
    let stopped = false,
      socket: WebSocket | undefined,
      retry: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined,
      attempts = 0;
    const now = this.options.now ?? Date.now;
    const connect = async () => {
      if (stopped) return;
      onStatus(attempts ? "reconnecting" : "connecting", attempts ? "行情断线，正在重连" : "正在连接行情");
      let token: string | undefined;
      try {
        token = await loadTradingViewToken(this.options);
      } catch (e) {
        if (!stopped) onStatus("error", e instanceof Error ? e.message : "MARKET_TOKEN_INVALID");
        return;
      }
      if (stopped) return;
      // Some TradingView entitlements allow only one series in each chart session.
      // Keep both chart sessions on the same transport connection.
      const sessions = { s5: `cs_${randomBytes(8).toString("hex")}`, s4: `cs_${randomBytes(8).toString("hex")}` },
        decoder = new FrameDecoder();
      const maps = { s5: new Map<number, Bar>(), s4: new Map<number, Bar>() };
      let delaySeconds: number | null = null,
        serverTime: number | null = null,
        ended = false;
      const authMode = token ? ("authenticated" as const) : ("anonymous" as const);
      const ws = (socket = new WebSocket(
        this.options.url ?? "wss://data.tradingview.com/socket.io/websocket?from=chart&type=chart",
        {
          origin: "https://www.tradingview.com",
          followRedirects: false,
          perMessageDeflate: false,
          handshakeTimeout: 10000,
          maxPayload: 2 * 1024 * 1024,
        },
      ));
      const end = (message: string, terminal = false) => {
        if (ended || stopped) return;
        ended = true;
        clearTimeout(watchdog);
        ws.removeAllListeners();
        ws.on("error", () => undefined);
        ws.terminate();
        if (terminal || attempts >= (this.options.maxReconnects ?? 8)) {
          onStatus("error", message);
          return;
        }
        onStatus("reconnecting", message);
        const wait = Math.min(30000, (this.options.reconnectMs ?? 1000) * 2 ** attempts++);
        retry = setTimeout(() => {
          void connect();
        }, wait);
        retry.unref();
      };
      const arm = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => end("MARKET_TIMEOUT"), this.options.timeoutMs ?? 45000);
        watchdog.unref();
      };
      const publish = () => {
        // Initial subscriptions arrive independently; wait for both before creating a plan.
        if (!maps.s5.size || !maps.s4.size) return;
        const fetchedAt = now();
        const feedClock =
          serverTime !== null && delaySeconds !== null ? Math.min(serverTime, fetchedAt) - delaySeconds * 1000 : null;
        const split = (map: Map<number, Bar>, timeframe: number) => {
          const all = [...map.values()].sort((a, b) => a.time - b.time),
            latest = all.at(-1);
          const bars = all.filter(
            (b) =>
              b.time + timeframe <= fetchedAt &&
              (b !== latest || (feedClock !== null && b.time + timeframe <= feedClock)),
          );
          return { bars, forming: latest && !bars.includes(latest) ? latest : null };
        };
        const five = split(maps.s5, 300000),
          four = split(maps.s4, 14400000);
        const cutoff = five.bars.at(-1)?.time;
        onFeed({
          bars: five.bars.slice(-500),
          forming: five.forming,
          connected: true,
          message:
            delaySeconds === null
              ? "行情延迟未知；等待确认收盘"
              : delaySeconds
                ? `延迟行情 ${delaySeconds} 秒`
                : "行情已连接；等待新收盘",
          source: {
            provider: "tradingview",
            symbol,
            requestedSymbol: symbol,
            timeframeMs: 300000,
            authMode,
            delaySeconds,
            fetchedAt,
            serverTime,
            closedBarPolicy: "successor-or-feed-clock",
          },
          background: {
            bars: four.bars.filter((b) => cutoff !== undefined && b.time + 14400000 <= cutoff + 300000).slice(-30),
            timeframeMs: 14400000,
            symbol,
            delaySeconds,
          },
        });
      };
      arm();
      ws.on("open", () => {
        const send = (m: string, p: unknown[]) => ws.send(encodeFrame({ m, p }));
        send("set_auth_token", [token ?? "unauthorized_user_token"]);
        for (const key of ["s5", "s4"] as const) {
          const session = sessions[key];
          send("chart_create_session", [session, ""]);
          send("resolve_symbol", [
            session,
            "symbol_1",
            "=" + JSON.stringify({ symbol, adjustment: "splits", session: "extended" }),
          ]);
          send("create_series", [session, key, key, "symbol_1", key === "s5" ? "5" : "240", key === "s5" ? 501 : 40]);
          send("switch_timezone", [session, "Etc/UTC"]);
        }
      });
      ws.on("message", (bytes) => {
        if (ended || stopped) return;
        arm();
        try {
          for (const text of decoder.read(bytes.toString())) {
            if (text.startsWith("~h~")) {
              ws.send(encodeFrame(text));
              continue;
            }
            const value: unknown = JSON.parse(text);
            if (!object(value) || typeof value.m !== "string" || !Array.isArray(value.p)) continue;
            const { m, p } = value;
            if (m === "auth_error" || m === "auth_token_error") {
              end("MARKET_AUTH_FAILED", true);
              return;
            }
            if (["critical_error", "protocol_error", "symbol_error", "series_error"].includes(m)) {
              end("MARKET_SUBSCRIPTION_REJECTED", true);
              return;
            }
            if (m === "symbol_resolved" && Object.values(sessions).includes(p[0] as string) && object(p[2])) {
              if (
                typeof p[2].delay === "number" &&
                Number.isFinite(p[2].delay) &&
                p[2].delay >= 0 &&
                p[2].delay <= 86400
              )
                delaySeconds = p[2].delay;
              // MGC uses a fixed 0.1 minimum tick; reject conflicting upstream metadata.
              if (
                typeof p[2].minmov === "number" &&
                typeof p[2].pricescale === "number" &&
                Math.abs(p[2].minmov / p[2].pricescale - 0.1) > 1e-8
              ) {
                end("MARKET_TICK_SIZE_CONFLICT", true);
                return;
              }
            }
            if (
              (m === "timescale_update" || m === "du") &&
              Object.values(sessions).includes(p[0] as string) &&
              object(p[1])
            ) {
              if (typeof p[2] === "number" && p[2] > 1000000000 && p[2] < 100000000000)
                serverTime = Math.floor(p[2] * 1000);
              for (const key of ["s5", "s4"] as const) {
                if (p[0] !== sessions[key]) continue;
                const series = p[1][key];
                if (!object(series) || !Array.isArray(series.s)) continue;
                for (const item of series.s) {
                  if (!object(item) || !Array.isArray(item.v) || item.v.length < 5) throw new Error();
                  const [time, open, high, low, close, volume] = item.v;
                  const bar = barSchema.parse({
                    time: typeof time === "number" ? time * 1000 : time,
                    open,
                    high,
                    low,
                    close,
                    volume: volume ?? 0,
                  });
                  if (key === "s5" && bar.time % 300000 !== 0) throw new Error();
                  maps[key].set(bar.time, bar);
                }
                const limit = key === "s5" ? 510 : 45;
                for (const time of [...maps[key].keys()].sort((a, b) => b - a).slice(limit)) maps[key].delete(time);
              }
              publish();
            }
          }
        } catch {
          end("MARKET_INVALID_DATA", true);
        }
      });
      ws.on("error", () => end("MARKET_CONNECTION_FAILED"));
      ws.on("close", () => end("MARKET_CONNECTION_CLOSED"));
    };
    void connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(watchdog);
      socket?.removeAllListeners();
      socket?.on("error", () => undefined);
      socket?.terminate();
    };
  }
}
