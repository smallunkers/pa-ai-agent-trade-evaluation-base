import { expect, it } from "vitest";
import { planOverlay, chartPriceDomain, referenceRangeWindow, replayViewport } from "../src/web/chart-window";
import type { TradePlan } from "../src/core/workbench";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Chart } from "../src/web/Chart";
const bars = [0, 300000, 600000].map(time => ({ time, open: 100, high: 102, low: 99, close: 101, volume: 0 }));
const plan: TradePlan = { id: "p", setupId: "s", name: "breakout", direction: "long", entry: 103, stop: 98, target: 113, risk: 5, rewardRisk: 2, tickSize: .1, confirmationRef: "B999", confirmationTime: 300000, cutoffAt: 600000, evidence: [], trigger: "trigger", invalidation: "invalid" };
it("anchors plan by candle time and hides overlays before their analysis cutoff", () => {
  expect(planOverlay(bars, plan, 600000)?.index).toBe(1);
  expect(planOverlay(bars, plan, 599999)).toBeNull();
  expect(planOverlay(bars, { ...plan, confirmationTime: 900000 }, 900000)).toBeNull();
});
it("renders selection as a thin solid line and supports replay picking preview", () => {
  const html = renderToStaticMarkup(createElement(Chart, { bars, selected: "B002", onSelect: () => {}, replaySelecting: true }));
  expect(html).toContain('aria-label="选中 K 线"');
  expect(html).toMatch(/aria-label="选中 K 线"[^>]*stroke-width="1"[^>]*pointer-events="none"/);
  expect(html).not.toContain("#e7bc7530");
  expect(html).toContain("历史预览；点击K线选择回放起点");
});
it("keeps candle positions and price scale when confirming a replay start, without rendering future candles", () => {
  const viewport = replayViewport(bars, null);
  const render = (preview: boolean) => renderToStaticMarkup(createElement(Chart, {
    bars: preview ? bars : bars.slice(0, 2), selected: "B002", onSelect: () => {}, replaySelecting: preview, viewport,
  }));
  const before = render(true), after = render(false);
  const selectedLine = (html: string) => html.match(/<line aria-label="选中 K 线"[^>]+>/)?.[0];
  expect(selectedLine(before)).toBeDefined();
  expect(selectedLine(after)).toBe(selectedLine(before));
  expect(before).toContain('class="replay-preview-mask"');
  expect(before).toContain("从 B002 收盘回放");
  expect(after).not.toContain("B003");
  expect(after).not.toContain('class="replay-preview-mask"');
  const axis = (html: string) => [...html.matchAll(/class="axis">([^<]+)/g)].slice(0, 5).map(m => m[1]);
  expect(axis(after)).toEqual(axis(before));
});
it("includes all selected prices and forming candle extremes in the chart domain", () => {
  const domain = chartPriceDomain(bars, plan, { ...bars[0]!, high: 120 });
  expect(domain.top).toBeGreaterThan(120);
  expect(domain.bottom).toBeLessThan(98);
  expect(chartPriceDomain(bars).top).toBeLessThan(113);
});
it("renders forming data separately without granting it a B citation, and hides future plan labels", () => {
  const render = (cutoffAt: number) => renderToStaticMarkup(createElement(Chart, {
    bars, selected: null, onSelect: () => {}, forming: { ...bars[0]!, time: 900000 },
    plans: [{ ...plan, cutoffAt }], selectedPlan: { ...plan, cutoffAt }, analysisCutoff: cutoffAt,
  }));
  const current = render(900000);
  expect(current).toContain("未收盘 K 线，不提供 B 引用");
  expect(current).not.toContain("B004");
  expect(current).toContain("入场 103.0");
  expect(current).toContain("止损 98.0");
  expect(current).toContain("目标 113.0");
  expect(render(1200000)).not.toContain("入场 103.0");
});
it("shades only the saved 20-bar range, using confirmation-relative positions after live refs roll", () => {
  const shown = Array.from({ length: 75 }, (_, i) => ({ ...bars[0]!, time: i * 300000 }));
  const candidate = { ...plan, confirmationTime: shown[70]!.time, confirmationRef: "B500" };
  // A failed breakout excludes both its confirmation and the preceding breakout bar.
  expect(referenceRangeWindow(shown, candidate, { from: "B479", to: "B498" })).toEqual({ from: 49, to: 68 });
  expect(referenceRangeWindow(shown.slice(60), candidate, { from: "B479", to: "B498" })).toEqual({ from: 0, to: 8 });
  expect(referenceRangeWindow(shown.slice(69), candidate, { from: "B479", to: "B498" })).toBeNull();
});
