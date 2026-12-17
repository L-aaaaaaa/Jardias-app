import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU, IPUToolRequest, IPUToolResult } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { runToolLoop } from "../src/tool/tool-loop.ts";

test("工具卡住时中止：循环立刻结束，不把整轮拖死", async () => {
  const controller = new AbortController();
  const ipu: IPU = {
    async complete() {
      return "不该走到这里";
    },
    async completeWithTools(): Promise<IPUToolResult> {
      return {
        content: "",
        reasoning: "",
        toolCalls: [{ id: "c1", name: "hang", arguments: "{}" }],
      };
    },
  };
  const pending = runToolLoop(
    {
      ipu,
      invoker: {
        list: () => [{ name: "hang", description: "永不返回", parameters: {} }],
        invoke: () => new Promise(() => {}),
      },
      signal: controller.signal,
    },
    { legacyMessages: [{ role: "user", content: "调一个卡住的工具" }] },
  );
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(pending, (error: Error) => error.name === "AbortError");
});

test("模型请求不理会中止信号时也能中断", async () => {
  const controller = new AbortController();
  const ipu: IPU = {
    complete: () => new Promise<string>(() => {}),
    completeWithTools: () => new Promise<IPUToolResult>(() => {}),
  };
  const pending = runToolLoop(
    { ipu, invoker: { list: () => [], invoke: async () => ({ ok: true, text: "" }) }, signal: controller.signal },
    { legacyMessages: [{ role: "user", content: "慢慢想" }] },
  );
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(pending, (error: Error) => error.name === "AbortError");
});

test("中止时已流出的正文挂在 AbortError 上，供历史保留", async () => {
  const controller = new AbortController();
  const ipu: IPU = {
    complete: async () => "",
    completeWithTools: async () => ({ content: "", reasoning: "", toolCalls: [] }),
    async streamTools(_request, onDelta, _onReasoning, signal) {
      onDelta?.("已经流出的部分");
      return new Promise<IPUToolResult>((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
        setTimeout(() => controller.abort(), 30);
      });
    },
  };
  const pending = runToolLoop(
    {
      ipu,
      invoker: { list: () => [], invoke: async () => ({ ok: true, text: "" }) },
      onDelta: () => {},
      signal: controller.signal,
    },
    { legacyMessages: [{ role: "user", content: "边流边停" }] },
  );
  await assert.rejects(
    pending,
    (error: Error & { partialText?: string }) =>
      error.name === "AbortError" && error.partialText === "已经流出的部分",
  );
});

test("停止后角色锁释放：下一条消息能正常开始", async () => {
  let hanging = true;
  const ipu: IPU = {
    complete(_request, signal) {
      if (!hanging) return Promise.resolve("好");
      return new Promise<string>((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    },
    completeWithTools(_request, signal) {
      if (!hanging) return Promise.resolve({ content: "好", reasoning: "", toolCalls: [] });
      return new Promise<IPUToolResult>((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    },
  };
  const root = mkdtempSync(join(tmpdir(), "jardias3-abort-lock-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-10 11:30:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "中止角色", systemPrompt: "你是中止角色。" });

  const first = host.chat.send({ name: "中止角色", text: "慢慢来" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(host.cancelTurn("中止角色"), true);
  const aborted = await first;
  assert.equal(aborted.ok, false);

  hanging = false;
  const second = await host.chat.send({ name: "中止角色", text: "现在呢" });
  assert.equal(second.ok, true, second.error);
});
