import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { mergeRanges, toEpochSeconds } from "../src/data-shape/time.ts";
import type { TimeRange } from "../src/data-shape/time.ts";
import { createHistoryStore } from "../src/experience/history-store.ts";
import { createLayerStore } from "../src/experience/layer-store.ts";
import { createTopicService, sanitizeTopicSummary } from "../src/experience/topic.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";

/**
 * 话题 canonical 摘要：同一个 label 反复归档只维护一条 L1，
 * 每次追加留一条 evidence，sourceTime 合并成多段。
 */

// distill 的压缩比校验：短原文（< 5000 字）最低要求 80 字，
// 所以假 ipu 的每条响应都给足长度，避免被判定为"摘要过短"。
const SUMMARY_A =
  "第一段讨论：用户说明正在做话题 canonical 摘要改造，要求同一标签只保留一条 L1，"
  + "并把每次追加的摘要作为证据链保存下来，便于回溯总述的来源。";
const SUMMARY_B =
  "第二段讨论：确认 canonical 覆盖写属于 append-only 不变量的受控例外，"
  + "只允许同 id 覆盖，不允许删除或改名，因此历史 id 始终可以被引用。";
const SUMMARY_MERGED =
  "合并总述：本话题分两次归档，第一次确立 canonical 语义，第二次补上覆盖写与证据链的边界，"
  + "两次的目标一致——同一话题只维护一条可长期增长的总述，同时保留每次追加的原始证据。";
const SUMMARY_OTHER =
  "另一个话题：与 canonical 改造无关的独立内容，用来验证不同标签之间互不干扰，"
  + "各自维护自己的一条 L1 与自己的证据链。";

const FIRST_RANGE: TimeRange = ["2026-07-12 10:01:00", "2026-07-12 10:01:30"];
const SECOND_RANGE: TimeRange = ["2026-07-12 10:03:00", "2026-07-12 10:03:30"];

// distillSummary 的上限是「原文长度 × 压缩比」（0.33），短原文还有一道
// min(320, 原文长度) 的下限；也就是说原文 22 字时上限只有 22 字左右，
// 假 ipu 的 75 字响应会被正确判为"未压缩"。所以夹具原文必须写足长度
// （这里每段约 400 字，上限约 130 字），让测试校验的是 canonical 逻辑本身，
// 而不是摘要长度门槛。**不要为了迁就夹具去放宽实现里的校验。**
const SOURCE_A = [
  "用户先说明了这次改造的目标：话题金字塔目前每次归档都会新建一条 L1，",
  "同一个话题聊两次就会留下两条索引，时间越久越难看出\"这个话题到底谈了什么\"。",
  "他希望改成 canonical 形态——一个话题标签只维护一条 L1，把所有增量都并进同一条里，",
  "这样块 1 的话题区永远只有一条总述，模型读到的是一份持续生长的摘要，而不是一堆碎片。",
  "接着他明确了第二次归档时的处理要求：保留原有条目的 id 不变，",
  "因为 id 已经被压缩台账（compression_log）引用，改名会让追溯断链；",
  "sourceTime 需要把新旧两段区间合并起来，而不是覆盖成最新的那一段；",
  "userTurns 与 messageCount 要累加，反映这条 canonical 实际覆盖的总量。",
  "他还要求每次追加都留下一条证据（evidence），记录这次新增部分的摘要与时间区间，",
  "以便日后回答\"这条总述是从哪几次对话推出来的\"，而不是只能看到一层被反复覆盖的结果。",
  "最后他强调：不要动 recall_topic，不要做同一条消息内的切分，改动范围必须收敛。",
].join("\n");
const SOURCE_B = [
  "第二轮讨论集中在 canonical 覆盖写的边界上：它是对 layer-store 那段",
  "\"摘要只追加、不删除\"不变量的一个受控例外，因此必须有明确的约束条件。",
  "约束一：只允许同一个 id 覆盖写，也就是文件名不变、内容替换，",
  "不允许删除文件，也不允许改名；这样一来历史 id 始终可以被引用，追溯不会断。",
  "约束二：例外只开放给话题金字塔，时间线金字塔仍然严格 append-only，",
  "因为时间线的 id 带时间戳，天然不会重复，没有覆盖的需求。",
  "约束三：重提炼总述时如果失败，必须直接返回错误、保持原文件不动，",
  "绝不能静默写回一条只含新内容的摘要——那等于把旧信息丢掉，比报错糟糕得多。",
  "讨论还确认了 canonical 的 summaryTime 保留首次建立时刻，",
  "这样整条摘要按话题起点排序是稳定的，不会因为追加归档而跳到时间轴末尾。",
].join("\n");
const SOURCE_OTHER = [
  "这一段属于另一个话题，和 canonical 改造没有任何关系，只是用来验证不同标签之间互不干扰。",
  "内容包括一些日常生活描述：早上跑步的配速、午后游泳的距离、晚上读的一本书，",
  "以及同朋友聊天时提到的一些零散想法，比如周末去哪里、下个月要不要换一个书桌。",
  "它存在的唯一目的是让测试能够断言：两个不同的 label 各自维护自己的一条 L1，",
  "各自拥有自己的一条 evidence，生成的 canonical id 不会撞车，目录里会出现两个独立文件。",
  "如果实现里不小心把不同标签的摘要写进了同一个文件，或者复用了同一个 id，",
  "这条用例就会失败，从而把问题暴露出来。",
].join("\n");

