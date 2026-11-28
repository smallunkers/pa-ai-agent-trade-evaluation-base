import { randomUUID } from "node:crypto";
import type { ModelPort, RunRecord, Snapshot } from "../core/contracts";
import { Retriever, corpusHash } from "../core/knowledge";
import { ScriptedDemoModel } from "../core/model";
import { runAgent } from "../core/runtime";
import { RunStore } from "./store";

// 任务管理器
export class RunJobs {
  private active = new Map<
    string,
    { record: RunRecord; controller: AbortController; promise: Promise<void>; key: string }
  >();
  constructor(
    private readonly store: RunStore,
    private readonly retriever: Retriever,
    private readonly model?: ModelPort,
  ) {}
  configured() {
    return !!this.model;
  }
  start(snapshot: Snapshot, mode: "demo" | "model", question: string): string {
    if (mode === "model" && !this.model) throw new Error("MODEL_NOT_CONFIGURED");
    const key = JSON.stringify([
      snapshot.id,
      snapshot.market ?? null,
      mode,
      question,
      corpusHash(this.retriever.chunks),
    ]);
    for (const job of this.active.values()) if (job.key === key) return job.record.id;
    if (this.active.size >= 2) throw new Error("RUN_QUEUE_FULL");
    const controller = new AbortController(),
      deadline = AbortSignal.timeout(120000),
      signal = AbortSignal.any([controller.signal, deadline]);
    const record: RunRecord = {
      id: randomUUID(),
      snapshotId: snapshot.id,
      cutoffAt: snapshot.cutoffAt,
      priceAction: snapshot.priceAction,
      analysisWindow: snapshot.analysisWindow,
      indicators: snapshot.indicators,
      background: snapshot.background,
      plans: [],
      ...(snapshot.market ? { market: snapshot.market } : {}),
      mode,
      status: "running",
      startedAt: Date.now(),
      durationMs: 0,
      trace: [],
      provided: [],
      sources: [],
    };
    this.store.save(record);
    const promise = Promise.resolve().then(async () => {
      try {
        const result = await runAgent({
          snapshot,
          mode,
          question,
          retriever: this.retriever,
          model: mode === "demo" ? new ScriptedDemoModel() : this.model!,
          signal,
          onTrace: (e) => {
            record.trace.push(e);
            if (Array.isArray(e.data.provided)) record.provided = [...e.data.provided] as string[];
          },
        });
        Object.assign(record, result, { status: "completed" });
      } catch (error) {
        record.status = controller.signal.aborted ? "cancelled" : "failed";
        const code = error instanceof Error ? error.message : "";
        record.error = controller.signal.aborted
          ? "CANCELLED"
          : deadline.aborted
            ? "MODEL_TIMEOUT"
            : /^(MODEL_|OUTPUT_|CONTEXT_|TOTAL_|TOOL_|DUPLICATE_|EMBEDDING_)[A-Z0-9_]+$/.test(code)
              ? code
              : "RUN_FAILED";
        record.sources = this.retriever.chunks.filter((c) => record.provided.includes(c.id));
      } finally {
        record.durationMs = Date.now() - record.startedAt;
        this.store.save(record);
        this.active.delete(record.id);
      }
    });
    this.active.set(record.id, { record, controller, promise, key });
    return record.id;
  }
  get(id: string): RunRecord | undefined {
    const record = this.active.get(id)?.record ?? this.store.get(id);
    return record ? structuredClone(record) : undefined;
  }
  cancel(id: string) {
    const job = this.active.get(id);
    if (job) job.controller.abort();
    return !!job;
  }
  async close() {
    const jobs = [...this.active.values()];
    jobs.forEach((j) => j.controller.abort());
    await Promise.allSettled(jobs.map((j) => j.promise));
    this.store.close();
  }
}
