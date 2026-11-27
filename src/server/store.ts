import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { RunRecord } from "../core/contracts";

/** 独立创建本地审计数据库，不导入私人项目的运行状态。 */
export class RunStore {
  private readonly db: DatabaseSync;
  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, payload TEXT NOT NULL)",
    );
    for (const row of this.db.prepare("SELECT payload FROM runs").all()) {
      const record = JSON.parse(String(row.payload)) as RunRecord;
      if (record.status === "running")
        this.save({
          ...record,
          status: "failed",
          error: "SERVER_RESTARTED",
          durationMs: Math.max(0, Date.now() - record.startedAt),
        });
    }
  }
  save(record: RunRecord) {
    this.db
      .prepare(
        "INSERT INTO runs(id, started_at, payload) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      )
      .run(record.id, record.startedAt, JSON.stringify(record));
  }
  get(id: string): RunRecord | undefined {
    const row = this.db.prepare("SELECT payload FROM runs WHERE id=?").get(id);
    return row ? (JSON.parse(String(row.payload)) as RunRecord) : undefined;
  }
  list(): RunRecord[] {
    return this.db
      .prepare("SELECT payload FROM runs ORDER BY started_at DESC LIMIT 50")
      .all()
      .map((row) => JSON.parse(String(row.payload)) as RunRecord);
  }
  close() {
    this.db.close();
  }
}
