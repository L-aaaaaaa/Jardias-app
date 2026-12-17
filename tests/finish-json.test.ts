import assert from "node:assert/strict";
import { test } from "node:test";
import { createopenaiIPU } from "../src/yinao/protocols/openai-chat.ts";
import { createopenaiResponsesIPU } from "../src/yinao/protocols/openai-responses.ts";
import { createAnthropicIPU } from "../src/yinao/protocols/anthropic.ts";

function capture(reply: unknown): { fetchImpl: typeof fetch; bodies: Array<Record<string, unknown>> } {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies };
}

test("统一结束原因：三种协议都归一成 finishReason", async () => {
  const chat = capture({
    choices: [{ message: { content: "ok" }, finish_reason: "length" }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  });
  const chatIPU = createopenaiIPU({ baseUrl: "https://example.invalid/v1", apiKey: "k", model: "m", fetchImpl: chat.fetchImpl });
  const chatResult = await chatIPU.completeWithTools!({ purpose: "chat", messages: [{ role: "user", content: "hi" }], tools: [] });
  assert.equal(chatResult.finishReason, "length");

  const responses = capture({
    status: "incomplete",
    output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  const responsesIPU = createopenaiResponsesIPU({ baseUrl: "https://example.invalid/v1", apiKey: "k", model: "m", fetchImpl: responses.fetchImpl });
  const responsesResult = await responsesIPU.completeWithTools!({ purpose: "chat", messages: [{ role: "user", content: "hi" }], tools: [] });
  assert.equal(responsesResult.finishReason, "length");

  const anthropic = capture({
    content: [{ type: "text", text: "ok" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  const anthropicIPU = createAnthropicIPU({ baseUrl: "https://example.invalid/anthropic", apiKey: "k", model: "m", fetchImpl: anthropic.fetchImpl });
  const anthropicResult = await anthropicIPU.completeWithTools!({ purpose: "chat", messages: [{ role: "user", content: "hi" }], tools: [] });
  assert.equal(anthropicResult.finishReason, "stop");
});

test("JSON 输出：Chat 与 Responses 请求体带对应格式", async () => {
  const chat = capture({ choices: [{ message: { content: "{\"ok\":true}" } }] });
  const chatIPU = createopenaiIPU({ baseUrl: "https://example.invalid/v1", apiKey: "k", model: "m", fetchImpl: chat.fetchImpl });
  await chatIPU.complete({ purpose: "chat", prompt: "输出 JSON", responseFormat: "json" });
  assert.deepEqual(chat.bodies[0].response_format, { type: "json_object" });

  const responses = capture({ output: [{ type: "message", content: [{ type: "output_text", text: "{}" }] }] });
  const responsesIPU = createopenaiResponsesIPU({ baseUrl: "https://example.invalid/v1", apiKey: "k", model: "m", fetchImpl: responses.fetchImpl });
  await responsesIPU.complete({ purpose: "chat", prompt: "输出 JSON", responseFormat: "json" });
  assert.deepEqual(responses.bodies[0].text, { format: { type: "json_object" } });
});
