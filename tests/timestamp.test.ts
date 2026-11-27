import { expect, it } from "vitest";
import { barSchema } from "../src/core/contracts";
it("accepts only timestamps whose opening and five-minute close are renderable", () => {
  const candle = { time: 9000000000000000, open: 100, high: 101, low: 99, close: 100, volume: 0 };
  expect(barSchema.safeParse(candle).success).toBe(false);
  expect(barSchema.safeParse({ ...candle, time: 8640000000000000 }).success).toBe(false);
  const time = 8640000000000000 - 300000;
  expect(barSchema.safeParse({ ...candle, time }).success).toBe(true);
  expect(() => new Date(time + 300000).toISOString()).not.toThrow();
});
