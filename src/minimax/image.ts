/**
 * MiniMax 图片生成与编辑（H3-Image / H3-Image-Highspeed）。
 *
 * 只做 HTTP + 结果 URL 解析；落库与审批在工具层。
 */

import { collectUrls, createMinimaxClient } from "./client.ts";
import type { MinimaxClientOptions } from "./client.ts";

export interface ImageGenerateInput {
  prompt: string;
  model?: string;
  n?: number;
  size?: string;
  aspectRatio?: string;
  area?: "1K" | "2K" | "4K";
  promptOptimizer?: boolean;
}

export interface ImageEditInput extends ImageGenerateInput {
  /** 参考图：data URL、公网 URL 或 mm_file://。 */
  referenceImages: string[];
}

export interface ImageResult {
  urls: string[];
  raw: unknown;
}

export interface ImageApi {
  generate(input: ImageGenerateInput, signal?: AbortSignal): Promise<ImageResult>;
  edit(input: ImageEditInput, signal?: AbortSignal): Promise<ImageResult>;
  /** H3-Image-Context-IR：只增强提示词，不生成图片。 */
  enhancePrompt(input: { prompt: string; aspectRatio?: string; area?: "1K" | "2K" | "4K" }, signal?: AbortSignal): Promise<{ revisedPrompt: string; raw: unknown }>;
}

export function createImageApi(options: MinimaxClientOptions = {}): ImageApi {
  const client = createMinimaxClient(options);
  const model = options.baseUrl ? "MiniMax-H3-Image" : "MiniMax-H3-Image";

  function bodyOf(input: ImageGenerateInput): Record<string, unknown> {
    return {
      model: input.model ?? model,
      prompt: input.prompt,
      ...(input.n !== undefined ? { n: input.n } : {}),
      ...(input.size ? { size: input.size } : {}),
      ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
      ...(input.area ? { area: input.area } : {}),
      ...(input.promptOptimizer !== undefined ? { prompt_optimizer: input.promptOptimizer } : {}),
    };
  }

  return {
    async generate(input, signal) {
      if (input.prompt.trim().length === 0) throw new Error("图片生成需要 prompt");
      const raw = await client.request("/images/generations", { body: bodyOf(input), ...(signal ? { signal } : {}) });
      const urls = collectUrls(raw);
      if (urls.length === 0) throw new Error("图片生成没有返回可用的图片 URL");
      return { urls, raw };
    },
    async edit(input, signal) {
      if (input.prompt.trim().length === 0) throw new Error("图片编辑需要 prompt");
      if (input.referenceImages.length === 0) throw new Error("图片编辑至少需要 1 张参考图");
      if (input.referenceImages.length > 16) throw new Error("参考图最多 16 张");
      const raw = await client.request("/images/edits", {
        body: {
          ...bodyOf(input),
          images: input.referenceImages.map((imageUrl) => ({ image_url: imageUrl })),
        },
        ...(signal ? { signal } : {}),
      });
      const urls = collectUrls(raw);
      if (urls.length === 0) throw new Error("图片编辑没有返回可用的图片 URL");
      return { urls, raw };
    },
    async enhancePrompt(input, signal) {
      if (input.prompt.trim().length === 0) throw new Error("提示词增强需要 prompt");
      const raw = await client.request("/h3_image_context_ir", {
        body: {
          model: "MiniMax-H3-Image",
          prompt: input.prompt,
          ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
          ...(input.area ? { area: input.area } : {}),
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
