import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createLibraryStore } from "../src/library/attachment-store.ts";
import { createVoiceApi } from "../src/minimax/voice.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createDeliverableStore } from "../src/server/deliverable-store.ts";
import { createJobService } from "../src/server/job-service.ts";
import { startViewerServer } from "../src/server/server.ts";
import type { VoiceApi } from "../src/minimax/voice.ts";

function fakeFetch(handler: (url: string, init?: RequestInit) => Response): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => handler(String(input), init)) as unknown as typeof fetch;
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

const AUDIO_HEX = Buffer.from("fake-mp3").toString("hex");

test("语音 API：T2A hex 解码、音色列表、ASR multipart、复刻失败如实报", async () => {
  const captured: Array<{ url: string; body?: unknown }> = [];
  const api = createVoiceApi({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    fetchImpl: fakeFetch((url, init) => {
      captured.push({ url, body: init?.body });
      if (url.includes("/t2a_v2")) return json({ data: { audio: AUDIO_HEX }, extra_info: { audio_length: 1234, usage_characters: 4 } });
      if (url.includes("/get_voice")) return json({ system_voice: [{ voice_id: "v1", voice_name: "青涩" }], custom_voice: [{ voice_id: "v2" }] });
      if (url.includes("/speech_to_text")) return json({ text: "你好世界", duration: 1.5 });
      if (url.includes("/voice_design")) return json({ voice_id: "designed-1", base_resp: { status_code: 0 } });
      if (url.includes("/delete_voice")) return json({ base_resp: { status_code: 0, status_msg: "success" } });
      return json({ base_resp: { status_code: 2038, status_msg: "无复刻权限" } });
    }),
  });
  const spoken = await api.speak({ text: "你好", format: "mp3" });
  assert.equal(Buffer.from(spoken.base64, "base64").toString(), "fake-mp3");
  assert.equal(spoken.mime, "audio/mpeg");
  assert.equal(spoken.durationMilliseconds, 1234);
  const ttsBody = captured[0].body as string;
  assert.match(ttsBody, /"voice_id":"male-qn-qingse"/);
  assert.match(ttsBody, /"format":"mp3"/);

  const voices = await api.listVoices();
  assert.deepEqual(voices.map((voice) => voice.voiceId), ["v1", "v2"]);

  const transcribed = await api.transcribe({ bytes: Buffer.from("audio"), mime: "audio/mpeg", filename: "a.mp3", language: "zh" });
  assert.equal(transcribed.text, "你好世界");
  const form = captured.find((entry) => entry.url.includes("/speech_to_text"))?.body as FormData;
  assert.equal(form.get("model"), "asr-1.0");
  assert.ok(form.get("file"));

  const cloned = await api.cloneVoice({ bytes: Buffer.from("x"), filename: "v.mp3", voiceId: "mine", mime: "audio/mpeg" });
  assert.equal(cloned.ok, false);
  assert.match(cloned.message, /无复刻权限/);

  const designed = await api.designVoice({ prompt: "低沉男声" });
  assert.equal(designed.ok, true);
  assert.equal(designed.voiceId, "designed-1");
  const deleted = await api.deleteVoice({ voiceId: "designed-1", voiceType: "voice_generation" });
  assert.equal(deleted.ok, true);
});

test("语音 API：流式合成按块回调并拼接完整音频", async () => {
  const chunkA = Buffer.from("aa").toString("hex");
  const chunkB = Buffer.from("bb").toString("hex");
  const sse = [
    `data: ${JSON.stringify({ data: { audio: chunkA }, extra_info: { audio_length: 10 } })}`,
    "",
    `data: ${JSON.stringify({ data: { audio: chunkB }, extra_info: { audio_length: 20 } })}`,
    "",
    "data: [DONE]",
    "",
  ].join("\n");
  const api = createVoiceApi({
    baseUrl: "https://example.invalid/v1",
    apiKey: "k",
    fetchImpl: fakeFetch(() => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })),
  });
  const chunks: string[] = [];
  const result = await api.speakStream!({ text: "流式", format: "mp3" }, (base64) => chunks.push(base64));
  assert.equal(chunks.length, 2);
  assert.equal(Buffer.from(chunks[0], "base64").toString(), "aa");
  assert.equal(Buffer.from(chunks[1], "base64").toString(), "bb");
  assert.equal(Buffer.from(result.base64, "base64").toString(), "aabb");
  assert.equal(result.durationMilliseconds, 20);
});

