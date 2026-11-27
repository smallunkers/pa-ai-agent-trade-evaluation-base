// 错误码和事件名用于程序判断；这里仅提供面向用户的中文说明。
const errors: Record<string, string> = {
  MODEL_NOT_CONFIGURED: "尚未配置真实模型，请填写本机 .env 中的模型服务参数后重启后端。",
  MODEL_URL_REQUIRES_HTTPS: "模型服务地址需要使用 HTTPS；本机环回地址可以使用 HTTP。",
  MODEL_NETWORK_ERROR: "模型服务连接失败，请检查网络和服务地址。",
  MODEL_INVALID_RESPONSE: "模型服务返回的数据不符合接口协议。",
  MODEL_TRUNCATED: "模型输出达到长度上限，未能返回完整结果。",
  MODEL_TOOL_JSON_INVALID: "模型返回的工具参数不是有效的 JSON。",
  MODEL_TIMEOUT: "本次分析超时，已停止等待模型结果。",
  MODEL_CALL_BUDGET_EXCEEDED: "已达到本次分析允许的模型调用次数。",
  CONTEXT_BUDGET_EXCEEDED: "模型输入超过本次上下文预算。",
  TOTAL_TOKEN_BUDGET_EXCEEDED: "本次分析累计 token 用量超过预算。",
  TOOL_BUDGET_EXCEEDED: "已达到本次分析允许的工具调用次数。",
  DUPLICATE_TOOL_CALL_ID: "模型重复使用了工具调用编号，无法继续执行。",
  OUTPUT_INVALID: "模型输出经修复后仍未通过格式或引用校验。",
  EMBEDDING_LOOPBACK_ONLY: "向量服务仅允许使用本机环回地址。",
  EMBEDDING_HTTP_ERROR: "本地向量服务返回错误，请检查 Ollama 和模型状态。",
  EMBEDDING_INVALID_RESPONSE: "向量服务返回的数据格式、数量或维度不正确。",
  RUN_QUEUE_FULL: "当前分析任务已满，请等待已有任务完成。",
  RUN_NOT_FOUND: "没有找到这次分析记录。",
  RUN_FAILED: "本次分析未完成，请查看运行轨迹并检查后端。",
  CANCELLED: "本次分析已取消。",
  SERVER_RESTARTED: "后端重启中断了本次分析，请重新发起。",
  INVALID_REQUEST: "请求参数不符合接口要求，请检查输入。",
  INVALID_REPLAY_DATA: "行情格式、时间顺序或回放截止位置不正确。",
  BUILD_WEB_FIRST: "尚未找到前端构建产物，请先运行 pnpm build。",
  LIVE_NOT_CONFIGURED: "当前后端没有启用持续行情服务。",
  LIVE_NOT_READY: "实时行情尚未准备好，请启动会话并等待已收盘数据。",
};
export function errorText(code: string | undefined): string {
  if (!code) return "未提供进一步的错误信息。";
  if (errors[code]) return `${errors[code]}（${code}）`;
  if (/^MODEL_HTTP_\d+$/.test(code)) return `模型服务返回 HTTP ${code.slice(11)}，请检查服务权限与可用状态。`;
  return /^[A-Z][A-Z0-9_]+$/.test(code)
    ? `请求未完成，请检查后端运行状态。（${code}）`
    : "请求未完成，请检查后端运行状态。";
}
const events: Record<string, string> = {
  "pa.computed": "PA 特征与候选已计算",
  "knowledge.retrieved": "知识检索完成",
  "plan.resolved": "候选计划已解析",
  "context.prepared": "上下文已准备",
  "model.started": "开始调用模型",
  "model.completed": "模型调用完成",
  "tool.started": "开始读取工具",
  "tool.completed": "工具读取完成",
  "output.rejected": "输出校验未通过",
  "output.validated": "输出校验通过",
};
export const traceText = (type: string) => events[type] ?? type;
