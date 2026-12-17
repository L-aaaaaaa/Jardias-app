import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyError } from "../src/common/errors.ts";
import { normalizeFinishReason } from "../src/ipu/ipu.ts";

test("LLM 契约：HTTP 402/429/401/5xx 分类稳定", () => {
  assert.equal(classifyError(new Error("ipu 调用失败（402）：insufficient_quota")).code, "quota");
  assert.equal(classifyError(new Error("ipu 调用失败（429）：rate limit")).code, "rate-limit");
  assert.equal(classifyError(new Error("ipu 调用失败（401）：invalid api key")).code, "auth");
  assert.equal(classifyError(new Error("ipu 调用失败（500）：upstream error")).code, "internal");
});

test("LLM 契约：finish reason 统一归一", () => {
  assert.equal(normalizeFinishReason("stop"), "stop");
  assert.equal(normalizeFinishReason("length"), "length");
  assert.equal(normalizeFinishReason("tool_calls"), "tool_calls");
  assert.equal(normalizeFinishReason("content_filter"), "content_filter");
  assert.equal(normalizeFinishReason("something-else"), "unknown");
});
