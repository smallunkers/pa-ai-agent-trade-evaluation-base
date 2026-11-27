import { expect, it } from "vitest";
import { nextReplayFrame } from "../src/web/replay";
import { buildSnapshot } from "../src/core/snapshot";

it("reveals one candle per tick and stops at the final close", () => {
  expect(nextReplayFrame(49, 200)).toEqual({ cutoff: 50, finished: false });
  expect(nextReplayFrame(198, 200)).toEqual({ cutoff: 199, finished: true });
  expect(nextReplayFrame(199, 200)).toEqual({ cutoff: 199, finished: true });
  expect(nextReplayFrame(0, 1)).toEqual({ cutoff: 0, finished: true });
  expect(nextReplayFrame(0, 0)).toEqual({ cutoff: 0, finished: true });
});

it("keeps future candles outside the analysis window while replay advances", () => {
  const bars = Array.from({ length: 100 }, (_, i) => ({ time: i * 300000, open: 100, high: 102, low: 99, close: 101, volume: 0 }));
  const start = buildSnapshot(bars, 49);
  const next = buildSnapshot(bars, nextReplayFrame(49, bars.length).cutoff);
  expect(start.cutoffAt).toBe(50 * 300000);
  expect(next.cutoffAt).toBe(51 * 300000);
  expect(start.bars).toHaveLength(50);
  expect(next.bars).toHaveLength(50);
  expect(start.bars.at(-1)?.time).toBe(bars[49]!.time);
  expect(next.bars.at(-1)?.time).toBe(bars[50]!.time);
});
