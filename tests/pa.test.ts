import { describe, expect, it } from "vitest";
import { buildSnapshot } from "../src/core/snapshot";
import type { Bar } from "../src/core/contracts";

const base = (): Bar[] => Array.from({ length: 20 }, (_, i) => ({
  time: 1736150400000 + i * 300000, open: 100, high: 110, low: 90, close: 100, volume: 0,
}));
const append = (bars: Bar[], close: number, high = 115, low = 85) => [
  ...bars, { time: bars.at(-1)!.time + 300000, open: 100, high, low, close, volume: 0 },
];
const report = (bars: Bar[]) => buildSnapshot(bars, bars.length - 1).priceAction;

describe("public price action facts", () => {
  it("computes candle proportions independently of price scale", () => {
    const pa = report([{ ...base()[0]!, open: 100, high: 110, low: 90, close: 106 }]);
    expect(pa.latest).toMatchObject({ ref: "B001", direction: "bullish", range: 20,
      bodyRatio: 0.3, upperWickRatio: 0.2, lowerWickRatio: 0.5, closePosition: 0.8 });
    expect(pa.relation).toBeNull();
  });
  it("keeps zero-range ratios unknown rather than creating NaN or a directional signal", () => {
    const pa = report([{ ...base()[0]!, open: 100, high: 100, low: 100, close: 100 }]);
    expect(pa.latest).toMatchObject({ direction: "neutral", bodyRatio: null, upperWickRatio: null,
      lowerWickRatio: null, closePosition: null });
    expect(pa.setups.every(s => s.status === "insufficient")).toBe(true);
  });
  it.each([
    [108, 92, true, false, false, true, true, false],
    [112, 88, false, true, true, false, false, true],
    [112, 92, false, false, true, true, false, false],
    [108, 88, false, false, false, false, true, true],
    [110, 90, false, false, false, false, false, false],
  ])("classifies adjacent highs/lows without treating equality as a break (%s/%s)",
    (high, low, inside, outside, higherHigh, higherLow, lowerHigh, lowerLow) => {
      const bars = append(base().slice(0, 1), 100, high, low);
      expect(report(bars).relation).toMatchObject({ inside, outside, higherHigh, higherLow, lowerHigh, lowerLow });
    });
  it("does not call candles across a time gap adjacent", () => {
    const bars = append(base().slice(0, 1), 100);
    bars[1]!.time += 300000;
    expect(report(bars).relation).toBeNull();
  });
});

describe("public setup candidates", () => {
  it.each([[111, "bullish"], [89, "bearish"]] as const)("recognizes a close breakout at %s", (close, direction) => {
    const pa = report(append(base(), close));
    const setup = pa.setups.find(s => s.id === "range_breakout" && s.direction === direction)!;
    expect(setup).toMatchObject({ status: "matched", range: { high: 110, low: 90, from: "B001", to: "B020" }, lastClose: close });
    expect(setup.evidence).toContain("B021");
    expect(pa.setups.filter(s => s.id === "failed_breakout").every(s => s.status === "insufficient")).toBe(true);
  });
  it.each([110, 90, 100])("does not treat a wick or boundary close as a breakout (%s)", close => {
    expect(report(append(base(), close)).setups.filter(s => s.id === "range_breakout")
      .every(s => s.status === "not_matched")).toBe(true);
  });
  it.each([[111, "bullish"], [89, "bearish"]] as const)("recognizes a failed %s breakout using the original range", (close, breakoutDirection) => {
    const pa = report(append(append(base(), close), 100));
    const direction = breakoutDirection === "bullish" ? "bearish" : "bullish";
    expect(pa.setups.find(s => s.id === "failed_breakout" && s.direction === direction))
      .toMatchObject({ status: "matched", range: { high: 110, low: 90, from: "B001", to: "B020" }, previousClose: close, lastClose: 100 });
  });
  it("does not call a continuing breakout or close on the old boundary a return inside", () => {
    for (const close of [112, 110]) {
      expect(report(append(append(base(), 111), close)).setups.find(s => s.id === "failed_breakout" && s.direction === "bearish")!.status)
        .toBe("not_matched");
    }
  });
  it("reports missing history, gaps and flat reference ranges as insufficient", () => {
    const short = base();
    const gap = append(base(), 111); gap[10]!.time += 300000;
    // Shift the remaining timestamps too, preserving valid order and one missing interval.
    for (let i = 11; i < gap.length; i++) gap[i]!.time += 300000;
    const flat = append(base().map(b => ({ ...b, open: 100, high: 100, low: 100, close: 100 })), 111);
    for (const bars of [short, gap, flat]) {
      expect(report(bars).setups.filter(s => s.id === "range_breakout").every(s => s.status === "insufficient")).toBe(true);
    }
  });
  it("ignores future changes and freezes nested rule results", () => {
    const bars = append(append(base(), 111), 100);
    const pa = buildSnapshot(bars, 20).priceAction;
    bars[21]!.close = 114;
    expect(buildSnapshot(bars, 20).priceAction).toEqual(pa);
    expect(pa.cutoffAt).toBe(bars[20]!.time + 300000);
    expect(Object.isFrozen(pa.setups[0]!.range)).toBe(true);
    expect(Object.isFrozen(pa.latest)).toBe(true);
  });
});
