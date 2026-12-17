/**
 * MiniMax 视频生成（H3）：创建 → 查询 → 下载。
 *
 * 异步任务的状态机由调用方（job）轮询；这里只包 HTTP 与字段兼容解析。
 */

import { collectUrls, createMinimaxClient } from "./client.ts";
import type { MinimaxClientOptions } from "./client.ts";

export interface VideoGenerateInput {
  prompt: string;
  model?: string;
  /** 4–15 的整数秒。 */
  duration?: number;
  resolution?: "768P" | "2K";
  ratio?: string;
  generateAudio?: boolean;
  firstFrame?: string;
  lastFrame?: string;
  referenceImages?: string[];
  referenceVideo?: string;
}

export interface VideoTask {
  taskId: string;
  status: "queued" | "processing" | "success" | "failed" | "cancelled" | "unknown";
  fileId?: string;
  urls: string[];
  raw: unknown;
}

export interface VideoApi {
  create(input: VideoGenerateInput, signal?: AbortSignal): Promise<VideoTask>;
  get(taskId: string, signal?: AbortSignal): Promise<VideoTask>;
  list(): Promise<VideoTask[]>;
  cancel(taskId: string): Promise<void>;
  /** H3-Context-IR：把描述增强成结构化视频提示词。 */
  enhancePrompt(input: { prompt: string }, signal?: AbortSignal): Promise<{ revisedPrompt: string; raw: unknown }>;
}

const STATUS_MAP: Record<string, VideoTask["status"]> = {
  queue: "queued",
  queued: "queued",
  pending: "queued",
  processing: "processing",
  preparing: "processing",
  running: "processing",
  success: "success",
  succeeded: "success",
  completed: "success",
  fail: "failed",
  failed: "failed",
  cancelled: "cancelled",
  canceled: "cancelled",
};

function dataOf(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null) return {};
  const record = raw as Record<string, unknown>;
  const data = record.data;
  return typeof data === "object" && data !== null ? { ...record, ...(data as Record<string, unknown>) } : record;
}

export function parseVideoTask(raw: unknown): VideoTask {
  const data = dataOf(raw);
  const taskId = String(data.task_id ?? data.taskId ?? data.id ?? "");
  const statusText = String(data.status ?? data.task_status ?? "").toLowerCase();
  const fileId = data.file_id ?? data.fileId;
  return {
    taskId,
    status: STATUS_MAP[statusText] ?? "unknown",
    ...(typeof fileId === "string" ? { fileId } : {}),
    urls: collectUrls(raw),
    raw,
  };
}

export function createVideoApi(options: MinimaxClientOptions = {}): VideoApi {
  const client = createMinimaxClient(options);

  return {
    async create(input, signal) {
      if (input.prompt.trim().length === 0) throw new Error("视频生成需要 prompt");
      const duration = input.duration ?? 4;
      if (!Number.isInteger(duration) || duration < 4 || duration > 15) throw new Error("duration 必须是 4–15 的整数");
      const content: Array<Record<string, unknown>> = [{ type: "text", text: input.prompt }];
      if (input.firstFrame) content.push({ type: "image_url", image_url: { url: input.firstFrame }, role: "first_frame" });
      if (input.lastFrame) content.push({ type: "image_url", image_url: { url: input.lastFrame }, role: "last_frame" });
      for (const url of input.referenceImages ?? []) {
        content.push({ type: "image_url", image_url: { url }, role: "reference_image" });
      }
      if (input.referenceVideo) content.push({ type: "video_url", video_url: { url: input.referenceVideo }, role: "reference_video" });
      const hasReference = Boolean(input.firstFrame || input.lastFrame || input.referenceVideo || (input.referenceImages && input.referenceImages.length > 0));
      const raw = await client.request("/v2/video_generation", {
        body: {
          model: input.model ?? "MiniMax-H3",
          content,
          duration,
          ...(input.resolution ? { resolution: input.resolution } : {}),
          // 纯文生视频必须显式给 ratio（不能是 adaptive）。
          ...(input.ratio ? { ratio: input.ratio } : !hasReference ? { ratio: "16:9" } : {}),
          ...(input.generateAudio !== undefined ? { generate_audio: input.generateAudio } : {}),
        },
        ...(signal ? { signal } : {}),
      });
      const task = parseVideoTask(raw);
      if (task.taskId.length === 0) throw new Error("视频任务创建没有返回 task_id");
      return task;
    },
    async get(taskId, signal) {
      const raw = await client.request(`/query/video_generation?task_id=${encodeURIComponent(taskId)}`, { ...(signal ? { signal } : {}) });
      const task = parseVideoTask(raw);
      // 成功时只给 file_id；下载地址要再走一次 Files retrieve。
      if (task.status === "success" && task.urls.length === 0 && task.fileId) {
        try {
          const file = await client.request(`/files/retrieve?file_id=${encodeURIComponent(task.fileId)}`, {
            ...(signal ? { signal } : {}),
          });
          const urls = collectUrls(file);
          if (urls.length > 0) return { ...task, urls };
        } catch {
          // 取不到下载地址时保留原始结果，由上层报“没有下载地址”。
        }
      }
      return task;
    },
    async list() {
      const raw = await client.request("/query/video_generation");
      const data = dataOf(raw);
      const tasks = Array.isArray(data.tasks) ? data.tasks : Array.isArray(raw) ? raw : [];
      return tasks.map((task) => parseVideoTask(task));
    },
    async cancel(taskId) {
      await client.request(`/v2/video_generation/${encodeURIComponent(taskId)}`, { method: "DELETE" });
    },
    async enhancePrompt(input, signal) {
      if (input.prompt.trim().length === 0) throw new Error("视频提示词增强需要 prompt");
      const raw = await client.request("/v2/h3_context_ir", {
        body: {
          model: "MiniMax-H3",
          content: [{ type: "text", text: input.prompt }],
        },
        ...(signal ? { signal } : {}),
      });
      return { revisedPrompt: findString(raw, "revised_prompt") ?? findString(raw, "prompt") ?? "", raw };
    },
  };
}

function findString(value: unknown, key: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findString(item, key);
      if (found) return found;
    }
    return undefined;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record[key] === "string") return record[key] as string;
    for (const item of Object.values(record)) {
      const found = findString(item, key);
      if (found) return found;
    }
  }
  return undefined;
}
