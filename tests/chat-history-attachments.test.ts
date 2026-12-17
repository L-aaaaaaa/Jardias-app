import assert from "node:assert/strict";
import { test } from "node:test";
import type { HistoryMessage, MessageAttachment } from "../src/data-shape/message.ts";
import { createChatService } from "../src/server/chat.ts";
import type { CharacterReader } from "../src/server/characters.ts";
import type { ExperienceService, TurnInput } from "../src/plugins/experience-plugin.ts";
import { renderRecentMessage } from "../src/experience/render-experience.ts";
import type { SummaryEntry } from "../src/data-shape/summary.ts";
import type { ExperienceDocument } from "../src/data-shape/experience.ts";
import { createContextFrame } from "../src/experience/context-frame.ts";
import type { IPU, IPURequest } from "../src/ipu/ipu.ts";

function attachment(id: string, mime: string): MessageAttachment {
  return { id, mime, bytes: 1 };
}

function imageMessage(id: number, attachments: MessageAttachment[]): HistoryMessage {
  return { id, role: "user", text: `第 ${id} 条`, time: `2026-12-0${id} 10:00:00`, attachments };
}

function frameFor(history: HistoryMessage[]) {
  const document: ExperienceDocument = {
    systemPrompt: "系统提示",
    state: "",
    tools: [],
    timeline: [],
    topics: [],
    documents: [],
    recent: history,
    transient: [],
    userMessage: "继续",
  };
  return createContextFrame(document);
}

function recordingIpu(requests: IPURequest[]): IPU {
  return {
    async complete() {
      return "好的";
    },
    async streamText(request) {
      requests.push(request);
      return "好的";
    },
  };
}

function historyImageUrls(request: IPURequest): string[] {
  const history = request.messages.find((message) => message.content.startsWith("# 历史"));
  return (history?.parts ?? []).filter((part) => part.type === "image").map((part) => part.url);
}

function makeChat(options: {
  history: HistoryMessage[];
  project?: (attachments: MessageAttachment[]) => { images: string[]; videos: string[] };
  limits?: { images?: number; videos?: number };
  summaries?: SummaryEntry[];
  frame?: ReturnType<typeof createContextFrame>;
  ipu?: IPU;
}) {
  const captured: TurnInput[] = [];
  const experience = {
    summaries: () => options.summaries ?? [],
    async runTurn(input: TurnInput) {
      captured.push(input);
      if (options.frame && input.generate) await input.generate(options.frame);
      return {
        reply: "好的",
        archived: 0,
        reasoning: "",
        usage: { inputIcp: 1, reasoningIcp: 0, answerIcp: 1, totalIcp: 2 },
      };
    },
  } as unknown as ExperienceService;
  const reader = {
    list: () => [],
    experience: () => ({ markdown: "", stats: {} }),
    history: () => options.history,
    systemPrompt: () => "系统提示",
  } as unknown as CharacterReader;
  const chat = createChatService({
    reader,
    experienceOf: () => experience,
    systemPromptFor: () => "系统提示",
    ...(options.ipu ? { ipu: options.ipu } : {}),
    ...(options.project ? { projectHistoryAttachments: options.project } : {}),
    ...(options.limits ? { historyAttachmentLimits: options.limits } : {}),
  });
  return { chat, captured };
}

test("历史附件重投影：只用当前未归档历史，按预算并保持时间顺序", async () => {
  const history: HistoryMessage[] = [
    imageMessage(1, [attachment("a1", "image/png")]),
    imageMessage(2, [attachment("a2", "image/jpeg")]),
    { id: 3, role: "assistant", text: "收到", time: "2026-12-03 10:00:00" },
    imageMessage(4, [attachment("a3", "image/webp")]),
    imageMessage(5, [attachment("v1", "video/mp4")]),
    imageMessage(6, [attachment("a4", "image/png")]),
    imageMessage(7, [attachment("a5", "image/png")]),
  ];
  const requests: IPURequest[] = [];
  const { chat, captured } = makeChat({
    history,
    project: (attachments) => ({
      images: attachments.filter((item) => item.mime.startsWith("image/")).map((item) => `data:${item.id}`),
      videos: attachments.filter((item) => item.mime.startsWith("video/")).map((item) => `data:${item.id}`),
    }),
    frame: frameFor(history),
    ipu: recordingIpu(requests),
  });
  const result = await chat.send({ name: "角色", text: "继续" });
  assert.equal(result.ok, true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].images, undefined);
  assert.equal(captured[0].videos, undefined);
  assert.deepEqual(historyImageUrls(requests[0]!), ["data:a2", "data:a3", "data:a4", "data:a5"]);
});

