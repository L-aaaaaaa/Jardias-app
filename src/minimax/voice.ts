/**
 * MiniMax 语音：T2A 合成、音色列表/复刻、ASR 转写。
 *
 * 全部 HTTP 直连；T2A 返回 hex，这里直接解码成字节。
 */

import { createMinimaxClient } from "./client.ts";
import type { MinimaxClientOptions } from "./client.ts";

export type AudioFormat = "mp3" | "wav" | "flac" | "pcm";

export interface SpeakInput {
  text: string;
  voiceId?: string;
  model?: string;
  speed?: number;
  volume?: number;
  pitch?: number;
  emotion?: string;
  format?: AudioFormat;
  sampleRate?: number;
  bitrate?: number;
  languageBoost?: string;
  subtitle?: boolean;
}

export interface SpeakResult {
  /** base64 音频（带 mime 前缀由调用方拼 data URL）。 */
  base64: string;
  mime: string;
  format: AudioFormat;
  durationMilliseconds?: number;
  usageCharacters?: number;
  subtitleUrl?: string;
}

export interface VoiceInfo {
  voiceId: string;
  name?: string;
  type: "system" | "custom" | "other";
  description?: string;
}

export interface TranscribeInput {
  /** 音频字节；调用方从资料库或上传里读。 */
  bytes: Buffer;
  mime?: string;
  filename?: string;
  language?: string;
  /** json / verbose_json / srt / vtt。 */
  responseFormat?: string;
  /** sentence / word；只在 verbose_json / srt / vtt 下生效。 */
  timestampLevel?: string;
}

export interface TranscribeSegment {
  start?: number;
  end?: number;
  text: string;
  speaker?: string;
}

export interface TranscribeResult {
  text: string;
  durationSeconds?: number;
  segments?: TranscribeSegment[];
  speakers?: number;
  /** srt / vtt 的原始字幕文本。 */
  subtitle?: string;
  raw: unknown;
}

export interface VoiceApi {
  speak(input: SpeakInput, signal?: AbortSignal): Promise<SpeakResult>;
  /** 流式合成：每段音频回调一次 base64，最后返回完整结果（额外含拼接后的 base64）。 */
  speakStream?(input: SpeakInput, onAudio: (base64: string) => void, signal?: AbortSignal): Promise<SpeakResult>;
  listVoices(signal?: AbortSignal): Promise<VoiceInfo[]>;
  cloneVoice(input: { bytes: Buffer; filename: string; mime?: string; voiceId: string; text?: string }, signal?: AbortSignal): Promise<{ ok: boolean; message: string; raw: unknown }>;
  designVoice(input: { prompt: string; previewText?: string; voiceId?: string }, signal?: AbortSignal): Promise<{ ok: boolean; voiceId?: string; message: string; raw: unknown }>;
  deleteVoice(input: { voiceId: string; voiceType?: "voice_cloning" | "voice_generation" }, signal?: AbortSignal): Promise<{ ok: boolean; message: string; raw: unknown }>;
  transcribe(input: TranscribeInput, signal?: AbortSignal): Promise<TranscribeResult>;
}

const MIME_BY_FORMAT: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  pcm: "audio/pcm",
};

export function parseDataUrlAudio(dataUrl: string): { bytes: Buffer; mime: string } {
  const match = /^data:([^;,]+);base64,(.+)$/.exec(dataUrl);
  if (!match) throw new Error("音频必须是 base64 data URL");
  return { bytes: Buffer.from(match[2], "base64"), mime: match[1] };
}

