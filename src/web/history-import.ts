import { z } from "zod";
import { barSchema, backgroundInputSchema } from "../core/contracts";

/** Accept the shared history export contract alongside the public demo's legacy files. */
export function parseHistoryImport(input: unknown) {
  const file = !Array.isArray(input) && input && typeof input === "object" ? (input as Record<string, unknown>) : null;
  if (file?.format !== undefined) {
    z.object({
      format: z.literal("pa-history-v1"),
      source: z.literal("tradingview"),
      symbol: z.string().trim().min(1).max(100),
      timezone: z.literal("UTC"),
      timestampUnit: z.literal("ms"),
      session: z.literal("extended"),
    }).parse(file);
  }
  if (file?.timeframe !== undefined && file.timeframe !== "5m")
    throw new Error("公开版回放仅支持 5m 执行周期，请在行情浏览中导出 5m JSON；不会将其他周期当作 5m 导入。");
  const rows = z
    .array(z.unknown())
    .min(1)
    .max(5000)
    .parse(file ? file.bars : input);
  const bars = rows.map((value) => {
    const row = z.record(z.string(), z.unknown()).parse(value);
    if (row.closed === false || row.closed === "false") throw new Error("历史回放只接受已收盘 K 线。");
    if (row.time !== undefined && row.timestamp !== undefined && row.time !== row.timestamp)
      throw new Error("K 线的 time 与 timestamp 不一致。");
    return barSchema.parse({
      time: row.time ?? row.timestamp,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume ?? 0,
    });
  });
  for (let i = 1; i < bars.length; i++) {
    if (bars[i]!.time <= bars[i - 1]!.time || (bars[i]!.time - bars[i - 1]!.time) % 300000 !== 0)
      throw new Error("K 线必须按时间递增，使用五分钟间隔或其整数倍。");
  }
  const background = file?.background ? backgroundInputSchema.parse(file.background) : null;
  const symbol =
    file?.symbol !== undefined ? z.string().trim().min(1).max(100).parse(file.symbol) : (background?.symbol ?? null);
  const delaySeconds =
    file?.delaySeconds !== undefined
      ? z.number().finite().nonnegative().max(86400).nullable().parse(file.delaySeconds)
      : null;
  return { bars, background, symbol, delaySeconds };
}
