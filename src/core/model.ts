import { z } from "zod";
import type { ModelPort, ModelRequest, ModelTurn, Usage } from "./contracts";
import type { EmbeddingPort } from "./knowledge";

const usageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative().optional(),
  completion_tokens: z.number().int().nonnegative().optional(),
  prompt_cache_hit_tokens: z.number().int().nonnegative().optional(),
  completion_tokens_details: z.object({ reasoning_tokens: z.number().int().nonnegative().optional() }).optional(),
});
const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string(),
        message: z.object({
          content: z.string().nullable().optional(),
          reasoning_content: z.string().optional(),
          tool_calls: z
            .array(z.object({ id: z.string().min(1), function: z.object({ name: z.string(), arguments: z.string() }) }))
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: usageSchema.optional(),
});
export class HttpModel implements ModelPort {
  private readonly fetcher: typeof fetch;
  constructor(private readonly config: { apiKey: string; baseUrl: string; model: string; fetch?: typeof fetch }) {
    if (!config.apiKey || !config.model) throw new Error("MODEL_NOT_CONFIGURED");
    const url = new URL(config.baseUrl);
    if (
      url.protocol !== "https:" &&
      !(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.protocol === "http:")
    )
      throw new Error("MODEL_URL_REQUIRES_HTTPS");
    this.fetcher = config.fetch ?? fetch;
  }
  async complete(request: ModelRequest): Promise<ModelTurn> {
    request.signal.throwIfAborted();
    let response: Response;
    try {
      response = await this.fetcher(this.config.baseUrl.replace(/\/$/, "") + "/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${this.config.apiKey}`, "Content-Type": "application/json" },
        signal: request.signal,
        redirect: "error",
        body: JSON.stringify({
          model: this.config.model,
          max_tokens: request.maxOutputTokens,
          response_format: { type: "json_object" },
          messages: request.messages.map((m) => ({
            role: m.role,
            content: m.content,
            ...(m.calls
              ? {
                  tool_calls: m.calls.map((c) => ({
                    id: c.id,
                    type: "function",
                    function: { name: c.name, arguments: JSON.stringify(c.arguments) },
                  })),
                }
              : {}),
            ...(m.callId ? { tool_call_id: m.callId } : {}),
            ...(m.providerReasoning !== undefined ? { reasoning_content: m.providerReasoning } : {}),
          })),
          ...(request.tools.length ? { tools: request.tools.map((t) => ({ type: "function", function: t })) } : {}),
        }),
      });
    } catch {
      request.signal.throwIfAborted();
      throw new Error("MODEL_NETWORK_ERROR");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`MODEL_HTTP_${response.status}`);
    }
    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      request.signal.throwIfAborted();
      throw new Error("MODEL_INVALID_RESPONSE");
    }
    const parsed = responseSchema.safeParse(raw);
    if (!parsed.success) throw new Error("MODEL_INVALID_RESPONSE");
    const data = parsed.data,
      first = data.choices[0]!,
      usage: Usage = {};
    if (data.usage?.prompt_tokens !== undefined) usage.inputTokens = data.usage.prompt_tokens;
    if (data.usage?.completion_tokens !== undefined) usage.outputTokens = data.usage.completion_tokens;
    if (data.usage?.completion_tokens_details?.reasoning_tokens !== undefined)
      usage.reasoningTokens = data.usage.completion_tokens_details.reasoning_tokens;
    if (data.usage?.prompt_cache_hit_tokens !== undefined) usage.cacheHitTokens = data.usage.prompt_cache_hit_tokens;
    if (first.finish_reason === "length") throw new Error("MODEL_TRUNCATED");
    if (first.finish_reason === "tool_calls" && first.message.tool_calls?.length) {
      try {
        return {
          kind: "tools",
          usage,
          ...(first.message.reasoning_content !== undefined
            ? { providerReasoning: first.message.reasoning_content }
            : {}),
          calls: first.message.tool_calls.map((c) => ({
            id: c.id,
            name: c.function.name,
            arguments: JSON.parse(c.function.arguments),
          })),
        };
      } catch {
        throw new Error("MODEL_TOOL_JSON_INVALID");
      }
    }
    if (first.finish_reason !== "stop" || !first.message.content?.trim()) throw new Error("MODEL_INVALID_RESPONSE");
    return { kind: "final", content: first.message.content, usage };
  }
}

