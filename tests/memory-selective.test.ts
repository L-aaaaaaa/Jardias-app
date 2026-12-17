import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempCharacterDirectory } from "./support/temp-character.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createExperienceService } from "../src/plugins/experience-plugin.ts";

/**
 * C2：选择性归档集成测试。
 *
 * 同一角色里两条互不相干的消息（A 小说、B 散文），只用
 * `archive_recent_talk` 归档 A 的时间区间，必须满足：
 *   - B 的原文仍留在块 1 原文区（recent）；
 *   - A 被话题摘要索引（topics 里有这条话题）；
 *   - B 的唯一句不出现在话题 summary 与 evidence 里；
 *   - 之后再归档 B，生成的话题条目与 A 不撞 id。
 *
 * 走的是真实的服务装配（createExperienceService + RoundController + TopicService），
 * 只有 IPU 换成 fake，所以能覆盖「工具 → controller → topic」这条链。
 */

const NOVEL_LINE = "小说《雾港》里唯一的那句：灯塔在第七夜熄灭了，守塔人听见海里有钟声。";
const ESSAY_LINE = "散文《菜畦》里唯一的那句：母亲把最后一捧豌豆埋进土里，说等雨。";
const NOVEL_SENTENCE = "灯塔在第七夜熄灭了，守塔人听见海里有钟声";
const ESSAY_SENTENCE = "母亲把最后一捧豌豆埋进土里，说等雨";

// distill 的压缩比校验按「原文长度 × 压缩比」定上限（话题还有 min(320, max(80, 原文×2)) 的短文本地板），
// 所以正文写足长度，让摘要长度门槛不干扰对归档语义的断言。
const NOVEL_SOURCE = [
  "用户提到自己正在写的长篇小说《雾港》，说这是一部讲灯塔与渔村的作品。",
  "他给出了小说里最核心的一句：灯塔在第七夜熄灭了，守塔人听见海里有钟声。",
  "他说这句话是全书的锚点，后面的所有章节都要围着它打转。",
  "他还在琢磨守塔人的名字、第七夜之前发生了什么、钟声来自哪里。",
  "这些都属于小说创作这条线，与散文那一条没有任何交集。",
].join("\n");

const ESSAY_SOURCE = [
  "用户随后聊到另一件事：他正在写的一组散文，其中一篇叫《菜畦》。",
  "这篇散文里最满意的一句是：母亲把最后一捧豌豆埋进土里，说等雨。",
  "他说散文这条线写的是日常与家务，和前面的小说完全是两回事。",
  "他希望这两条线在记忆里各自归档，不要互相污染。",
  "所以他要求只归档小说那一段，把散文这段原文留在上下文里继续聊。",
].join("\n");

const NOVEL_SUMMARY =
  "小说话题索引：用户在创作长篇小说《雾港》，核心句子是灯塔在第七夜熄灭、守塔人听见海里钟声，"
  + "后续章节都要围绕这个锚点展开，目前还在推敲守塔人的来历与钟声的来源。";

const ESSAY_SUMMARY =
  "散文话题索引：用户在写一组日常散文，其中《菜畦》里最满意的一句是母亲把最后一捧豌豆埋进土里说等雨，"
  + "这条线写家务与日常，与小说创作无关。";

/** 时间戳必须可分辨：话题归档按闭区间取消息，两条消息不能落在同一秒。 */
const NOVEL_AT = "2026-12-09 10:00:00";
const NOVEL_RANGE: [string, string] = ["2026-12-09 10:00:00", "2026-12-09 10:00:00"];
const ESSAY_AT = "2026-12-09 10:05:00";
const ESSAY_RANGE: [string, string] = ["2026-12-09 10:05:00", "2026-12-09 10:05:00"];

function createFixture(summaries: string[]) {
  const directory = tempCharacterDirectory("jardias3-memory-selective-");
  const ipu = createFakeIPU(summaries);
  const service = createExperienceService({
    characterDirectory: directory,
    policy: { ...DEFAULT_POLICY, compressionRatio: 0.5 },
    ipu,
    clock: createSteppingClock("2026-12-09 10:00:00"),
    systemPrompt: "你是测试员。",
  });
  // 直接追加历史，不走 runTurn：这样时间戳完全可控，也不会额外消耗 IPU 响应。
  service.appendMessage({ role: "user", text: NOVEL_SOURCE, time: NOVEL_AT });
  service.appendMessage({ role: "user", text: ESSAY_SOURCE, time: ESSAY_AT });
  return { directory, service, ipu };
}

