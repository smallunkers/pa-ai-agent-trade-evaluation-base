import { loadEnv } from '../src/server/config';
import { TradingViewMarket } from '../src/server/tradingview';
loadEnv();
const market=new TradingViewMarket({symbol:process.env.TV_SYMBOL,token:process.env.TV_AUTH_TOKEN,tokenFile:process.env.TV_AUTH_TOKEN_FILE});
try {
 const value=await market.load(process.argv[2]?.trim().toUpperCase() ?? market.defaultSymbol,100);
 console.log(JSON.stringify({source:value.source,count:value.bars.length,firstOpenAt:new Date(value.bars[0]!.time).toISOString(),lastCloseAt:new Date(value.bars.at(-1)!.time+300000).toISOString()},null,2));
} catch(e) {
 const code=e instanceof Error && /^MARKET_[A-Z_]+$/.test(e.message)?e.message:'MARKET_UNAVAILABLE';
 console.error(code);process.exitCode=1;
} finally { await market.close(); }
