import { expect, it, vi } from 'vitest';
import { LiveSession } from '../src/server/live-session';
import type { LiveFeed } from '../src/core/workbench';
import { demoBars } from '../src/core/snapshot';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { TradingViewLive } from '../src/server/tradingview-live';
import { encodeFrame, FrameDecoder } from '../src/server/tradingview';

it('deduplicates closes, coalesces slow jobs and stops its subscription and job', async () => {
  let receive!: (feed: LiveFeed) => void;
  const stop = vi.fn(), starts: number[] = [], cancelled: string[] = [];
  let running = true;
  const jobs = { configured: () => true, start: (s: { cutoffAt: number }) => { starts.push(s.cutoffAt); return String(starts.length); }, get: () => ({ status: running ? 'running' : 'completed' }), cancel: (id: string) => { cancelled.push(id); return true; } };
  const session = new LiveSession({ subscribe: (listener) => { receive = listener; return stop; } }, jobs, 5);
  session.start('demo', '分析当前收盘');
  const bars = demoBars(54);
  const feed = (n: number): LiveFeed => ({ bars: bars.slice(0,n), forming: bars[n] ?? null, connected:true,message:'',source:{provider:'tradingview',symbol:'COMEX_MINI:MGC1!',requestedSymbol:'COMEX_MINI:MGC1!',timeframeMs:300000,authMode:'anonymous',delaySeconds:600,fetchedAt:Date.now(),serverTime:null,closedBarPolicy:'successor-or-feed-clock'}, background:{bars:[],timeframeMs:14400000,symbol:'COMEX_MINI:MGC1!',delaySeconds:600} });
  receive(feed(50)); receive({...feed(50),forming:{...bars[50]!,close:bars[50]!.close+0.01}}); receive(feed(51)); receive(feed(52));
  expect(starts).toHaveLength(1);
  expect(session.get().skippedCloses).toBe(1);
  running = false;
  await vi.waitFor(() => expect(starts).toHaveLength(2));
  expect(starts[1]).toBe(bars[51]!.time+300000);
  session.stop();
  expect(stop).toHaveBeenCalledOnce();
  expect(cancelled).toContain('2');
  receive(feed(53));
  expect(starts).toHaveLength(2);
  expect(session.get().status).toBe('stopped');
});

it('keeps both series subscribed, separates forming bars, filters future background and reconnects', async () => {
  const server = new WebSocketServer({port:0,host:'127.0.0.1'});
  await once(server,'listening');
  const feeds: LiveFeed[] = [], statuses: string[] = [], intervals: string[] = [];
  let update!: (times:number[])=>void;
  let connections = 0;
  server.on('connection',socket=>{
    connections++;
    const decoder = new FrameDecoder();
    const subscribedSessions = new Set<string>();
    socket.on('message',bytes=>{for (const text of decoder.read(bytes.toString())) {
      const {m,p} = JSON.parse(text);
      const send = (m:string,p:unknown[])=>socket.send(encodeFrame({m,p}));
      if (m==='resolve_symbol') send('symbol_resolved',[p[0],p[1],{delay:600,minmov:1,pricescale:10}]);
      if (m==='create_series') {
        if (subscribedSessions.has(p[0])) {
          send('critical_error',[p[0],'exceed limit of series in the session']);
          return;
        }
        subscribedSessions.add(p[0]);
        intervals.push(p[4]);
        const bars = p[1]==='s5' ? [1736150400,1736150700] : [1736107200,1736150400];
        send('timescale_update',[p[0],{[p[1]]:{s:bars.map(time=>({v:[time,100,102,99,101,1]}))}}]);
        send('series_completed',[p[0],p[1]]);
        if (p[1]==='s5') update = times=>send('du',[p[0],{s5:{s:times.map(time=>({v:[time,100,102,99,101,1]}))}}]);
      }
    }});
  });
  const live = new TradingViewLive({url:`ws://127.0.0.1:${(server.address() as {port:number}).port}`,now:()=>1736150820000,reconnectMs:5,maxReconnects:1});
  const stop = live.subscribe(feed=>feeds.push(feed),(status)=>statuses.push(status));
  try {
    await vi.waitFor(()=>expect(feeds.at(-1)?.background.bars).toHaveLength(1));
    expect(intervals).toEqual(['5','240']);
    expect(feeds.every(feed=>feed.background.bars.length>0)).toBe(true);
    expect(feeds.at(-1)?.bars.map(b=>b.time)).toEqual([1736150400000]);
    expect(feeds.at(-1)?.forming?.time).toBe(1736150700000);
    update([1736150700]);
    await vi.waitFor(()=>expect(feeds).toHaveLength(2));
    expect(feeds.at(-1)?.bars).toHaveLength(1);
    update([1736151000]);
    // Local wall clock still forbids future candles from becoming closed input.
    await vi.waitFor(()=>expect(feeds).toHaveLength(3));
    expect(feeds.at(-1)?.bars).toHaveLength(1);
    server.clients.forEach(socket=>socket.close());
    await vi.waitFor(()=>expect(connections).toBe(2));
    expect(statuses).toContain('reconnecting');
    server.clients.forEach(socket=>socket.close());
    await vi.waitFor(()=>expect(statuses).toContain('error'));
    expect(connections).toBe(2);
  } finally { stop(); server.clients.forEach(socket=>socket.terminate()); await new Promise<void>(resolve=>server.close(()=>resolve())); }
});
