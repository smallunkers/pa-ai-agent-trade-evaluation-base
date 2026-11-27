import { describe, expect, it } from "vitest";
import { buildSnapshot, demoBars } from "../src/core/snapshot";
import { chunkDocuments, Retriever } from "../src/core/knowledge";
import { runAgent } from "../src/core/runtime";
import { ScriptedDemoModel } from "../src/core/model";
import type { ModelPort, ModelTurn } from "../src/core/contracts";
import { executeTool } from "../src/core/tools";
const snapshot = buildSnapshot(demoBars(), 49);
const chunks = chunkDocuments([{ id: "proof", title: "Evidence", text: "Evidence must cite supplied bars." }]);
const retriever = new Retriever(chunks);
const result = (evidence = ["B050"]) => ({
  verdict: "observe",
  bias: "balanced",
  summary: "Observation",
  evidence,
  counterEvidence: [],
  uncertainties: [],
  nextWatch: "Observe next close",
});
function model(turns: ModelTurn[]): ModelPort {
  return {
    async complete() {
      const next = turns.shift();
      if (!next) throw new Error("Too many calls");
      return next;
    },
  };
}
const args = { snapshot, retriever, question: "evidence", signal: new AbortController().signal };
describe("bounded evidence-grounded loop", () => {
  it("fits fifty-bar context, a complete read-back and output repair in the existing budgets", async () => {
    const run = await runAgent({ ...args, snapshot: buildSnapshot(demoBars(), 99), mode: "model", model: model([
      { kind: "tools", calls: [{ id: "verify", name: "read_bars", arguments: { from: "B051", limit: 50 } }] },
      { kind: "final", content: JSON.stringify(result(["B001"])) },
      { kind: "final", content: JSON.stringify(result(["B100"])) },
    ]) });
    expect(run.result.evidence).toEqual(["B100"]);
    expect(run.trace.filter(e => e.type === "model.completed")).toHaveLength(3);
    expect(run.trace.some(e => e.type === "output.rejected")).toBe(true);
  });
  it("rejects tool reads before the rolling range and returns only current snapshot candles", async () => {
    const window = buildSnapshot(demoBars(), 99);
    const provided = new Set<string>();
    const signal = new AbortController().signal;
    await expect(executeTool({ id: "old", name: "read_bars", arguments: { from: "B050", limit: 1 } },
      window, retriever, provided, new Map(), signal)).rejects.toThrow("TOOL_OUTSIDE_SNAPSHOT");
    const observation = await executeTool({ id: "range", name: "read_bars", arguments: { from: "B051", limit: 50 } },
      window, retriever, provided, new Map(), signal) as { bars: { ref: string }[]; endOfSnapshot: boolean };
    expect(observation.bars).toHaveLength(50);
    expect(observation.bars.at(-1)!.ref).toBe("B100");
    expect(observation.endOfSnapshot).toBe(true);
    expect(provided.has("B050")).toBe(false);
  });
  it("provides all fifty bars in the first model call and identifies the latest twenty as focus", async () => {
    const window = buildSnapshot(demoBars(), 99);
    const run = await runAgent({ ...args, snapshot: window, mode: "model", model: {
      async complete(request) {
        const context = JSON.parse(request.messages.find(m => m.role === "user")!.content);
        expect(context.recentBars).toHaveLength(50);
        expect(context.recentBars[0].ref).toBe("B051");
        expect(context.recentBars.at(-1).ref).toBe("B100");
        expect(context.analysisWindow.focus).toEqual({ first: "B081", last: "B100", count: 20 });
        return { kind: "final", content: JSON.stringify(result(["B051", "B081", "B100"])) };
      },
    } });
    expect(run.provided.filter(ref => ref.startsWith("B"))).toHaveLength(50);
    expect(run.provided).not.toContain("B050");
    expect(run.trace.find(e => e.type === "context.prepared")!.data.initialBars).toBe(50);
  });
  it("supplies rule results and delayed provenance with every supplied candle authorized", async () => {
    const bars = Array.from({ length: 21 }, (_, i) => ({ time: 1736150400000 + i * 300000,
      open: 100, high: i === 20 ? 115 : 110, low: 90, close: i === 20 ? 111 : 100, volume: 0 }));
    const delayed = buildSnapshot(bars, 20, { provider: "tradingview", symbol: "TEST:DEMO", timeframeMs: 300000,
      delaySeconds: 600, fetchedAt: bars[20]!.time + 1200000, closedBarPolicy: "successor-or-feed-clock" });
    const run = await runAgent({ ...args, snapshot: delayed, mode: "model", model: {
      async complete(request) {
        const context = JSON.parse(request.messages.find(m => m.role === "user")!.content);
        expect(context.priceAction.setups[0].status).toBe("matched");
        expect(context.market.delaySeconds).toBe(600);
        expect(context.cutoffAt).toBe(bars[20]!.time + 300000);
        return { kind: "final", content: JSON.stringify(result(["B021"])) };
      },
    } });
    expect(run.provided).toContain("B001");
    expect(run.trace.some(e => e.type === "pa.computed")).toBe(true);
    const scripted = await runAgent({ ...args, snapshot: delayed, mode: "demo", model: new ScriptedDemoModel() });
    expect(scripted.result.verdict).toBe("review");
    expect(scripted.result.bias).toBe("bullish");
    expect(scripted.result.summary).toContain("区间收盘突破");
  });
  it("makes the scripted demo explicit and executes real tool observations", async () => {
    const run = await runAgent({ ...args, model: new ScriptedDemoModel(), mode: "demo" });
    expect(run.result.evidence).toContain("B050");
    expect(run.trace.some((e) => e.type === "tool.completed")).toBe(true);
    expect(run.trace.filter((e) => e.type === "model.completed")).toHaveLength(2);
    expect(run.provided).toContain("K1");
  });
  it("rejects a candle before the fifty-bar range, then allows a corrected final", async () => {
    const run = await runAgent({
      ...args,
      snapshot: buildSnapshot(demoBars(), 99),
      mode: "model",
      model: model([
        { kind: "final", content: JSON.stringify(result(["B001"])) },
        { kind: "final", content: JSON.stringify(result(["B100"])) },
      ]),
    });
    expect(run.trace.some((e) => e.type === "output.rejected")).toBe(true);
    expect(run.result.evidence).toEqual(["B100"]);
  });
  it("authorizes only snapshot bars and supplies the actual returned references", async () => {
    const run = await runAgent({
      ...args,
      mode: "model",
      model: model([
        { kind: "tools", calls: [{ id: "r", name: "read_bars", arguments: { from: "B001", limit: 2 } }] },
        { kind: "final", content: JSON.stringify(result(["B001"])) },
      ]),
    });
    expect(run.provided).toContain("B001");
    expect(run.provided).toContain("B003");
    expect(run.sources.map((c) => c.id)).toEqual(["K1"]);
  });
  it("rejects future reads and never turns the rejection into supplied evidence", async () => {
    await expect(
      runAgent({
        ...args,
        mode: "model",
        model: model([
          { kind: "tools", calls: [{ id: "r", name: "read_bars", arguments: { from: "B999", limit: 1 } }] },
          { kind: "final", content: JSON.stringify(result(["B999"])) },
          { kind: "final", content: JSON.stringify(result(["B999"])) },
        ]),
      }),
    ).rejects.toThrow(/OUTPUT_INVALID/);
  });
  it("bounds tool use before dispatch and rejects duplicate call IDs", async () => {
    for (const calls of [
      Array.from({ length: 4 }, (_, i) => ({
        id: String(i),
        name: "read_bars",
        arguments: { from: "B001", limit: 1 },
      })),
      [
        { id: "same", name: "read_bars", arguments: {} },
        { id: "same", name: "read_bars", arguments: {} },
      ],
    ]) {
      await expect(runAgent({ ...args, mode: "model", model: model([{ kind: "tools", calls }]) })).rejects.toThrow(
        /TOOL_BUDGET|DUPLICATE/,
      );
    }
  });
  it("does not call the model after cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    await expect(
      runAgent({
        ...args,
        signal: controller.signal,
        mode: "model",
        model: {
          async complete() {
            calls++;
            throw new Error("Called");
          },
        },
      }),
    ).rejects.toThrow();
    expect(calls).toBe(0);
  });
});
