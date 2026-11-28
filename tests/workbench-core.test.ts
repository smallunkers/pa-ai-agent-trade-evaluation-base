import { describe, expect, it } from "vitest";
import type { Bar } from "../src/core/contracts";
import { buildSnapshot } from "../src/core/snapshot";
import { buildTradePlans, resolveTradePlan } from "../src/core/trade-plan";

const step = 300000;
const fourHours = 14400000;
const candles = (count: number, interval = step): Bar[] => Array.from({ length: count }, (_, i) => ({
  time: i * interval, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 0,
}));
const snapshot = (bars: Bar[]) => buildSnapshot(bars, bars.length - 1);

describe("workbench indicators", () => {
  it("warms EMA20 from SMA and ATR14 from true ranges with Wilder smoothing", () => {
    const bars = candles(21);
    bars[14] = { ...bars[14]!, open: 120, high: 125, low: 120, close: 122 };
    const indicators = snapshot(bars).indicators;
    expect(indicators.series[12]!.atr14).toBeNull();
    expect(indicators.series[13]!.atr14).toBe(3);
    expect(indicators.series[14]!.atr14).toBeCloseTo((3 * 13 + 11) / 14, 10);
    expect(indicators.series[18]!.ema20).toBeNull();
    const seed = bars.slice(0, 20).reduce((n, b) => n + b.close, 0) / 20;
    expect(indicators.series[19]!.ema20).toBe(seed);
    expect(indicators.ema20).toBeCloseTo(seed + (bars[20]!.close - seed) * 2 / 21, 10);
    expect(Object.isFrozen(indicators.series[0])).toBe(true);
  });

  it("reveals strict 2-left/2-right pivots only when the second successor closes", () => {
    const bars = [100, 102, 110, 103, 101].map((close, i) => ({
      time: i * step, open: close, high: close + 1, low: close - 1, close, volume: 0,
    }));
    expect(buildSnapshot(bars, 3).indicators.swings).toEqual([]);
    expect(snapshot(bars).indicators.swings).toEqual([
      { time: 2 * step, price: 111, kind: "high", knownAt: 5 * step },
    ]);
    expect(snapshot(bars).indicators.structure).toBe("insufficient");
  });

  it.each([
    [[100, 102, 110, 103, 99, 104, 115, 106, 102, 108, 113], "rising"],
    [[120, 118, 110, 117, 121, 116, 105, 114, 118, 112, 107], "falling"],
    [[100, 102, 110, 103, 99, 104, 108, 103, 100, 104, 105], "mixed"],
  ] as const)("uses the latest two confirmed highs and lows for %s", (closes, structure) => {
    const bars = closes.map((close, i) => ({ time: i * step, open: close,
      high: close + 1, low: close - 1, close, volume: 0 }));
    expect(snapshot(bars).indicators.structure).toBe(structure);
    expect(snapshot(bars).indicators.swings.every(s => s.knownAt <= snapshot(bars).cutoffAt)).toBe(true);
  });

  it("does not confirm equal-top plateaus or pivots across missing intervals", () => {
    const bars = [100, 102, 110, 110, 101].map((close, i) => ({ time: i * step,
      open: close, high: close + 1, low: close - 1, close, volume: 0 }));
    expect(snapshot(bars).indicators.swings).toEqual([]);
    bars[3] = { ...bars[3]!, open: 103, high: 104, low: 102, close: 103, time: 4 * step };
    bars[4]!.time = 5 * step;
    expect(snapshot(bars).indicators.swings).toEqual([]);
  });

  it("restarts indicator warmup after missing intervals", () => {
    const bars = candles(40).map((bar, i) => ({ ...bar, time: bar.time + (i >= 20 ? step : 0) }));
    const value = snapshot(bars).indicators;
    expect(value.series[19]!.ema20).not.toBeNull();
    expect(value.series[20]!.ema20).toBeNull();
    expect(value.series[20]!.atr14).toBeNull();
    expect(value.series[32]!.atr14).toBeNull();
    expect(value.series[33]!.atr14).toBe(3);
    expect(value.series[38]!.ema20).toBeNull();
    expect(value.series[39]!.ema20).toBe(130.5);
  });
});

