import { resolve } from "node:path";
import { buildApp } from "./app";
import { loadEnv, loadServices } from "./config";
import { RunStore } from "./store";

loadEnv();
const services = loadServices();
const app = buildApp({
  ...services,
  // 构建本地数据库实例
  store: new RunStore(process.env.RUN_DB ?? ".local/runs.sqlite"),
  webRoot: resolve("dist/web"),
});
const port = Number(process.env.PORT ?? 3018);
try {
  const address = await app.listen({ port, host: "127.0.0.1" });
  console.log(`公开版 Agent 工作台： ${address}`);
  console.log(
    `模型配置：${services.model ? "已加载" : "未加载；请配置 .env 中的 LLM_BASE_URL、LLM_MODEL、LLM_API_KEY 后重启后端"}`,
  );
} catch {
  console.error("API_START_FAILED：后端启动失败，请检查配置和端口是否被占用。");
  process.exitCode = 1;
  await app.close();
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.once(sig, () => {
    void app.close().then(() => process.exit(0));
  });
