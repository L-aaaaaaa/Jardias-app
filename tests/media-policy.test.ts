import assert from "node:assert/strict";
import { test } from "node:test";
import type { HistoryMessage, MessageAttachment } from "../src/data-shape/message.ts";
import type { Logger, LogFields } from "../src/common/logger.ts";
import type { TurnInput } from "../src/plugins/experience-plugin.ts";
import { createChatService } from "../src/server/chat.ts";
import type { ChatServiceOptions } from "../src/server/chat.ts";

const PNG = "data:image/png;base64,";
const MP4 = "data:video/mp4;base64,";

function imageDataUrl(padding = 100): string {
  return `${PNG}${"A".repeat(padding)}`;
}

function attachment(id: string, mime: string, bytes: number, name: string): MessageAttachment {
  return { id, mime, bytes, name, kind: mime.startsWith("image/") ? "image" : "video" };
}

function setup(options: {
  capability?: { images: boolean; videos: boolean };
  history?: HistoryMessage[];
  limits?: { maxImages?: number; maxVideos?: number; maxImageBytes?: number; maxVideoBytes?: number };
  projectHistory?: (attachments: MessageAttachment[]) => { images: string[]; videos: string[] };
}) {
  const calls: TurnInput[] = [];
  const logs: Array<{ event: string; fields: LogFields }> = [];
  const logger: Logger = {
    info: () => {},
    warn: (event, fields) => logs.push({ event, fields: fields ?? {} }),
    error: () => {},
  };
  const reader = {
    list: () => [],
    history: () => options.history ?? [],
    systemPrompt: () => "系统提示",
    experience: () => ({}),
  };
  const experience = {
    runTurn: async (input: TurnInput) => {
      calls.push(input);
      return {
        reply: "好",
        archived: 0,
        reasoning: "",
        usage: { inputIcp: 1, reasoningIcp: 0, answerIcp: 1, totalIcp: 2 },
      };
    },
  };
  const chatOptions = {
    reader,
    experienceOf: () => experience,
    ...(options.capability ? { mediaCapabilitiesFor: () => options.capability! } : {}),
    ...(options.limits ? { mediaLimits: options.limits } : {}),
    ...(options.projectHistory ? { projectHistoryAttachments: options.projectHistory } : {}),
    logger,
  } as unknown as ChatServiceOptions;
  const chat = createChatService(chatOptions);
  return { chat, calls, logs };
}

test("视觉降级：不支持图片/视频时换文字占位并记日志，不静默丢", async () => {
  const image = attachment("a".repeat(64), "image/png", 2048, "图一.png");
  const video = attachment("b".repeat(64), "video/mp4", 4096, "片一.mp4");
  const { chat, calls, logs } = setup({ capability: { images: false, videos: false } });
  const outcome = await chat.send({
    name: "角色",
    text: "看看",
    images: [imageDataUrl()],
    videos: [`${MP4}AAAA`],
    attachments: [image, video],
  });
  assert.equal(outcome.ok, true);
  assert.equal(calls[0].images, undefined);
  assert.equal(calls[0].videos, undefined);
  const notes = calls[0].mediaNotes ?? [];
  assert.equal(notes.length, 2);
  assert.match(notes[0], /图一\.png/);
  assert.match(notes[0], /不支持图片输入/);
  assert.match(notes[1], /片一\.mp4/);
  assert.match(notes[1], /不支持视频输入/);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].event, "media.adjusted");
  assert.equal(logs[0].fields.vision, false);
  assert.equal(logs[0].fields.video, false);
});

test("视觉支持：图片/视频照常发送，不产生占位与日志", async () => {
  const image = attachment("c".repeat(64), "image/png", 1024, "图.png");
  const { chat, calls, logs } = setup({ capability: { images: true, videos: true } });
  await chat.send({
    name: "角色",
    text: "看看",
    images: [imageDataUrl()],
    videos: [`${MP4}AAAA`],
    imageDetail: "high",
    imageMaxLongSidePixel: 1280,
    videoDetail: "low",
    videoFps: 1,
    attachments: [image],
  });
  assert.equal(calls[0].images?.length, 1);
  assert.equal(calls[0].videos?.length, 1);
  assert.equal(calls[0].imageDetail, "high");
  assert.equal(calls[0].imageMaxLongSidePixel, 1280);
  assert.equal(calls[0].videoDetail, "low");
  assert.equal(calls[0].videoFps, 1);
  assert.equal(calls[0].mediaNotes, undefined);
  assert.equal(logs.length, 0);
});

test("预算：图片超过 8 张只保留最近 8 张，并降清晰度、写省略占位", async () => {
  const { chat, calls, logs } = setup({ capability: { images: true, videos: true } });
  const images = Array.from({ length: 12 }, (_, index) => imageDataUrl(100 + index));
  await chat.send({ name: "角色", text: "一批图", images, imageDetail: "high" });
  assert.equal(calls[0].images?.length, 8);
  assert.equal(calls[0].images?.[7], images[11], "保留最近一张");
  assert.equal(calls[0].imageDetail, "low", "图片多时降清晰度");
  assert.ok((calls[0].mediaNotes ?? []).some((note) => note.includes("较早的 4 张图片")));
  assert.ok((calls[0].mediaNotes ?? []).some((note) => note.includes("清晰度已降为 low")));
  assert.equal(logs[0].fields.droppedImages, 4);
});

test("预算：图片总字节超限时从最旧的开始卸载", async () => {
  const { chat, calls } = setup({
    capability: { images: true, videos: true },
    limits: { maxImages: 8, maxImageBytes: 1000, maxVideoBytes: 1000, maxVideos: 2 },
  });
  const images = [imageDataUrl(2000), imageDataUrl(2000), imageDataUrl(400)];
  await chat.send({ name: "角色", text: "大图", images });
  assert.equal(calls[0].images?.length, 1, "只留下最后一张能装下的");
  assert.equal(calls[0].images?.[0], images[2]);
  assert.ok((calls[0].mediaNotes ?? []).some((note) => note.includes("较早的 2 张图片")));
});

test("历史附件重投影也走同一套能力策略", async () => {
  const image = attachment("d".repeat(64), "image/png", 999, "旧图.png");
  const history: HistoryMessage[] = [
    { id: 0, role: "user", text: "之前发过图", time: "2026-01-01 10:00:00", attachments: [image] },
    { id: 1, role: "assistant", text: "看到了", time: "2026-01-01 10:00:01" },
  ];
  const { chat, calls } = setup({
    capability: { images: false, videos: true },
    history,
    projectHistory: () => ({ images: [imageDataUrl()], videos: [] }),
  });
  await chat.send({ name: "角色", text: "还记得吗" });
  assert.equal(calls[0].images, undefined);
  const notes = calls[0].mediaNotes ?? [];
  assert.ok(notes.some((note) => note.includes("旧图.png") && note.includes("不支持图片输入")));
});
