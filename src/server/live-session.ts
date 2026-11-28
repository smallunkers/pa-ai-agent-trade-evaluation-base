import type { Snapshot } from "../core/contracts";
import type { LiveFeed, LiveState } from "../core/workbench";
import { buildSnapshot } from "../core/snapshot";

export interface LiveFeedPort {
  subscribe(
    onFeed: (feed: LiveFeed) => void,
    onStatus: (status: "connecting" | "reconnecting" | "error", message: string) => void,
  ): () => void;
}
type Jobs = {
  configured(): boolean;
  start(snapshot: Snapshot, mode: "demo" | "model", question: string): string;
  get(id: string): { status: string } | undefined;
  cancel(id: string): boolean;
};
export class LiveSession {
  private state: LiveState = {
    status: "stopped",
    mode: "demo",
    question: "分析当前收盘",
    feed: null,
    runId: null,
    latestCutoffAt: null,
    analysisCutoffAt: null,
    skippedCloses: 0,
    message: "实时会话未启动",
  };
  private listeners = new Set<(state: LiveState) => void>();
  private unsubscribe?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  private pending: LiveFeed | null = null;
  private generation = 0;
  constructor(
    private feed: LiveFeedPort,
    private jobs: Jobs,
    private pollMs = 100,
  ) {}
  get() {
    return structuredClone(this.state);
  }
  listen(listener: (state: LiveState) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private emit() {
    for (const listener of this.listeners) listener(this.get());
  }
  start(mode: "demo" | "model", question: string) {
    if (mode === "model" && !this.jobs.configured()) throw new Error("MODEL_NOT_CONFIGURED");
    this.stop();
    this.state = {
      ...this.state,
      status: "connecting",
      mode,
      question,
      feed: null,
      runId: null,
      latestCutoffAt: null,
      analysisCutoffAt: null,
      skippedCloses: 0,
      message: "正在订阅 MGC 5m / 4h",
    };
    const generation = this.generation;
    this.unsubscribe = this.feed.subscribe(
      (feed) => {
        if (generation !== this.generation) return;
        const cutoff = feed.bars.at(-1)?.time;
        const cutoffAt = cutoff === undefined ? null : cutoff + 300000;
        const fresh = cutoffAt !== null && (this.state.latestCutoffAt === null || cutoffAt > this.state.latestCutoffAt);
        this.state.feed = feed;
        this.state.status = feed.connected ? "ready" : "reconnecting";
        this.state.message = feed.message;
        if (fresh) {
          this.state.latestCutoffAt = cutoffAt;
          if (this.pending) this.state.skippedCloses++;
          this.pending = feed;
        } else if (this.pending && cutoffAt === this.state.latestCutoffAt) this.pending = feed;
        this.pump();
        this.emit();
      },
      (status, message) => {
        if (generation !== this.generation) return;
        this.state.status = status;
        this.state.message = message;
        if (this.state.feed) this.state.feed.connected = false;
        this.emit();
      },
    );
    this.timer = setInterval(() => {
      if (this.pump()) this.emit();
    }, this.pollMs);
    this.timer.unref();
    this.emit();
    return this.get();
  }
  private pump() {
    if (!this.pending || !this.pending.connected || this.state.status === "stopped" || this.state.status === "error")
      return false;
    if (this.state.runId && this.jobs.get(this.state.runId)?.status === "running") return false;
    const feed = this.pending;
    if (!feed.bars.length) return false;
    try {
      const snapshot = buildSnapshot(feed.bars, feed.bars.length - 1, feed.source, feed.background);
      this.state.runId = this.jobs.start(snapshot, this.state.mode, this.state.question);
      this.state.analysisCutoffAt = snapshot.cutoffAt;
      this.pending = null;
      return true;
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      this.state.message = code === "RUN_QUEUE_FULL" ? "分析队列繁忙，等待最新收盘" : "LIVE_ANALYSIS_FAILED";
      if (code !== "RUN_QUEUE_FULL") this.pending = null;
      return true;
    }
  }
  analyze() {
    if (this.state.status === "stopped" || this.state.status === "error" || !this.state.feed?.bars.length)
      throw new Error("LIVE_NOT_READY");
    this.pending = this.state.feed;
    this.pump();
    this.emit();
    return this.get();
  }
  stop() {
    this.generation++;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearInterval(this.timer);
    this.timer = undefined;
    this.pending = null;
    if (this.state.runId) this.jobs.cancel(this.state.runId);
    this.state.status = "stopped";
    this.state.message = "实时会话已停止";
    if (this.state.feed) this.state.feed.connected = false;
    this.emit();
    return this.get();
  }
}