export function createVoiceApi(options: MinimaxClientOptions = {}): VoiceApi {
  const client = createMinimaxClient(options);
  const baseUrl = client.baseUrl;
  const apiKey = options.apiKey ?? process.env.MINIMAX_API_KEY ?? "";
  const fetchImpl = options.fetchImpl ?? fetch;

  async function multipart(path: string, form: FormData, signal?: AbortSignal): Promise<unknown> {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}` },
      body: form,
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    let parsed: unknown = {};
    try {
      parsed = text.length > 0 ? JSON.parse(text) : {};
    } catch {
      parsed = text;
    }
    if (!response.ok) throw new Error(`MiniMax 语音接口失败（HTTP ${response.status}）：${text.slice(0, 300)}`);
    return parsed;
  }

  return {
    async speak(input, signal) {
      if (input.text.trim().length === 0) throw new Error("朗读文本不能为空");
      const format = input.format ?? "mp3";
      const raw = await client.request("/t2a_v2", {
        body: {
          model: input.model ?? "speech-2.8-hd",
          text: input.text,
          stream: false,
          voice_setting: {
            voice_id: input.voiceId ?? "male-qn-qingse",
            speed: input.speed ?? 1,
            vol: input.volume ?? 1,
            pitch: input.pitch ?? 0,
            ...(input.emotion ? { emotion: input.emotion } : {}),
          },
          audio_setting: {
            sample_rate: input.sampleRate ?? 32000,
            bitrate: input.bitrate ?? 128000,
            format,
            channel: 1,
          },
          ...(input.languageBoost ? { language_boost: input.languageBoost } : {}),
          ...(input.subtitle ? { subtitle_enable: true } : {}),
        },
        ...(signal ? { signal } : {}),
      });
      const data = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>).data as Record<string, unknown> | undefined : undefined;
      const hex = typeof data?.audio === "string" ? data.audio : "";
      if (hex.length === 0) throw new Error("语音合成没有返回音频数据");
      const extra = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>).extra_info as Record<string, unknown> | undefined : undefined;
      return {
        base64: Buffer.from(hex, "hex").toString("base64"),
        mime: MIME_BY_FORMAT[format] ?? "audio/mpeg",
        format,
        ...(typeof extra?.audio_length === "number" ? { durationMilliseconds: extra.audio_length } : {}),
        ...(typeof extra?.usage_characters === "number" ? { usageCharacters: extra.usage_characters } : {}),
        ...(typeof data?.subtitle_file === "string" ? { subtitleUrl: data.subtitle_file } : {}),
      };
    },
    async speakStream(input, onAudio, signal) {
      if (input.text.trim().length === 0) throw new Error("朗读文本不能为空");
      const format = input.format ?? "mp3";
      const response = await fetchImpl(`${baseUrl}/t2a_v2`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: input.model ?? "speech-2.8-hd",
          text: input.text,
          stream: true,
          voice_setting: {
            voice_id: input.voiceId ?? "male-qn-qingse",
            speed: input.speed ?? 1,
            vol: input.volume ?? 1,
            pitch: input.pitch ?? 0,
            ...(input.emotion ? { emotion: input.emotion } : {}),
          },
          audio_setting: {
            sample_rate: input.sampleRate ?? 32000,
            bitrate: input.bitrate ?? 128000,
            format,
            channel: 1,
          },
        }),
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) throw new Error(`流式语音合成失败（HTTP ${response.status}）`);
      const reader = response.body?.getReader();
      if (!reader) throw new Error("流式语音合成没有响应体");
      const decoder = new TextDecoder();
      let buffer = "";
      const chunks: Buffer[] = [];
      let durationMilliseconds: number | undefined;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (payload.length === 0 || payload === "[DONE]") continue;
          let parsed: unknown;
          try {
            parsed = JSON.parse(payload);
          } catch {
            continue;
          }
          const data = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>).data as Record<string, unknown> | undefined : undefined;
          const extra = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>).extra_info as Record<string, unknown> | undefined : undefined;
          if (typeof extra?.audio_length === "number") durationMilliseconds = extra.audio_length;
          if (typeof data?.audio === "string" && data.audio.length > 0) {
            const bytes = Buffer.from(data.audio, "hex");
            chunks.push(bytes);
            onAudio(bytes.toString("base64"));
          }
        }
      }
      const merged = Buffer.concat(chunks);
      if (merged.length === 0) throw new Error("流式语音合成没有返回音频");
      return {
        base64: merged.toString("base64"),
        mime: MIME_BY_FORMAT[format] ?? "audio/mpeg",
        format,
        ...(durationMilliseconds !== undefined ? { durationMilliseconds } : {}),
      };
    },
    async listVoices(signal) {
      const raw = await client.request("/get_voice", { body: { voice_type: "all" }, ...(signal ? { signal } : {}) });
      const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
      const voices: VoiceInfo[] = [];
      const collect = (items: unknown, type: VoiceInfo["type"]): void => {
        if (!Array.isArray(items)) return;
        for (const item of items) {
          if (typeof item !== "object" || item === null) continue;
          const entry = item as Record<string, unknown>;
          if (typeof entry.voice_id !== "string") continue;
          voices.push({
            voiceId: entry.voice_id,
            type,
            ...(typeof entry.voice_name === "string" ? { name: entry.voice_name } : {}),
          });
        }
      };
      collect(record.system_voice, "system");
      collect(record.custom_voice, "custom");
      collect(record.voice, "other");
      return voices;
    },
    async cloneVoice(input, signal) {
      const form = new FormData();
      form.append("voice_id", input.voiceId);
      if (input.text) form.append("text", input.text);
      form.append("file", new Blob([new Uint8Array(input.bytes)], { type: input.mime ?? "audio/mpeg" }), input.filename);
      try {
        const raw = await multipart("/voice_clone", form, signal);
        const record = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
        const base = record.base_resp as Record<string, unknown> | undefined;
        return {
          ok: Number(base?.status_code ?? 0) === 0,
          message: String(base?.status_msg ?? "复刻请求已提交"),
          raw,
        };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error), raw: {} };
      }
    },
    async designVoice(input, signal) {
      if (input.prompt.trim().length === 0) return { ok: false, message: "音色设计需要 prompt", raw: {} };
      try {
        const raw = await client.request("/voice_design", {
          body: {
            prompt: input.prompt,
            ...(input.previewText ? { preview_text: input.previewText } : {}),
            ...(input.voiceId ? { voice_id: input.voiceId } : {}),
          },
          ...(signal ? { signal } : {}),
        });
        const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
        const base = record.base_resp as Record<string, unknown> | undefined;
        const voiceId = typeof record.voice_id === "string" ? record.voice_id : undefined;
        return {
          ok: Number(base?.status_code ?? 0) === 0,
          ...(voiceId ? { voiceId } : {}),
          message: String(base?.status_msg ?? "音色设计完成"),
          raw,
        };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error), raw: {} };
      }
    },
    async deleteVoice(input, signal) {
      try {
        const raw = await client.request("/delete_voice", {
          body: {
            voice_id: input.voiceId,
            voice_type: input.voiceType ?? "voice_cloning",
          },
          ...(signal ? { signal } : {}),
        });
        const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
        const base = record.base_resp as Record<string, unknown> | undefined;
        return {
          ok: Number(base?.status_code ?? 0) === 0,
          message: String(base?.status_msg ?? "已删除"),
          raw,
        };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error), raw: {} };
      }
    },
    async transcribe(input, signal) {
      if (input.bytes.length === 0) throw new Error("音频为空");
      if (input.bytes.length > 50 * 1024 * 1024) throw new Error("音频超过 50MB 限制");
      const form = new FormData();
      form.append("model", "asr-1.0");
      if (input.responseFormat) form.append("response_format", input.responseFormat);
      if (input.language) form.append("language", input.language);
      if (input.timestampLevel) form.append("timestamp_level", input.timestampLevel);
      form.append("file", new Blob([new Uint8Array(input.bytes)], { type: input.mime ?? "audio/mpeg" }), input.filename ?? "audio.mp3");
      const raw = await multipart("/speech_to_text", form, signal);
      if (typeof raw === "string") {
        return { text: raw, subtitle: raw, raw };
      }
      const record = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
      const segments: TranscribeSegment[] = Array.isArray(record.segments)
        ? record.segments
            .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
            .map((item) => ({
              ...(typeof item.start === "number" ? { start: item.start } : {}),
              ...(typeof item.end === "number" ? { end: item.end } : {}),
              text: typeof item.text === "string" ? item.text : "",
              ...(typeof item.speaker === "string" ? { speaker: item.speaker } : {}),
            }))
        : [];
      return {
        text: typeof record.text === "string" ? record.text : "",
        ...(typeof record.duration === "number" ? { durationSeconds: record.duration } : {}),
        ...(segments.length > 0 ? { segments } : {}),
        ...(typeof record.n_speakers === "number" ? { speakers: record.n_speakers } : {}),
        raw,
      };
    },
  };
}