test("历史附件重投影：历史图放回历史消息，当前轮图片只留在当前输入", async () => {
  const requests: IPURequest[] = [];
  const { chat, captured } = makeChat({
    history: [imageMessage(1, [attachment("old", "image/png")])],
    project: (attachments) => ({
      images: attachments.map((item) => `data:${item.id}`),
      videos: [],
    }),
    frame: frameFor([imageMessage(1, [attachment("old", "image/png")])]),
    ipu: recordingIpu(requests),
  });
  await chat.send({ name: "角色", text: "这张呢", images: ["data:current"] });
  assert.deepEqual(captured[0].images, ["data:current"]);
  assert.deepEqual(historyImageUrls(requests[0]!), ["data:old"]);

  const empty = makeChat({ history: [] });
  await empty.chat.send({ name: "角色", text: "纯文字" });
  assert.equal(empty.captured[0].images, undefined);
  assert.equal(empty.captured[0].videos, undefined);
});

test("历史附件重投影：已被摘要覆盖的旧截图不再重放", async () => {
  const history: HistoryMessage[] = [
    imageMessage(1, [attachment("old", "image/png")]),
    ...Array.from({ length: 8 }, (_, index) => ({
      id: index + 2,
      role: "assistant" as const,
      text: `之后第 ${index + 1} 条`,
      time: `2026-12-08 10:0${index}:00`,
    })),
  ];
  const summary: SummaryEntry = {
    id: "summary-old-image",
    level: 1,
    pyramid: "history",
    summary: "旧对话已归档",
    summaryTime: "2026-12-08 12:00:00",
    sourceTime: [["2026-12-01 10:00:00", "2026-12-01 10:00:01"]],
  };
  const requests: IPURequest[] = [];
  const { chat, captured } = makeChat({
    history,
    summaries: [summary],
    project: (attachments) => ({
      images: attachments.map((item) => `data:${item.id}`),
      videos: [],
    }),
    frame: frameFor(history),
    ipu: recordingIpu(requests),
  });
  await chat.send({ name: "角色", text: "你好" });
  assert.equal(captured[0].images, undefined);
  assert.deepEqual(historyImageUrls(requests[0]!), []);
});

test("历史附件重投影：投影失败不影响这一轮", async () => {
  const { chat, captured } = makeChat({
    history: [imageMessage(1, [attachment("bad", "image/png")])],
    project: () => {
      throw new Error("资料库读不到");
    },
  });
  const result = await chat.send({ name: "角色", text: "继续", images: ["data:current"] });
  assert.equal(result.ok, true);
  assert.deepEqual(captured[0].images, ["data:current"]);
});

test("渲染近期原文：附件只标注数量，不塞内容", () => {
  const rendered = renderRecentMessage({
    role: "user",
    text: "看图",
    time: "2026-12-08 10:00:00",
    attachments: [{ mime: "image/png" }, { mime: "video/mp4" }, { mime: "application/pdf" }],
  });
  assert.match(rendered, /\[附件：图片 1 张、视频 1 段、文件 1 个\]/);
  assert.doesNotMatch(rendered, /data:/);
});

test("历史附件重投影：超过协议上限的图片/视频直接跳过", async () => {
  const history: HistoryMessage[] = [
    {
      id: 1,
      role: "user",
      text: "大图",
      time: "2026-12-08 10:00:00",
      attachments: [
        { id: "huge", mime: "image/png", bytes: 11 * 1024 * 1024 },
        { id: "ok", mime: "image/png", bytes: 9 * 1024 * 1024 },
        { id: "bigvideo", mime: "video/mp4", bytes: 51 * 1024 * 1024 },
      ],
    },
  ];
  const requests: IPURequest[] = [];
  const { chat, captured } = makeChat({
    history,
    project: (attachments) => ({
      images: attachments.filter((item) => item.mime.startsWith("image/")).map((item) => `data:${item.id}`),
      videos: attachments.filter((item) => item.mime.startsWith("video/")).map((item) => `data:${item.id}`),
    }),
    frame: frameFor(history),
    ipu: recordingIpu(requests),
  });
  await chat.send({ name: "角色", text: "看看" });
  assert.equal(captured[0].images, undefined);
  assert.equal(captured[0].videos, undefined);
  assert.deepEqual(historyImageUrls(requests[0]!), ["data:ok"]);
});
