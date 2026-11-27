import { afterEach, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { once } from 'node:events';
import { TradingViewMarket, encodeFrame, FrameDecoder } from '../src/server/tradingview';
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function upstream(reply: (m: string, p: unknown[], send: (m: string, p: unknown[]) => void) => void) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  cleanup.push(() => new Promise<void>(resolve => { server.clients.forEach(s => s.terminate()); server.close(() => resolve()); }));
  server.on('connection', socket => {
    const decoder = new FrameDecoder();
    socket.on('message', data => { for (const text of decoder.read(data.toString())) {
      if (text.startsWith('~h~')) continue;
      const message = JSON.parse(text);
      reply(message.m, message.p, (m,p) => socket.send(encodeFrame({m,p})));
    }});
  });
  return `ws://127.0.0.1:${(server.address() as {port:number}).port}`;
}
it('decodes fragmented and concatenated frames, including unicode, with bounded lengths', () => {
  const decoder = new FrameDecoder(), wire = encodeFrame({m:'test',p:['价格']}) + encodeFrame('~h~1');
  expect(decoder.read(wire.slice(0, 5))).toEqual([]);
  expect(decoder.read(wire.slice(5))).toEqual([JSON.stringify({m:'test',p:['价格']}), '~h~1']);
  expect(() => decoder.read('~m~999999999~m~')).toThrow();
});
it('uses anonymous access, upstream delay and closed candles only, preserving the actual symbol', async () => {
  let auth: unknown;
  const url = await upstream((m,p,send) => {
    if (m === 'set_auth_token') auth=p[0];
    if (m === 'resolve_symbol') send('symbol_resolved',[p[0],p[1],{name:'COMEX_MINI:MGC1!',delay:600}]);
    if (m === 'create_series') {
      send('timescale_update',[p[0],{s1:{s:[{v:[1736150400,100,102,99,101,5]},{v:[1736150700,101,103,100,102,6]}]}}]);
      send('series_completed',[p[0],'s1']);
    }
  });
  const market = new TradingViewMarket({url, now:()=>1736150820000}); cleanup.push(()=>market.close());
  const result = await market.load('COMEX_MINI:MGC1!',100);
  expect(auth).toBe('unauthorized_user_token');
  expect(result.bars).toHaveLength(1);
  expect(result.source).toMatchObject({provider:'tradingview',symbol:'COMEX_MINI:MGC1!',authMode:'anonymous',delaySeconds:600});
  // Delay is known but no server clock: exclude the newest observed bar conservatively.
  expect(result.source.closedBarPolicy).toBe('successor-or-feed-clock');
});
it('uses entitled token without assuming real-time, and never falls back after authentication failure', async () => {
  const url=await upstream((m,_p,send)=>{if(m==='set_auth_token')send('auth_error',['sensitive-upstream-detail']);});
  const market=new TradingViewMarket({url,token:'test-account-token'}); cleanup.push(()=>market.close());
  await expect(market.load('BINANCE:ETHUSDT',100)).rejects.toThrow('MARKET_AUTH_FAILED');
});
it('uses server feed clock when available to include a confirmed last historical candle', async () => {
  const url=await upstream((m,p,send)=>{
    if(m==='resolve_symbol')send('symbol_resolved',[p[0],p[1],{name:'BINANCE:ETHUSDT',delay:0}]);
    if(m==='create_series') {
      send('timescale_update',[p[0],{s1:{s:[{v:[1736150400,100,102,99,101,5]},{v:[1736150700,101,103,100,102,6]}]}},1736151300]);
      send('series_completed',[p[0],'s1']);
    }
  });
  const market=new TradingViewMarket({url,now:()=>1736151300000}); cleanup.push(()=>market.close());
  const result=await market.load('BINANCE:ETHUSDT',100);
  expect(result.bars).toHaveLength(2);
  expect(result.source.delaySeconds).toBe(0);
});
it('rejects malformed bars and stops an unresponsive connection on timeout', async () => {
  const url=await upstream((m,p,send)=>{ if(m==='create_series') {
    send('timescale_update',[p[0],{s1:{s:[{v:[1736150400,100,90,99,101,5]}]}}]);
    send('series_completed',[p[0],'s1']);
  }});
  const market=new TradingViewMarket({url,timeoutMs:100}); cleanup.push(()=>market.close());
  await expect(market.load('BINANCE:ETHUSDT',100)).rejects.toThrow('MARKET_INVALID_DATA');
  const silent=await upstream(()=>{}), other=new TradingViewMarket({url:silent,timeoutMs:30}); cleanup.push(()=>other.close());
  await expect(other.load('BINANCE:ETHUSDT',100)).rejects.toThrow('MARKET_TIMEOUT');
});
it('cancels active connections when the server closes and validates symbols before dialing', async () => {
  const url=await upstream(()=>{}), market=new TradingViewMarket({url});
  await expect(market.load('https://arbitrary-host',100)).rejects.toThrow('MARKET_INVALID_REQUEST');
  const pending=market.load('BINANCE:ETHUSDT',100); await market.close();
  await expect(pending).rejects.toThrow('MARKET_CANCELLED');
});
it('normalizes submillisecond server time to source timestamps accepted by the analysis contract', async () => {
  const {marketSourceSchema}=await import('../src/core/contracts');
  const url=await upstream((m,p,send)=>{
    if(m==='resolve_symbol')send('symbol_resolved',[p[0],p[1],{delay:0}]);
    if(m==='create_series') {
      send('timescale_update',[p[0],{s1:{s:[{v:[1736150400,100,102,99,101,5]}]}},1736151300.123456]);
      send('series_completed',[p[0],'s1']);
    }
  });
  const market=new TradingViewMarket({url,now:()=>1736151301000});cleanup.push(()=>market.close());
  const result=await market.load('BINANCE:ETHUSDT',100);
  expect(marketSourceSchema.safeParse(result.source).success).toBe(true);
  expect(result.source.serverTime).toBe(1736151300123);
});
it('reads an explicitly configured token file again and rejects invalid file content without anonymous fallback', async () => {
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const dir=mkdtempSync(join(tmpdir(),'public-market-auth-')),file=join(dir,'token');
  let usedToken:unknown;
  const url=await upstream((m,p,send)=>{
    if(m==='set_auth_token')usedToken=p[0];
    if(m==='create_series') {send('timescale_update',[p[0],{s1:{s:[{v:[1736150400,100,102,99,101,5]},{v:[1736150700,101,103,100,102,6]}]}}]);send('series_completed',[p[0],'s1']);}
  });
  const market=new TradingViewMarket({url,tokenFile:file,now:()=>1736151300000});
  try {
    writeFileSync(file,'local-demo-account-token');
    expect((await market.load('BINANCE:ETHUSDT',100)).source.authMode).toBe('authenticated');
    expect(usedToken).toBe('local-demo-account-token');
    writeFileSync(file,'unauthorized_user_token');
    await expect(market.load('BINANCE:ETHUSDT',100)).rejects.toThrow('MARKET_TOKEN_INVALID');
    rmSync(file);await expect(market.load('BINANCE:ETHUSDT',100)).rejects.toThrow('MARKET_TOKEN_FILE_INVALID');
  } finally {await market.close();rmSync(dir,{recursive:true,force:true});}
});
