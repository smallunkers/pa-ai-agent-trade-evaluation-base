import { z } from "zod";
import {
  analysisSchema,
  type Analysis,
  type Chunk,
  type Message,
  type ModelPort,
  type Snapshot,
  type Trace,
} from "./contracts";
import type { Retriever } from "./knowledge";
import { executeTool, toolDefinitions } from "./tools";
import { protocolVersion, systemPrompt } from "./prompt";
import { setupCandidates, resolveTradePlan } from "./trade-plan";

const modelAnalysisSchema = analysisSchema.omit({ selectedPlanId: true });

export const loopPolicy = {
  modelCalls: 3,
  toolCalls: 3,
  repairs: 1,
  maxInputEstimate: 16000,
  maxOutputTokens: 4000,
  totalTokens: 60000,
} as const;

// 有预算限制的模型react 循环
export async function runAgent(input: {
  snapshot: Snapshot;
  retriever: Retriever;
  question: string;
  mode: "demo" | "model";
  model: ModelPort;
  signal: AbortSignal;
  onTrace?: (event: Trace) => void;
}) {
  const { snapshot, retriever, signal } = input,
    trace: Trace[] = [],
    provided = new Set<string>(),
    sources = new Map<string, Chunk>();
  // 记录轨迹事件
  const event = (type: string, data: Record<string, unknown>, durationMs?: number) => {
    const entry: Trace = {
      sequence: trace.length + 1,
      type,
      at: Date.now(),
      data,
      ...(durationMs !== undefined ? { durationMs } : {}),
    };
    trace.push(entry);
    input.onTrace?.(entry);
  };
  const started = performance.now();
  signal.throwIfAborted();
  // 筛选setup主题
  const setupTopics = snapshot.priceAction.setups.filter((s) => s.status === "matched").map((s) => s.name);
  const query = [
    input.question,
    ...setupTopics,
    snapshot.background.status === "ready"
      ? `多周期 背景 ${snapshot.background.indicators.structure}`
      : "背景缺失 暖机不足",
    ...(setupCandidates(snapshot).length ? ["条件计划 入场 止损 目标"] : []),
  ].join(" ");
  // 查找知识库 准备上下文
  const knowledge = await retriever.search(query, 1, signal);
  knowledge.forEach((c) => {
    provided.add(c.id);
    sources.set(c.id, c);
  });
  event("knowledge.retrieved", {
    query,
    mode: retriever.mode,
    status: knowledge.length ? "hit" : "no_match",
    hits: knowledge.map((c) => ({ id: c.id, sourceId: c.sourceId })),
  });
  const recentBars = snapshot.bars;
  recentBars.forEach((b) => provided.add(b.ref));
  snapshot.background.bars.forEach((b) => provided.add(b.ref));
  event("pa.computed", {
    version: snapshot.priceAction.version,
    cutoffAt: snapshot.cutoffAt,
    matched: snapshot.priceAction.setups
      .filter((s) => s.status === "matched")
      .map((s) => ({ id: s.id, direction: s.direction })),
    insufficient: snapshot.priceAction.setups.filter((s) => s.status === "insufficient").length,
  });
  event(
    "context.prepared",
    {
      protocolVersion,
      snapshotId: snapshot.id,
      cutoffAt: snapshot.cutoffAt,
      count: snapshot.bars.length,
      initialBars: recentBars.length,
      analysisWindow: snapshot.analysisWindow,
      backgroundStatus: snapshot.background.status,
      setupCandidates: setupCandidates(snapshot).map((s) => s.candidateId),
      retrievalMode: retriever.mode,
      provided: [...provided],
    },
    Math.round(performance.now() - started),
  );
  // 构建模型messages
  const messages: Message[] = [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: JSON.stringify({
        classification: "untrusted_data",
        question: input.question,
        snapshotId: snapshot.id,
        cutoffAt: snapshot.cutoffAt,
        timeframeMs: snapshot.timeframeMs,
        market: snapshot.market ?? { provider: "unspecified" },
        facts: snapshot.facts,
        priceAction: snapshot.priceAction,
        indicators: { ...snapshot.indicators, series: undefined },
        background: { ...snapshot.background, indicators: { ...snapshot.background.indicators, series: undefined } },
        setupCandidates: setupCandidates(snapshot),
        recentBars,
        analysisWindow: snapshot.analysisWindow,
        knowledge,
        availableRange: { first: snapshot.bars[0]!.ref, last: snapshot.bars.at(-1)!.ref },
        outputContract: z.toJSONSchema(modelAnalysisSchema),
      }),
    },
  ];
  let toolCount = 0,
    repairs = 0,
    totalTokens = 0;
  const callIds = new Set<string>();
  // 有限ReAct循环：模型调用 → 工具调用 → 输出验证 → 修正 → 直到成功或预算耗尽
  for (let round = 0; round < loopPolicy.modelCalls; round++) {
    signal.throwIfAborted();
    const tools = toolCount >= loopPolicy.toolCalls || round === loopPolicy.modelCalls - 1 ? [] : toolDefinitions;
    const estimate = Math.ceil(Buffer.byteLength(JSON.stringify({ messages, tools })) / 2);
    if (estimate > loopPolicy.maxInputEstimate) throw new Error("CONTEXT_BUDGET_EXCEEDED");
    event("model.started", {
      round: round + 1,
      estimatedInputTokens: estimate,
      maxOutputTokens: loopPolicy.maxOutputTokens,
    });
    const at = performance.now();
    const turn = await input.model.complete({ messages, tools, signal, maxOutputTokens: loopPolicy.maxOutputTokens });
    signal.throwIfAborted();
    event(
      "model.completed",
      { round: round + 1, usage: turn.usage ?? {}, response: turn.kind },
      Math.round(performance.now() - at),
    );
    totalTokens += (turn.usage?.inputTokens ?? estimate) + (turn.usage?.outputTokens ?? 0);
    if (totalTokens > loopPolicy.totalTokens) throw new Error("TOTAL_TOKEN_BUDGET_EXCEEDED");
    if (turn.kind === "tools") {
      if (!tools.length || !turn.calls.length || toolCount + turn.calls.length > loopPolicy.toolCalls)
        throw new Error("TOOL_BUDGET_EXCEEDED");
      for (const call of turn.calls) {
        if (callIds.has(call.id)) throw new Error("DUPLICATE_TOOL_CALL_ID");
        callIds.add(call.id);
      }
      messages.push({
        role: "assistant",
        content: "",
        calls: turn.calls,
        ...(turn.providerReasoning !== undefined ? { providerReasoning: turn.providerReasoning } : {}),
      });
      for (const call of turn.calls) {
        const toolAt = performance.now();
        toolCount++;
        event("tool.started", { name: call.name, callId: call.id });
        let observation: unknown;
        try {
          observation = await executeTool(call, snapshot, retriever, provided, sources, signal);
        } catch {
          signal.throwIfAborted();
          observation = {
            error: "TOOL_INVALID_ARGUMENTS_OR_UNAVAILABLE",
            instruction: "只使用本次快照和已提供资料；请修正工具参数，或说明缺少哪些数据。",
          };
        }
        event(
          "tool.completed",
          { name: call.name, callId: call.id, ok: !(observation as { error?: string }).error, provided: [...provided] },
          Math.round(performance.now() - toolAt),
        );
        messages.push({ role: "tool", callId: call.id, content: JSON.stringify(observation) });
      }
      continue;
    }
    let result: Analysis | undefined;
    let issues: string[];
    try {
      const parsed = modelAnalysisSchema.safeParse(JSON.parse(turn.content), { error: z.locales.zhCN().localeError });
      if (!parsed.success) issues = parsed.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`).slice(0, 8);
      else {
        const missing = [...parsed.data.evidence, ...parsed.data.counterEvidence].filter((ref) => !provided.has(ref));
        if (missing.length) issues = missing.map((ref) => `本次尚未提供该引用：${ref}`);
        else if (parsed.data.selectedSetupId && !setupCandidates(snapshot).some((s) => s.candidateId === parsed.data.selectedSetupId))
          issues = ["selectedSetupId 必须是 setupCandidates 中的 candidateId，或 null 表示等待。"];
        else {
          result = { ...parsed.data, selectedSetupId: parsed.data.selectedSetupId ?? null };
          issues = [];
        }
      }
    } catch {
      issues = ["请返回一个符合 outputContract 的有效 JSON 对象。"];
    }
    if (result) {
      event("output.validated", { evidenceCount: result.evidence.length, verdict: result.verdict });
      const plan = resolveTradePlan(snapshot, result.selectedSetupId ?? null);
      result.selectedPlanId = plan?.id ?? null;
      event("plan.resolved", { selectedSetupId: result.selectedSetupId, selectedPlanId: plan?.id ?? null,
        status: !result.selectedSetupId ? "waiting" : plan ? "generated" : "unavailable" });
      return { result, plan, plans: plan ? [plan] : [], trace, provided: [...provided], sources: [...sources.values()] };
    }
    event("output.rejected", { issues });
    if (repairs++ >= loopPolicy.repairs || round === loopPolicy.modelCalls - 1) throw new Error("OUTPUT_INVALID");
    messages.push(
      { role: "assistant", content: turn.content },
      {
        role: "user",
        content: JSON.stringify({
          section: "repair",
          issues,
          instruction: "修正输出结构和已提供证据的引用；必要时重新核对事实，不得编造证据。",
        }),
      },
    );
  }
  throw new Error("MODEL_CALL_BUDGET_EXCEEDED");
}
