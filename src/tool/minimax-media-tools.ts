/**
 * MiniMax 生成类工具：图片生成/编辑、视频生成。
 *
 * 生成按额度烧钱，默认走审批（可在设置里用 Always allow 放行）。
 * 结果 URL 只有 24 小时有效（图片），所以拿到就下载进资料库。
 */

import type { Clock } from "../common/clock.ts";
import type { ApprovalGateway } from "./approval.ts";
import { approvalSubmittedText, runWithApproval } from "./approval.ts";
import type { ToolContext, ToolDefinition } from "./registry.ts";
import type { LibraryStore } from "../library/attachment-store.ts";
import type { DeliverableStore } from "../server/deliverable-store.ts";
import type { JobService } from "../server/job-service.ts";
import type { ImageApi, ImageGenerateInput } from "../minimax/image.ts";
import type { VideoApi, VideoGenerateInput } from "../minimax/video.ts";
import { createImageApi } from "../minimax/image.ts";
import { createVideoApi } from "../minimax/video.ts";
import { downloadAsDataUrl } from "../minimax/client.ts";

export interface MinimaxMediaToolOptions {
  library: LibraryStore;
  approval: ApprovalGateway;
  clock: Clock;
  deliverables: DeliverableStore;
  jobs: JobService;
  /** 测试注入；不给就按环境变量创建真实客户端。 */
  imageApi?: ImageApi;
  videoApi?: VideoApi;
  /** 测试注入下载器；默认 data URL 直接返回，否则走 fetch。 */
  download?: (url: string) => Promise<{ dataUrl: string; mime: string }>;
  pollIntervalMilliseconds?: number;
  pollTimeoutMilliseconds?: number;
}

async function defaultDownload(url: string): Promise<{ dataUrl: string; mime: string }> {
  if (url.startsWith("data:")) {
    const match = /^data:([^;,]+);base64,(.+)$/.exec(url);
    if (!match) throw new Error("结果 data URL 格式不合法");
    return { dataUrl: url, mime: match[1] };
  }
  return downloadAsDataUrl(url);
}