function createFixture(responses: string[]) {
  const directory = mkdtempSync(join(tmpdir(), "jardias3-topic-canonical-"));
  const summariesDirectory = join(directory, "summaries");
  const clock = createSteppingClock("2026-07-12 10:00:00");
  const ipu = createFakeIPU(responses);
  const topicService = createTopicService({
    directory: summariesDirectory,
    ipu,
    clock,
    compressionRatio: 0.33,
    levelThreshold: 2,
    maxLevel: 3,
  });
  const storeFor = (label: string) =>
    createLayerStore({ directory: summariesDirectory, pyramid: "topic", topicLabel: label });
  return { directory, summariesDirectory, clock, ipu, topicService, storeFor };
}

test("同一 label 连续归档两次，只保留 1 条 L1", async () => {
  const fixture = createFixture([SUMMARY_A, SUMMARY_B, SUMMARY_MERGED]);
  const first = await fixture.topicService.archive({
    label: "canonical话题",
    sourceText: SOURCE_A,
    sourceTime: [FIRST_RANGE],
  });
  assert.equal(first.ok, true);
  const canonicalId = first.ok ? first.entries[0].id : undefined;
  assert.equal(typeof canonicalId, "string");

  const second = await fixture.topicService.archive({
    label: "canonical话题",
    sourceText: SOURCE_B,
    sourceTime: [SECOND_RANGE],
  });
  assert.equal(second.ok, true);

  const store = fixture.storeFor("canonical话题");
  assert.equal(store.read(1).length, 1, "同一 label 在 L1 只能有一条 canonical");

  // 目录里也只能有一个文件（同 id 覆盖写，不是新增）
  const levelDirectory = join(fixture.summariesDirectory, "L1");
  const files = readdirSync(levelDirectory).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 1);
  assert.equal(files[0], `${canonicalId}.json`);
});

