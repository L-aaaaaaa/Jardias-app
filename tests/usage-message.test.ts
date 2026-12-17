import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function createHost() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-usage-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 11:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "用量角色", systemPrompt: "你是用量角色。" });
  return { root, host };
}

test("每轮回复都带分项智点，写进 history 且可被界面读取", async () => {
  const { root, host } = createHost();
  await host.chat.send({ name: "用量角色", text: "你好" });

  const history = host.reader.history("用量角色");
  const assistant = history.filter((message) => message.role === "assistant").at(-1);
  assert.ok(assistant, "应有一条助手回复");
  assert.ok(assistant.usage, "助手消息应带 usage");
  assert.ok(assistant.usage!.totalIcp > 0);
  assert.equal(
    assistant.usage!.totalIcp,
    assistant.usage!.inputIcp + assistant.usage!.reasoningIcp + assistant.usage!.answerIcp,
  );

  const stored = JSON.parse(readFileSync(join(root, "characters", "用量角色", "history.json"), "utf8")) as Array<{
    usage?: { totalIcp: number };
  }>;
  const lastWithUsage = stored.filter((message) => message.usage).at(-1);
  assert.equal(lastWithUsage?.usage?.totalIcp, assistant.usage!.totalIcp);
});
