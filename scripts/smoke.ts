import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { buildApp } from "../src/server/app";
import { RunStore } from "../src/server/store";
import { documentSchema, type RunRecord } from "../src/core/contracts";
import { Retriever, chunkDocuments } from "../src/core/knowledge";
import { demoBars } from "../src/core/snapshot";
const chunks = chunkDocuments(
  z.array(documentSchema).parse(JSON.parse(readFileSync("data/demo-knowledge.json", "utf8"))),
);
const app = buildApp({ store: new RunStore(":memory:"), retriever: new Retriever(chunks) });
try {
  const bars = demoBars();
  const response = await app.inject({
    method: "POST",
    url: "/api/runs",
    payload: { bars, cutoff: 79, mode: "demo", question: "evidence 证据" },
  });
  assert.equal(response.statusCode, 202);
  const id = response.json<{ id: string }>().id;
  let record: RunRecord | undefined;
  for (let i = 0; i < 50; i++) {
    record = (await app.inject(`/api/runs/${id}`)).json<RunRecord>();
    if (record.status !== "running") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(record!.status, "completed");
  assert.equal(record!.mode, "demo");
  assert.ok(record!.trace.some((e) => e.type === "tool.completed"));
  assert.ok(record!.result!.evidence.every((ref) => record!.provided.includes(ref)));
  console.log(
    "通过：独立演示 → 固定快照 → 工具读取 → 引用校验 → 轨迹存储。未使用模型凭据。",
  );
} finally {
  await app.close();
}