test("evidence 有 2 条且时间戳不同，summary 是本次新增部分的摘要", async () => {
  const fixture = createFixture([SUMMARY_A, SUMMARY_B, SUMMARY_MERGED]);
  await fixture.topicService.archive({
    label: "canonical话题",
    sourceText: SOURCE_A,
    sourceTime: [FIRST_RANGE],
  });
  await fixture.topicService.archive({
    label: "canonical话题",
    sourceText: SOURCE_B,
    sourceTime: [SECOND_RANGE],
  });

  const entry = fixture.storeFor("canonical话题").read(1)[0];
  const evidence = entry.evidence ?? [];
  assert.equal(evidence.length, 2, "每次追加留一条 evidence");
  assert.notEqual(evidence[0].at, evidence[1].at, "两条 evidence 的时间戳必须不同");
  // evidence.summary 是"本次新增部分"的摘要，不是合并后的总述
  assert.equal(evidence[0].summary, SUMMARY_A);
  assert.equal(evidence[1].summary, SUMMARY_B);
  // 区间各自对应本次归档
  assert.deepEqual(evidence[0].timeRange, FIRST_RANGE);
  assert.deepEqual(evidence[1].timeRange, SECOND_RANGE);
  // canonical 的 summary 是重提炼后的总述，不是最后一次的增量摘要
  assert.equal(entry.summary, SUMMARY_MERGED);
});

test("sourceTime 包含两段，计数累加，id 保持不变", async () => {
  const fixture = createFixture([SUMMARY_A, SUMMARY_B, SUMMARY_MERGED]);
  const first = await fixture.topicService.archive({
    label: "canonical话题",
    sourceText: SOURCE_A,
    sourceTime: [FIRST_RANGE],
    userTurns: 1,
    messageCount: 2,
    msgIndices: [0, 1],
  });
  const canonicalId = first.ok ? first.entries[0].id : undefined;

  const second = await fixture.topicService.archive({
    label: "canonical话题",
    sourceText: SOURCE_B,
    sourceTime: [SECOND_RANGE],
    userTurns: 1,
    messageCount: 2,
    msgIndices: [2, 3],
  });
  assert.equal(second.ok, true);

  const entry = fixture.storeFor("canonical话题").read(1)[0];
  const expected = mergeRanges([FIRST_RANGE, SECOND_RANGE]);
  assert.equal(entry.sourceTime.length, expected.length);
  for (const [index, range] of expected.entries()) {
    assert.equal(toEpochSeconds(entry.sourceTime[index][0]), toEpochSeconds(range[0]));
    assert.equal(toEpochSeconds(entry.sourceTime[index][1]), toEpochSeconds(range[1]));
  }
  assert.equal(entry.userTurns, 2);
  assert.equal(entry.messageCount, 4);
  assert.deepEqual(entry.msgIndices, [0, 3]);
  assert.equal(entry.id, canonicalId, "canonical id 必须保持不变");
  // 返回值里也是这一条合并后的 canonical，controller 写台账用它的 id
  assert.equal(second.ok ? second.entries[0].id : undefined, canonicalId);
});

test("两个不同 label 仍然分开，各一条 L1、各自一条 evidence", async () => {
  const fixture = createFixture([SUMMARY_A, SUMMARY_OTHER]);
  const left = await fixture.topicService.archive({
    label: "话题甲",
    sourceText: "甲的原文。".repeat(50),
    sourceTime: [FIRST_RANGE],
  });
  const right = await fixture.topicService.archive({
    label: "话题乙",
    sourceText: "乙的原文。".repeat(50),
    sourceTime: [SECOND_RANGE],
  });
  assert.equal(left.ok, true);
  assert.equal(right.ok, true);
  assert.notEqual(
    left.ok ? left.entries[0].id : undefined,
    right.ok ? right.entries[0].id : undefined,
    "不同 label 的 canonical id 不能撞车",
  );

  const levelDirectory = join(fixture.summariesDirectory, "L1");
  const files = readdirSync(levelDirectory).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 2, "两个 label 各占一个文件");

  const leftEntry = fixture.storeFor("话题甲").read(1);
  const rightEntry = fixture.storeFor("话题乙").read(1);
  assert.equal(leftEntry.length, 1);
  assert.equal(rightEntry.length, 1);
  assert.equal(leftEntry[0].topicLabel, "话题甲");
  assert.equal(rightEntry[0].topicLabel, "话题乙");
  assert.equal(leftEntry[0].evidence?.length, 1);
  assert.equal(rightEntry[0].evidence?.length, 1);
  assert.deepEqual(fixture.topicService.labels().sort(), ["话题乙", "话题甲"].sort());
});

