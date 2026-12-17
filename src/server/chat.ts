/**
 * 对话服务：把"发一条消息"变成"跑一轮"。
 *
 * 有工具时走工具调用循环；带 onEvent 时把过程事件（模型回合、工具调用、工具结果）
 * 一条条交出去，界面据此做进度流。
 */

import type { IPU, IPUMessage, IPUMessagePart, IPUToolSchema } from "../ipu/ipu.ts";
import { createDynamicIPU } from "../ipu/dynamic-ipu.ts";
import { computeCoverage } from "../experience/coverage.ts";
import type { HistoryMessage, MessageAttachment } from "../data-shape/message.ts";
import type { ExperienceService } from "../plugins/experience-plugin.ts";
import { createContextFrame, type ContextFrame } from "../experience/context-frame.ts";
import type { ToolService } from "../tool/tool-service.ts";
import type { ToolLoopEvent, ToolRoundTranscript } from "../tool/tool-loop.ts";
import type { ToolCallRecord } from "../weaver/tool-loop.ts";
import { runToolLoop } from "../tool/tool-loop.ts";
import type { CharacterReader } from "./characters.ts";
import type { TurnTrace } from "./trajectory-store.ts";

export type TurnEvent =
  | { kind: "turn/start"; characterName: string; text: string }
  | ToolLoopEvent
  | { kind: "turn/delta"; characterName: string; text: string }
  | { kind: "turn/reasoning"; characterName: string; text: string }
  | {
      kind: "turn/metrics";
      characterName: string;
      durationMilliseconds: number;
      firstTokenMilliseconds?: number;
      outputTokensPerSecond?: number;
      inputTokens?: number;
      /** 最后一次模型请求的输入 token（真实上下文规模）。 */
      contextTokens?: number;
      /** 最后一次请求命中缓存的部分。 */
      cachedContextTokens?: number;
      outputTokens?: number;
    }
  | { kind: "turn/usage"; usage: { inputIcp: number; reasoningIcp: number; answerIcp: number; totalIcp: number } }
  | { kind: "turn/end"; reply: string }
  | { kind: "turn/error"; message: string };

export interface SendMessageInput {
  name: string;
  text: string;
  /** 外部来源标识；用户直接输入时不设置。 */
  source?: string;
  images?: string[];
  videos?: string[];
  imageDetail?: "low" | "default" | "high";
  imageMaxLongSidePixel?: number;
  videoDetail?: "low" | "default" | "high";
  videoFps?: number;
  attachments?: import("../data-shape/message.ts").MessageAttachment[];
}

/** 模型能吃哪些媒体；缺省表示都支持（旧调用方不回退行为）。 */
export interface MediaCapability {
  images: boolean;
  videos: boolean;
}

/** 单轮媒体预算；超出按"保留最近 N 个 + 降清晰度 + 记日志"处理。 */
export interface MediaLimits {
  maxImages?: number;
  maxVideos?: number;
  maxImageBytes?: number;
  maxVideoBytes?: number;
}

export interface SendMessageOutcome {
  ok: boolean;
  reply?: string;
  toolCalls?: number;
  error?: string;
}

export interface ChatService {
  send(input: SendMessageInput, onEvent?: (event: TurnEvent) => void): Promise<SendMessageOutcome>;
}

