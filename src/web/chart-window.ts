import type { Bar } from "../core/contracts";
import type { TradePlan } from "../core/workbench";

export type ChartViewport = { start: number; end: number; top: number; bottom: number };
export function replayViewport(bars: Bar[], selected: string | null): ChartViewport {
  const window = chartWindow(bars.length, selected);
  return { ...window, ...chartPriceDomain(bars.slice(window.start, window.end)) };
}

export function planOverlay(bars: Bar[], plan: TradePlan | null | undefined, cutoffAt: number) {
  if (!plan || cutoffAt < plan.cutoffAt) return null;
  const index = bars.findIndex((b) => b.time === plan.confirmationTime);
  return index < 0 ? null : { plan, index };
}

export function referenceRangeWindow(bars: Bar[], plan: TradePlan, range: { from: string; to: string }) {
  const confirmation = bars.findIndex((b) => b.time === plan.confirmationTime);
  const refs = [range.from, range.to, plan.confirmationRef];
  if (confirmation < 0 || refs.some((ref) => !/^B\d+$/.test(ref))) return null;
  const [fromRef, toRef, confirmationRef] = refs.map((ref) => Number(ref.slice(1)));
  const from = confirmation + fromRef! - confirmationRef!;
  const to = confirmation + toRef! - confirmationRef!;
  if (to < 0 || from >= bars.length || from > to) return null;
  return { from: Math.max(0, from), to: Math.min(bars.length - 1, to) };
}

export function chartPriceDomain(bars: Bar[], plan?: TradePlan | null, forming?: Bar | null) {
  const prices = bars.flatMap((b) => [b.low, b.high]);
  if (forming) prices.push(forming.low, forming.high);
  if (plan) prices.push(plan.entry, plan.stop, plan.target);
  const min = Math.min(...prices),
    max = Math.max(...prices);
  const pad = Math.max((max - min) * 0.12, 0.01);
  return { top: max + pad, bottom: min - pad };
}

export function chartWindow(length: number, selected: string | null) {
  const width = Math.min(75, length),
    latest = length - width;
  const index = selected && /^B\d+$/.test(selected) ? Number(selected.slice(1)) - 1 : -1;
  const start = index >= 0 && index < latest ? Math.max(0, index - Math.floor(width / 2)) : latest;
  return { start, end: start + width };
}

export function citationPosition(length: number, cutoff: number, ref: string) {
  const index = /^B\d+$/.test(ref) ? Number(ref.slice(1)) - 1 : -1;
  if (!Number.isSafeInteger(index) || index < 0 || index >= length) return null;
  return { selected: ref, cutoff: Math.max(cutoff, index) };
}
