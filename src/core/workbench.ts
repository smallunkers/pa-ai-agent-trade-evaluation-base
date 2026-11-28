import type { Bar, MarketSource } from "./contracts";

export type IndicatorPoint = { time: number; ema20: number | null; atr14: number | null };
export type Indicators = {
  ema20: number | null;
  atr14: number | null;
  series: IndicatorPoint[];
  swings: { time: number; price: number; kind: "high" | "low"; knownAt: number }[];
  structure: "rising" | "falling" | "mixed" | "insufficient";
};
export type BackgroundInput = { bars: Bar[]; timeframeMs: 14400000; symbol: string; delaySeconds: number | null };
export type Background = {
  status: "ready" | "insufficient" | "missing";
  timeframeMs: 14400000;
  cutoffAt: number | null;
  symbol: string;
  bars: (Bar & { ref: string })[];
  indicators: Indicators;
  delaySeconds: number | null;
  note: string;
};
export type TradePlan = {
  id: string;
  setupId: string;
  name: string;
  direction: "long" | "short";
  entry: number;
  stop: number;
  target: number;
  risk: number;
  rewardRisk: number;
  tickSize: number;
  confirmationRef: string;
  confirmationTime: number;
  cutoffAt: number;
  evidence: string[];
  trigger: string;
  invalidation: string;
};
export type LiveFeed = {
  bars: Bar[];
  forming: Bar | null;
  source: MarketSource;
  background: BackgroundInput;
  connected: boolean;
  message: string;
};
export type LiveState = {
  status: "stopped" | "connecting" | "ready" | "reconnecting" | "error";
  mode: "demo" | "model";
  question: string;
  feed: LiveFeed | null;
  runId: string | null;
  latestCutoffAt: number | null;
  analysisCutoffAt: number | null;
  skippedCloses: number;
  message: string;
};
