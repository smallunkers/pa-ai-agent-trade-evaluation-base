import { readFileSync } from "node:fs";
import { z } from "zod";
import { documentSchema } from "../core/contracts";
import { chunkDocuments, Retriever, type VectorIndex } from "../core/knowledge";
import { TradingViewMarket } from "./tradingview";
import { TradingViewLive } from "./tradingview-live";
import { HttpModel, OllamaEmbedding } from "../core/model";

// 加载 env配置文件
export function loadEnv() {
  try {
    process.loadEnvFile(".env");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}
// 加载服务实例
export function loadServices() {
  const documents = z
    .array(documentSchema)
    .min(1)
    .parse(JSON.parse(readFileSync("data/demo-knowledge.json", "utf8")));
  const chunks = chunkDocuments(documents);
  const embedding = process.env.EMBEDDING_URL
    ? new OllamaEmbedding(process.env.EMBEDDING_URL, process.env.EMBEDDING_MODEL ?? "bge-m3")
    : undefined;
  const indexSchema = z.object({
    version: z.literal(1),
    model: z.string(),
    corpusHash: z.string(),
    vectors: z.array(z.object({ id: z.string(), values: z.array(z.number().finite()).min(1) })),
  });
  const index: VectorIndex | undefined = process.env.KNOWLEDGE_INDEX
    ? indexSchema.parse(JSON.parse(readFileSync(process.env.KNOWLEDGE_INDEX, "utf8")))
    : undefined;
  // 检索实例
  const retriever = new Retriever(chunks, embedding, index);
  const model =
    process.env.LLM_API_KEY && process.env.LLM_MODEL && process.env.LLM_BASE_URL
      ? new HttpModel({
          apiKey: process.env.LLM_API_KEY,
          baseUrl: process.env.LLM_BASE_URL,
          model: process.env.LLM_MODEL,
        })
      : undefined;
  // 交易行情历史数据实例
  const market = new TradingViewMarket({
    symbol: process.env.TV_SYMBOL ?? "COMEX_MINI:MGC1!",
    token: process.env.TV_AUTH_TOKEN,
    tokenFile: process.env.TV_AUTH_TOKEN_FILE,
  });
  // 实时数据实例
  const live = new TradingViewLive({ token: process.env.TV_AUTH_TOKEN, tokenFile: process.env.TV_AUTH_TOKEN_FILE });
  return { retriever, model, market, live };
}
