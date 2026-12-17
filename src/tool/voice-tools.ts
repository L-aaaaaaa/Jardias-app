/**
 * 语音工具：朗读、音色列表/复刻、转写。
 *
 * 合成结果落资料库（音频文件），历史可再取；复刻失败要如实报（未实名认证等）。
 */

import type { Clock } from "../common/clock.ts";
import type { ToolContext, ToolDefinition } from "./registry.ts";
import type { LibraryStore } from "../library/attachment-store.ts";
import type { DeliverableStore } from "../server/deliverable-store.ts";
import type { VoiceApi } from "../minimax/voice.ts";
import { createVoiceApi, parseDataUrlAudio } from "../minimax/voice.ts";

export interface VoiceToolOptions {
  library: LibraryStore;
  clock: Clock;
  deliverables: DeliverableStore;
  voiceApi?: VoiceApi;
}

export function createVoiceTools(options: VoiceToolOptions): ToolDefinition[] {
  const voiceApi = (): VoiceApi => options.voiceApi ?? createVoiceApi();

  function saveAudio(context: ToolContext, text: string, result: Awaited<ReturnType<VoiceApi["speak"]>>): { id: string; deliverableId: string } {
    const extension = result.format === "wav" ? "wav" : result.format === "flac" ? "flac" : "mp3";
    const attachment = options.library.save(`data:${result.mime};base64,${result.base64}`, `speech-${Date.now()}.${extension}`);
    const deliverable = options.deliverables.add(
      {
        characterName: context.characterName,
        title: `朗读：${text.slice(0, 30)}`,
        kind: "file",
        libraryId: attachment.id,
      },
      options.clock.now(),
    );
    context.emit?.({
      kind: "deliverable",
      id: deliverable.id,
      title: deliverable.title,
      deliverableKind: "audio",
      libraryId: attachment.id,
    });
    return { id: attachment.id, deliverableId: deliverable.id };
  }

  const speak: ToolDefinition = {
    name: "tts_speak",
    description: "把文本合成语音（MiniMax T2A），音频存入资料库并登记交付物。返回可直接播放/下载的资料库 id。",
    parameters: {
      text: { type: "string", required: true, description: "要朗读的文本" },
      voice_id: { type: "string", description: "音色 id，默认配置里的音色" },
      speed: { type: "number", description: "语速 0.5–2，默认 1" },
      volume: { type: "number", description: "音量 0.1–10，默认 1" },
      pitch: { type: "number", description: "音调 -12–12，默认 0" },
      emotion: { type: "string", description: "情绪，如 happy / sad / angry" },
      format: { type: "string", description: "mp3 / wav / flac" },
      language_boost: { type: "string", description: "语言增强，如 Chinese / English" },
    },
    async invoke(context, args) {
      const text = String(args.text ?? "").trim();
      if (text.length === 0) return { ok: false, text: "缺少 text" };
      try {
        const result = await voiceApi().speak({
          text,
          ...(typeof args.voice_id === "string" ? { voiceId: args.voice_id } : {}),
          ...(typeof args.speed === "number" ? { speed: Math.min(2, Math.max(0.5, args.speed)) } : {}),
          ...(typeof args.volume === "number" ? { volume: Math.min(10, Math.max(0.1, args.volume)) } : {}),
          ...(typeof args.pitch === "number" ? { pitch: Math.min(12, Math.max(-12, args.pitch)) } : {}),
          ...(typeof args.emotion === "string" ? { emotion: args.emotion } : {}),
          ...(args.format === "mp3" || args.format === "wav" || args.format === "flac" ? { format: args.format } : {}),
          ...(typeof args.language_boost === "string" ? { languageBoost: args.language_boost } : {}),
        });
        const saved = saveAudio(context, text, result);
        return {
          ok: true,
          text: `已合成语音（${result.durationMilliseconds ?? "?"}ms），资料库 id：${saved.id}，可用 /api/library/${saved.id} 播放。`,
        };
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };

  const listVoices: ToolDefinition = {
    name: "voice_list",
    description: "列出可用音色（系统 + 复刻）。",
    parameters: {},
    concurrencySafe: true,
    async invoke() {
      try {
        const voices = await voiceApi().listVoices();
        if (voices.length === 0) return { ok: true, text: "没有可用音色。" };
        return {
          ok: true,
          text: voices
            .map((voice) => `${voice.voiceId}${voice.name ? `（${voice.name}）` : ""} [${voice.type}]`)
            .join("\n"),
        };
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };

  const createVoice: ToolDefinition = {
    name: "voice_create",
    description: [
      "新建一个音色，两种方式：",
      "- mode=clone：复刻音色，上传一段参考音频（资料库 id 或 data URL），必须给 voice_id；未实名认证会明确报权限错误。",
      "- mode=design：按文字描述设计音色（Voice Design），必须给 prompt。",
    ].join("\n"),
    parameters: {
      mode: { type: "string", required: true, description: "clone 或 design" },
      voice_id: { type: "string", description: "新音色 id：clone 必填，design 可选" },
      audio: { type: "string", description: "参考音频：资料库 id 或 data URL（clone 必填）" },
      text: { type: "string", description: "参考音频对应的文本（clone 可选）" },
      prompt: { type: "string", description: "音色描述，如「低沉温柔的男声」（design 必填）" },
      preview_text: { type: "string", description: "试听文本（design 可选）" },
    },
    async invoke(_context, args) {
      const mode = String(args.mode ?? "").trim();
      if (mode === "clone") {
        const voiceId = String(args.voice_id ?? "").trim();
        if (voiceId.length === 0) return { ok: false, text: "mode=clone 需要 voice_id。" };
        try {
          const source = String(args.audio ?? "");
          const audio = /^(data:|https?:)/.test(source)
            ? parseDataUrlAudio(source)
            : options.library.read(source);
          const result = await voiceApi().cloneVoice({
            voiceId,
            bytes: audio.bytes,
            filename: `${voiceId}.mp3`,
            mime: audio.mime,
            ...(typeof args.text === "string" ? { text: args.text } : {}),
          });
          if (!result.ok) return { ok: false, text: `复刻失败：${result.message}` };
          return { ok: true, text: `复刻请求已提交：${voiceId}（${result.message}）` };
        } catch (error) {
          return { ok: false, text: error instanceof Error ? error.message : String(error) };
        }
      }
      if (mode === "design") {
        const prompt = String(args.prompt ?? "").trim();
        if (prompt.length === 0) return { ok: false, text: "mode=design 需要 prompt。" };
        const result = await voiceApi().designVoice({
          prompt,
          ...(typeof args.preview_text === "string" ? { previewText: args.preview_text } : {}),
          ...(typeof args.voice_id === "string" ? { voiceId: args.voice_id } : {}),
        });
        return result.ok
          ? { ok: true, text: `已生成音色${result.voiceId ? `：${result.voiceId}` : ""}（${result.message}）` }
          : { ok: false, text: `音色设计失败：${result.message}` };
      }
      return { ok: false, text: `mode 只能是 clone 或 design，收到 ${mode || "空"}。` };
    },
  };

  const transcribe: ToolDefinition = {
    name: "transcribe",
    description: "把音频转写成文字（asr-1.0）。audio 可以是资料库 id 或 data URL；单次 ≤500 秒 / 50MB。",
    parameters: {
      audio: { type: "string", required: true, description: "资料库 id 或 data URL" },
      language: { type: "string", description: "语言代码，如 zh / en" },
      format: { type: "string", description: "json / verbose_json / srt / vtt" },
      timestamps: { type: "string", description: "sentence / word，仅 verbose_json / srt / vtt" },
    },
    concurrencySafe: true,
    async invoke(_context, args) {
      const source = String(args.audio ?? "");
      try {
        const audio = /^(data:|https?:)/.test(source) ? parseDataUrlAudio(source) : options.library.read(source);
        const result = await voiceApi().transcribe({
          bytes: audio.bytes,
          mime: audio.mime,
          ...(typeof args.language === "string" ? { language: args.language } : {}),
          ...(typeof args.format === "string" ? { responseFormat: args.format } : {}),
          ...(typeof args.timestamps === "string" ? { timestampLevel: args.timestamps } : {}),
        });
        if (result.text.trim().length === 0) return { ok: false, text: "转写没有返回文字" };
        const segmentLines = (result.segments ?? [])
          .map((segment) => {
            const range = segment.start !== undefined && segment.end !== undefined
              ? `[${segment.start.toFixed(2)}-${segment.end.toFixed(2)}] `
              : "";
            const speaker = segment.speaker ? `${segment.speaker}: ` : "";
            return `${range}${speaker}${segment.text}`;
          })
          .filter((line) => line.trim().length > 0);
        const detail = segmentLines.length > 0
          ? `\n${segmentLines.join("\n")}${result.speakers ? `\n（说话人 ${result.speakers} 位）` : ""}`
          : "";
        return {
          ok: true,
          text: `${result.text}${detail}${result.durationSeconds !== undefined ? `\n（时长 ${result.durationSeconds}s）` : ""}`,
        };
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };

  const deleteVoice: ToolDefinition = {
    name: "voice_delete",
    description: "删除通过复刻/设计生成的音色（不能删除系统音色）。删除后 id 不可复用。",
    parameters: {
      voice_id: { type: "string", required: true, description: "要删除的音色 id" },
      voice_type: { type: "string", description: "voice_cloning 或 voice_generation" },
    },
    async invoke(_context, args) {
      const voiceId = String(args.voice_id ?? "").trim();
      if (voiceId.length === 0) return { ok: false, text: "缺少 voice_id" };
      const result = await voiceApi().deleteVoice({
        voiceId,
        ...(args.voice_type === "voice_cloning" || args.voice_type === "voice_generation"
          ? { voiceType: args.voice_type }
          : {}),
      });
      return result.ok ? { ok: true, text: `已删除音色 ${voiceId}` } : { ok: false, text: `删除失败：${result.message}` };
    },
  };

  return [speak, listVoices, createVoice, deleteVoice, transcribe];
}
