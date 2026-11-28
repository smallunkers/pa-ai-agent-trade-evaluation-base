import { z } from "zod";
import type { Chunk, Snapshot, ToolCall } from "./contracts";
import type { Retriever } from "./knowledge";

const barsArgs = z.strictObject({ from: z.string().regex(/^B\d+$/), limit: z.number().int().min(1).max(50) });
const searchArgs = z.strictObject({ query: z.string().min(1).max(300), limit: z.number().int().min(1).max(3) });
const sourceArgs = z.strictObject({ ref: z.string().regex(/^K\d+$/) });
export const toolDefinitions = [
  {
    name: "read_bars",
    description:
      "从本次固定快照中的 from 编号开始，按时间向后核对最多 limit 根已收盘 K 线；包含起始 K 线，最多 50 根。初始上下文已提供整个分析范围，不能读取范围起点之前或截止之后的数据。",
    parameters: z.toJSONSchema(barsArgs),
  },
  {
    name: "search_knowledge",
    description: "使用 query 检索原创演示资料，返回最多 limit 条结果（最多 3 条），每条包含可引用的 K 编号及正文。",
    parameters: z.toJSONSchema(searchArgs),
  },
  {
    name: "read_source",
    description: "按 ref 读取本次已提供的知识引用，返回正文及原始来源信息；不能读取本次尚未提供的 K 编号。",
    parameters: z.toJSONSchema(sourceArgs),
  },
];
export async function executeTool(
  call: ToolCall,
  snapshot: Snapshot,
  retriever: Retriever,
  provided: Set<string>,
  sources: Map<string, Chunk>,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  if (call.name === "read_bars") {
    const { from, limit } = barsArgs.parse(call.arguments),
      offset = snapshot.bars.findIndex((b) => b.ref === from);
    if (offset < 0) throw new Error("TOOL_OUTSIDE_SNAPSHOT");
    const bars = snapshot.bars.slice(offset, offset + limit);
    bars.forEach((b) => provided.add(b.ref));
    return { snapshotId: snapshot.id, bars, endOfSnapshot: offset + bars.length === snapshot.bars.length };
  }
  if (call.name === "search_knowledge") {
    const { query, limit } = searchArgs.parse(call.arguments);
    const chunks = await retriever.search(query, limit, signal);
    chunks.forEach((c) => {
      provided.add(c.id);
      sources.set(c.id, c);
    });
    return { mode: retriever.mode, chunks };
  }
  if (call.name === "read_source") {
    const { ref } = sourceArgs.parse(call.arguments),
      source = sources.get(ref);
    if (!provided.has(ref) || !source) throw new Error("TOOL_SOURCE_NOT_PROVIDED");
    return { source };
  }
  throw new Error("TOOL_UNKNOWN");
}
