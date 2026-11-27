import { createHash } from "node:crypto";
import { z } from "zod";
import { barSchema, marketSourceSchema, backgroundInputSchema, type MarketSource, type Bar, type Snapshot } from "./contracts";
import { computePriceAction } from "./price-action";
import { analysisPolicy } from "./analysis-window";
import { computeIndicators } from "./indicators";
import { buildTradePlans } from "./trade-plan";
import type { Background, BackgroundInput } from "./workbench";

export const timeframeMs = 300000;
const round = (n: number) => Math.round(n * 10000) / 10000;
export function demoBars(count = 160): Bar[] {
  let seed = 73,
    previous = 100;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return Array.from({ length: count }, (_, i) => {
    const open = previous;
    const phase = i < 45 ? 0.1 : i < 90 ? -0.035 : i < 130 ? -0.12 : 0.06;
    const close = round(Math.max(1, open + phase + (random() - 0.5) * 0.52));
    const high = round(Math.max(open, close) + 0.06 + random() * 0.28);
    const low = round(Math.min(open, close) - 0.06 - random() * 0.28);
    previous = close;
    return {
      time: Date.UTC(2025, 0, 6, 8) + i * timeframeMs,
      open,
      high,
      low,
      close,
      volume: Math.round(80 + random() * 220),
    };
  });
}

function buildBackground(input: BackgroundInput | undefined, cutoffAt: number, symbol?: string): Background {
  const parsed = input === undefined ? undefined : backgroundInputSchema.parse(input);
  if (parsed && symbol && parsed.symbol !== symbol) throw new Error("Background symbol must match execution symbol");
  const interval = 14400000 as const;
  const sourceBars = parsed?.bars ?? [];
  for (let i = 0; i < sourceBars.length; i++) {
    if (sourceBars[i]!.time > 8640000000000000 - interval) throw new Error("Invalid background timestamp");
    if (i > 0 && (sourceBars[i]!.time <= sourceBars[i - 1]!.time
      || (sourceBars[i]!.time - sourceBars[i - 1]!.time) % interval !== 0))
      throw new Error("Background candles must be ordered on a four-hour grid");
  }
  const closed = sourceBars.map((bar, i) => ({ ...bar, ref: `H${String(i + 1).padStart(3, "0")}` }))
    .filter(bar => bar.time + interval <= cutoffAt).slice(-30).map(bar => Object.freeze(bar));
  const indicators = computeIndicators(closed, interval);
  const status = !parsed ? "missing" : indicators.ema20 === null ? "insufficient" : "ready";
  return Object.freeze({ status, timeframeMs: interval, cutoffAt: closed.length ? closed.at(-1)!.time + interval : null,
    symbol: parsed?.symbol ?? symbol ?? "unknown", bars: Object.freeze(closed) as Background["bars"], indicators,
    delaySeconds: parsed?.delaySeconds ?? null,
    note: status === "missing" ? "未提供真实 4h 背景，仅可研究 5m；未用执行窗口拼接背景。"
      : status === "insufficient" ? "截止内连续已收盘 4h 数据不足 20 根，EMA20 尚未完成暖机；缺口会重置指标。"
        : "仅含截止时已收盘的最近最多 30 根 4h；有限窗口暖机会影响 EMA/ATR，缺口重置指标，拐点需后继两根确认。",
  });
}

export function buildSnapshot(input: unknown, cutoffIndex: number, source?: MarketSource, backgroundInput?: BackgroundInput): Snapshot {
  const bars = z.array(barSchema).min(1).max(5000).parse(input);
  if (!Number.isInteger(cutoffIndex) || cutoffIndex < 0 || cutoffIndex >= bars.length)
    throw new Error("Invalid replay cutoff");
  for (let i = 1; i < bars.length; i++)
    if (bars[i]!.time <= bars[i - 1]!.time || (bars[i]!.time - bars[i - 1]!.time) % timeframeMs !== 0)
      throw new Error("Candles must be ordered on a five-minute grid");
  // 只保留截止前最近 50 根；编号沿用输入序列，不能从窗口起点重新编号。
  const start = Math.max(0, cutoffIndex + 1 - analysisPolicy.maxBars);
  const visible = bars
    .slice(start, cutoffIndex + 1)
    .map((b, i) => Object.freeze({ ...b, ref: `B${String(start + i + 1).padStart(3, "0")}` }));
  const focus = visible.slice(-analysisPolicy.targetFocusBars);
  const analysisWindow = Object.freeze({ ...analysisPolicy,
    range: Object.freeze({ first: visible[0]!.ref, last: visible.at(-1)!.ref, count: visible.length }),
    focus: Object.freeze({ first: focus[0]!.ref, last: focus.at(-1)!.ref, count: focus.length }),
  });
  const last = visible.at(-1)!,
    recent = visible.slice(-20),
    earlier = visible.at(-11);
  const facts = Object.freeze({
    count: visible.length,
    lastClose: last.close,
    closeChange10: earlier ? round(last.close - earlier.close) : null,
    meanClose20: recent.length === 20 ? round(recent.reduce((s, b) => s + b.close, 0) / 20) : null,
    meanRange20: round(recent.reduce((s, b) => s + b.high - b.low, 0) / recent.length),
    gaps: visible.reduce((n, b, i) => n + (i > 0 && b.time - visible[i - 1]!.time !== timeframeMs ? 1 : 0), 0),
  });
  const market = source ? Object.freeze(marketSourceSchema.parse(source)) : undefined;
  const cutoffAt = last.time + timeframeMs;
  const background = buildBackground(backgroundInput, cutoffAt, market?.symbol);
  const indicators = computeIndicators(visible, timeframeMs);
  const priceAction = computePriceAction(visible, timeframeMs);
  // Explicit instrument metadata takes precedence over the MGC demo template.
  // Other instruments remain available for PA research without guessed ticks.
  const plans = !market || market.symbol === "COMEX_MINI:MGC1!"
    ? buildTradePlans(visible, priceAction, cutoffAt) : [] as ReturnType<typeof buildTradePlans>;
  Object.freeze(plans);
  const backgroundIdentity = { bars: background.bars, symbol: background.symbol,
    timeframeMs: background.timeframeMs, provided: backgroundInput !== undefined };
  const id = createHash("sha256").update(JSON.stringify({ bars: visible, background: backgroundIdentity,
    identity: market ? [market.provider, market.symbol, market.timeframeMs] : null })).digest("hex").slice(0, 20);
  return Object.freeze({ id, cutoffAt, timeframeMs, ...(market ? { market } : {}),
    bars: Object.freeze(visible), facts, analysisWindow, priceAction, indicators, background, plans });
}
