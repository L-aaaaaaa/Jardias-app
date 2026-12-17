/**
 * 经验文档插件：提供 `experience` 服务。
 *
 * 依赖声明式：`dependsOn: ["ipu"]`，内核保证 ipu 先装载。
 * 配置走强校验：多余字段直接拒绝。
 *
 * 服务构造被抽成 createExperienceService，多角色宿主可以给每个角色各造一份，
 * 不必为每个角色都写一个插件定义。
 */

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createSystemClock } from "../common/clock.ts";
import type { Clock } from "../common/clock.ts";
import type { PyramidPolicy } from "../data-shape/config.ts";
import type { ExperienceDocument } from "../data-shape/experience.ts";
import type { HistoryMessage, MessageRole } from "../data-shape/message.ts";
import type { TimeRange } from "../data-shape/time.ts";
import type { ToolLoopEvent, ToolRoundTranscript } from "../tool/tool-loop.ts";
import type { IPU } from "../ipu/ipu.ts";
import { stripForeignToolMarkup } from "../ipu/tool-markup.ts";
import type { PluginDefinition } from "../kernel/plugin.ts";
import { validateConfig } from "../kernel/config-schema.ts";
import type { OutgoingMessage } from "../experience/assemble-messages.ts";
import { assembleMessages } from "../experience/assemble-messages.ts";
import type { ContextDigest, ContextFrame } from "../experience/context-frame.ts";
import { createContextFrame } from "../experience/context-frame.ts";
import type { ExperienceStore } from "../experience/experience-store.ts";
import { createExperienceStore } from "../experience/experience-store.ts";
import type { HistoryStore } from "../experience/history-store.ts";
import { createHistoryStore } from "../experience/history-store.ts";
import type { AppendRequest } from "../experience/history-store.ts";
import { removeCompressionLog } from "../experience/compression-log.ts";
import { createLayerStore } from "../experience/layer-store.ts";
import { createPyramid } from "../experience/pyramid.ts";
import type { PyramidService } from "../experience/pyramid.ts";
import type { RecallInput, RecallOutcome } from "../experience/recall.ts";
import { recallMemory } from "../experience/recall.ts";
import { appendMsg1, composeMsg1, renderExperience, renderMsg1Header } from "../experience/render-experience.ts";
import { canAppend, clearMsg1Prefix, readMsg1Prefix, watermarkOf, writeMsg1Prefix, type Msg1Snapshot } from "../experience/msg1-prefix.ts";
import { readState, renderStateText, writeState } from "../experience/state-store.ts";
import type { CharacterState, CharacterHint, RuntimeHint } from "../experience/state-store.ts";
import { createTurnJournal } from "../experience/turn-journal.ts";
import { addUsage, estimateIcp, estimateTurnUsage, readUsage } from "../experience/usage-store.ts";
import { appendEdit, readEdits } from "../experience/halt-and-edits.ts";
import { CHARACTER_DATA_FILES } from "../character/character-paths.ts";
import { extractSystemPrompt } from "../experience/system-prompt.ts";
import { buildUserMediaParts, renderUserTurn } from "../experience/user-turn.ts";
import { replaceIdentitySection } from "../character/system-prompt.ts";
import type { DocumentRequest, HistoryArchiveOutcome, RoundController, RoundInput, RoundOutcome } from "../experience/round-controller.ts";
import { createRoundController } from "../experience/round-controller.ts";
import type { TopicOutcome } from "../experience/topic.ts";
import { createTopicService } from "../experience/topic.ts";
import type { TopicService } from "../experience/topic.ts";

export interface AppendMessageRequest {
  role: MessageRole;
  text: string;
  time: string;
  source?: string;
  hidden?: boolean;
  hop?: number;
  deliveryId?: string;
  attachments?: import("../data-shape/message.ts").MessageAttachment[];
}

export interface TurnInput {
  systemPrompt: string;
  /** 有值 = 用户输入（进块 3）；无值 = 跨角色/时策触发（输入已在历史里）。 */
  userText?: string;
  /** 外部来源标识；直接用户输入时为空。 */
  source?: string;
  /** 跨角色投递的幂等标识，随用户消息一起落盘。 */
  deliveryId?: string;
  /** 本轮用户图片的 data URL（历史只存 attachments 引用）。 */
  images?: string[];
  videos?: string[];
  imageDetail?: "low" | "default" | "high";
  /** 图片长边像素上限（MiniMax: max_long_side_pixel）。 */
  imageMaxLongSidePixel?: number;
  /** 视频清晰度与抽帧率。 */
  videoDetail?: "low" | "default" | "high";
  videoFps?: number;
  /** 模型不支持某种媒体时，附在用户消息后的文字占位。 */
  mediaNotes?: string[];
  /** 本轮用户附件元信息。 */
  attachments?: import("../data-shape/message.ts").MessageAttachment[];
  /** 只在本轮生效、不落盘的系统级补丁（提示词协议的工具目录等）。 */
  systemAppendix?: string;
  /** 自定义生成策略（例如带工具调用循环）；不给就单次调 ipu。 */
  generate?: (
    frame: ContextFrame,
    onReasoning?: (delta: string) => void,
    signal?: AbortSignal,
    onEvent?: (event: ToolLoopEvent) => void,
  ) => Promise<string | { text: string; transcript: ToolRoundTranscript[]; reasoning?: string; usage?: import("../experience/usage-store.ts").TurnUsage; tokens?: import("../ipu/ipu.ts").IPUUsage; contextTokens?: number; cachedContextTokens?: number; serverSearches?: import("../ipu/ipu.ts").IPUServerSearch[]; contextDigest?: ContextDigest }>;
  /** 外部取消信号：用户点"停止"时中断在途请求。 */
  signal?: AbortSignal;
}

