import { spawn } from "node:child_process";
import { strict as assert } from "node:assert";
const child = spawn(process.execPath, ["dist/api/index.js"], {
  env: {
    ...process.env,
    PORT: "0",
    RUN_DB: ":memory:",
    LLM_API_KEY: "",
    LLM_MODEL: "",
    LLM_BASE_URL: "",
    KNOWLEDGE_INDEX: "",
    EMBEDDING_URL: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
const finished = new Promise<number | null>((resolve) => child.once("exit", resolve));
const timer = setTimeout(() => child.kill("SIGTERM"), 15000);
try {
  const address = await new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (part: Buffer) => {
      output += part.toString();
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) resolve(match[0]);
    });
    child.once("exit", () => reject(new Error("构建后的 API 在就绪前退出")));
    child.once("error", reject);
  });
  assert.equal((await fetch(address + "/api/health")).status, 200);
  const html = await (await fetch(address)).text();
  assert.ok(html.includes("Trade Evaluation Base"));
  const asset = html.match(/src="([^"]+\.js)"/);
  assert.ok(asset);
  assert.equal((await fetch(address + asset[1])).status, 200);
  child.kill("SIGINT");
  assert.equal(await finished, 0);
  console.log("通过：构建后的 API 可启动，能返回健康状态、HTML 和 JavaScript，并正常关闭。");
} finally {
  clearTimeout(timer);
  child.kill("SIGTERM");
  await finished;
}
