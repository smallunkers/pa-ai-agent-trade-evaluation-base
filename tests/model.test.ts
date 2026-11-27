import { expect, it } from "vitest";
import { HttpModel, OllamaEmbedding } from "../src/core/model";
import type { ModelRequest } from "../src/core/contracts";
const req: ModelRequest = {
  messages: [{ role: "user", content: "test" }],
  tools: [],
  signal: new AbortController().signal,
  maxOutputTokens: 1200,
};
it("maps real provider JSON and usage; never exposes the key or private reasoning", async () => {
  let body = "";
  const model = new HttpModel({
    apiKey: "secret-test-value",
    baseUrl: "https://example.test/v1",
    model: "example-model",
    fetch: async (_u, init) => {
      body = String(init!.body);
      return new Response(
        JSON.stringify({
          choices: [
            { finish_reason: "stop", message: { content: '{"ok":true}', reasoning_content: "private-thought" } },
          ],
          usage: { prompt_tokens: 200, completion_tokens: 80, completion_tokens_details: { reasoning_tokens: 50 } },
        }),
      );
    },
  });
  expect(await model.complete(req)).toEqual({
    kind: "final",
    content: '{"ok":true}',
    usage: { inputTokens: 200, outputTokens: 80, reasoningTokens: 50 },
  });
  expect(body).not.toContain("secret-test-value");
  expect(JSON.parse(body).max_tokens).toBe(1200);
});
it("rejects HTTP failures and truncation without echoing provider text", async () => {
  for (const response of [
    new Response("secret-test-value", { status: 401 }),
    new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "{" } }] })),
  ]) {
    const model = new HttpModel({
      apiKey: "secret-test-value",
      baseUrl: "https://example.test/v1",
      model: "m",
      fetch: async () => response,
    });
    const error = await model.complete(req).catch((e) => e);
    expect(error.message).toMatch(/MODEL_HTTP_401|MODEL_TRUNCATED/);
    expect(error.message).not.toContain("secret-test-value");
  }
});
it("rejects invalid embedding dimensions and count instead of inventing vectors", async () => {
  const port = new OllamaEmbedding(
    "http://127.0.0.1:11434",
    "example",
    async () => new Response(JSON.stringify({ embeddings: [[1, 2]] })),
  );
  await expect(port.embed(["a", "b"], req.signal)).rejects.toThrow(/EMBEDDING/);
});