export interface TurnResult {
  reply: string;
  archived: number;
  reasoning: string;
  usage: { inputIcp: number; reasoningIcp: number; answerIcp: number; totalIcp: number };
  tokens?: { inputTokens: number; outputTokens: number; cachedInputTokens?: number; reasoningTokens?: number };
  /** 最后一次模型请求的输入 token（真实上下文规模）。 */
  contextTokens?: number;
  /** 最后一次请求命中缓存的部分。 */
  cachedContextTokens?: number;
  /** 本轮请求的上下文指纹（与 call.jsonl 的 contextDigest 对齐）。 */
  contextDigest?: ContextDigest;
}

export interface ExperienceService {
  runRound(input: RoundInput): Promise<RoundOutcome>;
  /** 每轮开始时重置记忆动作计数；由 runTurn 内部调用。 */
  beginTurn(turnId: string): void;
  /** 系统级限制：同一轮只允许一次归档/摘要动作。 */
  requestMemoryAction(): { allowed: boolean; reason?: string };
  /** 归档失败/中断时退回本轮额度，允许修正后重试。 */
  releaseMemoryAction(): void;
  /** 真实一轮：先按块 3 拼上下文，再要模型回复，最后落库。 */
  runTurn(input: TurnInput): Promise<TurnResult>;
  archiveRecentRounds(): Promise<RoundOutcome["archived"]>;
  document(request: DocumentRequest): ExperienceDocument;
  markdown(request: DocumentRequest): string;
  messages(request: DocumentRequest): OutgoingMessage[];
  /** 渲染并落盘，返回写入的 markdown。 */
  persist(request: DocumentRequest): string;
  /** 启动时按权威数据重建视图：不改历史/摘要/状态，只重写 experience.md。 */
  persistView(): string;
  /** 运行时参数（模型/思考/温度）变化后，按最新配置重建系统提示词并重渲染。 */
  refreshSystemPrompt(): string;
  recall(input: RecallInput): RecallOutcome;
  archiveTopic(input: { label: string; timeRanges: TimeRange[]; userTurns?: number; detailRatio?: number }): Promise<TopicOutcome>;
  upgradeTopic(label: string): Promise<TopicOutcome>;
  /** 撤销一条 L1 摘要，让原文重新进入近期区；用于坏摘要/误归档回滚。 */
  rollbackSummary(id: string): { ok: boolean; error?: string };
  archiveHistory(input: {
    timeRanges: TimeRange[];
    keepTimeRanges?: TimeRange[];
    detailRatio?: number;
    preview?: boolean;
  }): Promise<HistoryArchiveOutcome>;
  summaries(): ReturnType<PyramidService["summaries"]>;
  /** 话题摘要（按标签召回时用）。 */
  topicSummaries(): ReturnType<TopicService["summaries"]>;
  /** 改写身份（块 0）。下一轮起生效，本轮已经拼好的上下文不变。 */
  updateIdentity(systemPrompt: string): void;
  /** 用户反向编辑：改一条还没被摘要覆盖的消息。 */
  editMessage(id: number, text: string): { ok: boolean; error?: string };
  state(): CharacterState;
  usage(): { turns: number; promptCharacters: number; replyCharacters: number; icp: number };
  edits(): Array<{ id: number; before: string; after: string; at: string }>;
  /** 追加一条历史消息（角色间投递与助手回复都走这里）。 */
  appendMessage(input: AppendMessageRequest): HistoryMessage;
  /** 恢复/修复用：直接写一条带 toolCalls/toolCallId 的完整历史记录。 */
  appendHistory(input: AppendRequest): HistoryMessage;
  history(): HistoryMessage[];
}