export interface ChatServiceOptions {
  reader: CharacterReader;
  /** 每次真实模型请求完成后记录一条 call event。 */
  onCall?: (name: string, call: ToolCallRecord, turnId: string) => void;
  /** 每次模型请求前（快照用）。 */
  onModelRequest?: (name: string, turnId: string, info: { round: number; messages: IPUMessage[]; tools: IPUToolSchema[] }) => void;
  /** 每次模型请求后（缓存对账用）。 */
  onModelResponse?: (name: string, turnId: string, info: { round: number; inputTokens?: number; cachedInputTokens?: number; outputTokens?: number }) => void;
  experienceOf(name: string): ExperienceService;
  /** 把历史附件引用投影成可再次发给模型的 data URL（宿主接资料库）。 */
  projectHistoryAttachments?: (
    attachments: MessageAttachment[],
  ) => { images: string[]; videos: string[] };
  /** 历史附件预算：默认最多 4 张图、1 段视频；只从当前请求仍然保留的未归档历史里取图。 */
  historyAttachmentLimits?: { images?: number; videos?: number };
  /** 回合内刷新状态块里的运行时行（例如 update_runtime 之后）；不给则状态块保持回合开始时的快照。 */
  runtimeStateTextFor?: (characterName: string, stateText: string) => string;
  /** 当前模型能不能吃图片/视频；不支持时换成文字占位而不是静默丢图。 */
  mediaCapabilitiesFor?: (characterName: string) => MediaCapability;
  /** 单轮媒体预算；默认 8 张图 / 2 段视频 / 图 20MB / 视频 50MB。 */
  mediaLimits?: MediaLimits;
  /** 降级与卸载要留痕；不给就只返回占位文本。 */
  logger?: import("../common/logger.ts").Logger;
  /** @file / @character 引用解析：返回给模型的上下文文本，或明确的错误。 */
  resolveReference?: (
    kind: "file" | "character",
    value: string,
  ) => { ok: true; text: string } | { ok: false; error: string };
  ipu?: IPU;
  /** 按角色解析智能基元：换模型这类运行时覆盖走这里。 */
  ipuFor?: (characterName: string) => IPU;
  /** 按角色解析模型价格；用于把 token/缓存折算成智点。 */
  pricingFor?: (characterName: string) => {
    inputPerMillion?: number;
    cachedInputPerMillion?: number;
    outputPerMillion?: number;
  };
  /** 被叫停的角色直接拒绝：返回原因即拒绝，返回 undefined 才继续。 */
  blockedReason?: (characterName: string) => string | undefined;
  /** 一轮成功后回调：给"查看上一轮"这类只读能力用。 */
  /** 本轮块 0 的来源：宿主按 config/身体/角色管理动态重建。 */
  systemPromptFor?: (name: string) => string;
  /** 包一层回合生命周期：用来登记取消句柄（停止生成）。 */
  withTurn?: <T>(name: string, work: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  onTurnFinished?: (
    characterName: string,
    result: { reply: string; reasoning: string; usage: { inputIcp: number; reasoningIcp: number; answerIcp: number; totalIcp: number } },
  ) => void;
  /** 一轮成功后保存轨迹（内存环形缓冲）。 */
  onTrace?: (trace: TurnTrace) => void;
  tools?: ToolService;
  /** 单轮工具调用上限；不给则使用工具循环默认值（20）。 */
  maxToolCallsPerTurn?: number;
  /** 角色级串行：由宿主提供，保证同一角色同时只跑一个 turn。 */
  withLock?: <T>(name: string, work: () => Promise<T>) => Promise<T>;
}

export function createChatService(options: ChatServiceOptions): ChatService {
  /** MiniMax 图片 URL/base64 上限 10MB；视频 URL/base64 上限 50MB（更大要走 Files API）。 */
  const IMAGE_BYTE_LIMIT = 10 * 1024 * 1024;
  const VIDEO_BYTE_LIMIT = 50 * 1024 * 1024;
  const MEDIA_LIMITS = {
    maxImages: options.mediaLimits?.maxImages ?? 8,
    maxVideos: options.mediaLimits?.maxVideos ?? 2,
    maxImageBytes: options.mediaLimits?.maxImageBytes ?? 20 * 1024 * 1024,
    maxVideoBytes: options.mediaLimits?.maxVideoBytes ?? 50 * 1024 * 1024,
  };

  function dataUrlBytes(url: string): number {
    if (!url.startsWith("data:")) return 0;
    const comma = url.indexOf(",");
    return comma === -1 ? 0 : Math.floor(((url.length - comma - 1) * 3) / 4);
  }

  function formatBytes(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
    return `${bytes}B`;
  }

  /**
   * 按能力与预算整理本轮媒体：不支持的换文字占位（带名称/大小/id），
   * 超预算从最旧的开始卸载，图片过多时把清晰度降到 low。
   */
  function applyMediaPolicy(
    name: string,
    input: SendMessageInput,
    historical: { images: string[]; videos: string[]; imageAttachments: import("../data-shape/message.ts").MessageAttachment[]; videoAttachments: import("../data-shape/message.ts").MessageAttachment[] },
  ): {
    images: string[];
    videos: string[];
    imageDetail?: "low" | "default" | "high";
    notes: string[];
  } {
    const capability = options.mediaCapabilitiesFor?.(name) ?? { images: true, videos: true };
    const currentAttachments = input.attachments ?? [];
    const currentImages = currentAttachments.filter((attachment) => attachment.mime.startsWith("image/"));
    const currentVideos = currentAttachments.filter((attachment) => attachment.mime.startsWith("video/"));
    const imageMeta = [...historical.imageAttachments, ...currentImages];
    const videoMeta = [...historical.videoAttachments, ...currentVideos];
    let images = [...historical.images, ...(input.images ?? [])];
    let videos = [...historical.videos, ...(input.videos ?? [])];
    const notes: string[] = [];
    const droppedImages: string[] = [];
    const droppedVideos: string[] = [];
    let omittedImages = 0;
    let omittedVideos = 0;

    if (!capability.images && images.length > 0) {
      for (let index = 0; index < images.length; index += 1) {
        const meta = imageMeta[index];
        notes.push(
          `[图片附件${meta ? `：${meta.name ?? meta.mime} ${formatBytes(meta.bytes)} id=${meta.id.slice(0, 8)}` : ` ${index + 1}`} 未随消息发送：当前模型不支持图片输入]`,
        );
      }
      droppedImages.push(...images);
      images = [];
    }
    if (!capability.videos && videos.length > 0) {
      for (let index = 0; index < videos.length; index += 1) {
        const meta = videoMeta[index];
        notes.push(
          `[视频附件${meta ? `：${meta.name ?? meta.mime} ${formatBytes(meta.bytes)} id=${meta.id.slice(0, 8)}` : ` ${index + 1}`} 未随消息发送：当前模型不支持视频输入]`,
        );
      }
      droppedVideos.push(...videos);
      videos = [];
    }

    let imageBytes = images.reduce((sum, url) => sum + dataUrlBytes(url), 0);
    while (images.length > MEDIA_LIMITS.maxImages || (imageBytes > MEDIA_LIMITS.maxImageBytes && images.length > 1)) {
      const removed = images.shift();
      if (removed === undefined) break;
      imageBytes -= dataUrlBytes(removed);
      droppedImages.push(removed);
      omittedImages += 1;
    }
    if (omittedImages > 0) {
      notes.push(`[较早的 ${omittedImages} 张图片已按单轮预算省略]`);
    }
    let videoBytes = videos.reduce((sum, url) => sum + dataUrlBytes(url), 0);
    while (videos.length > MEDIA_LIMITS.maxVideos || (videoBytes > MEDIA_LIMITS.maxVideoBytes && videos.length > 1)) {
      const removed = videos.shift();
      if (removed === undefined) break;
      videoBytes -= dataUrlBytes(removed);
      droppedVideos.push(removed);
      omittedVideos += 1;
    }
    if (omittedVideos > 0) {
      notes.push(`[较早的 ${omittedVideos} 段视频已按单轮预算省略]`);
    }
    let imageDetail = input.imageDetail;
    if (images.length > 4 && imageDetail !== "low") {
      imageDetail = "low";
      notes.push("[图片数量较多，清晰度已降为 low]");
    }
    if (notes.length > 0) {
      options.logger?.warn("media.adjusted", {
        character: name,
        images: images.length,
        videos: videos.length,
        droppedImages: droppedImages.length,
        droppedVideos: droppedVideos.length,
        vision: capability.images,
        video: capability.videos,
      });
    }
    return {
      images,
      videos,
      ...(imageDetail ? { imageDetail } : {}),
      notes,
    };
  }
  /**
   * 历史附件重投影：上下文是渲染文本，图片/视频不会自己进后续请求。
   * 这里按"最近几条消息 + 张数/段数预算"取引用，交给宿主读资料库转 data URL。
   */
  function projectionFor(characterName: string): {
    images: string[];
    videos: string[];
    imageAttachments: MessageAttachment[];
    videoAttachments: MessageAttachment[];
  } {
    const projector = options.projectHistoryAttachments;
    const empty = { images: [] as string[], videos: [] as string[], imageAttachments: [] as MessageAttachment[], videoAttachments: [] as MessageAttachment[] };
    if (!projector) return empty;
    let history: HistoryMessage[] = [];
    try {
      const allHistory = options.reader.history(characterName);
      const experience = options.experienceOf(characterName);
      const summaries = typeof experience.summaries === "function" ? experience.summaries() : [];
      // 和上下文帧同一套覆盖规则：只重投影仍在当前历史里的消息附件；
      // 已被摘要/归档覆盖的旧消息不再把图捞回来，避免历史截图冒充当前输入。
      history = computeCoverage({ summaries: summaries ?? [], history: allHistory }).recent;
    } catch {
      return empty;
    }
    const maxImages = options.historyAttachmentLimits?.images ?? 4;
    const maxVideos = options.historyAttachmentLimits?.videos ?? 1;
    const picked: MessageAttachment[] = [];
    const seen = new Set<string>();
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const message = history[index];
      if (!message.attachments || message.attachments.length === 0) continue;
      for (const attachment of message.attachments) {
        if (seen.has(attachment.id)) continue;
        seen.add(attachment.id);
        picked.unshift(attachment);
      }
    }
    const images: MessageAttachment[] = [];
    const videos: MessageAttachment[] = [];
    for (let index = picked.length - 1; index >= 0; index -= 1) {
      if (images.length >= maxImages && videos.length >= maxVideos) break;
      const attachment = picked[index];
      if (attachment.mime.startsWith("image/") && images.length < maxImages && attachment.bytes <= IMAGE_BYTE_LIMIT) {
        images.unshift(attachment);
      } else if (
        attachment.mime.startsWith("video/") &&
        videos.length < maxVideos &&
        attachment.bytes <= VIDEO_BYTE_LIMIT
      ) {
        videos.unshift(attachment);
      }
    }
    if (images.length === 0 && videos.length === 0) return empty;
    try {
      const projected = projector([...images, ...videos]);
      return {
        images: projected.images,
        videos: projected.videos,
        imageAttachments: images,
        videoAttachments: videos,
      };
    } catch {
      return empty;
    }
  }

