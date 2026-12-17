import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import type { IPU, IPUToolRequest } from "../src/ipu/ipu.ts";
import { createLibraryStore } from "../src/library/attachment-store.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { runToolLoop } from "../src/weaver/tool-loop.ts";

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("read_image：读取工作区图片，落资料库并带 parts 回给模型", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-read-image-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "dot.png"), Buffer.from(PNG_BASE64, "base64"));
  const library = createLibraryStore(join(root, "library"));
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-09 09:00:00"),
    workspaceDirectory: workspace,
    library,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const events: Array<Record<string, unknown>> = [];
  const result = await host.tools.invoke("甲", "read_image", { path: "dot.png", detail: "low" }, (event) =>
    events.push(event as unknown as Record<string, unknown>));
  assert.equal(result.ok, true);
  assert.equal(result.parts?.length, 1);
  const part = result.parts?.[0] as { type: string; url: string; detail?: string };
  assert.equal(part.type, "image");
  assert.match(part.url, /^data:image\/png;base64,/);
  assert.equal(part.detail, "low");
  assert.equal(library.list({ kind: "image" }).length, 1);
  assert.equal(host.deliverables.list("甲").length, 1);
  assert.ok(events.some((event) => event.kind === "deliverable"));

  const missing = await host.tools.invoke("甲", "read_image", { path: "nope.png" });
  assert.equal(missing.ok, false);
  const text = await host.tools.invoke("甲", "read_image", { path: "../escape.png" });
  assert.equal(text.ok, false);
  assert.match(text.text, /越界/);
});

test("工具循环：工具返回的图片作为下一条 user 消息注入", async () => {
  const seen: IPUToolRequest[] = [];
  let call = 0;
  const ipu: IPU = {
    async complete() {
      return "x";
    },
    async completeWithTools(request) {
      seen.push(request);
      call += 1;
      if (call === 1) {
        return {
          content: "",
          reasoning: "",
          toolCalls: [{ id: "c1", name: "read_image", arguments: JSON.stringify({ path: "a.png" }) }],
        };
      }
      return { content: "看到了", reasoning: "", toolCalls: [] };
    },
  };
  const result = await runToolLoop(
    {
      ipu,
      invoker: {
        list: () => [{ name: "read_image", description: "读图", parameters: { path: { type: "string" } } }],
        invoke: async () => ({
          ok: true,
          text: "已读取",
          parts: [{ type: "image", url: "data:image/png;base64,AAA", detail: "high" }],
        }),
      },
    },
    { legacyMessages: [{ role: "user", content: "看图" }] },
  );
  assert.equal(result.finalText, "看到了");
  const second = seen[1].messages;
  const media = second.find((message) => message.role === "user" && message.parts?.some((part) => part.type === "image"));
  assert.ok(media, "第二轮请求里应有图片片段");
});

test("工具循环：并行工具里带媒体的结果排在所有 tool 消息之后", async () => {
  const seen: IPUToolRequest[] = [];
  let call = 0;
  const ipu: IPU = {
    async complete() {
      return "x";
    },
    async completeWithTools(request) {
      seen.push(request);
      call += 1;
      if (call === 1) {
        return {
          content: "",
          reasoning: "",
          toolCalls: [
            { id: "c1", name: "read_image", arguments: JSON.stringify({ path: "a.png" }) },
            { id: "c2", name: "read_image", arguments: JSON.stringify({ path: "b.png" }) },
          ],
        };
      }
      return { content: "看到了", reasoning: "", toolCalls: [] };
    },
  };
  await runToolLoop(
    {
      ipu,
      invoker: {
        list: () => [{ name: "read_image", description: "读图", parameters: { path: { type: "string" } } }],
        invoke: async () => ({
          ok: true,
          text: "已读取",
          parts: [{ type: "image", url: "data:image/png;base64,AAA", detail: "high" }],
        }),
      },
    },
    { legacyMessages: [{ role: "user", content: "看图" }] },
  );
  const messages = seen[1].messages;
  const assistantIndex = messages.findIndex((message) => message.role === "assistant" && message.toolCalls?.length === 2);
  assert.ok(assistantIndex >= 0, "第二轮请求里应有两个并行 tool_calls");
  const after = messages.slice(assistantIndex + 1);
  const firstUser = after.findIndex((message) => message.role === "user");
  assert.ok(firstUser >= 0, "媒体消息应该存在");
  assert.equal(after.slice(0, firstUser).filter((message) => message.role === "tool").length, 2, "两个 tool 结果必须连续排在媒体消息之前");
});