export interface ExperienceServiceOptions {
  characterDirectory: string;
  policy: PyramidPolicy;
  ipu: IPU;
  clock: Clock;
  topicLevelThreshold?: number;
  /** 当前模型上下文上限；写进块 3 的预算提示。 */
  contextLimit?: number;
  /** 是否把 reasoning 渲染进模型上下文；历史本身始终保留。 */
  includeReasoning?: () => boolean;
  /** 当前运行时参数；写进块 3「运行时」，避免配置变化打掉块 0 缓存。 */
  runtimeFor?: () => RuntimeHint;
  /** 当前可协作角色；写进块 3「角色列表」，避免角色变化打掉块 0 缓存。 */
  charactersFor?: () => CharacterHint[];
  /** 块 0 的来源；归档后重渲染要用它保持系统提示词不变。 */
  systemPrompt?: string;
  /** 身份正文改动时写回 config.json。 */
  onIdentityChange?: (systemPrompt: string) => void;
  /** 重新生成整块系统提示词（身份之外的章节跟着当前状态走）。 */
  rebuildSystemPrompt?: () => string;
  /** 块 2 工具清单的来源；不给则文档里没有工具段。 */
  toolsFor?: () => import("../data-shape/experience.ts").DocumentTool[];
  /** 临时加载的长尾工具：定义进块 2，不进 tools 字段。 */
  extraToolsFor?: () => import("../data-shape/experience.ts").DocumentTool[];
}

export interface ExperiencePluginOptions {
  characterDirectory: string;
  policy: PyramidPolicy;
  clock?: Clock;
  /** 身份正文改动时写回 config.json。 */
  onIdentityChange?: (systemPrompt: string) => void;
  /** 重新生成整块系统提示词（身份之外的章节跟着当前状态走）。 */
  rebuildSystemPrompt?: () => string;
}

const CONFIG_SCHEMA = {
  characterDirectory: { type: "string" as const, required: true },
  triggerRounds: { type: "number" as const, required: true },
  levelThreshold: { type: "number" as const, required: true },
  compressionRatio: { type: "number" as const, required: true },
  maxLevel: { type: "number" as const, required: true },
  topicLevelThreshold: { type: "number" as const, default: 5 },
};

