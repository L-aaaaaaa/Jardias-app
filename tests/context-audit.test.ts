import assert from "node:assert/strict";
import { test } from "node:test";
import type { IPUMessage } from "../src/ipu/ipu.ts";
import type { ContextDigest } from "../src/experience/context-frame.ts";
import { createContextFrame, digestMessages } from "../src/experience/context-frame.ts";
import {
  attributeCache,
  commonPrefixBlocks,
  compareDocumentToRequest,
  digestFromMarkdown,
  parseDocumentStats,
  summarizeDigest,
} from "../src/experience/context-audit.ts";
import { renderExperience } from "../src/experience/render-experience.ts";
import { renderUserTurn } from "../src/experience/user-turn.ts";

function digestOf(contents: string[]): ContextDigest {
  const messages: IPUMessage[] = contents.map((content, index) => ({
    role: index === 0 ? "system" : "user",
    content,
  }));
  return digestMessages(messages);
}

test("digestFromMarkdown 与请求帧用同一把尺子", () => {
  const document = {
    systemPrompt: "你是测试角色。",
    state: "- 空闲",
    tools: [],
    timeline: [],
    topics: [],
    documents: [],
    recent: [{ id: 0, role: "user" as const, text: "上一句", time: "2026-12-10 09:00:00" }],
    transient: [],
    userMessage: renderUserTurn({ text: "这一句", time: "2026-12-10 09:10:00" }),
  };
  const frame = createContextFrame(document);
  assert.deepEqual(digestFromMarkdown(renderExperience(document)), frame.digest);

  // 结构被破坏时明确报错，而不是算出一个假指纹
  assert.throws(() => digestFromMarkdown("<!--_msg_0_-->\n\n只有一块"), /锚点数异常/);
});

test("公共前缀块数：追加过程消息不影响前缀", () => {
  const four = digestOf(["a", "b", "c", "d"]);
  const six = digestOf(["a", "b", "c", "d", "e", "f"]);
  assert.equal(commonPrefixBlocks(four, four), 4);
  assert.equal(commonPrefixBlocks(four, six), 4);
  assert.equal(commonPrefixBlocks(six, four), 4);
  assert.equal(commonPrefixBlocks(digestOf(["a", "b", "x", "d"]), four), 2);
});

test("文档 ↔ 请求比较：工具轮多出的消息单独计数", () => {
  const documentDigest = digestOf(["系统", "历史", "状态", "本轮"]);
  const withTools = digestOf(["系统", "历史", "状态", "本轮", "工具调用", "工具结果"]);
  const comparison = compareDocumentToRequest(documentDigest, withTools);
  assert.equal(comparison.same, false);
  assert.equal(comparison.matchedBlocks, 4);
  assert.equal(comparison.extraMessages, 2);
  assert.equal(comparison.staleBlocks, 0);
  assert.match(comparison.explanation, /多出 2 条本轮过程消息/);

  const identical = compareDocumentToRequest(documentDigest, documentDigest);
  assert.equal(identical.same, true);
  assert.equal(identical.explanation, "文档与请求逐块一致");
});

test("文档 ↔ 请求比较：文档被改过时指出是哪一块", () => {
  const documentDigest = digestOf(["系统", "改过的历史", "状态", "本轮"]);
  const requestDigest = digestOf(["系统", "历史", "状态", "本轮"]);
  const comparison = compareDocumentToRequest(documentDigest, requestDigest);
  assert.equal(comparison.same, false);
  assert.equal(comparison.matchedBlocks, 1);
  assert.deepEqual(comparison.changedBlocks, [1]);
  assert.match(comparison.explanation, /变化的块：1/);

  const stale = compareDocumentToRequest(digestOf(["a", "b", "c", "d", "旧块"]), digestOf(["a", "b", "c", "d"]));
  assert.equal(stale.staleBlocks, 1);
  assert.match(stale.explanation, /文档比请求多 1 块/);
});

test("缓存归因：按前缀块判断，块 1 变了只剩块 0 可复用", () => {
  const previous = digestOf(["系统", "历史 v1", "状态", "上一次"]);
  const current = digestOf(["系统", "历史 v2", "状态", "这一次"]);
  const attribution = attributeCache(previous, current);
  assert.equal(attribution.verdict, "prefix-partial");
  assert.equal(attribution.prefixBlocks, 1);
  assert.equal(attribution.stableCharacters, "系统".length);
  assert.match(attribution.note, /从块 1 起变化/);

  const stable = attributeCache(previous, digestOf(["系统", "历史 v1", "状态", "下一次"]));
  assert.equal(stable.verdict, "prefix-partial", "块 3 变了，前 3 块仍可复用");
  assert.equal(stable.prefixBlocks, 3);

  const identical = attributeCache(previous, previous);
  assert.equal(identical.verdict, "prefix-stable");
  assert.match(identical.note, /整段命中/);

  const broken = attributeCache(previous, digestOf(["换了系统提示词", "历史 v1", "状态", "上一次"]));
  assert.equal(broken.verdict, "prefix-broken");
  assert.match(broken.note, /不可能命中/);

  assert.equal(attributeCache(undefined, current).verdict, "unknown");
});

test("审计摘要一行能看出块的角色、字数和指纹", () => {
  const summary = summarizeDigest(digestOf(["系统", "历史"]));
  assert.match(summary, /^块0:system\/2字\/[0-9a-f]{12}/);
  assert.match(summary, /块1:user\/2字\/[0-9a-f]{12}/);
});

function statsDocument() {
  return {
    systemPrompt: "你是测试角色。",
    state: "- 空闲",
    tools: [],
    timeline: [
      {
        level: 1 as const,
        pyramid: "history" as const,
        summaryTime: "2026-12-10 08:10:00",
        sourceTime: [["2026-12-10 08:00:00", "2026-12-10 08:10:00"]] as Array<[string, string]>,
        summary: "一二三四五",
      },
    ],
    topics: [],
    documents: [],
    recent: [
      { id: 0, role: "user" as const, text: "很长的原文。".repeat(10), time: "2026-12-10 09:00:00" },
      { id: 1, role: "assistant" as const, text: "短", time: "2026-12-10 09:00:01" },
    ],
    transient: [],
    userMessage: "继续",
  };
}

test("精简预算：块占比、每条原文、每条摘要都能单独算体积", () => {
  const stats = parseDocumentStats(renderExperience(statsDocument()));
  assert.equal(stats.blocks.length, 5);
  assert.equal(stats.blocks.reduce((sum, block) => sum + block.characters, 0), stats.totalCharacters);
  assert.ok(Math.abs(stats.blocks.reduce((sum, block) => sum + block.share, 0) - 1) < 1e-9);

  assert.equal(stats.recent.count, 2);
  assert.equal(stats.recent.messages[0].time, "2026-12-10 09:00:00");
  assert.equal(stats.recent.messages[0].role, "user");
  assert.ok(stats.recent.messages[0].characters > stats.recent.messages[1].characters, "按条给出体积才能挑出该精简哪条");

  assert.equal(stats.summaries.count, 1);
  assert.deepEqual(stats.summaries.entries.map((entry) => entry.kind), ["L1"]);
  assert.equal(stats.summaries.entries[0].characters, "一二三四五".length);
});

test("精简预算：摘要 JSON 坏了只少统计，不乱报", () => {
  const markdown = renderExperience(statsDocument()).replace(/```json[\s\S]*?```/, "```json\n{坏的\n```");
  const stats = parseDocumentStats(markdown);
  assert.equal(stats.summaries.count, 0);
  assert.equal(stats.recent.count, 2);
});
