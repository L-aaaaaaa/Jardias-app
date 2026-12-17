import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempCharacterDirectory } from "./support/temp-character.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { ExperienceDocument } from "../src/data-shape/experience.ts";
import type { HistoryMessage } from "../src/data-shape/message.ts";
import type { SummaryEntry } from "../src/data-shape/summary.ts";
import type { IPU, IPUMessage, IPUToolRequest, IPUToolResult } from "../src/ipu/ipu.ts";
import { createContextFrame } from "../src/experience/context-frame.ts";
import { canAppend, readMsg1Prefix, watermarkOf, writeMsg1Prefix } from "../src/experience/msg1-prefix.ts";
import { appendMsg1, composeMsg1, renderMsg1Header } from "../src/experience/render-experience.ts";
import { createCharacterHost } from "../src/server/host.ts";

function documentWith(overrides: Partial<ExperienceDocument> = {}): ExperienceDocument {
  return {
    systemPrompt: "你是测试角色。",
    state: "- 空闲",
    tools: [],
    timeline: [],
    topics: [],
    documents: [],
    recent: [],
    transient: [],
    userMessage: null,
    ...overrides,
  };
}

test("两轮普通对话：msg1_new 以 msg1_old 为前缀（append-only）", async () => {
  const requests: IPUMessage[][] = [];
  const ipu: IPU = {
    async complete() {
      return "好";
    },
    async completeWithTools(request: IPUToolRequest): Promise<IPUToolResult> {
      requests.push([...request.messages]);
      return { content: "好", reasoning: "", toolCalls: [] };
    },
  };
  const root = mkdtempSync(join(tmpdir(), "jardias3-msg1-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-10 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "前缀角色", systemPrompt: "你是前缀角色。" });
  const experience = host.experienceOf("前缀角色");
  // 预置历史，避开「空原文区 → 首条」的占位替换（那次替换不属于纯追加）。
  experience.appendMessage({ role: "user", text: "开场白", time: "2026-12-10 08:58:00" });
  experience.appendMessage({ role: "assistant", text: "收到", time: "2026-12-10 08:58:10" });

  await host.chat.send({ name: "前缀角色", text: "第一轮" });
  await host.chat.send({ name: "前缀角色", text: "第二轮" });

  assert.equal(requests.length, 2, "两轮各一次请求");
  const msg1First = String(requests[0]![1]!.content);
  const msg1Second = String(requests[1]![1]!.content);
  assert.ok(msg1Second.startsWith(msg1First), "第二轮 msg1 必须以第一轮 msg1 为前缀");
  assert.ok(msg1Second.length > msg1First.length, "确实追加了第一轮的用户消息与回复");
});

test("工具轮后下一用户轮：旧 msg1 仍是新 msg1 的前缀", async () => {
  const requests: IPUMessage[][] = [];
  let call = 0;
  const ipu: IPU = {
    async complete() {
      return "好";
    },
    async completeWithTools(request: IPUToolRequest): Promise<IPUToolResult> {
      requests.push([...request.messages]);
      call += 1;
      if (call === 1) {
        return {
          content: "",
          reasoning: "",
          toolCalls: [{ id: "call-1", name: "read_file", arguments: JSON.stringify({ path: "note.txt" }) }],
        };
      }
      return { content: "读取完成", reasoning: "", toolCalls: [] };
    },
  };
  const root = mkdtempSync(join(tmpdir(), "jardias3-msg1-tool-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-10 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "工具前缀", systemPrompt: "你是工具前缀角色。" });
  // 让 read_file 真能读到文件，确保工具轮正常收尾而不是中途报错。
  mkdirSync(join(root, "workspace"), { recursive: true });
  writeFileSync(join(root, "workspace", "note.txt"), "你好\n", "utf8");
  const experience = host.experienceOf("工具前缀");
  experience.appendMessage({ role: "user", text: "开场白", time: "2026-12-10 09:58:00" });
  experience.appendMessage({ role: "assistant", text: "收到", time: "2026-12-10 09:58:10" });

  await host.chat.send({ name: "工具前缀", text: "帮我读文件" });
  await host.chat.send({ name: "工具前缀", text: "再聊一句" });

  const msg1ToolRound = String(requests[0]![1]!.content);
  const msg1Next = String(requests.at(-1)![1]!.content);
  assert.ok(msg1Next.startsWith(msg1ToolRound), "工具轮之后的用户轮，msg1 仍以工具轮 msg1 为前缀");
});

test("加载临时工具：块 1（msg1）hash 不变、块 2（msg2）hash 变", () => {
  const recent: HistoryMessage[] = [{ id: 0, role: "user", text: "hi", time: "2026-12-10 09:00:00" }];
  const parts = composeMsg1([], recent);
  const base = documentWith({
    recent,
    userMessage: "继续",
    msg1: { prefix: parts.prefix, recentBody: parts.body, watermark: watermarkOf([], recent) },
  });
  const noTools = createContextFrame(base);
  const withTools = createContextFrame({
    ...base,
    extraTools: [{ name: "git_status", description: "查看工作区状态。", parameters: {} }],
  });
  assert.equal(noTools.digest.blocks[1]!.hash, withTools.digest.blocks[1]!.hash, "临时工具不影响块 1");
  assert.notEqual(noTools.digest.blocks[2]!.hash, withTools.digest.blocks[2]!.hash, "临时工具改变块 2");
});

test("增量拼接与全量渲染逐字节一致（含空原文区 → 首条）", () => {
  const m0: HistoryMessage = { id: 0, role: "user", text: "第一句", time: "2026-12-10 09:00:00" };
  const m1: HistoryMessage = { id: 1, role: "assistant", text: "第二句", time: "2026-12-10 09:00:10" };
  const entries: SummaryEntry[] = [];
  const head = renderMsg1Header(entries);

  const step1 = composeMsg1(entries, [m0]);
  const step2 = appendMsg1(head, step1.body, [m1]);
  assert.equal(step2.prefix, composeMsg1(entries, [m0, m1]).prefix, "两步追加 = 一次性全量");

  const fromEmpty = appendMsg1(head, composeMsg1(entries, []).body, [m0]);
  assert.equal(fromEmpty.prefix, composeMsg1(entries, [m0]).prefix, "空→首条也不能多出占位");
});

test("归档/摘要变化：前缀不可续接，重建后写回并带标记", () => {
  const dir = tempCharacterDirectory("jardias3-msg1-prefix-");
  const recent: HistoryMessage[] = [{ id: 0, role: "user", text: "原文", time: "2026-12-10 09:00:00" }];
  const before = watermarkOf([], recent);
  writeMsg1Prefix(dir, { prefix: "P", recentBody: "B", watermark: before });

  // 纯追加：可续接
  const grown: HistoryMessage[] = [
    ...recent,
    { id: 1, role: "assistant", text: "回复", time: "2026-12-10 09:00:10" },
  ];
  assert.equal(canAppend(before, watermarkOf([], grown), grown), true);

  // 摘要变化：不可续接
  const summaryEntry: SummaryEntry = {
    level: 1,
    pyramid: "history",
    summaryTime: "2026-12-10 09:05:00",
    sourceTime: [["2026-12-10 09:00:00", "2026-12-10 09:00:00"]],
    summary: "摘要",
  };
  const after = watermarkOf([summaryEntry], recent);
  assert.notEqual(before.summaryHash, after.summaryHash, "摘要变化必然改指纹");
  assert.equal(canAppend(before, after, recent), false);

  // 归档后原文缩短：也不可续接
  assert.equal(canAppend(before, watermarkOf([], []), []), false);

  // 重建写回并带标记
  writeMsg1Prefix(dir, {
    prefix: "Q",
    recentBody: "C",
    watermark: after,
    rebuilt: true,
    rebuiltAt: "2026-12-10 09:06:00",
    rebuiltReason: "归档",
  });
  const persisted = readMsg1Prefix(dir);
  assert.equal(persisted?.prefix, "Q");
  assert.equal(persisted?.rebuilt, true);
  assert.equal(persisted?.rebuiltReason, "归档");
});