test("legacy L1 回填：没有 evidence 的旧条目在合并时按每个 sourceTime 段补齐证据", async () => {
  const fixture = createFixture([SUMMARY_A, SUMMARY_MERGED]);
  const levelDirectory = join(fixture.summariesDirectory, "L1");
  // 手工造一个 canonical 之前的旧 L1：两段 sourceTime，没有任何 evidence。
  const legacyId = "T-20260712100000";
  const legacyRanges: TimeRange[] = [FIRST_RANGE, SECOND_RANGE];
  const legacySummary = "旧版话题索引：canonical 之前写入的条目，覆盖两段对话但没有 evidence。";
  mkdirSync(levelDirectory, { recursive: true });
  writeFileSync(
    join(levelDirectory, `${legacyId}.json`),
    `${JSON.stringify({
      level: 1,
      summary_time: "2026-07-12 10:00:00",
      source_time: legacyRanges,
      summary: legacySummary,
      id: legacyId,
      topic_label: "canonical话题",
    }, null, 2)}\n`,
  );
  assert.equal(fixture.storeFor("canonical话题").read(1)[0].evidence, undefined);

  // 再归档同 label 的第三段：应把旧条目两段都补上证据，而不是只补第一段。
  const thirdRange: TimeRange = ["2026-07-12 10:05:00", "2026-07-12 10:05:30"];
  const outcome = await fixture.topicService.archive({
    label: "canonical话题",
    sourceText: SOURCE_A,
    sourceTime: [thirdRange],
  });
  assert.equal(outcome.ok, true);

  const entry = fixture.storeFor("canonical话题").read(1)[0];
  assert.equal(entry.id, legacyId, "canonical id 必须保持旧条目的 id");
  assert.equal(entry.evidence?.length, 3, "两段历史区间各补一条 + 本次一条");

  // 每个 sourceTime 段都有对应证据
  for (const range of entry.sourceTime) {
    const hit = (entry.evidence ?? []).some(
      (item) => toEpochSeconds(item.timeRange[0]) === toEpochSeconds(range[0])
        && toEpochSeconds(item.timeRange[1]) === toEpochSeconds(range[1]),
    );
    assert.equal(hit, true, `sourceTime 段 ${JSON.stringify(range)} 必须有证据`);
  }
  // 补出来的历史证据用旧 summary 与旧 summaryTime
  const backfilled = (entry.evidence ?? []).filter((item) => item.at === "2026-07-12 10:00:00");
  // 测试时钟也停在 10:00:00，所以本次 evidence 的 at 与旧 entry 相同；
  // 这里按区间找本次新增，而不是按 at 区分。
  assert.equal(backfilled.length, 3);
  for (const item of backfilled.filter(
    (item) => toEpochSeconds(item.timeRange[0]) !== toEpochSeconds(thirdRange[0]),
  )) assert.equal(item.summary, legacySummary);
  // 本次新增的 evidence 用的是本次摘要
  const newest = (entry.evidence ?? []).find(
    (item) => toEpochSeconds(item.timeRange[0]) === toEpochSeconds(thirdRange[0])
      && toEpochSeconds(item.timeRange[1]) === toEpochSeconds(thirdRange[1]),
  );
  assert.equal(newest?.summary, SUMMARY_A);
});

