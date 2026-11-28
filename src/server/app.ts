import Fastify from "fastify";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import type { ModelPort } from "../core/contracts";
import { barSchema, marketSourceSchema, backgroundInputSchema } from "../core/contracts";
import { buildSnapshot } from "../core/snapshot";
import { loopPolicy } from "../core/runtime";
import type { Retriever } from "../core/knowledge";
import { RunStore } from "./store";
import { RunJobs } from "./jobs";
import { validSymbol, type MarketPort } from "./tradingview";
import type { LiveFeedPort } from "./live-session";
import { registerLiveRoutes } from "./live-routes";

const requestSchema = z.strictObject({
  bars: z.array(barSchema).min(1).max(5000),
  market: marketSourceSchema.optional(),
  background: backgroundInputSchema.optional(),
  cutoff: z.number().int().nonnegative(),
  mode: z.enum(["demo", "model"]),
  question: z.string().trim().min(1).max(1000),
});
export function buildApp(options: {
  store: RunStore;
  retriever: Retriever;
  model?: ModelPort;
  webRoot?: string;
  market?: MarketPort;
  live?: LiveFeedPort;
}) {
  const app = Fastify({ logger: false, bodyLimit: 2000000 });
  // 任务实例
  const jobs = new RunJobs(options.store, options.retriever, options.model);
  registerLiveRoutes(app, options.live, jobs);
  app.addHook("onSend", async (_request, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Cache-Control", "no-store");
  });
  app.addHook("onClose", async () => {
    await options.market?.close();
    await jobs.close();
  });
  app.setErrorHandler((_error, _request, reply) => reply.code(400).send({ error: "INVALID_REQUEST" }));
  app.get("/api/health", () => ({ ok: true }));
  app.get("/api/status", () => ({
    configured: jobs.configured(),
    retrieval: options.retriever.mode,
    policy: loopPolicy,
    scope: "local-single-user",
    market: options.market
      ? { defaultSymbol: options.market.defaultSymbol, authMode: options.market.authMode, timeframeMs: 300000 }
      : null,
  }));
  // 获取历史数据
  app.get("/api/market", async (req, reply) => {
    if (!options.market) return reply.code(503).send({ error: "MARKET_NOT_CONFIGURED" });
    const query = z
      .strictObject({
        symbol: z.string().refine(validSymbol).default(options.market.defaultSymbol),
        count: z.coerce.number().int().min(50).max(1000).default(200),
      })
      .safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: "MARKET_INVALID_REQUEST" });
    try {
      return await options.market.load(query.data.symbol, query.data.count);
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      const error = /^MARKET_[A-Z_]+$/.test(message) ? message : "MARKET_UNAVAILABLE";
      return reply.code(error === "MARKET_BUSY" ? 429 : 502).send({ error });
    }
  });
  app.get("/api/knowledge", async (req, reply) => {
    const parsed = z
      .strictObject({
        q: z.string().trim().min(1).max(1000).optional(),
        limit: z.coerce.number().int().min(1).max(10).default(5),
      })
      .safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_REQUEST" });
    if (!parsed.data.q) return options.retriever.chunks;
    try {
      // 知识检索
      return await options.retriever.search(parsed.data.q, parsed.data.limit, AbortSignal.timeout(10000));
    } catch {
      return reply.code(502).send({ error: "KNOWLEDGE_SEARCH_FAILED" });
    }
  });
  // 获取近50条运行记录
  app.get("/api/runs", () =>
    options.store.list().map((r) => ({
      id: r.id,
      status: r.status,
      mode: r.mode,
      startedAt: r.startedAt,
      cutoffAt: r.cutoffAt,
      durationMs: r.durationMs,
    })),
  );
  // 启动分析任务
  app.post("/api/runs", async (req, reply) => {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success)
      return reply
        .code(400)
        .send({ error: "INVALID_REQUEST", fields: parsed.error.issues.map((i) => i.path.join(".")).slice(0, 5) });
    let snapshot;
    try {
      snapshot = buildSnapshot(parsed.data.bars, parsed.data.cutoff, parsed.data.market, parsed.data.background);
    } catch {
      return reply.code(400).send({ error: "INVALID_REPLAY_DATA" });
    }
    try {
      const id = jobs.start(snapshot, parsed.data.mode, parsed.data.question);
      return reply.code(202).send({ id, snapshotId: snapshot.id, cutoffAt: snapshot.cutoffAt });
    } catch (e) {
      const error = e instanceof Error ? e.message : "RUN_FAILED";
      return reply.code(error === "RUN_QUEUE_FULL" ? 429 : 409).send({ error });
    }
  });
  // 根据id获取记录
  app.get<{ Params: { id: string } }>("/api/runs/:id", (req, reply) => {
    const run = jobs.get(req.params.id);
    return run ?? reply.code(404).send({ error: "RUN_NOT_FOUND" });
  });
  // 取消运行中任务
  app.post<{ Params: { id: string } }>("/api/runs/:id/cancel", (req, reply) =>
    jobs.get(req.params.id)
      ? { cancelled: jobs.cancel(req.params.id) }
      : reply.code(404).send({ error: "RUN_NOT_FOUND" }),
  );
  if (options.webRoot) {
    const root = resolve(options.webRoot);
    app.get("/", async (_req, reply) => {
      try {
        return reply.type("text/html").send(await readFile(resolve(root, "index.html")));
      } catch {
        return reply.code(404).send({ error: "BUILD_WEB_FIRST" });
      }
    });
    app.get<{ Params: { file: string } }>("/assets/:file", async (req, reply) => {
      if (!/^[\w.-]+$/.test(req.params.file)) return reply.code(404).send();
      try {
        return reply
          .type(req.params.file.endsWith(".css") ? "text/css" : "text/javascript")
          .send(await readFile(resolve(root, "assets", req.params.file)));
      } catch {
        return reply.code(404).send();
      }
    });
  }
  return app;
}