test("语音工具：朗读落资料库并登记交付物，转写读资料库音频", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-voice-tools-"));
  const library = createLibraryStore(join(root, "library"));
  const voiceApi: VoiceApi = {
    async speak() {
      return { base64: Buffer.from("mp3-bytes").toString("base64"), mime: "audio/mpeg", format: "mp3", durationMilliseconds: 900 };
    },
    async listVoices() {
      return [{ voiceId: "v1", type: "system", name: "青涩" }];
    },
    async cloneVoice() {
      return { ok: false, message: "2038 无复刻权限", raw: {} };
    },
    async designVoice() {
      return { ok: true, voiceId: "designed-1", message: "ok", raw: {} };
    },
    async deleteVoice() {
      return { ok: true, message: "已删除", raw: {} };
    },
    async transcribe() {
      return { text: "这是转写结果", durationSeconds: 1.2, raw: {} };
    },
  };
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-09 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
    library,
    deliverables: createDeliverableStore(join(root, "ui_state", "deliverables.json")),
    jobs: createJobService(join(root, "ui_state", "jobs.json")),
    voiceApi,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const events: Array<Record<string, unknown>> = [];
  const spoken = await host.tools.invoke("甲", "tts_speak", { text: "你好" }, (event) => events.push(event as unknown as Record<string, unknown>));
  assert.equal(spoken.ok, true);
  const audio = library.list({ kind: "file" }).find((item) => item.mime.startsWith("audio/"));
  assert.ok(audio, "音频应落入资料库");
  assert.equal(host.deliverables.list("甲").length, 1);
  assert.ok(events.some((event) => event.kind === "deliverable" && event.deliverableKind === "audio"));

  const voices = await host.tools.invoke("甲", "voice_list", {});
  assert.match(voices.text, /v1（青涩） \[system\]/);

  const transcribed = await host.tools.invoke("甲", "transcribe", { audio: audio.id });
  assert.match(transcribed.text, /这是转写结果/);

  const cloned = await host.tools.invoke("甲", "voice_create", {
    mode: "clone",
    voice_id: "mine",
    audio: `data:audio/mpeg;base64,${Buffer.from("x").toString("base64")}`,
  });
  assert.equal(cloned.ok, false);
  assert.match(cloned.text, /2038 无复刻权限/);

  const designed = await host.tools.invoke("甲", "voice_create", { mode: "design", prompt: "低沉温柔的男声" });
  assert.equal(designed.ok, true);
  assert.match(designed.text, /designed-1/);

  const wrongMode = await host.tools.invoke("甲", "voice_create", { mode: "clone" });
  assert.equal(wrongMode.ok, false);
  assert.match(wrongMode.text, /需要 voice_id/);
});

test("语音接口：/api/tts 落库并返回 url，/api/asr 返回文字", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-voice-api-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  const library = createLibraryStore(join(root, "library"));
  const { createCharacterReader } = await import("../src/server/characters.ts");
  mkdirSync(join(root, "characters"), { recursive: true });
  const server = await startViewerServer({
    reader: createCharacterReader(join(root, "characters")),
    library,
    workspacePath: () => workspace,
    synthesizeVoice: async (input) => ({
      base64: Buffer.from(`audio:${input.text}`).toString("base64"),
      mime: "audio/mpeg",
      durationMilliseconds: 10,
    }),
    transcribeAudio: async () => ({ text: "录音转写" }),
    port: 0,
  });
  try {
    const tts = await (await fetch(`${server.url}/api/tts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "你好", voiceId: "v1" }),
    })).json();
    assert.match(tts.url, /^\/api\/library\/[a-f0-9]{64}$/);
    const audio = await fetch(`${server.url}${tts.url}`);
    assert.equal(audio.status, 200);
    assert.equal(Buffer.from(await audio.arrayBuffer()).toString(), "audio:你好");

    const asr = await (await fetch(`${server.url}/api/asr`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dataUrl: `data:audio/mpeg;base64,${Buffer.from("a").toString("base64")}` }),
    })).json();
    assert.equal(asr.text, "录音转写");
  } finally {
    await server.close();
  }
});
