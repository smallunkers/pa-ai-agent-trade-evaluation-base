import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/server/app';
import { RunStore } from '../src/server/store';
import { Retriever, chunkDocuments } from '../src/core/knowledge';
import { demoBars } from '../src/core/snapshot';
import type { LiveFeed } from '../src/core/workbench';

it('uses server-authoritative live inputs, persists results and validates knowledge search', async()=>{
  const retriever = new Retriever(chunkDocuments([{id:'one',title:'突破',text:'突破需要收盘证据。'},{id:'two',title:'区间',text:'区间有上下边界。'}]));
  let receive!: (feed: LiveFeed)=>void;
  const unsubscribe = vi.fn();
  const app = buildApp({store:new RunStore(':memory:'),retriever,live:{subscribe(listener){receive=listener;return unsubscribe;}}});
  try {
    expect((await app.inject('/api/live')).json().status).toBe('stopped');
    expect((await app.inject({method:'POST',url:'/api/live/start',payload:{mode:'model',question:'分析'}})).statusCode).toBe(409);
    expect((await app.inject({method:'POST',url:'/api/live/start',payload:{mode:'demo',question:'分析',bars:demoBars()}})).statusCode).toBe(400);
    expect((await app.inject({method:'POST',url:'/api/live/start',payload:{mode:'demo',question:'突破'}})).json().status).toBe('connecting');
    const bars = demoBars(60);
    receive({bars,forming:null,connected:true,message:'延迟行情',source:{provider:'tradingview',symbol:'COMEX_MINI:MGC1!',timeframeMs:300000,authMode:'anonymous',delaySeconds:600,fetchedAt:Date.now(),closedBarPolicy:'successor-or-feed-clock'},background:{bars:[],timeframeMs:14400000,symbol:'COMEX_MINI:MGC1!',delaySeconds:600}});
    const live = (await app.inject('/api/live')).json();
    expect(live.runId).toBeTruthy();
    await vi.waitFor(async()=>expect((await app.inject(`/api/runs/${live.runId}`)).json().status).toBe('completed'));
    const record = (await app.inject(`/api/runs/${live.runId}`)).json();
    expect(record.analysisWindow.range.count).toBe(50);
    expect(record.cutoffAt).toBe(bars.at(-1)!.time+300000);
    expect((await app.inject('/api/knowledge?q='+encodeURIComponent('突破')+'&limit=1')).json()).toHaveLength(1);
    expect((await app.inject('/api/knowledge?limit=11')).statusCode).toBe(400);
    expect((await app.inject({method:'POST',url:'/api/live/stop'})).json().status).toBe('stopped');
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect((await app.inject({method:'POST',url:'/api/live/analyze'})).statusCode).toBe(409);
  } finally { await app.close(); }
});

it('streams large live states without treating socket backpressure as a disconnect', async()=>{
  let receive!: (feed: LiveFeed)=>void;
  const app = buildApp({store:new RunStore(':memory:'),retriever:new Retriever([]),live:{subscribe(listener){receive=listener;return ()=>undefined;}}});
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const address = await app.listen({host:'127.0.0.1',port:0});
    const response = await fetch(address+'/api/live/events');
    reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: state');
    await app.inject({method:'POST',url:'/api/live/start',payload:{mode:'demo',question:'当前计划'}});
    const bars = demoBars(500);
    const feed: LiveFeed = {bars,forming:null,connected:true,message:'初始',source:{provider:'tradingview',symbol:'COMEX_MINI:MGC1!',timeframeMs:300000,authMode:'anonymous',delaySeconds:null,fetchedAt:Date.now(),closedBarPolicy:'successor-or-feed-clock'},background:{bars:[],timeframeMs:14400000,symbol:'COMEX_MINI:MGC1!',delaySeconds:null}};
    receive(feed);
    receive({...feed,message:'持续更新'});
    let wire = '';
    while (!wire.includes('持续更新')) {
      const part = await reader.read();
      expect(part.done).toBe(false);
      wire += new TextDecoder().decode(part.value);
    }
    expect(wire.length).toBeGreaterThan(16000);
    expect(wire).toContain('持续更新');
  } finally { await reader?.cancel(); await app.close(); }
});