/** 确定性测试／演示适配器，不执行模型推理，界面始终明确标注。 */
export class ScriptedDemoModel implements ModelPort {
  async complete(request: ModelRequest): Promise<ModelTurn> {
    request.signal.throwIfAborted();
    const evidence = JSON.parse(request.messages.find((m) => m.role === "user")!.content) as {
      recentBars: { ref: string }[];
      facts: { closeChange10: number | null };
      priceAction: import("./price-action").PriceAction;
      analysisWindow: import("./analysis-window").AnalysisWindow;
      setupCandidates: { candidateId: string; direction: "bullish" | "bearish" }[];
      background: import("./workbench").Background;
    };
    if (!request.messages.some((m) => m.role === "tool"))
      return {
        kind: "tools",
        calls: [
          {
            id: "demo-search",
            name: "search_knowledge",
            arguments: {
              query: "evidence 证据 " + (evidence.setupCandidates.length ? "setup 区间 突破 止损" : "背景 等待"),
              limit: 2,
            },
          },
        ],
      };
    const move = evidence.facts.closeChange10;
    const pa = evidence.priceAction;
    const candidates = pa.setups.filter((s) => s.status === "matched");
    const directions = new Set(candidates.map((s) => s.direction));
    const bias =
      directions.size === 1
        ? candidates[0]!.direction
        : directions.size > 1 || move === null || move === 0
          ? "balanced"
          : move > 0
            ? "bullish"
            : "bearish";
    const backgroundDirection = evidence.background.indicators.structure;
    const selected = evidence.setupCandidates.find(
      (p) =>
        !(p.direction === "bullish" && backgroundDirection === "falling") &&
        !(p.direction === "bearish" && backgroundDirection === "rising"),
    );
    return {
      kind: "final",
      content: JSON.stringify({
        verdict: candidates.length
          ? "review"
          : pa.setups.every((s) => s.status === "insufficient")
            ? "insufficient"
            : "observe",
        bias,
        selectedSetupId: selected?.candidateId ?? null,
        summary:
          `本次分析 ${evidence.analysisWindow.range.count} 根，重点观察最近 ${evidence.analysisWindow.focus.count} 根。` +
          (candidates.length
            ? `这是脚本演示输出，不是模型推理。${candidates.map((s) => `${s.name}（${s.direction === "bullish" ? "偏多" : "偏空"}）：${s.reason}`).join(" ")}候选仅供人工复核。`
            : "这是脚本演示输出，不是模型推理。未发现条件已满足的 setup 候选；方向仅描述最近十根收盘变化。请查看 PA 条件与数据不足说明。"),
        evidence: candidates.some((s) => s.id === "failed_breakout")
          ? evidence.recentBars.slice(-2).map((b) => b.ref)
          : [evidence.recentBars.at(-1)!.ref],
        counterEvidence: [],
        uncertainties: [
          "当前为确定性脚本分析，不是 LLM 推理；公开规则没有收益验证，候选不构成下单依据。",
          ...(evidence.background.status !== "ready" ? [evidence.background.note] : []),
          ...(pa.setups.some((s) => s.status === "insufficient")
            ? ["部分规则数据不足，不能将其解释为没有形态或反向证据。"]
            : []),
        ],
        nextWatch: "推进回放后观察收盘是否维持在参考区间之外或重新回到区间内，并复核原始 K 线；新收盘不改变本次结果。",
      }),
    };
  }
}

export class OllamaEmbedding implements EmbeddingPort {
  constructor(
    private readonly baseUrl: string,
    readonly model: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    const url = new URL(baseUrl);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !["http:", "https:"].includes(url.protocol))
      throw new Error("EMBEDDING_LOOPBACK_ONLY");
  }
  // 向量化
  async embed(texts: string[], signal: AbortSignal): Promise<number[][]> {
    const response = await this.fetcher(this.baseUrl.replace(/\/$/, "") + "/api/embed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      redirect: "error",
      body: JSON.stringify({ model: this.model, input: texts }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("EMBEDDING_HTTP_ERROR");
    }
    const parsed = z
      .object({ embeddings: z.array(z.array(z.number().finite()).min(1)) })
      .safeParse(await response.json());
    if (
      !parsed.success ||
      parsed.data.embeddings.length !== texts.length ||
      new Set(parsed.data.embeddings.map((v) => v.length)).size !== 1 ||
      parsed.data.embeddings.some((v) => Math.hypot(...v) === 0)
    )
      throw new Error("EMBEDDING_INVALID_RESPONSE");
    return parsed.data.embeddings;
  }
}
