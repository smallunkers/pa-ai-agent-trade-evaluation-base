import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LiveSession, type LiveFeedPort } from "./live-session";
import type { RunJobs } from "./jobs";

export function registerLiveRoutes(app: FastifyInstance, feed: LiveFeedPort | undefined, jobs: RunJobs) {
  // 共享一份实时session
  const session = feed ? new LiveSession(feed, jobs) : null;
  const streams = new Set<import("node:http").ServerResponse>();
  // 获取状态
  app.get("/api/live", (_req, reply) => session?.get() ?? reply.code(503).send({ error: "LIVE_NOT_CONFIGURED" }));
  // 启动实时分析任务
  app.post("/api/live/start", (req, reply) => {
    if (!session) return reply.code(503).send({ error: "LIVE_NOT_CONFIGURED" });
    const parsed = z
      .strictObject({ mode: z.enum(["demo", "model"]), question: z.string().trim().min(1).max(1000) })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_REQUEST" });
    try {
      return session.start(parsed.data.mode, parsed.data.question);
    } catch {
      return reply.code(409).send({ error: "MODEL_NOT_CONFIGURED" });
    }
  });
  // 停止实时分析任务
  app.post(
    "/api/live/stop",
    (_req, reply) => session?.stop() ?? reply.code(503).send({ error: "LIVE_NOT_CONFIGURED" }),
  );
  // 重新分析当前收盘
  app.post("/api/live/analyze", (_req, reply) => {
    if (!session) return reply.code(503).send({ error: "LIVE_NOT_CONFIGURED" });
    try {
      return session.analyze();
    } catch {
      return reply.code(409).send({ error: "LIVE_NOT_READY" });
    }
  });
  app.get("/api/live/events", (_req, reply) => {
    if (!session) return reply.code(503).send({ error: "LIVE_NOT_CONFIGURED" });
    reply.hijack();
    const stream = reply.raw;
    stream.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
      "X-Accel-Buffering": "no",
    });
    streams.add(stream);
    const send = (state: ReturnType<LiveSession["get"]>) => {
      if (stream.destroyed) return;
      // A normal state exceeds the socket high-water mark. Bound queued bytes,
      // but let Node drain ordinary writes without disconnecting the client.
      if (stream.writableLength > 2 * 1024 * 1024) {
        stream.destroy();
        return;
      }
      stream.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
    };
    const unsubscribe = session.listen(send);
    send(session.get());
    const heartbeat = setInterval(() => {
      if (!stream.destroyed) stream.write(": heartbeat\n\n");
    }, 15000);
    heartbeat.unref();
    stream.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      streams.delete(stream);
    });
  });
  app.addHook("preClose", async () => {
    session?.stop();
    for (const stream of streams) stream.end();
    streams.clear();
  });
}