test("只归档 A：B 原文留在 recent，A 进话题索引，B 不进摘要", async () => {
  const fixture = createFixture([NOVEL_SUMMARY]);
  const outcome = await fixture.service.archiveTopic({
    label: "雾港小说",
    timeRanges: [NOVEL_RANGE],
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.ok ? outcome.entries.length : 0, 1);
  assert.equal(outcome.ok ? outcome.entries[0].topicLabel : "", "雾港小说");

  const document = fixture.service.document({ systemPrompt: "你是测试员。" });

  // 1) A 被话题摘要索引：topics 里有这条，且 sourceTime 就是 A 的区间
  assert.equal(document.topics.length, 1);
  assert.equal(document.topics[0].topicLabel, "雾港小说");
  assert.deepEqual(document.topics[0].sourceTime, [NOVEL_RANGE]);

  // 2) 话题摘要不进时间线
  assert.equal(document.timeline.length, 0);

  // 3) B 的原文仍在 recent；A 的原文也在 recent（话题归档不删原文）
  const recentTexts = document.recent.map((message) => message.text);
  assert.equal(recentTexts.some((text) => text.includes(ESSAY_SENTENCE)), true, "B 原文必须留在 recent");
  assert.equal(recentTexts.some((text) => text.includes(NOVEL_SENTENCE)), true, "话题归档不删原文，A 也应仍在 recent");

  // 4) B 的唯一句不得出现在话题 summary 与 evidence 里
  const topic = document.topics[0];
  assert.equal(topic.summary.includes(ESSAY_SENTENCE), false, "B 的内容不能混进话题总述");
  for (const item of topic.evidence ?? []) {
    assert.equal(item.summary.includes(ESSAY_SENTENCE), false, "B 的内容不能混进 evidence");
  }
  // 而 A 的内容确实进了话题索引
  assert.equal(topic.summary, NOVEL_SUMMARY);
  assert.equal(topic.evidence?.length, 1);
  assert.deepEqual(topic.evidence?.[0].timeRange, NOVEL_RANGE);
});

test("再归档 B：与 A 各占一条，id 不撞车，内容丰富度互不串门", async () => {
  const fixture = createFixture([NOVEL_SUMMARY, ESSAY_SUMMARY]);
  const first = await fixture.service.archiveTopic({ label: "雾港小说", timeRanges: [NOVEL_RANGE] });
  assert.equal(first.ok, true);
  const novelId = first.ok ? first.entries[0].id : undefined;

  const second = await fixture.service.archiveTopic({ label: "菜畦散文", timeRanges: [ESSAY_RANGE] });
  assert.equal(second.ok, true);
  const essayId = second.ok ? second.entries[0].id : undefined;

  assert.equal(typeof novelId, "string");
  assert.equal(typeof essayId, "string");
  assert.notEqual(novelId, essayId, "两条话题的 canonical id 不能相同");

  const document = fixture.service.document({ systemPrompt: "你是测试员。" });
  assert.equal(document.topics.length, 2, "两个标签各一条，互不合并");

  const novel = document.topics.find((entry) => entry.topicLabel === "雾港小说");
  const essay = document.topics.find((entry) => entry.topicLabel === "菜畦散文");
  assert.ok(novel);
  assert.ok(essay);

  // 各自只覆盖自己的区间
  assert.deepEqual(novel.sourceTime, [NOVEL_RANGE]);
  assert.deepEqual(essay.sourceTime, [ESSAY_RANGE]);

  // 内容不交叉
  assert.equal(novel.summary.includes(ESSAY_SENTENCE), false);
  assert.equal(essay.summary.includes(NOVEL_SENTENCE), false);
  for (const item of novel.evidence ?? []) assert.equal(item.summary.includes(ESSAY_SENTENCE), false);
  for (const item of essay.evidence ?? []) assert.equal(item.summary.includes(NOVEL_SENTENCE), false);

  // 原文区两条都在（话题归档从不删原文）
  const recentTexts = document.recent.map((message) => message.text);
  assert.equal(recentTexts.some((text) => text.includes(NOVEL_SENTENCE)), true);
  assert.equal(recentTexts.some((text) => text.includes(ESSAY_SENTENCE)), true);

  // 落盘层：两个独立文件，各自只有一条 L1
  assert.deepEqual(fixture.service.topicSummaries().length, 2);
});

test("同一标签重复归档 A 两次：仍是 1 条 canonical，id 与 evidence 链稳定", async () => {
  // canonical 每次归档会做「本次增量 + 旧总述重提炼」两次 distill，两次归档需要 4 个响应。
  const fixture = createFixture([NOVEL_SUMMARY, NOVEL_SUMMARY, NOVEL_SUMMARY, NOVEL_SUMMARY]);
  const first = await fixture.service.archiveTopic({ label: "雾港小说", timeRanges: [NOVEL_RANGE] });
  assert.equal(first.ok, true);
  const canonicalId = first.ok ? first.entries[0].id : undefined;

  // 同一区间再归档一次（模拟误操作重试）：不应新建第二条
  const again = await fixture.service.archiveTopic({ label: "雾港小说", timeRanges: [NOVEL_RANGE] });
  assert.equal(again.ok, true, again.ok ? "" : again.error);
  assert.equal(again.ok ? again.entries[0].id : undefined, canonicalId, "canonical id 必须保持不变");

  const topics = fixture.service.topicSummaries();
  assert.equal(topics.length, 1, "同一标签只有一条话题摘要");
  assert.equal(topics[0].evidence?.length, 2, "两次归档各留一条 evidence");

  // 原文区不受影响
  const document = fixture.service.document({ systemPrompt: "你是测试员。" });
  assert.equal(document.recent.some((message) => message.text.includes(ESSAY_SENTENCE)), true);
});
