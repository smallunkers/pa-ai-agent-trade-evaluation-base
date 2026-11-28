import { z } from "zod";
import type { PriceAction } from "./price-action";
import type { AnalysisWindow } from "./analysis-window";
import type { Background, Indicators, TradePlan } from "./workbench";

export const barSchema = z
  .strictObject({
    time: z
      .number()
      .int()
      .nonnegative()
      .max(8640000000000000 - 300000),
    open: z.number().finite().positive(),
    high: z.number().finite().positive(),
    low: z.number().finite().positive(),
    close: z.number().finite().positive(),
    volume: z.number().finite().nonnegative().default(0),
  })
  .refine(
    (b) => b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close),
    "K 线高低价必须覆盖开盘价和收盘价",
  );
export type Bar = z.infer<typeof barSchema>;
export const marketSourceSchema = z.strictObject({
  provider: z.enum(["tradingview", "import"]),
  symbol: z.string().min(1).max(100),
  requestedSymbol: z.string().min(1).max(100).optional(),
  timeframeMs: z.literal(300000),
  authMode: z.enum(["anonymous", "authenticated"]).optional(),
  delaySeconds: z.number().finite().min(0).max(86400).nullable(),
  fetchedAt: z.number().int().nonnegative().max(8640000000000000),
  serverTime: z.number().int().nonnegative().max(8640000000000000).nullable().optional(),
  closedBarPolicy: z.enum(["successor-or-feed-clock", "user-confirmed"]),
});
export type MarketSource = z.infer<typeof marketSourceSchema>;
export const backgroundInputSchema = z.strictObject({
  bars: z.array(barSchema).max(5000),
  timeframeMs: z.literal(14400000),
  symbol: z.string().min(1).max(100),
  delaySeconds: z.number().finite().min(0).max(86400).nullable(),
});
export type Snapshot = Readonly<{
  id: string;
  cutoffAt: number;
  timeframeMs: number;
  market?: Readonly<MarketSource>;
  bars: readonly (Bar & { ref: string })[];
  priceAction: PriceAction;
  analysisWindow: AnalysisWindow;
  indicators: Indicators;
  background: Background;
  facts: {
    count: number;
    lastClose: number;
    closeChange10: number | null;
    meanClose20: number | null;
    meanRange20: number;
    gaps: number;
  };
}>;
export const documentSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1).max(160),
  text: z.string().min(1).max(50000),
});
export type Document = z.infer<typeof documentSchema>;
export type Chunk = { id: string; sourceId: string; title: string; text: string; ordinal: number };
export const analysisSchema = z.strictObject({
  verdict: z.enum(["observe", "review", "insufficient"]),
  bias: z.enum(["bullish", "bearish", "balanced"]),
  summary: z.string().min(1).max(800),
  evidence: z.array(z.string().regex(/^(B\d+|H\d+|K\d+)$/)).max(10),
  counterEvidence: z.array(z.string().regex(/^(B\d+|H\d+|K\d+)$/)).max(10),
  selectedPlanId: z.string().min(1).max(100).nullable().optional(),
  selectedSetupId: z.string().min(1).max(100).nullable().optional(),
  uncertainties: z.array(z.string().min(1).max(300)).max(5),
  nextWatch: z.string().min(1).max(500),
});
export type Analysis = z.infer<typeof analysisSchema>;
export type Message = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  calls?: ToolCall[];
  callId?: string;
  providerReasoning?: string;
};
export type ToolCall = { id: string; name: string; arguments: unknown };
export type Usage = { inputTokens?: number; outputTokens?: number; reasoningTokens?: number; cacheHitTokens?: number };
export type ModelTurn =
  | { kind: "final"; content: string; usage?: Usage }
  | { kind: "tools"; calls: ToolCall[]; usage?: Usage; providerReasoning?: string };
export type ModelRequest = {
  messages: Message[];
  tools: { name: string; description: string; parameters: Record<string, unknown> }[];
  signal: AbortSignal;
  maxOutputTokens: number;
};
export interface ModelPort {
  complete(request: ModelRequest): Promise<ModelTurn>;
}
export type Trace = { sequence: number; type: string; at: number; durationMs?: number; data: Record<string, unknown> };
export type RunRecord = {
  id: string;
  snapshotId: string;
  market?: Readonly<MarketSource>;
  cutoffAt: number;
  priceAction?: PriceAction;
  analysisWindow?: AnalysisWindow;
  indicators?: Indicators;
  background?: Background;
  plans?: TradePlan[];
  plan?: TradePlan | null;
  mode: "demo" | "model";
  status: "running" | "completed" | "failed" | "cancelled";
  startedAt: number;
  durationMs: number;
  trace: Trace[];
  provided: string[];
  sources: Chunk[];
  result?: Analysis;
  error?: string;
};
