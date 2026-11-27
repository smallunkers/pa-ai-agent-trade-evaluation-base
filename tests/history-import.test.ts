import { expect, it } from "vitest";
import { parseHistoryImport } from "../src/web/history-import";

const rows = Array.from({ length: 3 }, (_, i) => ({ timestamp: 1794837600000 + i * 300000, open: 100, high: 102, low: 99, close: 101, volume: 10, closed: true }));
const file = { format: "pa-history-v1", source: "tradingview", symbol: "COMEX_MINI:MGC1!", timeframe: "5m", timezone: "UTC", timestampUnit: "ms", session: "extended", delaySeconds: 600, bars: rows };
it("imports private-project history exports without a conversion step", () => {
  const imported = parseHistoryImport(file);
  expect(imported.symbol).toBe(file.symbol);
  expect(imported.delaySeconds).toBe(600);
  expect(imported.bars[0]).toEqual({ time: rows[0]!.timestamp, open: 100, high: 102, low: 99, close: 101, volume: 10 });
});
it("keeps legacy time bars and timestamp arrays working", () => {
  const legacy = rows.map(({ timestamp, ...row }) => ({ ...row, time: timestamp }));
  expect(parseHistoryImport(legacy).bars).toHaveLength(3);
  expect(parseHistoryImport(rows).bars).toEqual(parseHistoryImport(legacy).bars);
  expect(parseHistoryImport({ bars: legacy, symbol: file.symbol }).symbol).toBe(file.symbol);
});
it("rejects incompatible metadata, forming data and invalid price/time data", () => {
  expect(() => parseHistoryImport({ ...file, timeframe: "15m" })).toThrow(/5m/);
  expect(() => parseHistoryImport({ ...file, timestampUnit: "s" })).toThrow();
  expect(() => parseHistoryImport({ ...file, format: "unknown" })).toThrow();
  expect(() => parseHistoryImport([{ ...rows[0], closed: false }])).toThrow(/已收盘/);
  expect(() => parseHistoryImport([{ ...rows[0], high: 1 }])).toThrow();
  expect(() => parseHistoryImport([rows[0], rows[0]])).toThrow(/递增/);
});
