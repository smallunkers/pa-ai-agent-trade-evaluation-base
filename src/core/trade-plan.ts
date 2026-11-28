import type { Bar, Snapshot } from "./contracts";
import type { PriceAction } from "./price-action";
import type { TradePlan } from "./workbench";

export function setupCandidates(snapshot: Snapshot) {
  return snapshot.priceAction.setups.filter(s => s.status === "matched").map(s => ({ ...s, candidateId: `${s.id}:${s.direction}` }));
}

/** Called only after a validated decision; no price calculation for waiting. */
export function resolveTradePlan(snapshot: Snapshot, selectedSetupId: string | null): TradePlan | null {
  if (!selectedSetupId) return null;
  const setup = setupCandidates(snapshot).find(s => s.candidateId === selectedSetupId);
  if (!setup) throw new Error("OUTPUT_UNKNOWN_SETUP");
  if (snapshot.market && snapshot.market.symbol !== "COMEX_MINI:MGC1!") return null;
  return buildTradePlans(snapshot.bars, { ...snapshot.priceAction, setups: [setup] }, snapshot.cutoffAt)[0] ?? null;
}

/** Prices are derived from public PA matches, never from model-written prices.
 * Round outward to the MGC grid before adding the protective one-tick buffer. */
export function buildTradePlans(
  bars: readonly (Bar & { ref: string })[],
  priceAction: PriceAction,
  cutoffAt: number,
  tickSize = 0.1,
): TradePlan[] {
  if (tickSize !== 0.1) throw new Error("MGC tick size must be 0.1");
  const confirmation = bars.at(-1);
  if (!confirmation) return Object.freeze([] as TradePlan[]) as TradePlan[];
  const upper = Math.ceil(confirmation.high / tickSize - 1e-8) + 1;
  const lower = Math.floor(confirmation.low / tickSize + 1e-8) - 1;
  const price = (ticks: number) => Number((ticks * tickSize).toFixed(1));
  const plans: TradePlan[] = [];
  for (const setup of priceAction.setups.filter((s) => s.status === "matched")) {
    const long = setup.direction === "bullish";
    const entryTicks = long ? upper : lower;
    const stopTicks = long ? lower : upper;
    const riskTicks = Math.abs(entryTicks - stopTicks);
    const targetTicks = entryTicks + (long ? 2 : -2) * riskTicks;
    if (
      ![entryTicks, stopTicks, targetTicks, riskTicks].every(Number.isSafeInteger) ||
      riskTicks < 1 ||
      Math.min(entryTicks, stopTicks, targetTicks) <= 0
    )
      continue;
    const entry = price(entryTicks),
      stop = price(stopTicks),
      target = price(targetTicks);
    plans.push(
      Object.freeze({
        id: `${setup.id}-${long ? "long" : "short"}-${confirmation.ref}-${cutoffAt}`,
        setupId: setup.id,
        name: setup.name,
        direction: long ? "long" : "short",
        entry,
        stop,
        target,
        risk: price(riskTicks),
        rewardRisk: 2,
        tickSize,
        confirmationRef: confirmation.ref,
        confirmationTime: confirmation.time,
        cutoffAt,
        evidence: Object.freeze([...setup.evidence]) as string[],
        trigger: `仅在确认 K 线 ${confirmation.ref} 收盘后，价格${long ? "上破" : "下破"} ${entry} 时观察候选；不代表已成交。`,
        invalidation: `价格${long ? "跌破" : "升破"} ${stop} 时，本候选失效；目标 ${target} 为固定初始风险 2R 模板。`,
      }),
    );
  }
  return Object.freeze(plans) as TradePlan[];
}