export function createExperienceService(options: ExperienceServiceOptions): ExperienceService {
  let currentTurnId: string | null = null;
  let memoryActionsThisTurn = 0;
  const { policy, ipu, clock } = options;
  const characterDirectory = options.characterDirectory;
  const historyStore: HistoryStore = createHistoryStore(join(characterDirectory, CHARACTER_DATA_FILES.history));
  const experienceStore: ExperienceStore = createExperienceStore(join(characterDirectory, CHARACTER_DATA_FILES.experience));
  const summariesDirectory = join(characterDirectory, CHARACTER_DATA_FILES.summaries);
  const layerStore = createLayerStore({ directory: summariesDirectory, pyramid: "history" });
  const pyramid = createPyramid({ layerStore, ipu, policy, clock });
  const topicService = createTopicService({
    directory: summariesDirectory,
    ipu,
    clock,
    compressionRatio: policy.compressionRatio,
    levelThreshold: options.topicLevelThreshold ?? 5,
    maxLevel: policy.maxLevel,
  });
  const controller: RoundController = createRoundController({ historyStore, pyramid, policy, clock, topicService, summariesDirectory });
  let currentSystemPrompt = options.systemPrompt ?? "";
  /** 本轮是否被 update_identity 改过：改过就以磁盘上的块 0 为准。 */
  let identityChangedThisTurn = false;

  function markdown(request: DocumentRequest): string {
    // 状态块以磁盘上的 state.json 为准：工具或定时器随时可能改它。
    const stateText = request.state !== undefined
      ? request.state
      : renderStateText(readState(characterDirectory), undefined, options.runtimeFor?.(), options.charactersFor?.());
    return renderExperience(controller.buildDocument({
      ...request,
      state: stateText,
      tools: options.toolsFor?.() ?? request.tools,
      extraTools: options.extraToolsFor?.() ?? request.extraTools ?? [],
    }));
  }

  /** 历史里最后一条用户消息：视图要停靠在"上一次请求"上，而不是永远显示占位。 */
  function lastUserTurn(): { id: number; markdown: string } | null {
    const lastUser = [...historyStore.readAll()].reverse().find((message) => message.role === "user");
    if (!lastUser) return null;
    return { id: lastUser.id, markdown: renderUserTurn({ text: lastUser.text, time: lastUser.time }) };
  }
  /** 以磁盘上的块 0 为准：这一轮里模型可能刚改过自己的身份。 */
  function readPersistedSystemPrompt(): string {
    const markdown = experienceStore.read();
    if (!markdown) return "";
    const extracted = extractSystemPrompt(markdown);
    return extracted.length > 0 ? extracted : "";
  }

  /** 层文件变了就得重渲染，否则磁盘上的视图落后于权威。 */
  function rerender(): void {
    const turn = lastUserTurn();
    experienceStore.write(markdown({
      systemPrompt: currentSystemPrompt,
      userMessage: turn?.markdown ?? null,
      ...(turn ? { excludeMessageIds: [turn.id] } : {}),
    }));
  }

  /** 启动/外部重建：块 1 全量重渲染并写入前缀，标记 rebuilt。 */
  function rebuildMsg1Prefix(reason: string): void {
    const includeReasoning = options.includeReasoning?.() === true;
    const document = controller.buildDocument({ systemPrompt: currentSystemPrompt, userMessage: null });
    const entries = [...document.timeline, ...document.topics, ...document.documents];
    const parts = composeMsg1(entries, document.recent, includeReasoning);
    writeMsg1Prefix(characterDirectory, {
      prefix: parts.prefix,
      recentBody: parts.body,
      watermark: watermarkOf(entries, document.recent, includeReasoning),
      rebuilt: true,
      rebuiltAt: clock.now(),
      rebuiltReason: reason,
    });
  }

  return {
    runRound: (input) => controller.runRound(input),
    beginTurn: (turnId) => {
      currentTurnId = turnId;
      memoryActionsThisTurn = 0;
    },
    requestMemoryAction: () => {
      // runTurn 之外的直接工具调用（测试/维护）不做单轮限制。
      if (currentTurnId === null) return { allowed: true };
      if (memoryActionsThisTurn >= 1) {
        return {
          allowed: false,
          reason: "本轮已经做过一次归档/摘要，系统限制每轮一次；先完成当前用户任务，下一轮再整理。",
        };
      }
      memoryActionsThisTurn += 1;
      return { allowed: true };
    },
    releaseMemoryAction: () => {
      memoryActionsThisTurn = Math.max(0, memoryActionsThisTurn - 1);
    },
    async runTurn(input) {
      // 用户消息先落库：模型这一步可能失败、可能被中断，但用户说过的话不能丢。
      const appendedUser =
      input.userText !== undefined
      ? historyStore.append({
          role: "user",
          text: input.userText,
          time: clock.now(),
          ...(input.source ? { source: input.source } : {}),
          ...(input.deliveryId ? { deliveryId: input.deliveryId } : {}),
          ...(input.attachments ? { attachments: input.attachments } : {}),
        })
      : undefined;
      // 唤醒/时策触发没有新的用户输入：用历史里最后一条 user 消息当"本次用户消息"，
      // 这样触发轮也有 t_sent，重排定时任务时不用猜当前时间。
      const lastUser = appendedUser
        ?? [...historyStore.readAll()].reverse().find((message) => message.role === "user");
      // 系统级单轮记忆预算：不依赖模型是否遵守提示词。
      this.beginTurn(String(lastUser?.id ?? clock.now()));
      // 块 3 的正文在这里渲染好，作为文档字段进入上下文：模型收到什么，文档里就是什么。
      const attachmentCounts = {
        images: input.images?.length ?? 0,
        videos: input.videos?.length ?? 0,
        files: input.attachments?.length ?? 0,
      };
      const attachmentNote = attachmentCounts.images + attachmentCounts.videos + attachmentCounts.files === 0
        ? "[本轮附件：无]"
        : `[本轮附件：图片 ${attachmentCounts.images} 张、视频 ${attachmentCounts.videos} 段、文件 ${attachmentCounts.files} 个]`;
      const userTurn = lastUser
        ? renderUserTurn({
            text: lastUser.text,
            time: lastUser.time,
            notes: [
              ...(input.mediaNotes ?? []),
              attachmentNote,
            ],
          })
        : null;
      const userMedia = buildUserMediaParts({
        ...(input.images ? { images: input.images } : {}),
        ...(input.imageDetail ? { imageDetail: input.imageDetail } : {}),
        ...(input.imageMaxLongSidePixel !== undefined
          ? { imageMaxLongSidePixel: input.imageMaxLongSidePixel }
          : {}),
        ...(input.videos ? { videos: input.videos } : {}),
        ...(input.videoDetail ? { videoDetail: input.videoDetail } : {}),
        ...(input.videoFps !== undefined ? { videoFps: input.videoFps } : {}),
      });
      const liveJournal: AppendRequest[] = [];
      const liveCalls = new Map<string, { name: string; arguments: string }>();
      const persistedCallIds = new Set<string>();
      const persistedResultIds = new Set<string>();
      const persistedCallTexts = new Map<string, string>();
      let liveReasoning = "";
      let reasoningPersisted = false;
      let reasoningPersistedLength = 0;
      const journalTurnId = `turn-${lastUser?.id ?? clock.now()}-${clock.now()}`;
      const turnJournal = createTurnJournal(characterDirectory, journalTurnId);
      turnJournal.start(lastUser?.text ?? input.userText ?? "", clock.now());
      const includeReasoning = options.includeReasoning?.() === true;
      try {
        const previousState = readState(characterDirectory);
        const documentRequest = {
          systemPrompt: input.systemPrompt,
          ...(input.systemAppendix ? { systemAppendix: input.systemAppendix } : {}),
          userMessage: userTurn,
          excludeMessageIds: lastUser ? [lastUser.id] : [],
          tools: options.toolsFor?.(),
          extraTools: options.extraToolsFor?.(),
          ...(userMedia.length > 0 ? { userMedia } : {}),
          transient: [],
        };
        // 先用上次状态拼一帧，按真实 prompt 字符估算本轮上下文；再用估算值重拼块 3。
        // 这样归档后的下一轮不会仍显示归档前的高占用。
        // 块 1 走 append-only：上一轮前缀能续接就续接，否则全量重建（并标记）。
        const baseDocumentRaw = controller.buildDocument({
          ...documentRequest,
          state: renderStateText(previousState, undefined, options.runtimeFor?.(), options.charactersFor?.()),
        });
        const summaryEntries = [...baseDocumentRaw.timeline, ...baseDocumentRaw.topics, ...baseDocumentRaw.documents];
        const msg1Watermark = watermarkOf(summaryEntries, baseDocumentRaw.recent, includeReasoning);
        const persistedMsg1 = readMsg1Prefix(characterDirectory);
        let msg1Snapshot: Msg1Snapshot;
        let msg1Rebuilt = false;
        if (persistedMsg1 && canAppend(persistedMsg1.watermark, msg1Watermark, baseDocumentRaw.recent)) {
          // 只把水位之后的原文追加到旧前缀末尾；老消息一个字节都不重写。
          const appended = appendMsg1(
            renderMsg1Header(summaryEntries),
            persistedMsg1.recentBody ?? "",
            baseDocumentRaw.recent.slice(persistedMsg1.watermark.recentCount),
            includeReasoning,
          );
          msg1Snapshot = { prefix: appended.prefix, recentBody: appended.body, watermark: msg1Watermark };
        } else {
          // 归档/摘要变化/编辑/rollback/首次：全量重建，并打 rebuilt 标记。
          const rebuilt = composeMsg1(summaryEntries, baseDocumentRaw.recent, includeReasoning);
          msg1Snapshot = { prefix: rebuilt.prefix, recentBody: rebuilt.body, watermark: msg1Watermark, rebuilt: true };
          msg1Rebuilt = true;
        }
        const baseDocument = { ...baseDocumentRaw, msg1: msg1Snapshot, reasoningInContext: includeReasoning };
        const baseFrame = createContextFrame(baseDocument, input.generate ? "field" : "text");
        const estimatedTokens = estimateIcp(baseFrame.messages.map((message) => message.content).join("\n"));
        const documentRaw = controller.buildDocument({
          ...documentRequest,
          state: renderStateText(previousState, {
            usedTokens: estimatedTokens,
            ...(options.contextLimit !== undefined ? { limitTokens: options.contextLimit } : {}),
            ...(options.contextLimit !== undefined && options.contextLimit > 0
              ? { percent: estimatedTokens / options.contextLimit }
              : {}),
            estimated: true,
          }, options.runtimeFor?.(), options.charactersFor?.()),
        });
        // 上下文只从这一帧来：五块 + 文档里的 transient；没有第二条拼装路径。
        // 有生成器（原生工具调用）时常驻工具定义走 tools 字段；否则只能留在文首正文里。
        const document = { ...documentRaw, msg1: msg1Snapshot, reasoningInContext: includeReasoning };
        const frame = createContextFrame(document, input.generate ? "field" : "text");
        // 本轮实际发出的块 1 就是下一轮的前缀：落盘，供 append-only 续接。
        writeMsg1Prefix(characterDirectory, {
          ...msg1Snapshot,
          ...(msg1Rebuilt ? { rebuiltAt: clock.now(), rebuiltReason: "全量重建（归档/摘要变化/编辑/rollback）" } : {}),
        });
        const promptText = frame.messages.map((message) => message.content).join("\n");
        // 工具轮/审批等待期间也要把已经发生的 tool call 落历史；否则用户刷新后气泡消失。
        const liveEvent = (event: ToolLoopEvent): void => {
          if (event.kind === "tool/call") {
            const id = event.id ?? `live-${liveJournal.length + 1}`;
            const at = clock.now();
            liveCalls.set(id, { name: event.name, arguments: JSON.stringify(event.arguments ?? {}) });
            turnJournal.toolCall({ id, name: event.name, arguments: JSON.stringify(event.arguments ?? {}) }, at);
            const reasoningDelta = liveReasoning.slice(reasoningPersistedLength);
            historyStore.append({
              role: "assistant",
              text: event.assistantText ?? "",
              time: at,
              toolCalls: [{ id, name: event.name, arguments: JSON.stringify(event.arguments ?? {}) }],
              ...(reasoningDelta.trim().length > 0 ? { reasoning: reasoningDelta } : {}),
            });
            persistedCallIds.add(id);
            persistedCallTexts.set(id, event.assistantText ?? "");
            if (reasoningDelta.trim().length > 0 && !reasoningPersisted) {
              reasoningPersisted = true;
            }
            reasoningPersistedLength = liveReasoning.length;
          } else if (event.kind === "tool/result") {
            const id = event.id ?? `live-${liveJournal.length}`;
            const at = clock.now();
            liveCalls.delete(id);
            turnJournal.toolResult({ id, name: event.name, text: event.text }, at);
            historyStore.append({
              role: "tool",
              text: event.text,
              time: at,
              toolCallId: id,
              toolName: event.name,
            });
            persistedResultIds.add(id);
          }
        };
        const generated = input.generate
          ? await input.generate(
              frame,
              (delta) => {
                liveReasoning += delta;
              },
              input.signal,
              liveEvent,
            )
          : await ipu.complete({ purpose: "chat", messages: frame.messages });
        const rawReply = typeof generated === "string" ? generated : generated.text;
        const transcript = typeof generated === "string" ? [] : generated.transcript;
        const serverSearches = typeof generated === "string" ? undefined : generated.serverSearches;
        const reasoning = typeof generated === "string" ? "" : generated.reasoning ?? "";
        const finalReasoning = reasoningPersisted
          ? liveReasoning.slice(reasoningPersistedLength)
          : reasoning;
        const reply = stripForeignToolMarkup(rawReply.trim());
        if (reply.length === 0) throw new Error("ipu 返回空回复");
        const finalUsage = estimateTurnUsage(promptText, reasoning, reply);
        // 工具轮各自有消耗，最终回答再算一次；总消耗把每一轮都加进来，避免只显示最后一轮。
        const generatedUsage = typeof generated === "object" ? generated.usage : undefined;
        const usage = generatedUsage ?? (transcript.length > 0
          ? transcript.reduce(
              (sum, round) => {
                const roundUsage = round.usage ?? { inputIcp: 0, reasoningIcp: 0, answerIcp: 0, totalIcp: 0 };
                return {
                  inputIcp: sum.inputIcp + roundUsage.inputIcp,
                  reasoningIcp: sum.reasoningIcp + roundUsage.reasoningIcp,
                  answerIcp: sum.answerIcp + roundUsage.answerIcp,
                  totalIcp: sum.totalIcp + roundUsage.totalIcp,
                };
              },
              finalUsage,
            )
          : finalUsage);
        const generatedTokens = typeof generated === "object" ? generated.tokens : undefined;
        const contextTokens = typeof generated === "object" ? generated.contextTokens : undefined;
        const cachedContextTokens = typeof generated === "object" ? generated.cachedContextTokens : undefined;
        // 工具轮会追加过程消息：以最后一次真实请求的指纹为准，没有就退回首轮帧。
        const turnDigest = (typeof generated === "object" ? generated.contextDigest : undefined) ?? frame.digest;
        const tokens = generatedTokens
          ? {
              inputTokens: generatedTokens.inputTokens,
              outputTokens: generatedTokens.outputTokens,
              ...(generatedTokens.cachedInputTokens !== undefined
                ? { cachedInputTokens: generatedTokens.cachedInputTokens }
                : {}),
              ...(generatedTokens.reasoningTokens !== undefined
                ? { reasoningTokens: generatedTokens.reasoningTokens }
                : {}),
            }
          : undefined;
        const tokenFields: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; reasoningTokens?: number } = tokens ?? {};
        const turnUsage = { ...usage, ...tokenFields };
        // 落库时带上"最后一次请求的输入 token"与上下文指纹：界面显示占用、缓存对账都要看它们。
        const contextHash = turnDigest.totalHash;
        const historyUsage = contextTokens !== undefined
          ? { ...turnUsage, contextHash, contextTokens, ...(cachedContextTokens !== undefined ? { cachedContextTokens } : {}) }
          : { ...turnUsage, contextHash };
        // 工具调用按参考实现记进历史：assistant 带 tool_calls，随后是 tool 结果。
        for (const round of transcript) {
          const callsPersisted = round.toolCalls.length > 0 && round.toolCalls.every((call) => persistedCallIds.has(call.id));
          if (!callsPersisted) {
            historyStore.append({
              role: "assistant",
              text: round.assistantText,
              time: round.time || clock.now(),
              toolCalls: round.toolCalls,
              ...(round.usage
                ? {
                    usage: {
                      ...round.usage,
                      ...(round.tokens
                        ? {
                            inputTokens: round.tokens.inputTokens,
                            outputTokens: round.tokens.outputTokens,
                            ...(round.tokens.cachedInputTokens !== undefined
                              ? { cachedInputTokens: round.tokens.cachedInputTokens }
                              : {}),
                            ...(round.tokens.reasoningTokens !== undefined
                              ? { reasoningTokens: round.tokens.reasoningTokens }
                              : {}),
                          }
                        : {}),
                    },
                  }
                : {}),
            });
          } else if (
            round.assistantText.trim().length > 0 &&
            !round.toolCalls.some((call) => (persistedCallTexts.get(call.id) ?? "").trim().length > 0)
          ) {
            historyStore.append({
              role: "assistant",
              text: round.assistantText,
              time: round.time || clock.now(),
            });
          }
          for (const result of round.results) {
            if (!persistedResultIds.has(result.id)) {
              historyStore.append({
                role: "tool",
                text: result.text,
                time: result.time || clock.now(),
                toolCallId: result.id,
                toolName: result.name,
              });
            }
          }
        }
        let archived = 0;
        if (input.userText !== undefined) {
          const outcome = await controller.runRound({
            userText: input.userText,
            assistantText: reply,
            userMessageAlreadyAppended: true,
            ...(finalReasoning.length > 0 ? { reasoning: finalReasoning } : {}),
            usage: historyUsage,
            ...(serverSearches && serverSearches.length > 0 ? { serverSearches } : {}),
          });
          archived = outcome.archived.length;
        } else {
          historyStore.append({
            role: "assistant",
            text: reply,
            time: clock.now(),
            usage: historyUsage,
            ...(finalReasoning.length > 0 ? { reasoning: finalReasoning } : {}),
            ...(serverSearches && serverSearches.length > 0 ? { serverSearches } : {}),
          });
        }
        // 本轮刚改过身份才用磁盘上的版本；否则用本轮实际发给模型的块 0（它带着当前身体等动态信息）。
        const persisted = identityChangedThisTurn
          ? readPersistedSystemPrompt() || input.systemPrompt
          : input.systemPrompt;
        identityChangedThisTurn = false;
        currentSystemPrompt = persisted;
        addUsage(characterDirectory, promptText, reply);
        const previous = readState(characterDirectory);
        const at = clock.now();
        writeState(characterDirectory, {
          lastRound: {
            at,
            inputIcp: turnUsage.inputIcp,
            reasoningIcp: turnUsage.reasoningIcp,
            answerIcp: turnUsage.answerIcp,
            totalIcp: turnUsage.totalIcp,
          },
          cumulative: {
            inputIcp: previous.cumulative.inputIcp + turnUsage.inputIcp,
            reasoningIcp: previous.cumulative.reasoningIcp + turnUsage.reasoningIcp,
            answerIcp: previous.cumulative.answerIcp + turnUsage.answerIcp,
            totalIcp: previous.cumulative.totalIcp + turnUsage.totalIcp,
          },
          ...(contextTokens !== undefined
            ? {
                context: {
                  usedTokens: contextTokens,
                  ...(options.contextLimit !== undefined ? { limitTokens: options.contextLimit } : {}),
                  ...(options.contextLimit !== undefined && options.contextLimit > 0
                    ? { percent: contextTokens / options.contextLimit }
                    : {}),
                  at,
                },
              }
            : {}),
          updatedAt: at,
        });
        // 磁盘上的视图 = 上一次请求的四块：块 3 就是模型看到的那条用户消息。
        experienceStore.write(markdown({
          systemPrompt: persisted,
          userMessage: userTurn,
          ...(lastUser ? { excludeMessageIds: [lastUser.id] } : {}),
        }));
        currentTurnId = null;
        turnJournal.finish(clock.now());
        return {
          reply,
          archived,
          reasoning,
          usage: turnUsage,
          ...(contextTokens !== undefined ? { contextTokens } : {}),
          ...(cachedContextTokens !== undefined ? { cachedContextTokens } : {}),
          ...(tokens ? { tokens } : {}),
          contextDigest: turnDigest,
        };
      } catch (error) {
        // 未完成的工具轮：把已发生的 tool call/结果写进历史，并补齐取消标记。
        for (const pending of liveCalls.entries()) {
          historyStore.append({
            role: "tool",
            text: "[已取消] 本轮在审批/生成完成前被中断，工具未执行。",
            time: clock.now(),
            toolCallId: pending[0],
            toolName: pending[1].name,
          });
        }
        const partialText = (error as Error & { partialText?: string }).partialText;
        if (partialText && partialText.trim().length > 0) {
          historyStore.append({
            role: "assistant",
            text: partialText,
            time: clock.now(),
          });
        }
        turnJournal.finish(clock.now(), error instanceof Error ? error.message : String(error));
        // 失败也要把视图刷新一次，让已经落库的用户消息在块 1 里看得见。
        const previous = readState(characterDirectory);
        const at = clock.now();
        writeState(characterDirectory, {
          lastRound: {
            at,
            inputIcp: 0,
            reasoningIcp: 0,
            answerIcp: 0,
            totalIcp: 0,
            error: error instanceof Error ? error.message : String(error),
          },
          cumulative: previous.cumulative,
          ...(previous.context ? { context: previous.context } : {}),
          updatedAt: at,
        });
        experienceStore.write(markdown({
          systemPrompt: readPersistedSystemPrompt() || input.systemPrompt,
          userMessage: userTurn,
          ...(lastUser ? { excludeMessageIds: [lastUser.id] } : {}),
        }));
        currentTurnId = null;
        throw error;
      }
    },
    archiveRecentRounds: () => controller.archiveRecentRounds(),
    document: (request) => controller.buildDocument({
      ...request,
      tools: options.toolsFor?.() ?? request.tools,
      extraTools: options.extraToolsFor?.() ?? request.extraTools ?? [],
    }),
    markdown,
    messages: (request) => assembleMessages(markdown(request)),
    persist(request) {
      const rendered = markdown(request);
      experienceStore.write(rendered);
      return rendered;
    },
    persistView() {
      const persisted = readPersistedSystemPrompt();
      if (persisted.length > 0) currentSystemPrompt = persisted;
      rerender();
      // 启动重建视图时块 1 是全量渲染的，前缀也跟着重建并标记，避免沿用磁盘上过期的水位。
      rebuildMsg1Prefix("启动重建视图");
      return experienceStore.read() ?? "";
    },
    refreshSystemPrompt() {
      const rebuilt = options.rebuildSystemPrompt?.();
      if (rebuilt && rebuilt.trim().length > 0) currentSystemPrompt = rebuilt;
      rerender();
      return experienceStore.read() ?? "";
    },
    recall: (input) => recallMemory({ historyStore, clock }, input),
    archiveTopic: async (input) => {
      const outcome = await controller.archiveTopic(input);
      if (outcome.ok) rerender();
      return outcome;
    },
    archiveHistory: async (input) => {
      const outcome = await controller.archiveHistory(input);
      if (outcome.ok) rerender();
      return outcome;
    },
    summaries: () => pyramid.summaries(),
    topicSummaries: () => topicService.summaries(),
    upgradeTopic: async (label) => {
      const outcome = await topicService.upgrade(label);
      if (outcome.ok) rerender();
      return outcome;
    },
    rollbackSummary: (id) => {
      const trimmed = id.trim();
      if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return { ok: false, error: "summary id 格式不合法。" };
      const entry = [...pyramid.summaries(), ...topicService.summaries()].find((item) => item.id === trimmed);
      if (!entry) return { ok: false, error: `没有找到摘要 ${trimmed}。` };
      if (entry.level !== 1) {
        return { ok: false, error: "只允许回滚 L1 摘要；高层摘要请先回滚依赖它的 L1，避免破坏覆盖关系。" };
      }
      const file = join(summariesDirectory, `L${entry.level}`, `${trimmed}.json`);
      if (!existsSync(file)) return { ok: false, error: `摘要文件不存在：${file}` };
      try {
        rmSync(file, { force: true });
        removeCompressionLog(summariesDirectory, trimmed);
        rerender();
        return { ok: true };
      } catch (error) {
        return { ok: false, error: `回滚失败：${error instanceof Error ? error.message : String(error)}` };
      }
    },
    editMessage(id, text) {
      const messages = historyStore.readAll();
      const target = messages.find((message) => message.id === id);
      if (!target) return { ok: false, error: `没有 id=${id} 的消息` };
      const covered = pyramid
        .summaries()
        .some((entry) => entry.sourceTime.some((range) => target.time >= range[0] && target.time <= range[1]));
      if (covered) {
        return { ok: false, error: "这条消息已被摘要覆盖，先 recall_memory 取回原文再改" };
      }
      if (text.trim().length === 0) return { ok: false, error: "消息不能改成空" };
      historyStore.updateText(id, text.trim());
      appendEdit(characterDirectory, { id, before: target.text, after: text.trim(), at: clock.now() });
      // 用户改了原文，前缀里的旧文本失效：删掉水位文件，下一轮全量重建。
      clearMsg1Prefix(characterDirectory);
      rerender();
      return { ok: true };
    },
    state: () => readState(characterDirectory),
    usage: () => readUsage(characterDirectory),
    edits: () => readEdits(characterDirectory),
    updateIdentity(systemPrompt) {
      // 身份是数据：先写回 config.json，再整块重建（命名体系/引擎/角色管理跟着当前状态走）。
      identityChangedThisTurn = true;
      options.onIdentityChange?.(systemPrompt.trim());
      const rebuilt = options.rebuildSystemPrompt?.();
      if (rebuilt && rebuilt.trim().length > 0) {
        currentSystemPrompt = rebuilt;
      } else {
        const current = readPersistedSystemPrompt();
        currentSystemPrompt = current.includes("## 身份")
          ? replaceIdentitySection(current, systemPrompt).trim()
          : `## 身份\n\n${systemPrompt.trim()}`;
      }
      rerender();
    },
    appendMessage: (input) => historyStore.append(input),
    appendHistory: (input) => historyStore.append(input),
    history: () => historyStore.readAll(),
  };
}

export function createExperiencePlugin(options: ExperiencePluginOptions): PluginDefinition {
  const config = {
    characterDirectory: options.characterDirectory,
    triggerRounds: options.policy.triggerRounds,
    levelThreshold: options.policy.levelThreshold,
    compressionRatio: options.policy.compressionRatio,
    maxLevel: options.policy.maxLevel,
  };
  return {
    name: "experience",
    dependsOn: ["ipu"],
    config,
    validate(input) {
      return validateConfig(CONFIG_SCHEMA, input);
    },
    apply(context) {
      const policy: PyramidPolicy = {
        triggerRounds: context.config.triggerRounds as number,
        levelThreshold: context.config.levelThreshold as number,
        compressionRatio: context.config.compressionRatio as number,
        maxLevel: context.config.maxLevel as number,
      };
      const service = createExperienceService({
        characterDirectory: context.config.characterDirectory as string,
        policy,
        ipu: context.require<IPU>("ipu"),
        clock: options.clock ?? createSystemClock(),
        topicLevelThreshold: context.config.topicLevelThreshold as number,
        onIdentityChange: options.onIdentityChange,
        rebuildSystemPrompt: options.rebuildSystemPrompt,
      });
      context.provide("experience", service);
    },
  };
}
