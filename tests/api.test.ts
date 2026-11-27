import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildApp } from "../src/server/app";
import { RunStore } from "../src/server/store";
import { Retriever, chunkDocuments } from "../src/core/knowledge";
import { ScriptedDemoModel } from "../src/core/model";
import { demoBars } from "../src/core/snapshot";
import type { ModelPort, RunRecord } from "../src/core/contracts";
const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of close.splice(0)) await f();
});
const retriever = new Retriever(chunkDocuments([{ id: "proof", title: "Evidence", text: "Use actual evidence." }]));
function app(model?: ModelPort) {
  const store = new RunStore(":memory:");
  const server = buildApp({ store, retriever, ...(model ? { model } : {}) });
  close.push(() => server.close());
  return server;
}
it("runs a standalone offline demo with persisted trace, not synthetic LLM usage", async () => {
  const server = app();
  const started = await server.inject({
    method: "POST",
    url: "/api/runs",
    payload: { bars: demoBars(), cutoff: 39, mode: "demo", question: "evidence" },
  });
  expect(started.statusCode).toBe(202);
  const id = started.json().id;
  let run: RunRecord | undefined;
  for (let i = 0; i < 30; i++) {
    run = (await server.inject(`/api/runs/${id}`)).json();
    if (run!.status !== "running") break;
    await new Promise((r) => setTimeout(r, 5));
  }
  expect(run!.status).toBe("completed");
  expect(run!.result!.evidence).toContain("B040");
  expect(run!.mode).toBe("demo");
  expect(run!.priceAction?.latest.ref).toBe("B040");
  expect(run!.priceAction?.cutoffAt).toBe(run!.cutoffAt);
  expect(run!.analysisWindow?.range).toEqual({ first: "B001", last: "B040", count: 40 });
  expect(run!.analysisWindow?.focus).toEqual({ first: "B021", last: "B040", count: 20 });
  expect(
    run!.trace
      .filter((t) => t.type === "model.completed")
      .every((t) => Object.keys(t.data.usage as object).length === 0),
  ).toBe(true);
  expect((await server.inject("/api/runs")).json()[0].id).toBe(id);
});
it("does not silently fall back when model credentials are missing", async () => {
  const server = app();
  const response = await server.inject({
    method: "POST",
    url: "/api/runs",
    payload: { bars: demoBars(), cutoff: 39, mode: "model", question: "test" },
  });
  expect(response.statusCode).toBe(409);
  expect(response.json().error).toBe("MODEL_NOT_CONFIGURED");
});
it("cancels an in-flight request and keeps cancellation as a distinct terminal state", async () => {
  const server = app({
    async complete(req) {
      return new Promise((_resolve, reject) => {
        req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true });
      });
    },
  });
  const started = await server.inject({
    method: "POST",
    url: "/api/runs",
    payload: { bars: demoBars(), cutoff: 39, mode: "model", question: "test" },
  });
  const id = started.json().id;
  await server.inject({ method: "POST", url: `/api/runs/${id}/cancel` });
  await new Promise((r) => setTimeout(r, 10));
  expect((await server.inject(`/api/runs/${id}`)).json().status).toBe("cancelled");
});
it("persists completed runs and marks interrupted runs on reopen", () => {
  const dir = mkdtempSync(join(tmpdir(), "public-agent-"));
  try {
    const file = join(dir, "runs.sqlite"),
      store = new RunStore(file);
    const record: RunRecord = {
      id: "test",
      snapshotId: "s",
      cutoffAt: 1,
      mode: "demo",
      status: "running",
      startedAt: Date.now(),
      durationMs: 0,
      trace: [],
      provided: [],
      sources: [],
    };
    store.save(record);
    store.close();
    const restored = new RunStore(file);
    expect(restored.get("test")).toMatchObject({ status: "failed", error: "SERVER_RESTARTED" });
    restored.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("rejects future cutoffs and malformed imports before starting a run", async () => {
  const server = app();
  for (const cutoff of [-1, 9999])
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/runs",
          payload: { bars: demoBars(), cutoff, mode: "demo", question: "test" },
        })
      ).statusCode,
    ).toBe(400);
  expect((await server.inject("/api/status")).json()).not.toHaveProperty("apiKey");
  expect((await server.inject("/api/runs")).json()).toEqual([]);
  expect(new ScriptedDemoModel()).toBeDefined();
});
it('loads real-provider data explicitly and rejects invalid symbols without starting a request', async () => {
  const { TradingViewMarket } = await import('../src/server/tradingview');
  const calls: string[] = [];
  const server = buildApp({store:new RunStore(':memory:'),retriever,market:{
    defaultSymbol:'COMEX_MINI:MGC1!', authMode:'anonymous', close:async()=>{},
    load:async(symbol,count)=>{calls.push(symbol);return {bars:demoBars(count),source:{provider:'tradingview',symbol,timeframeMs:300000,authMode:'anonymous',delaySeconds:null,fetchedAt:Date.now(),closedBarPolicy:'successor-or-feed-clock'}};},
  }}); close.push(()=>server.close());
  expect((await server.inject('/api/market?symbol=BINANCE%3AETHUSDT&count=100')).json().source.symbol).toBe('BINANCE:ETHUSDT');
  expect((await server.inject('/api/market?symbol=https%3A%2F%2Fevil.test')).statusCode).toBe(400);
  expect(calls).toEqual(['BINANCE:ETHUSDT']);
  expect((await server.inject('/api/status')).json().market).toMatchObject({defaultSymbol:'COMEX_MINI:MGC1!',authMode:'anonymous'});
  expect((await server.inject('/api/demo')).statusCode).toBe(404);
  expect(new TradingViewMarket().defaultSymbol).toBe('COMEX_MINI:MGC1!');
});
it('reports data errors without synthetic fallback or arbitrary upstream detail', async () => {
  const server = buildApp({store:new RunStore(':memory:'),retriever,market:{defaultSymbol:'COMEX_MINI:MGC1!',authMode:'authenticated',close:async()=>{},load:async()=>{throw new Error('private payload');}}}); close.push(()=>server.close());
  const response=await server.inject('/api/market');
  expect(response.statusCode).toBe(502); expect(response.json()).toEqual({error:'MARKET_UNAVAILABLE'});
});
it('binds market identity to the snapshot and saved analysis', async () => {
  const server=app();
  const market={provider:'tradingview',symbol:'COMEX_MINI:MGC1!',timeframeMs:300000,delaySeconds:600,fetchedAt:Date.now(),closedBarPolicy:'successor-or-feed-clock'};
  const response=await server.inject({method:'POST',url:'/api/runs',payload:{bars:demoBars(),cutoff:39,mode:'demo',question:'evidence',market}});
  expect(response.statusCode).toBe(202);
  const id=response.json().id;
  for(let i=0;i<30;i++){const run=(await server.inject(`/api/runs/${id}`)).json(); if(run.status!=='running'){expect(run.market).toEqual(market);return;} await new Promise(r=>setTimeout(r,5));}
  throw new Error('Run did not finish');
});
it('deduplicates only runs with matching market provenance as well as candle content', async () => {
  const server=app({async complete(req){return new Promise((_resolve,reject)=>req.signal.addEventListener('abort',()=>reject(req.signal.reason),{once:true}));}});
  const market={provider:'tradingview',symbol:'COMEX_MINI:MGC1!',timeframeMs:300000,delaySeconds:600,fetchedAt:1000,closedBarPolicy:'successor-or-feed-clock'};
  const payload={bars:demoBars(),cutoff:39,mode:'model',question:'evidence',market};
  const first=await server.inject({method:'POST',url:'/api/runs',payload});
  const second=await server.inject({method:'POST',url:'/api/runs',payload:{...payload,market:{...market,fetchedAt:2000,delaySeconds:0}}});
  expect(second.statusCode).toBe(202);
  expect(second.json().id).not.toBe(first.json().id);
  const identical=await server.inject({method:'POST',url:'/api/runs',payload});
  expect(identical.json().id).toBe(first.json().id);
});
