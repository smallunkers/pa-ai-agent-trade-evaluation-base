import { mkdirSync, writeFileSync } from "node:fs";
import { demoBars, buildSnapshot } from "../src/core/snapshot";
import { ScriptedDemoModel } from "../src/core/model";
import { runAgent } from "../src/core/runtime";
import { loadEnv, loadServices } from "../src/server/config";
loadEnv();
const services = loadServices();
const live = process.argv.includes("--model");
if (live && !services.model) throw new Error("MODEL_NOT_CONFIGURED");
const reports = [];
for (const cutoff of [29, 79, 119]) {
  const start = performance.now();
  try {
    const value = await runAgent({
      snapshot: buildSnapshot(demoBars(), cutoff),
      retriever: services.retriever,
      question: "根据已提供的证据描述近期样本。",
      mode: live ? "model" : "demo",
      model: live ? services.model! : new ScriptedDemoModel(),
      signal: AbortSignal.timeout(120000),
    });
    reports.push({
      cutoff,
      mode: live ? "model" : "demo",
      status: "passed",
      durationMs: Math.round(performance.now() - start),
      verdict: value.result.verdict,
      calls: value.trace.filter((e) => e.type === "model.completed").length,
    });
  } catch {
    reports.push({
      cutoff,
      mode: live ? "model" : "demo",
      status: "failed",
      durationMs: Math.round(performance.now() - start),
    });
  }
}
mkdirSync(".local", { recursive: true });
writeFileSync(
  ".local/evaluation.json",
  JSON.stringify(
    { metric: "评估协议和已提供证据的引用链路，不评估交易收益或事实判断是否正确", reports },
    null,
    2,
  ),
);
console.table(reports);
if (reports.some((r) => r.status !== "passed")) process.exitCode = 1;
