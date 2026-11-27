import { expect, it } from "vitest";
import { chartWindow, citationPosition } from "../src/web/chart-window";
it("reveals an older cited candle while keeping its source index", () => {
  const older = chartWindow(160, "B010");
  expect(older.start).toBeLessThanOrEqual(9);
  expect(older.end).toBeGreaterThan(9);
  expect(chartWindow(160, null)).toEqual({ start: 85, end: 160 });
  expect(chartWindow(40, "B999")).toEqual({ start: 0, end: 40 });
});
it("reveals a saved citation beyond a rewound cutoff without changing earlier replay positions unnecessarily", () => {
  expect(citationPosition(160, 19, "B040")).toEqual({ selected: "B040", cutoff: 39 });
  expect(citationPosition(160, 79, "B010")).toEqual({ selected: "B010", cutoff: 79 });
  expect(citationPosition(160, 19, "B001")).toEqual({ selected: "B001", cutoff: 19 });
  for (const ref of ["B999", "B000", "K1", "B-1"]) expect(citationPosition(160, 19, ref)).toBeNull();
});
