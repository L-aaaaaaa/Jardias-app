import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExperienceDocument } from "../src/data-shape/experience.ts";
import type { HistoryMessage } from "../src/data-shape/message.ts";
import { assembleMessages } from "../src/experience/assemble-messages.ts";
import { renderExperience, splitMessages } from "../src/experience/render-experience.ts";

function emptyDocument(): ExperienceDocument {
  return {
    systemPrompt: "",
    state: "",
    timeline: [],
    topics: [],
    documents: [],
    recent: [],
    transient: [],
    userMessage: null,
  };
}

const sampleRecent: HistoryMessage[] = [
  { id: 0, role: "user", text: "测试对话 1", time: "2026-07-29 22:43:55" },
  { id: 1, role: "assistant", text: "连接正常", time: "2026-07-29 22:44:11" },
];

test("空文档：五块齐全，空 section 渲染占位", () => {
  const markdown = renderExperience(emptyDocument());
  assert.match(markdown, /<!--_msg_0_-->/);
  assert.match(markdown, /<!--_msg_4_-->/);
  assert.match(markdown, /## 摘要/);
  assert.match(markdown, /## 近期对话原文/);
  assert.match(markdown, /（等待用户输入）/);
  assert.match(markdown, /## 近期对话原文/);
  // 摘要区 + 原文区 + 块 2 临时工具
  assert.equal((markdown.match(/（暂无）/g) ?? []).length, 4);
  assert.match(markdown, /（暂无状态数据）/);
  assert.match(markdown, /# 临时工具/);
  assert.equal(splitMessages(markdown).length, 5);
});

test("渲染是纯函数：同一文档两次渲染字节一致", () => {
  const document: ExperienceDocument = {
    ...emptyDocument(),
    systemPrompt: "你是测试员",
    recent: sampleRecent,
    userMessage: "你好",
  };
  assert.equal(renderExperience(document), renderExperience(document));
});

test("块 1 摘要区用参考实现的字段名（start_time/end_time/detail/time_ranges）", () => {
  const document: ExperienceDocument = {
    ...emptyDocument(),
    timeline: [
      {
        level: 1,
        pyramid: "history",
        summaryTime: "2026-07-29 22:44:17",
        sourceTime: [["2026-07-29 22:43:55", "2026-07-29 22:44:11"]],
        summary: "用户连续发了两轮测试对话，助理均确认收到。",
      },
    ],
  };
  const markdown = renderExperience(document);
  assert.match(markdown, /"start_time": "2026-07-29 22:43:55"/);
  assert.match(markdown, /"end_time": "2026-07-29 22:44:11"/);
  assert.match(markdown, /"time_ranges": \[/);
  assert.match(markdown, /"detail": "用户连续发了两轮测试对话/);
});

test("原文区按 ### [时间戳] role 渲染，内含反引号时升级围栏", () => {
  const document: ExperienceDocument = {
    ...emptyDocument(),
    recent: [
      { id: 0, role: "user", text: "看看这段代码", time: "2026-07-29 22:43:55" },
      { id: 1, role: "assistant", text: "```ts\nconst a = 1\n```", time: "2026-07-29 22:44:11" },
    ],
  };
  const markdown = renderExperience(document);
  assert.match(markdown, /### \[2026-07-29 22:43:55\] user/);
  assert.match(markdown, /````text/);
});

test("五条 message 的角色映射：系统 + 四个 user；临时工具与状态在历史之后", () => {
  const markdown = renderExperience({ ...emptyDocument(), userMessage: "本轮输入" });
  const messages = assembleMessages(markdown);
  assert.equal(messages.length, 5);
  assert.deepEqual(
    messages.map((message) => message.role),
    ["system", "user", "user", "user", "user"],
  );
  assert.match(messages[1].content, /# 历史/);
  assert.match(messages[2].content, /# 临时工具/);
  assert.match(messages[3].content, /# 状态/);
  assert.match(messages[4].content, /本轮输入/);
});

test("状态真的进入模型消息，并且排在近期历史之后", () => {
  const document: ExperienceDocument = {
    ...emptyDocument(),
    state: "- 正在做状态注入测试\n- 下一步补断言",
    recent: [
      { id: 0, role: "user", text: "先看历史", time: "2026-12-09 10:00:00" },
      { id: 1, role: "assistant", text: "历史已读", time: "2026-12-09 10:00:01" },
    ],
    userMessage: "继续",
  };
  const messages = assembleMessages(renderExperience(document));
  assert.match(messages[1].content, /# 历史[\s\S]*先看历史[\s\S]*历史已读/);
  assert.match(messages[2].content, /# 临时工具/);
  assert.match(messages[3].content, /# 状态[\s\S]*正在做状态注入测试/);
  assert.equal(messages[3].role, "user");
  assert.match(messages[4].content, /继续/);
});

test("锚点数不等于五时 splitMessages 报错", () => {
  assert.throws(() => splitMessages("<!--_msg_0_-->\n\n只有一块"), /锚点数异常/);
});










test("块 1：话题摘要条目带 topic_label 与 range_msg_indices", () => {
  const document: ExperienceDocument = {
    ...emptyDocument(),
    topics: [
      {
        level: 1,
        pyramid: "topic",
        summaryTime: "2026-12-08 08:03:32",
        sourceTime: [["2026-12-08 08:02:06", "2026-12-08 08:03:13"]],
        summary: "与角色2 讨论价值本质，达成六条共识。",
        id: "T-20261208080332",
        topicLabel: "价值本质讨论",
        userTurns: 2,
        messageCount: 11,
        msgIndices: [60, 70],
      },
    ],
  };
  const markdown = renderExperience(document);
  assert.match(markdown, /"id": "T-20261208080332"/);
  assert.match(markdown, /"topic_label": "价值本质讨论"/);
  assert.match(markdown, /"range_msg_indices": \[\s*\[\s*60,\s*70\s*\]\s*\]/);
  assert.doesNotMatch(markdown, /"level": 1[\s\S]*T-20261208080332/);
});
