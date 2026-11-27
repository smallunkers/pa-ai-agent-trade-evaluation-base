import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { documentSchema } from "../src/core/contracts";
import { chunkDocuments, corpusHash, type VectorIndex } from "../src/core/knowledge";
import { OllamaEmbedding } from "../src/core/model";
import { loadEnv } from "../src/server/config";
loadEnv();
if (!process.env.EMBEDDING_URL)
  throw new Error(
    "请设置 EMBEDDING_URL，指向已经运行的本地 Ollama 服务；此命令不会安装或启动模型。",
  );
const chunks = chunkDocuments(
  z.array(documentSchema).parse(JSON.parse(readFileSync("data/demo-knowledge.json", "utf8"))),
);
const port = new OllamaEmbedding(process.env.EMBEDDING_URL, process.env.EMBEDDING_MODEL ?? "bge-m3");
const vectors = await port.embed(
  chunks.map((c) => c.title + "\n" + c.text),
  AbortSignal.timeout(90000),
);
const index: VectorIndex = {
  version: 1,
  model: port.model,
  corpusHash: corpusHash(chunks),
  vectors: chunks.map((c, i) => ({ id: c.id, values: vectors[i]! })),
};
mkdirSync(".local", { recursive: true });
writeFileSync(".local/knowledge-index.json", JSON.stringify(index));
console.log(
  `已为 ${chunks.length} 个原创演示知识块建立向量索引；设置 KNOWLEDGE_INDEX=.local/knowledge-index.json 并重启后端即可启用混合检索。`,
);
