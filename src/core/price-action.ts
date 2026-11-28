import type { Bar } from "./contracts";

type Candle = Bar & { ref: string };
type Direction = "bullish" | "bearish";
export type SetupCandidate = {
  id: "range_breakout" | "failed_breakout";
  name: string;
  direction: Direction;
  status: "matched" | "not_matched" | "insufficient";
  reason: string;
  range: { from: string; to: string; high: number; low: number; highRef: string; lowRef: string } | null;
  previousClose: number | null;
  lastClose: number;
  evidence: string[];
};
export type PriceAction = {
  version: string;
  lookback: number;
  cutoffAt: number;
  latest: {
    ref: string;
    direction: Direction | "neutral";
    range: number;
    bodyRatio: number | null;
    upperWickRatio: number | null;
    lowerWickRatio: number | null;
    closePosition: number | null;
  };
  relation: {
    previousRef: string;
    currentRef: string;
    inside: boolean;
    outside: boolean;
    higherHigh: boolean;
    higherLow: boolean;
    lowerHigh: boolean;
    lowerLow: boolean;
  } | null;
  setups: SetupCandidate[];
};

const lookback = 20;
const round = (n: number) => Math.round(n * 10000) / 10000;
function freeze<T extends object>(value: T): T {
  Object.values(value).forEach((child) => {
    if (child && typeof child === "object") freeze(child);
  });
  return Object.freeze(value);
}

/** 输入只能是已校验、已截断的快照 K 线；不读取时钟、网络或私人规则。计算Pa事实是简化版 */
export function computePriceAction(bars: readonly Candle[], timeframeMs: number): PriceAction {
  const last = bars.at(-1)!;
  const previous = bars.at(-2);
  const range = last.high - last.low;
  const ratio = (value: number) => (range === 0 ? null : round(value / range));
  const adjacent = previous && last.time - previous.time === timeframeMs;
  const relation = adjacent
    ? {
        previousRef: previous.ref,
        currentRef: last.ref,
        // 包含等边，但完全相同的区间不同时归为内包和外包。
        inside:
          last.high <= previous.high &&
          last.low >= previous.low &&
          (last.high < previous.high || last.low > previous.low),
        outside:
          last.high >= previous.high &&
          last.low <= previous.low &&
          (last.high > previous.high || last.low < previous.low),
        higherHigh: last.high > previous.high,
        higherLow: last.low > previous.low,
        lowerHigh: last.high < previous.high,
        lowerLow: last.low < previous.low,
      }
    : null;

  const setups: SetupCandidate[] = [];
  for (const id of ["range_breakout", "failed_breakout"] as const) {
    const failed = id === "failed_breakout";
    const required = lookback + (failed ? 2 : 1);
    const window = bars.slice(-required);
    const reference = window.slice(0, lookback);
    const enough = window.length === required;
    const continuous = enough && window.every((bar, i) => i === 0 || bar.time - window[i - 1]!.time === timeframeMs);
    const highBar = reference.reduce((a, b) => (b.high > a.high ? b : a));
    const lowBar = reference.reduce((a, b) => (b.low < a.low ? b : a));
    const bounds = enough
      ? {
          from: reference[0]!.ref,
          to: reference.at(-1)!.ref,
          high: highBar.high,
          low: lowBar.low,
          highRef: highBar.ref,
          lowRef: lowBar.ref,
        }
      : null;
    const unavailable = !enough
      ? `需要 ${required} 根已收盘 K 线，当前只有 ${bars.length} 根。`
      : !continuous
        ? "计算窗口存在时间缺口，不能按连续五分钟 K 线判断。"
        : highBar.high === lowBar.low
          ? "参考区间波幅为零，无法判断有效突破。"
          : null;
    for (const direction of ["bullish", "bearish"] as const) {
      const bullish = direction === "bullish";
      const boundary = bullish !== failed ? highBar.high : lowBar.low;
      const matched =
        !unavailable &&
        (failed
          ? (bullish ? previous!.close < boundary : previous!.close > boundary) &&
            last.close > lowBar.low &&
            last.close < highBar.high
          : bullish
            ? last.close > boundary
            : last.close < boundary);
      const condition = failed
        ? `前一收盘 ${previous?.close ?? "未知"} ${bullish ? "<" : ">"} ${boundary}，且最新收盘 ${last.close} 严格回到原区间 (${lowBar.low}, ${highBar.high}) 内`
        : `最新收盘 ${last.close} ${bullish ? ">" : "<"} 前 ${lookback} 根区间${bullish ? "上" : "下"}沿 ${boundary}`;
      setups.push({
        id,
        name: failed ? "突破后收回区间" : "区间收盘突破",
        direction,
        status: unavailable ? "insufficient" : matched ? "matched" : "not_matched",
        reason: unavailable ?? `${matched ? "条件已满足" : "条件未满足"}：${condition}。`,
        range: bounds,
        previousClose: failed ? (previous?.close ?? null) : null,
        lastClose: last.close,
        evidence: enough
          ? [...new Set([highBar.ref, lowBar.ref, ...(failed ? [previous!.ref] : []), last.ref])]
          : [last.ref],
      });
    }
  }
  return freeze({
    version: "public-pa-v1",
    lookback,
    cutoffAt: last.time + timeframeMs,
    latest: {
      ref: last.ref,
      direction: last.close > last.open ? "bullish" : last.close < last.open ? "bearish" : "neutral",
      range: round(range),
      bodyRatio: ratio(Math.abs(last.close - last.open)),
      upperWickRatio: ratio(last.high - Math.max(last.open, last.close)),
      lowerWickRatio: ratio(Math.min(last.open, last.close) - last.low),
      closePosition: ratio(last.close - last.low),
    },
    relation,
    setups,
  });
}
