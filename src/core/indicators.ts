import type { Bar } from "./contracts";
import type { Indicators } from "./workbench";

/** Indicators use only this bounded input. EMA is seeded with SMA20; ATR uses
 * mean TR14 then Wilder smoothing. The first TR is high-low (no prior close).
 * A 50/30-bar window is a finite warmup, not an all-history indicator.
 * Missing intervals restart warmup; they are not treated as adjacent candles. */
export function computeIndicators(bars: readonly Bar[], timeframeMs: number): Indicators {
  let ema20: number | null = null;
  let atr14: number | null = null;
  let closeSum = 0;
  let trSum = 0;
  let segmentCount = 0;
  const series = bars.map((bar, i) => {
    const previous = bars[i - 1];
    const adjacent = previous && bar.time - previous.time === timeframeMs;
    if (!adjacent) {
      ema20 = null;
      atr14 = null;
      closeSum = 0;
      trSum = 0;
      segmentCount = 0;
    }
    segmentCount++;
    closeSum += bar.close;
    const tr = adjacent
      ? Math.max(bar.high - bar.low, Math.abs(bar.high - previous.close), Math.abs(bar.low - previous.close))
      : bar.high - bar.low;
    trSum += tr;
    if (segmentCount === 20) ema20 = closeSum / 20;
    else if (segmentCount > 20) ema20 = ema20! + ((bar.close - ema20!) * 2) / 21;
    if (segmentCount === 14) atr14 = trSum / 14;
    else if (segmentCount > 14) atr14 = (atr14! * 13 + tr) / 14;
    return Object.freeze({ time: bar.time, ema20, atr14 });
  });
  const swings: Indicators["swings"] = [];
  for (let i = 2; i + 2 < bars.length; i++) {
    const bar = bars[i]!;
    const neighbors = [bars[i - 2]!, bars[i - 1]!, bars[i + 1]!, bars[i + 2]!];
    // A missing interval cannot serve as a neighboring confirmation candle.
    if (bars[i + 2]!.time - bars[i - 2]!.time !== 4 * timeframeMs) continue;
    const knownAt = bars[i + 2]!.time + timeframeMs;
    if (neighbors.every((other) => bar.high > other.high))
      swings.push(Object.freeze({ time: bar.time, price: bar.high, kind: "high", knownAt }));
    if (neighbors.every((other) => bar.low < other.low))
      swings.push(Object.freeze({ time: bar.time, price: bar.low, kind: "low", knownAt }));
  }
  const highs = swings.filter((s) => s.kind === "high").slice(-2);
  const lows = swings.filter((s) => s.kind === "low").slice(-2);
  const structure: Indicators["structure"] =
    highs.length < 2 || lows.length < 2
      ? "insufficient"
      : highs[1]!.price > highs[0]!.price && lows[1]!.price > lows[0]!.price
        ? "rising"
        : highs[1]!.price < highs[0]!.price && lows[1]!.price < lows[0]!.price
          ? "falling"
          : "mixed";
  Object.freeze(series);
  Object.freeze(swings);
  return Object.freeze({ ema20, atr14, series, swings, structure });
}