test("legacy L1 回填：已有 evidence 不被删除，只补缺失的段", async () => {
  const fixture = createFixture([SUMMARY_A, SUMMARY_MERGED]);
  const levelDirectory = join(fixture.summariesDirectory, "L1");
  const legacyId = "T-20260712100001";
  const keepEvidence = { at: "2026-07-12 10:00:30", time_range: FIRST_RANGE, summary: "第一段的历史证据（应保留）" };
  mkdirSync(levelDirectory, { recursive: true });
  writeFileSync(
    join(levelDirectory, `${legacyId}.json`),
    `${JSON.stringify({
      level: 1,
      summary_time: "2026-07-12 10:00:00",
      // 两段 sourceTime，但只有第一段有 evidence
      source_time: [FIRST_RANGE, SECOND_RANGE],
      summary: "旧版话题索引：覆盖两段，其中一段已有证据。",
      id: legacyId,
      topic_label: "canonical话题",
      evidence: [keepEvidence],
    }, null, 2)}\n`,
  );

  const thirdRange: TimeRange = ["2026-07-12 10:05:00", "2026-07-12 10:05:30"];
  const outcome = await fixture.topicService.archive({
    label: "canonical话题",
    sourceText: SOURCE_A,
    sourceTime: [thirdRange],
  });
  assert.equal(outcome.ok, true);

  const entry = fixture.storeFor("canonical话题").read(1)[0];
  const evidence = entry.evidence ?? [];
  assert.equal(evidence.length, 3);
  // 原有那条一字未改
  assert.equal(evidence[0].at, keepEvidence.at);
  assert.equal(evidence[0].summary, keepEvidence.summary);
  assert.deepEqual(evidence[0].timeRange, FIRST_RANGE);
  // 缺的第二段被补上
  assert.deepEqual(evidence[1].timeRange, SECOND_RANGE);
  assert.equal(evidence[1].at, "2026-07-12 10:00:00");
  assert.equal(evidence[1].summary, "旧版话题索引：覆盖两段，其中一段已有证据。");
});

test("话题总述清洗：去掉应含事实/处理约束/回执/核对，保留事实", () => {
  const raw = [
    "「小说抄写」应含事实：蓝钥匙在第三块砖下；灯塔编号是七号。",
    "处理约束：追加到已有话题，保持原 summary id，不新建第二条。",
    "当前仅见指令，完成回执与核对结果未确认。",
  ].join("");
  const cleaned = sanitizeTopicSummary(raw);
  assert.match(cleaned, /蓝钥匙/);
  assert.match(cleaned, /灯塔编号是七号/);
  assert.doesNotMatch(cleaned, /应含事实/);
  assert.doesNotMatch(cleaned, /处理约束/);
  assert.doesNotMatch(cleaned, /回执/);
  assert.doesNotMatch(cleaned, /核对/);
});

test("canonical 落盘后读回仍带 evidence（序列化不丢字段）", async () => {
  const fixture = createFixture([SUMMARY_A, SUMMARY_B, SUMMARY_MERGED]);
  await fixture.topicService.archive({
    label: "canonical话题",
    sourceText: SOURCE_A,
    sourceTime: [FIRST_RANGE],
  });
  await fixture.topicService.archive({
    label: "canonical话题",
    sourceText: SOURCE_B,
    sourceTime: [SECOND_RANGE],
  });

  const levelDirectory = join(fixture.summariesDirectory, "L1");
  const file = readdirSync(levelDirectory).find((name) => name.endsWith(".json"));
  assert.ok(file);
  const filePath = join(levelDirectory, String(file));
  assert.equal(existsSync(filePath), true);
  const stored = JSON.parse(readFileSync(filePath, "utf8")) as {
    evidence?: Array<{ at: string; time_range: [string, string]; summary: string }>;
  };
  assert.equal(stored.evidence?.length, 2, "evidence 必须真的落盘");
  assert.deepEqual(stored.evidence?.[1].time_range, SECOND_RANGE);

  // 换一个全新的 store 实例（无缓存）读回，确认不是内存残影
  const fresh = createLayerStore({
    directory: fixture.summariesDirectory,
    pyramid: "topic",
    topicLabel: "canonical话题",
  });
  const entry = fresh.read(1)[0];
  assert.equal(entry.evidence?.length, 2);
  assert.deepEqual(entry.evidence?.[1].timeRange, SECOND_RANGE);
});
