import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCharacterReader } from "../src/server/characters.ts";
import { createCharacterDirectory } from "../src/character/create.ts";
import { createChatService } from "../src/server/chat.ts";
import type { ChatServiceOptions } from "../src/server/chat.ts";
import { startViewerServer } from "../src/server/server.ts";
import type { TurnInput } from "../src/plugins/experience-plugin.ts";

function createChatFixture(resolveReference: NonNullable<ChatServiceOptions["resolveReference"]>) {
  const calls: TurnInput[] = [];
  const chat = createChatService({
    reader: {
      list: () => [],
      history: () => [],
      systemPrompt: () => "系统",
    },
    experienceOf: () => ({
      runTurn: async (input: TurnInput) => {
        calls.push(input);
        return {
          reply: "好",
          archived: 0,
          reasoning: "",
          usage: { inputIcp: 1, reasoningIcp: 0, answerIcp: 1, totalIcp: 2 },
        };
      },
    }),
    resolveReference,
  } as unknown as ChatServiceOptions);
  return { chat, calls };
}

test("@引用：文件内容进上下文，引用不存在的文件直接拒绝", async () => {
  const { chat, calls } = createChatFixture((kind, value) => {
    if (kind === "file" && value === "a.txt") return { ok: true, text: "[引用文件：a.txt]\n内容" };
    return { ok: false, error: `没有 ${kind}:${value}` };
  });
  const sent = await chat.send({ name: "甲", text: "看看 @file:a.txt 这段" });
  assert.equal(sent.ok, true);
  assert.ok((calls[0].mediaNotes ?? []).some((note) => note.includes("[引用文件：a.txt]")));

  const failed = await chat.send({ name: "甲", text: "看看 @file:missing.txt" });
  assert.equal(failed.ok, false);
  assert.match(failed.error ?? "", /没有 file:missing.txt/);
  assert.equal(calls.length, 1);
});

test("@引用：角色引用与接口列表", async () => {
  const { chat, calls } = createChatFixture((kind, value) =>
      kind === "character" && value === "乙"
      ? { ok: true, text: "[引用角色：乙（同事）]" }
      : { ok: false, error: "没有" },
  );
  await chat.send({ name: "甲", text: "问问 @character:乙" });
  assert.ok((calls[0].mediaNotes ?? []).some((note) => note.includes("[引用角色：乙")));

  const root = mkdtempSync(join(tmpdir(), "jardias3-references-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "note.md"), "x", "utf8");
  const characters = join(root, "characters");
  createCharacterDirectory({
    rootDirectory: characters,
    name: "乙",
    systemPrompt: "你是乙。",
    identity: { system_prompt: "你是乙。" },
    runtime: { provider: "deepseek", ipu: "v4-flash" },
  });
  const reader = createCharacterReader(characters);
  const server = await startViewerServer({ reader, workspacePath: () => workspace, port: 0 });
  try {
    const all = await (await fetch(`${server.url}/api/references`)).json();
    assert.ok(all.references.some((item: { kind: string; value: string }) => item.kind === "file" && item.value === "note.md"));
  assert.ok(all.references.some((item: { kind: string; value: string }) => item.kind === "character" && item.value === "乙"));
    const filtered = await (await fetch(`${server.url}/api/references?q=note`)).json();
    assert.deepEqual(filtered.references.map((item: { value: string }) => item.value), ["note.md"]);
  } finally {
    await server.close();
  }
});