export function createMinimaxMediaTools(options: MinimaxMediaToolOptions): ToolDefinition[] {
  const imageApi = (): ImageApi => options.imageApi ?? createImageApi();
  const videoApi = (): VideoApi => options.videoApi ?? createVideoApi();
  const download = options.download ?? defaultDownload;
  const pollInterval = options.pollIntervalMilliseconds ?? 10_000;
  const pollTimeout = options.pollTimeoutMilliseconds ?? 15 * 60_000;

  function gated(
    context: ToolContext,
    toolName: string,
    summary: string,
    execute: () => Promise<{ ok: boolean; text: string }>,
  ): Promise<{ ok: boolean; text: string }> {
    const approvalInput = { characterName: context.characterName, toolName, summary, execute };
    if (options.approval.blocking) {
      return runWithApproval(options.approval, approvalInput, options.clock.now());
    }
    const record = options.approval.submit(approvalInput, options.clock.now());
    return options.approval.delegate(record.id).then((settled) => {
      if (settled.status === "approved") return settled.result ?? { ok: true, text: "已执行" };
      return { ok: true, text: approvalSubmittedText(record, "批准后才会调用生成接口") };
    });
  }

  function imageInputOf(args: Record<string, unknown>): ImageGenerateInput {
    const prompt = String(args.prompt ?? "").trim();
    if (prompt.length === 0) throw new Error("缺少 prompt");
    return {
      prompt,
      ...(typeof args.model === "string" ? { model: args.model } : {}),
      ...(typeof args.n === "number" ? { n: Math.min(10, Math.max(1, Math.floor(args.n))) } : {}),
      ...(typeof args.size === "string" ? { size: args.size } : {}),
      ...(typeof args.aspect_ratio === "string" ? { aspectRatio: args.aspect_ratio } : {}),
      ...(args.area === "1K" || args.area === "2K" || args.area === "4K" ? { area: args.area } : {}),
      ...(typeof args.prompt_optimizer === "boolean" ? { promptOptimizer: args.prompt_optimizer } : {}),
    };
  }

  /** 把结果 URL 落资料库并登记成交付物。 */
  async function saveImages(
    context: ToolContext,
    urls: string[],
    toolName: string,
  ): Promise<{ ok: boolean; text: string }> {
    const saved: string[] = [];
    const failures: string[] = [];
    for (const [index, url] of urls.entries()) {
      try {
        const result = await download(url);
        const attachment = options.library.saveImage(result.dataUrl, `generated-${Date.now()}-${index + 1}.png`);
        const deliverable = options.deliverables.add(
          {
            characterName: context.characterName,
            title: `生成图片 ${index + 1}`,
            kind: "image",
            libraryId: attachment.id,
          },
          options.clock.now(),
        );
        context.emit?.({
          kind: "deliverable",
          id: deliverable.id,
          title: deliverable.title,
          deliverableKind: "image",
          libraryId: attachment.id,
        });
        saved.push(attachment.id);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (saved.length === 0) {
      return { ok: false, text: `${toolName} 失败：${failures.join("；") || "没有结果"}` };
    }
    return {
      ok: true,
      text: `已生成 ${saved.length} 张图片并存入资料库：${saved.join("、")}${failures.length > 0 ? `；${failures.length} 张失败（${failures.join("；")}）` : ""}`,
    };
  }

  const imageGenerate: ToolDefinition = {
    name: "image_generate",
    description: [
      "用 MiniMax H3-Image 生成图片（默认需审批，按额度计费）。",
      "结果会下载进资料库并登记为交付物；URL 只有 24 小时有效，所以必须落地。",
    ].join("\n"),
    parameters: {
      prompt: { type: "string", required: true, description: "画面描述" },
      n: { type: "number", description: "张数 1–10，默认 1" },
      size: { type: "string", description: "尺寸，如 1024x1024" },
      aspect_ratio: { type: "string", description: "宽高比，如 16:9" },
      area: { type: "string", description: "1K / 2K / 4K" },
      model: { type: "string", description: "模型 ID，默认 MiniMax-H3-Image" },
      prompt_optimizer: { type: "boolean", description: "是否让模型增强提示词" },
    },
    async invoke(context, args) {
      const input = imageInputOf(args);
      return gated(context, "image_generate", `生成图片（${input.n ?? 1} 张）：${input.prompt.slice(0, 80)}`, async () => {
        const result = await imageApi().generate(input);
        return saveImages(context, result.urls, "image_generate");
      });
    },
  };

  const imageEdit: ToolDefinition = {
    name: "image_edit",
    description: "用参考图编辑图片（1–16 张）。images 可以是资料库 id、data URL 或公网 URL。默认需审批。",
    parameters: {
      prompt: { type: "string", required: true, description: "编辑要求" },
      images: { type: "array", required: true, description: "参考图（id / data URL / URL）" },
      n: { type: "number", description: "张数 1–10" },
      aspect_ratio: { type: "string", description: "宽高比" },
      area: { type: "string", description: "1K / 2K / 4K" },
    },
    async invoke(context, args) {
      const input = imageInputOf(args);
      const raw = Array.isArray(args.images) ? args.images.map((item) => String(item)) : [];
      if (raw.length === 0) return { ok: false, text: "缺少 images" };
      const referenceImages = raw.map((item) => {
        if (/^(data:|https?:)/.test(item)) return item;
        try {
          return options.library.imageDataUrl(item);
        } catch {
          return item;
        }
      });
      return gated(context, "image_edit", `编辑图片（${referenceImages.length} 张参考图）：${input.prompt.slice(0, 80)}`, async () => {
        const result = await imageApi().edit({ ...input, referenceImages });
        return saveImages(context, result.urls, "image_edit");
      });
    },
  };

  const videoGenerate: ToolDefinition = {
    name: "video_generate",
    description: [
      "用 MiniMax H3 生成视频（必须审批；视频最贵）。",
      "异步执行：立刻返回 job_id，用 background_task action=output 看进度、action=stop 取消；成功后视频落资料库并登记交付物。",
    ].join("\n"),
    parameters: {
      prompt: { type: "string", required: true, description: "画面描述" },
      duration: { type: "number", description: "4–15 整数秒，默认 4" },
      resolution: { type: "string", description: "768P 或 2K" },
      ratio: { type: "string", description: "宽高比" },
      generate_audio: { type: "boolean", description: "是否生成音频" },
      first_frame: { type: "string", description: "首帧（资料库 id / data URL / URL）" },
      last_frame: { type: "string", description: "尾帧" },
      reference_images: { type: "array", description: "参考图列表" },
      model: { type: "string", description: "模型 ID，默认 MiniMax-H3" },
    },
    async invoke(context, args) {
      const prompt = String(args.prompt ?? "").trim();
      if (prompt.length === 0) return { ok: false, text: "缺少 prompt" };
      const duration = typeof args.duration === "number" ? args.duration : 4;
      if (!Number.isInteger(duration) || duration < 4 || duration > 15) {
        return { ok: false, text: "duration 必须是 4–15 的整数" };
      }
      const resolveMedia = (value: unknown): string | undefined => {
        if (typeof value !== "string" || value.length === 0) return undefined;
        if (/^(data:|https?:|mm_file:)/.test(value)) return value;
        try {
          return options.library.imageDataUrl(value);
        } catch {
          return value;
        }
      };
      const input: VideoGenerateInput = {
        prompt,
        duration,
        ...(typeof args.model === "string" ? { model: args.model } : {}),
        ...(args.resolution === "768P" || args.resolution === "2K" ? { resolution: args.resolution } : {}),
        ...(typeof args.ratio === "string" ? { ratio: args.ratio } : {}),
        ...(typeof args.generate_audio === "boolean" ? { generateAudio: args.generate_audio } : {}),
        ...(resolveMedia(args.first_frame) ? { firstFrame: resolveMedia(args.first_frame) as string } : {}),
        ...(resolveMedia(args.last_frame) ? { lastFrame: resolveMedia(args.last_frame) as string } : {}),
        ...(Array.isArray(args.reference_images) && args.reference_images.length > 0
          ? { referenceImages: args.reference_images.map((item) => resolveMedia(item)).filter((item): item is string => Boolean(item)) }
          : {}),
      };
      return gated(context, "video_generate", `生成视频（${duration}s）：${prompt.slice(0, 80)}`, async () => {
        const api = videoApi();
        const task = await api.create(input);
        const job = options.jobs.startFunction({
          characterName: context.characterName,
          label: `视频生成 ${task.taskId}`,
          run: async (append) => {
            const deadline = Date.now() + pollTimeout;
            for (;;) {
              if (Date.now() > deadline) throw new Error("视频生成轮询超时");
              await new Promise((resolve) => setTimeout(resolve, pollInterval));
              const current = await api.get(task.taskId);
              append(`状态：${current.status}`);
              if (current.status === "success") {
                const url = current.urls[0];
                if (!url) throw new Error("视频任务成功但没有返回下载地址");
                const result = await download(url);
                const extension = result.mime.includes("webm") ? "webm" : "mp4";
                const attachment = options.library.save(result.dataUrl, `generated-${task.taskId}.${extension}`);
                const deliverable = options.deliverables.add(
                  {
                    characterName: context.characterName,
                    title: `生成视频（${duration}s）`,
                    kind: "file",
                    libraryId: attachment.id,
                  },
                  options.clock.now(),
                );
                context.emit?.({
                  kind: "deliverable",
                  id: deliverable.id,
                  title: deliverable.title,
                  deliverableKind: "video",
                  libraryId: attachment.id,
                });
                append(`已保存到资料库：${attachment.id}`);
                return;
              }
              if (current.status === "failed" || current.status === "cancelled") {
                throw new Error(`视频任务 ${current.status}`);
              }
            }
          },
        });
        return { ok: true, text: `已启动视频生成任务 ${job.id}（MiniMax task ${task.taskId}）。用 background_task action=output 查看进度。` };
      });
    },
  };

  const imageEnhance: ToolDefinition = {
    name: "image_enhance_prompt",
    description: "用 H3-Image-Context-IR 只增强图片提示词，不生成图片（失败不计费）。",
    parameters: {
      prompt: { type: "string", required: true, description: "原始提示词" },
      aspect_ratio: { type: "string", description: "目标宽高比" },
      area: { type: "string", description: "1K / 2K / 4K" },
    },
    concurrencySafe: true,
    async invoke(_context, args) {
      const prompt = String(args.prompt ?? "").trim();
      if (prompt.length === 0) return { ok: false, text: "缺少 prompt" };
      try {
        const result = await imageApi().enhancePrompt({
          prompt,
          ...(typeof args.aspect_ratio === "string" ? { aspectRatio: args.aspect_ratio } : {}),
          ...(args.area === "1K" || args.area === "2K" || args.area === "4K" ? { area: args.area } : {}),
        });
        if (result.revisedPrompt.length === 0) return { ok: false, text: "接口没有返回增强后的提示词" };
        return { ok: true, text: result.revisedPrompt };
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };

  const videoEnhance: ToolDefinition = {
    name: "video_enhance_prompt",
    description: "用 H3-Context-IR 把描述增强成结构化视频提示词（不生成视频）。",
    parameters: { prompt: { type: "string", required: true, description: "原始描述" } },
    concurrencySafe: true,
    async invoke(_context, args) {
      const prompt = String(args.prompt ?? "").trim();
      if (prompt.length === 0) return { ok: false, text: "缺少 prompt" };
      try {
        const result = await videoApi().enhancePrompt({ prompt });
        if (result.revisedPrompt.length === 0) return { ok: false, text: "接口没有返回增强后的提示词" };
        return { ok: true, text: result.revisedPrompt };
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };

  return [imageGenerate, imageEdit, imageEnhance, videoGenerate, videoEnhance];
}