describe("snapshot background isolation", () => {
  it("exposes missing background and preserves the 50/20 execution window", () => {
    const value = snapshot(candles(80));
    expect(value.background.status).toBe("missing");
    expect(value.background.bars).toEqual([]);
    expect(value.bars).toHaveLength(50);
    expect(value.analysisWindow.focus.count).toBe(20);
    expect(value.indicators.series).toHaveLength(50);
    expect(value.bars[0]!.ref).toBe("B031");
  });

  it("includes only at most 30 4h bars already closed at the execution cutoff", () => {
    const execution = candles(60).map(b => ({ ...b, time: b.time + 34 * fourHours }));
    const background = { bars: candles(40, fourHours), timeframeMs: fourHours as 14400000,
      symbol: "COMEX_MINI:MGC1!", delaySeconds: 600 };
    const value = buildSnapshot(execution, 0, undefined, background);
    expect(value.background.status).toBe("ready");
    expect(value.background.bars).toHaveLength(30);
    expect(value.background.bars[0]!.ref).toBe("H005");
    expect(value.background.bars.at(-1)!.time).toBe(33 * fourHours);
    expect(value.background.cutoffAt).toBe(34 * fourHours);
    expect(value.background.bars.every(b => b.time + fourHours <= value.cutoffAt)).toBe(true);
    const originalId = value.id;
    background.delaySeconds = 300;
    expect(buildSnapshot(execution, 0, undefined, background).id).toBe(originalId);
    background.bars[39]!.close -= 0.5;
    expect(buildSnapshot(execution, 0, undefined, background).id).toBe(originalId);
    background.bars[33]!.close -= 0.5;
    expect(buildSnapshot(execution, 0, undefined, background).id).not.toBe(originalId);
    expect(Object.isFrozen(value.background.bars[0])).toBe(true);
    expect(Object.isFrozen(value.background.indicators.series)).toBe(true);
  });

  it("labels warmup shortage and rejects malformed or mismatched background", () => {
    const bars = candles(2).map(b => ({ ...b, time: b.time + 3 * fourHours }));
    const background = { bars: candles(2, fourHours), timeframeMs: fourHours as 14400000,
      symbol: "COMEX_MINI:MGC1!", delaySeconds: null };
    expect(buildSnapshot(bars, 1, undefined, background).background.status).toBe("insufficient");
    expect(() => buildSnapshot(bars, 1, undefined, { ...background, delaySeconds: -1 })).toThrow();
    expect(() => buildSnapshot(bars, 1, undefined, { ...background,
      bars: [...background.bars].reverse() })).toThrow(/ordered/);
    expect(() => buildSnapshot(bars, 1, { provider: "import", symbol: "OTHER", timeframeMs: step,
      delaySeconds: null, fetchedAt: 0, closedBarPolicy: "user-confirmed" }, background)).toThrow(/symbol/);
  });
});

describe("deterministic MGC plans", () => {
  const breakout = (direction: "long" | "short"): Bar[] => [
    ...candles(20).map(b => ({ ...b, open: 100, high: 110, low: 90, close: 100 })),
    { time: 20 * step, open: 100, high: 115.04, low: 85.06,
      close: direction === "long" ? 111 : 89, volume: 0 },
  ];
  it.each(["long", "short"] as const)("builds one %s matched plan using conservative integer ticks and 2R", direction => {
    const value = snapshot(breakout(direction));
    expect(value).not.toHaveProperty("plans");
    const plan = resolveTradePlan(value, `range_breakout:${direction === "long" ? "bullish" : "bearish"}`)!;
    expect(plan).toMatchObject({ direction, tickSize: 0.1, rewardRisk: 2,
      confirmationRef: "B021", confirmationTime: 20 * step, cutoffAt: 21 * step });
    if (direction === "long") expect(plan).toMatchObject({ entry: 115.2, stop: 84.9, target: 175.8, risk: 30.3 });
    else expect(plan).toMatchObject({ entry: 84.9, stop: 115.2, target: 24.3, risk: 30.3 });
    expect(Object.isFrozen(plan.evidence)).toBe(true);
    expect(resolveTradePlan(snapshot(breakout(direction)), `range_breakout:${direction === "long" ? "bullish" : "bearish"}`)).toEqual(plan);
  });
  it("does not invent plans for unmatched or insufficient setups or nonpositive targets", () => {
    expect(resolveTradePlan(snapshot(candles(2)), null)).toBeNull();
    const bars = breakout("short");
    bars[20] = { ...bars[20]!, high: 200 };
    expect(resolveTradePlan(snapshot(bars), "range_breakout:bearish")).toBeNull();
  });

  it("adds exactly one tick for grid-aligned extrema and rejects conflicting metadata", () => {
    const bars = breakout("long");
    bars[20] = { ...bars[20]!, high: 115.1, low: 85.1 };
    const value = snapshot(bars);
    expect(resolveTradePlan(value, "range_breakout:bullish")).toMatchObject({ entry: 115.2, stop: 85, target: 175.6, risk: 30.2 });
    expect(() => buildTradePlans(value.bars, value.priceAction, value.cutoffAt, 0.01)).toThrow(/tick/);
  });

  it("does not apply MGC tick prices to an explicitly different imported symbol", () => {
    const bars = breakout("long");
    const source = { provider: "import" as const, symbol: "CME_MINI:MES1!", timeframeMs: step as 300000,
      delaySeconds: null, fetchedAt: 0, closedBarPolicy: "user-confirmed" as const };
    const unsupported = buildSnapshot(bars, 20, source);
    expect(unsupported.priceAction.setups.some(s => s.status === "matched")).toBe(true);
    expect(resolveTradePlan(unsupported, "range_breakout:bullish")).toBeNull();
    expect(resolveTradePlan(buildSnapshot(bars, 20, { ...source, symbol: "COMEX_MINI:MGC1!" }), "range_breakout:bullish")).not.toBeNull();
  });
});
