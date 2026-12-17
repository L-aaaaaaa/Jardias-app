import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU, IPUMessage, IPUToolRequest, IPUToolResult } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

test("块 3：模型收到的用户消息带 t_sent（毫秒）", async () => {
  const seen: IPUMessage[][] = [];
  const ipu: IPU = {
    async complete() {
      return "好";
    },
    async completeWithTools(request: IPUToolRequest): Promise<IPUToolResult> {
      seen.push(request.messages);
      return { content: "好", reasoning: "", toolCalls: [] };
    },
  };
  const root = mkdtempSync(join(tmpdir(), "jardias3-tsent-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-08 16:30:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "时间角色", systemPrompt: "你是时间角色。" });

  const outcome = await host.chat.send({ name: "时间角色", text: "3 秒后提醒我喝水" });
  assert.equal(outcome.ok, true);
  const messages = seen.at(-1) ?? [];
  const last = messages.at(-1);
  assert.equal(last?.role, "user");
  const content = String(last?.content ?? "");
  assert.match(content, /^# 本次用户消息/);
  const header = /## \[([^\]]+)\] user \(t_sent=(\d+)ms\):/.exec(content);
  assert.ok(header, "用户消息头应带 t_sent");
  assert.equal(Number(header[2]), Date.parse(header[1].replace(" ", "T")));
  assert.match(content, /```text\n3 秒后提醒我喝水\n```/);
});
