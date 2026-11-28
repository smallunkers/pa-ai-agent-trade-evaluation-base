import { expect, it } from "vitest";
import { buildSnapshot } from "../src/core/snapshot";
import { Retriever, chunkDocuments } from "../src/core/knowledge";
import { runAgent } from "../src/core/runtime";
import type { ModelPort } from "../src/core/contracts";
import { resolveTradePlan } from "../src/core/trade-plan";

const bars = Array.from({ length: 21 }, (_, i) => ({ time: 1736150400000 + i * 300000,
  open: 100, high: i === 20 ? 115 : 110, low: 90, close: i === 20 ? 111 : 100, volume: 0 }));
const base = { verdict: "review", bias: "bullish", summary: "候选待确认", evidence: ["B021"],
  counterEvidence: [], uncertainties: [], nextWatch: "等待触发" };
const retriever = new Retriever(chunkDocuments([{id:"range",title:"区间突破",text:"区间收盘突破需要确认，候选不代表成交。"}]));
function run(model: ModelPort) {
  return runAgent({snapshot:buildSnapshot(bars,20),retriever,model,question:"分析当前计划",mode:"model",signal:new AbortController().signal});
}
it("rejects invented plan IDs and resolves only server candidate prices after repair", async () => {
  let calls = 0;
  const output = await run({async complete(request) {
    const context = JSON.parse(request.messages[1]!.content);
    expect(context.plans).toBeUndefined();
    expect(context.setupCandidates).toHaveLength(1);
    expect(context.setupCandidates[0].entry).toBeUndefined();
    expect(context.indicators.ema20).not.toBeNull();
    expect(context.background.status).toBe("missing");
    calls++;
    return {kind:"final",content:JSON.stringify({...base,selectedSetupId:calls===1?"invented":context.setupCandidates[0].candidateId})};
  }});
  expect(calls).toBe(2);
  expect(output.plan).toEqual(resolveTradePlan(buildSnapshot(bars,20), "range_breakout:bullish"));
  expect(output.trace.findIndex(e=>e.type==="output.validated")).toBeLessThan(output.trace.findIndex(e=>e.type==="plan.resolved"));
  expect(output.trace.some(e=>e.type==="output.rejected")).toBe(true);
});
it("allows explicit waiting, without synthesizing a trade plan", async () => {
  const output = await run({async complete() {return {kind:"final",content:JSON.stringify({...base,selectedSetupId:null})};}});
  expect(output.plan).toBeNull();
  expect(output.plans).toEqual([]);
});
it("does not generate prices when the selected setup has an unsupported instrument", async () => {
  const snapshot = buildSnapshot(bars, 20, { provider: "import", symbol: "OTHER", timeframeMs: 300000, delaySeconds: null, fetchedAt: 0, closedBarPolicy: "user-confirmed" });
  const output = await runAgent({ snapshot, retriever, question: "分析", mode: "model", signal: new AbortController().signal,
    model: { async complete() { return { kind: "final", content: JSON.stringify({ ...base, selectedSetupId: "range_breakout:bullish" }) }; } } });
  expect(output.result.selectedSetupId).toBe("range_breakout:bullish");
  expect(output.result.selectedPlanId).toBeNull();
  expect(output.plans).toEqual([]);
  expect(output.trace.find(e => e.type === "plan.resolved")?.data.status).toBe("unavailable");
});
it("rejects an unmatched direction and old model-written plan selection", async () => {
  for (const selection of [{ selectedSetupId: "range_breakout:bearish" }, { selectedPlanId: "invented" }]) {
    await expect(run({ async complete() { return { kind: "final", content: JSON.stringify({ ...base, ...selection }) }; } })).rejects.toThrow("OUTPUT_INVALID");
  }
});
it("rejects model supplied price fields rather than accepting arbitrary targets", async () => {
  await expect(run({async complete(){return {kind:"final",content:JSON.stringify({...base,entry:123,selectedPlanId:null})};}})).rejects.toThrow("OUTPUT_INVALID");
});
it("supplies only closed background references within cutoff and keeps the bounded context usable", async () => {
  const cutoff = bars[20]!.time + 300000;
  const start = Math.floor(cutoff / 14400000) * 14400000 - 30 * 14400000;
  const backgroundBars = Array.from({length:31},(_,i)=>({...bars[0]!,time:start+i*14400000}));
  const snapshot = buildSnapshot(bars,20,undefined,{bars:backgroundBars,timeframeMs:14400000,symbol:"MGC",delaySeconds:600});
  const output = await runAgent({snapshot,retriever,question:"区间突破",mode:"model",signal:new AbortController().signal,
    model:{async complete(request) {
      const context = JSON.parse(request.messages[1]!.content);
      expect(context.background.bars).toHaveLength(30);
      expect(context.background.bars.every((b:{time:number})=>b.time+14400000<=cutoff)).toBe(true);
      expect(context.background.indicators.series).toBeUndefined();
      return {kind:"final",content:JSON.stringify({...base,evidence:["H030"],selectedSetupId:null})};
    }}});
  expect(output.provided).toContain("H030");
  expect(output.provided).not.toContain("H031");
});
