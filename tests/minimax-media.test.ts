import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createLibraryStore } from "../src/library/attachment-store.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createDeliverableStore } from "../src/server/deliverable-store.ts";
import { createJobService } from "../src/server/job-service.ts";
import type { ImageApi } from "../src/minimax/image.ts";
import type { VideoApi } from "../src/minimax/video.ts";

const PNG_DATA_URL = `data:image/png;base64,${Buffer.from("fake-png").toString("base64")}`;
const MP4_DATA_URL = `data:video/mp4;base64,${Buffer.from("fake-mp4").toString("base64")}`;

function createFixture(overrides: { imageApi?: ImageApi; videoApi?: VideoApi } = {}) {
  const root = mkdtempSync(join(tmpdir(), "jardias3-minimax-media-"));
  const library = createLibraryStore(join(root, "library"));
  const deliverables = createDeliverableStore(join(root, "ui_state", "deliverables.json"));
  const jobs = createJobService(join(root, "ui_state", "jobs.json"));
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
    library,
    deliverables,
    jobs,
    ...(overrides.imageApi || overrides.videoApi
      ? {
          minimaxMedia: {
            ...(overrides.imageApi ? { imageApi: overrides.imageApi } : {}),
            ...(overrides.videoApi ? { videoApi: overrides.videoApi } : {}),
            pollIntervalMilliseconds: 5,
            pollTimeoutMilliseconds: 2000,
          },
        }
      : {}),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  return { root, library, deliverables, jobs, host };
}

function fakeImageApi(calls: string[]): ImageApi {
  return {
    async generate() {
      calls.push("generate");
      return { urls: [PNG_DATA_URL], raw: {} };
    },
    async edit() {
      calls.push("edit");
      return { urls: [PNG_DATA_URL], raw: {} };
    },
    async enhancePrompt() {
      return { revisedPrompt: "增强后的提示词", raw: {} };
    },
  };
}

test("图片生成：先审批，批准后落资料库并登记交付物", async () => {
  const calls: string[] = [];
  const fixture = createFixture({ imageApi: fakeImageApi(calls) });
  const events: Array<Record<string, unknown>> = [];
  const outcome = await fixture.host.tools.invoke(
    "甲",
    "image_generate",
    { prompt: "一只赛博猫", n: 1 },
    (event) => events.push(event as unknown as Record<string, unknown>),
  );
  assert.match(outcome.text, /已提交审批/);
  assert.equal(calls.length, 0, "审批前不调用生成接口");
  const pending = fixture.host.approvals.list("pending");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].toolName, "image_generate");
  await fixture.host.approvals.approve(pending[0].id, "用户");
  assert.deepEqual(calls, ["generate"]);
  const libraryItems = fixture.library.list({ kind: "image" });
  assert.equal(libraryItems.length, 1);
  const deliverables = fixture.deliverables.list("甲");
  assert.equal(deliverables.length, 1);
  assert.equal(deliverables[0].kind, "image");
  assert.ok(events.some((event) => event.kind === "deliverable" && event.deliverableKind === "image"));
});

test("图片编辑：参考图从资料库解析，审批后执行", async () => {
  const calls: string[] = [];
  const fixture = createFixture({ imageApi: fakeImageApi(calls) });
  const source = fixture.library.saveImage(PNG_DATA_URL, "source.png");
  await fixture.host.tools.invoke("甲", "image_edit", { prompt: "改成蓝色", images: [source.id] });
  const pending = fixture.host.approvals.list("pending");
  const approved = await fixture.host.approvals.approve(pending[0].id, "用户");
  assert.equal(approved.result?.ok, true);
  assert.deepEqual(calls, ["edit"]);
});

test("视频生成：审批后启动 job，轮询成功落资料库", async () => {
  const calls: string[] = [];
  const videoApi: VideoApi = {
    async create(input) {
      calls.push(`create:${input.duration}`);
      return { taskId: "task-1", status: "queued", urls: [], raw: {} };
    },
    async get() {
      return { taskId: "task-1", status: "success", urls: [MP4_DATA_URL], raw: {} };
    },
    async list() {
      return [];
    },
    async cancel() {},
    async enhancePrompt() {
      return { revisedPrompt: "增强后的视频提示词", raw: {} };
    },
  };
  const fixture = createFixture({ videoApi });
  const outcome = await fixture.host.tools.invoke("甲", "video_generate", { prompt: "海浪", duration: 4 });
  assert.match(outcome.text, /已提交审批/);
  assert.equal(calls.length, 0);
  const pending = fixture.host.approvals.list("pending");
  const approved = await fixture.host.approvals.approve(pending[0].id, "用户");
  assert.match(approved.result?.text ?? "", /已启动视频生成任务 job-/);
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const job = fixture.jobs.list("甲")[0];
    if (job && job.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const job = fixture.jobs.list("甲")[0];
  assert.equal(job.status, "succeeded", job.output.join("\n"));
  assert.equal(fixture.library.list({ kind: "video" }).length, 1);
  assert.equal(fixture.deliverables.list("甲")[0].kind, "file");
  assert.deepEqual(calls, ["create:4"]);
});

test("生成失败：额度错误如实回传，不把失败当成功", async () => {
  const fixture = createFixture({
    imageApi: {
      async generate() {
        throw new Error("额度用尽（402）：等周额度刷新或改用 Flash");
      },
      async edit() {
        throw new Error("不会调用");
      },
      async enhancePrompt() {
        return { revisedPrompt: "不会调用", raw: {} };
      },
    },
  });
  await fixture.host.tools.invoke("甲", "image_generate", { prompt: "测试" });
  const pending = fixture.host.approvals.list("pending");
  const approved = await fixture.host.approvals.approve(pending[0].id, "用户");
  assert.equal(approved.result?.ok, false);
  assert.match(approved.result?.text ?? "", /额度用尽/);
  assert.equal(fixture.deliverables.list("甲").length, 0);
});
