import { createHash } from "node:crypto";
import type { Chunk, Document } from "./contracts";

// 切分知识文档
export function chunkDocuments(documents: Document[], maxChars = 420): Chunk[] {
  const chunks: Chunk[] = [];
  for (const doc of documents) {
    const sentences = doc.text.match(/[^.!?。！？]+[.!?。！？]+|[^.!?。！？]+$/gu) ?? [doc.text];
    let buffer = "",
      ordinal = 0;
    const flush = () => {
      if (buffer.trim())
        chunks.push({
          id: `K${chunks.length + 1}`,
          sourceId: doc.id,
          title: doc.title,
          text: buffer.trim(),
          ordinal: ++ordinal,
        });
      buffer = "";
    };
    for (const sentence of sentences) {
      // 超过分块预算的完整句子仍原样保留，不截断句子。
      if (buffer && buffer.length + sentence.length > maxChars) flush();
      buffer += sentence;
    }
    flush();
  }
  return chunks;
}
export function corpusHash(chunks: Chunk[]): string {
  return createHash("sha256").update(JSON.stringify(chunks)).digest("hex");
}
function terms(text: string): string[] {
  const english = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const chinese = (text.match(/[\p{Script=Han}]+/gu) ?? []).flatMap((run) =>
    Array.from(run).flatMap((c, i, a) => (i + 1 < a.length ? [c + a[i + 1]] : [])),
  );
  return [...english, ...chinese];
}
export function lexicalRank(query: string, chunks: Chunk[]): Chunk[] {
  const keys = [...new Set(terms(query))];
  return chunks
    .map((chunk) => {
      const body = terms(chunk.text),
        title = terms(chunk.title);
      const score = keys.reduce((sum, key) => {
        const df = chunks.filter((c) => terms(c.title + c.text).includes(key)).length;
        const idf = Math.log(1 + chunks.length / (1 + df));
        return sum + (body.includes(key) ? idf : 0) + (title.includes(key) ? 2 * idf : 0);
      }, 0);
      return { chunk, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id))
    .map((x) => x.chunk);
}
export function rrf(rankings: string[][], k = 60): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const rank of rankings)
    [...new Set(rank)].forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1)));
  return [...scores]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
export interface EmbeddingPort {
  model: string;
  embed(texts: string[], signal: AbortSignal): Promise<number[][]>;
}
export type VectorIndex = {
  version: 1;
  model: string;
  corpusHash: string;
  vectors: { id: string; values: number[] }[];
};
function cosine(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length || [...a, ...b].some((n) => !Number.isFinite(n)))
    throw new Error("Embedding dimensions or values mismatch");
  const norm = Math.hypot(...a) * Math.hypot(...b);
  if (!norm) throw new Error("Zero embedding vector");
  return a.reduce((s, n, i) => s + n * b[i]!, 0) / norm;
}
export class Retriever {
  readonly mode: "lexical" | "hybrid";
  constructor(
    readonly chunks: Chunk[],
    private readonly embedding?: EmbeddingPort,
    private readonly index?: VectorIndex,
  ) {
    if (
      index &&
      (!embedding ||
        index.model !== embedding.model ||
        index.corpusHash !== corpusHash(chunks) ||
        index.vectors.length !== chunks.length ||
        chunks.some((c) => !index.vectors.some((v) => v.id === c.id)))
    )
      throw new Error("Vector index does not match corpus or embedding model; rebuild it");
    this.mode = index && embedding ? "hybrid" : "lexical";
  }
  // 知识搜索
  async search(query: string, limit: number, signal: AbortSignal): Promise<Chunk[]> {
    signal.throwIfAborted();
    const lexical = lexicalRank(query, this.chunks).slice(0, 20);
    if (!this.index || !this.embedding) return lexical.slice(0, limit);
    const [vector] = await this.embedding.embed([query], signal);
    if (!vector) throw new Error("Embedding returned no query vector");
    const dense = this.index.vectors
      .map((item) => ({ id: item.id, score: cosine(vector, item.values) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 20);
    return rrf([lexical.map((c) => c.id), dense.map((c) => c.id)])
      .slice(0, limit)
      .map((x) => this.chunks.find((c) => c.id === x.id)!);
  }
}