  function buildGenerator(
    name: string,
    onEvent?: (event: TurnEvent) => void,
    onRequest?: (messages: IPUMessage[]) => void,
  ): ((frame: ContextFrame, onReasoning?: (delta: string) => void, signal?: AbortSignal) => Promise<string | { text: string; transcript: ToolRoundTranscript[]; reasoning?: string; usage?: import("../experience/usage-store.ts").TurnUsage; tokens?: import("../ipu/ipu.ts").IPUUsage; contextTokens?: number; cachedContextTokens?: number; serverSearches?: import("../ipu/ipu.ts").IPUServerSearch[] }>) | undefined {
    const initialIpu = options.ipuFor?.(name) ?? options.ipu;
    const ipu = initialIpu
      ? createDynamicIPU(() => options.ipuFor?.(name) ?? options.ipu, initialIpu)
      : undefined;
    const tools = options.tools;
    const turnId = `${name}-chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (!ipu) return undefined;
    if (!tools) {
      // 没有工具也要能流式：直接走纯文本流。
      if (!onEvent || !ipu.streamText) return undefined;
      return async (frame: ContextFrame, _onReasoning?: (delta: string) => void, signal?: AbortSignal) =>
        (onRequest?.([...frame.messages]), ipu.streamText!(
          { purpose: "chat", messages: frame.messages },
          (delta) => onEvent({ kind: "turn/delta", characterName: name, text: delta }),
          undefined,
          signal,
        ));
    }
    return async (frame: ContextFrame, onReasoning?: (delta: string) => void, signal?: AbortSignal) => {
      onRequest?.([...frame.messages]);
      const result = await runToolLoop(
        {
          ipu,
          invoker: {
            list: () => tools.list(name),
            invoke: (toolName, args, emit, signal) => tools.invoke(name, toolName, args, emit, signal),
          },
          ...(options.pricingFor ? { pricingFor: () => options.pricingFor?.(name) } : {}),
          ...(options.runtimeStateTextFor
            ? {
                onBeforeRound: (frame: ContextFrame) => {
                  const nextState = options.runtimeStateTextFor?.(name, frame.doc.state);
                  return nextState && nextState !== frame.doc.state
                    ? createContextFrame({ ...frame.doc, state: nextState }, frame.projection)
                    : frame;
                },
              }
            : {}),
          ...(options.onCall ? { onCall: (call: ToolCallRecord) => options.onCall!(name, call, turnId) } : {}),
          ...(options.onModelRequest
            ? { onRequest: (info: { round: number; messages: IPUMessage[]; tools: IPUToolSchema[] }) => options.onModelRequest!(name, turnId, info) }
            : {}),
          ...(options.onModelResponse
            ? { onResponse: (info: { round: number; inputTokens?: number; cachedInputTokens?: number; outputTokens?: number }) => options.onModelResponse!(name, turnId, info) }
            : {}),
          ...(typeof options.maxToolCallsPerTurn === "number" ? { maxToolCalls: options.maxToolCallsPerTurn } : {}),
          onEvent,
          ...(signal ? { signal } : {}),
          ...(onEvent
            ? {
                onDelta: (delta: string) => onEvent({ kind: "turn/delta", characterName: name, text: delta }),
                onReasoning: (delta: string) => {
                  onEvent({ kind: "turn/reasoning", characterName: name, text: delta });
                  onReasoning?.(delta);
                },
              }
            : { ...(onReasoning ? { onReasoning } : {}) }),
        },
        { frame },
      );
      return {
        text: result.finalText,
        transcript: result.transcript,
        reasoning: result.reasoning,
        usage: result.usage,
        tokens: result.tokens,
        ...(result.contextTokens !== undefined ? { contextTokens: result.contextTokens } : {}),
        ...(result.cachedContextTokens !== undefined ? { cachedContextTokens: result.cachedContextTokens } : {}),
        ...(result.contextDigest ? { contextDigest: result.contextDigest } : {}),
        ...(result.serverSearches && result.serverSearches.length > 0 ? { serverSearches: result.serverSearches } : {}),
      };
    };
  }

  return {
    async send(input, onEvent) {
      if (input.text.trim().length === 0 && (input.images?.length ?? 0) === 0 && (input.videos?.length ?? 0) === 0) {
        return { ok: false, error: "消息不能为空" };
      }
      const historical = projectionFor(input.name);
      const media = applyMediaPolicy(input.name, input, historical);
      const currentImageInput = input.images ?? [];
      const currentVideoInput = input.videos ?? [];
      // applyMediaPolicy 把历史媒体排在当前媒体前面并从最旧开始卸载；
      // 剩下的历史媒体属于历史消息，不能混进当前用户消息。
      const historicalImageCount = Math.max(0, media.images.length - Math.min(currentImageInput.length, media.images.length));
      const historicalVideoCount = Math.max(0, media.videos.length - Math.min(currentVideoInput.length, media.videos.length));
      const currentImages = media.images.slice(historicalImageCount);
      const currentVideos = media.videos.slice(historicalVideoCount);
      const usedHistoricalImages = historical.imageAttachments.slice(
        Math.max(0, historical.imageAttachments.length - historicalImageCount),
      );
      const usedHistoricalVideos = historical.videoAttachments.slice(
        Math.max(0, historical.videoAttachments.length - historicalVideoCount),
      );
      const historyMedia: Array<{ attachmentId: string; part: IPUMessagePart }> = [
        ...usedHistoricalImages.map((attachment, index) => ({
          attachmentId: attachment.id,
          part: {
            type: "image",
            url: media.images[index],
            ...(media.imageDetail ? { detail: media.imageDetail } : {}),
          } as IPUMessagePart,
        })),
        ...usedHistoricalVideos.map((attachment, index) => ({
          attachmentId: attachment.id,
          part: {
            type: "video",
            url: media.videos[index],
            ...(input.videoDetail ? { detail: input.videoDetail } : {}),
            ...(input.videoFps !== undefined ? { fps: input.videoFps } : {}),
          } as IPUMessagePart,
        })),
      ];
      const referenceNotes: string[] = [];
      for (const match of input.text.matchAll(/@(file|character):([^\s@]+)/g)) {
        const kind = match[1] as "file" | "character";
        const value = match[2];
        const resolved = options.resolveReference?.(kind, value);
        if (!resolved) continue;
        if (!resolved.ok) return { ok: false, error: resolved.error };
        referenceNotes.push(resolved.text);
      }
      const blocked = options.blockedReason?.(input.name);
      if (blocked) return { ok: false, error: `角色已叫停：${blocked}` };
      const run = async (): Promise<SendMessageOutcome> => {
        const startedAt = Date.now();
        let firstTokenAt: number | undefined;
        const emit = (event: TurnEvent): void => {
          if (firstTokenAt === undefined && (event.kind === "turn/delta" || event.kind === "turn/reasoning")) {
            firstTokenAt = Date.now();
          }
          onEvent?.(event);
        };
        let requestMessages: IPUMessage[] = [];
        let toolRounds: ToolRoundTranscript[] = [];
        let experienceEvent: ((event: ToolLoopEvent) => void) | undefined;
        const uiEmit = (event: TurnEvent): void => {
          emit(event);
          experienceEvent?.(event as unknown as ToolLoopEvent);
        };
        const baseGenerator = buildGenerator(input.name, uiEmit, (messages) => {
          requestMessages = messages;
        });
        const generate = baseGenerator
          ? async (
              frame: ContextFrame,
              onReasoning?: (delta: string) => void,
              signal?: AbortSignal,
              eventSink?: (event: ToolLoopEvent) => void,
            ) => {
              experienceEvent = eventSink;
              try {
                const modelFrame = historyMedia.length > 0
                  ? createContextFrame({ ...frame.doc, historyMedia }, frame.projection)
                  : frame;
                const generated = await baseGenerator(modelFrame, onReasoning, signal);
                if (typeof generated === "object") toolRounds = generated.transcript;
                return generated;
              } finally {
                experienceEvent = undefined;
              }
            }
          : undefined;
        emit({ kind: "turn/start", characterName: input.name, text: input.text });
        try {
          const experience = options.experienceOf(input.name);
          const systemPrompt = options.systemPromptFor?.(input.name) ?? options.reader.systemPrompt(input.name);
          const runTurn = (signal?: AbortSignal) => experience.runTurn({
            userText: input.text,
            ...(input.source ? { source: input.source } : {}),
            ...(currentImages.length > 0 ? { images: currentImages } : {}),
            ...(currentVideos.length > 0 ? { videos: currentVideos } : {}),
            ...(media.imageDetail ? { imageDetail: media.imageDetail } : {}),
            ...(input.imageMaxLongSidePixel !== undefined
              ? { imageMaxLongSidePixel: input.imageMaxLongSidePixel }
              : {}),
            ...(input.videoDetail ? { videoDetail: input.videoDetail } : {}),
            ...(input.videoFps !== undefined ? { videoFps: input.videoFps } : {}),
            ...(media.notes.length + referenceNotes.length > 0
              ? { mediaNotes: [...media.notes, ...referenceNotes] }
              : {}),
            ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
            systemPrompt,
            ...(generate ? { generate } : {}),
            ...(signal ? { signal } : {}),
          });
          const result = options.withTurn ? await options.withTurn(input.name, runTurn) : await runTurn();
          await options.onTurnFinished?.(input.name, { reply: result.reply, reasoning: result.reasoning, usage: result.usage });
          const durationMilliseconds = Date.now() - startedAt;
          const outputTokens = result.tokens?.outputTokens;
          const outputTokensPerSecond = outputTokens && durationMilliseconds > 0
            ? Math.round((outputTokens / (durationMilliseconds / 1000)) * 10) / 10
            : undefined;
          emit({
            kind: "turn/metrics",
            characterName: input.name,
            durationMilliseconds,
            ...(firstTokenAt !== undefined ? { firstTokenMilliseconds: firstTokenAt - startedAt } : {}),
            ...(outputTokensPerSecond !== undefined ? { outputTokensPerSecond } : {}),
            ...(result.tokens?.inputTokens !== undefined ? { inputTokens: result.tokens.inputTokens } : {}),
            ...(result.contextTokens !== undefined ? { contextTokens: result.contextTokens } : {}),
            ...(result.cachedContextTokens !== undefined ? { cachedContextTokens: result.cachedContextTokens } : {}),
            ...(outputTokens !== undefined ? { outputTokens } : {}),
          });
          emit({ kind: "turn/usage", usage: result.usage });
          emit({ kind: "turn/end", reply: result.reply });
          options.onTrace?.({
            id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
            characterName: input.name,
            at: new Date().toISOString(),
            userText: input.text,
            reply: result.reply,
            reasoning: result.reasoning,
            requestMessages: requestMessages.map((message) => ({
              ...message,
              ...(message.images ? { images: message.images.map(() => "<image>") } : {}),
              ...(message.videos ? { videos: message.videos.map(() => "<video>") } : {}),
            })),
            toolRounds,
            usage: result.usage,
            ...(result.tokens ? { tokens: result.tokens } : {}),
            ...(result.contextDigest ? { contextDigest: result.contextDigest } : {}),
            timing: {
              startedAt: new Date(startedAt).toISOString(),
              durationMilliseconds,
              ...(firstTokenAt !== undefined ? { firstTokenMilliseconds: firstTokenAt - startedAt } : {}),
              ...(outputTokensPerSecond !== undefined ? { outputTokensPerSecond } : {}),
            },
          });
          return { ok: true, reply: result.reply };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          emit({ kind: "turn/error", message });
          return { ok: false, error: message };
        }
      };
      try {
        return options.withLock ? await options.withLock(input.name, run) : await run();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        onEvent?.({ kind: "turn/error", message });
        return { ok: false, error: message };
      }
    },
  };
}
