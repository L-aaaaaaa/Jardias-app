/**
 * 角色宿主：一个进程内托管多个角色目录，共享一份经验服务缓存。
 *
 * 查看器、对话、工具调用都从这里取服务；角色之间不共享任何服务实例。
 */

import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Clock } from "../common/clock.ts";
import type { PyramidPolicy } from "../data-shape/config.ts";
import type { IPU } from "../ipu/ipu.ts";
import type { ExperienceService } from "../plugins/experience-plugin.ts";
import { createExperienceService } from "../plugins/experience-plugin.ts";
import { approvalSubmittedText, createApprovalGateway, runWithApproval } from "../tool/approval.ts";
import type { ApprovalGateway } from "../tool/approval.ts";
import type { ApprovalAuditEntry } from "../tool/approval.ts";
import type { ApprovalRuleStore } from "../tool/approval-rules.ts";
import { createExperienceTools } from "../tool/experience-tools.ts";
import { createRuntimeTools } from "../tool/runtime-tools.ts";
import { createWebTools } from "../tool/web-tools.ts";
import { createDshTools } from "../tool/dsh-tools.ts";
import { createFileTools } from "../tool/file-tools.ts";
import { createGitTools } from "../tool/git-tools.ts";
import { createTestTools } from "../tool/test-runner.ts";
import { createWriteTools } from "../tool/write-tools.ts";
import { createToolRegistry } from "../tool/registry.ts";
import type { ToolContext } from "../tool/registry.ts";
import { createSupervisorTools } from "../tool/supervisor-tools.ts";
import { createCharacterTools } from "../tool/character-tools.ts";
import { createShiceTools } from "../tool/shice-tools.ts";
import { createLibraryTools } from "../tool/library-tools.ts";
import type { LibraryStore } from "../library/attachment-store.ts";
import type { DocumentParser } from "../library/document-parser.ts";
import type { TrajectoryStore } from "./trajectory-store.ts";
import { createBrowserTools } from "../integrations/browser-tools.ts";
import { createCuaTools } from "../integrations/cua-tools.ts";
import { createOfficeTools } from "../integrations/office-tools.ts";
import { weave } from "../weaver/weave.ts";
import { createScheduler } from "../shice/scheduler.ts";
import type { Scheduler } from "../shice/scheduler.ts";
import { formatScheduleSystemTrigger, formatScheduleTrigger } from "../shice/trigger.ts";
import { writeFileAtomically } from "../common/atomic-write.ts";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createLogger } from "../common/logger.ts";
import { createMetrics } from "../common/metrics.ts";
import type { Metrics, MetricsSnapshot } from "../common/metrics.ts";
import { createCharacterDirectory, validateCharacterName } from "../character/create.ts";
import { readCharacterConfig, updateIdentityPrompt } from "../character/config-store.ts";
import { CHARACTER_RUNTIME_FILES, characterRuntimeDirectoryOf } from "../character/character-paths.ts";
import { createDevTools } from "../tool/dev-tools.ts";
import { buildSystemPrompt } from "../character/system-prompt.ts";
import type { IPUCatalogEntry, RuntimeConfig } from "../character/system-prompt.ts";
import type { IPUConfigFile } from "../config/ipu-config.ts";
import { resolveIPUSelection } from "../config/ipu-config.ts";
import { createYinao } from "../yinao/runtime.ts";
import { createDynamicIPU } from "../ipu/dynamic-ipu.ts";
import { createContextFrame } from "../experience/context-frame.ts";
import { renderRuntimeText } from "../experience/state-store.ts";
import { readRuntimeOverride, writeRuntimeOverride } from "../config/runtime-overrides.ts";
import { appendCallEvent, readCallEvents, type CallEvent } from "../experience/call-store.ts";
import { readEdits, readHalt, writeHalt } from "../experience/halt-and-edits.ts";
import type { EditRecord, HaltState } from "../experience/halt-and-edits.ts";
import type { RuntimeOverride } from "../config/runtime-overrides.ts";
import type { IPUMessage, IPUToolSchema } from "../ipu/ipu.ts";
import { reviewWorkReport } from "../multi-character/supervisor.ts";
import type { ReviewVerdict, WorkReport } from "../multi-character/supervisor.ts";
import type { ToolRoundTranscript } from "../tool/tool-loop.ts";
import type { ToolCallRecord } from "../weaver/tool-loop.ts";
import { createToolService } from "../tool/tool-service.ts";
import { createPluginTools } from "../plugin-bundle/tools.ts";
import type { PluginService } from "../plugin-bundle/service.ts";
import type { ToolService } from "../tool/tool-service.ts";
import type { CharacterReader } from "./characters.ts";
import { createCharacterReader } from "./characters.ts";
import { buildWatchdogMessages, findDanglingToolCalls } from "./watchdog.ts";
import type { WatchdogReport } from "./watchdog.ts";
import { clearTurnJournal, readTurnJournal } from "../experience/turn-journal.ts";
import type { CapabilityStore } from "./capability-store.ts";
import { capabilityForTool } from "./capabilities.ts";
import type { PreferencesStore } from "./preferences.ts";
import { createQuestionService } from "./question-service.ts";
import type { QuestionService } from "./question-service.ts";
import type { WorkspaceStore } from "./workspaces.ts";
import { createJobService } from "./job-service.ts";
import type { JobService } from "./job-service.ts";
import { sandboxEnvironment } from "../tool/exec-policy.ts";
import { resolveInsideRoot } from "../tool/workspace.ts";
import { createDeliverableStore, kindOfDeliverable } from "./deliverable-store.ts";
import type { DeliverableStore } from "./deliverable-store.ts";
import { createChangeTracker } from "./change-tracker.ts";
import type { ChangeTracker } from "./change-tracker.ts";
import { createMinimaxMediaTools } from "../tool/minimax-media-tools.ts";
import type { ImageApi } from "../minimax/image.ts";
import type { VideoApi } from "../minimax/video.ts";
import type { VoiceApi } from "../minimax/voice.ts";
import { createVoiceTools } from "../tool/voice-tools.ts";
import { createSubagentTools } from "../tool/subagent-tools.ts";
import { createMcpTools } from "../mcp/mcp-tools.ts";
import type { McpServerStore } from "../mcp/mcp-store.ts";
import { createMcpClient, HttpTransport, StdioTransport } from "../mcp/mcp-client.ts";
import { createFeishuTools } from "../connectors/feishu.ts";
import type { FeishuConnector } from "../connectors/feishu.ts";
import type { PluginManager } from "../plugin-manager/plugin-manager.ts";
import type { ModelRoutingStore } from "./model-routing.ts";
import { createSkillStore } from "../skills/skill-store.ts";
import type { ChatService } from "./chat.ts";
import { createChatService } from "./chat.ts";
import type { MessageAttachment } from "../data-shape/message.ts";
import { createInstinctService } from "../instinct/index.ts";
import type { InstinctService } from "../instinct/index.ts";
export interface CharacterHostOptions {
  rootDirectory: string;
  policy: PyramidPolicy;
  ipu: IPU;
  clock: Clock;
  topicLevelThreshold?: number;
  /** 文件与 git 工具只能在这个目录内活动；默认 <cwd>/workspace。 */
  workspaceDirectory?: string;
  /** 时策任务文件；默认放在角色目录之外的 shice/tasks.json。 */
  schedulerFilePath?: string;
  /** 外部资料库；不提供就没有 library_* 工具。 */
  library?: LibraryStore;
  /** 可选文档解析器（MinerU）；不提供时 library_read 对二进制只回元信息。 */
  documentParser?: DocumentParser;
  /** 轨迹存储；不提供就不记录。 */
  trajectoryStore?: TrajectoryStore;
  /** 当前使用的智能基元（写进块 0 的"当前配置"）。 */
  runtime?: RuntimeConfig;
  /** 可切换的智能基元清单（写进块 0）。 */
  catalog?: IPUCatalogEntry[];
  /** 供应商配置；给了它，角色才能自己换智能基元。 */
  ipuConfig?: IPUConfigFile;
  /** 解析密钥用的环境变量表，默认 process.env。 */
  environment?: NodeJS.ProcessEnv;
  /** 是否允许监理代批危险动作；默认不让。 */
  delegatedApproval?: boolean;
  /** 审批是否阻塞工具调用并直接回传结果；生产入口应设 true。 */
  blockingApprovals?: boolean;
  /** 临时关闭审批：所有动作自动批准并执行，仍写审计记录。 */
  approvalsDisabled?: boolean;
  /** 生产入口设为 true：审批必须在角色 open turn 内提交。 */
  requireOpenTurnForApproval?: boolean;
  /** 插件管理窗口的能力状态；没接时所有能力默认开启。 */
  capabilityStore?: CapabilityStore;
  /** 结构化日志文件；不给就只打控制台。 */
  logFilePath?: string;
  /** 单轮工具调用上限；默认交给工具循环（20 次）。 */
  maxToolCallsPerTurn?: number;
  /** 每次模型请求写经验文档快照（runtime/<角色根目录名>/<角色>/context-snapshots/），用于和缓存命中对比。 */
  contextSnapshots?: boolean;
  /** 全局/角色偏好；权限预设从这里取。 */
  preferences?: PreferencesStore;
  /** Always allow 规则；不提供就没有规则自动批准。 */
  approvalRules?: ApprovalRuleStore;
  /** 审批审计落盘（JSONL）；不提供就只走内存/控制台。 */
  approvalAuditPath?: string;
  /** 提问服务；不提供就自己建一份。 */
  questions?: QuestionService;
  /** 多工作区注册表；不提供就固定 workspaceDirectory。 */
  workspaces?: WorkspaceStore;
  /** 后台任务服务；不提供就按 ui_state/jobs.json 自己建。 */
  jobs?: JobService;
  /** 交付物登记；不提供就按 ui_state/deliverables.json 自己建。 */
  deliverables?: DeliverableStore;
  /** 改动集；不提供就按 ui_state/changes.json 自己建。 */
  changes?: ChangeTracker;
  /** 生成类 API 注入（测试用）；默认按环境变量创建。 */
  minimaxMedia?: {
    imageApi?: ImageApi;
    videoApi?: VideoApi;
    download?: (url: string) => Promise<{ dataUrl: string; mime: string }>;
    pollIntervalMilliseconds?: number;
    pollTimeoutMilliseconds?: number;
  };
  /** 语音 API 注入（测试用）；默认按环境变量创建。 */
  voiceApi?: VoiceApi;
  /** 模型分工槽；不提供就全部用角色当前模型。 */
  routing?: ModelRoutingStore;
  /** 技能目录；默认 <cwd>/skills。 */
  skillsDirectory?: string;
  /** 子代理模型；默认与主模型相同。 */
  subagentIPU?: IPU;
  /** MCP 服务端配置；不提供就没有 mcp_* 工具。 */
  mcpServers?: McpServerStore;
  /** 飞书连接器；不提供就没有 feishu_notify。 */
  feishu?: FeishuConnector;
  /** 插件管理器与插件根目录（UI 插件面板用）。 */
  plugins?: PluginManager;
  pluginRoot?: string;
  /** DSH 同构插件服务；提供时启用 plugin_* 工具。 */
  pluginService?: PluginService;
  /** 直觉层能力服务；不提供时按环境变量创建（默认关闭）。 */
  instinct?: InstinctService;
}

export interface CharacterHost {
  reader: CharacterReader;
  chat: ChatService;
  tools: ToolService;
  approvals: ApprovalGateway;
  questions: QuestionService;
  /** 当前工作区绝对路径（文件页与工具共用）。 */
  workspacePath(): string;
  jobs: JobService;
  deliverables: DeliverableStore;
  changes: ChangeTracker;
  /** 直觉层（轻量 Jev 决策）能力服务；所有调用都记入角色 calls.jsonl 的 instinct 轨道。 */
  instinct: InstinctService;
  /** 动态发现 MCP 工具并登记进工具表；返回登记的完整工具名。 */
  reloadMcpTools(): Promise<string[]>;
  scheduler: Scheduler;
  review(report: WorkReport): Promise<ReviewVerdict>;
  experienceOf(name: string): ExperienceService;
  runtimeOf(name: string): RuntimeConfig;
  /** 当前实际注入的完整系统提示词（含动态章节与追加段）。 */
  systemPromptOf(name: string): string;
  metrics(): MetricsSnapshot;
  /** 删除角色后清掉宿主里按名字缓存的运行态，否则同名重建会复活旧历史。 */
  forgetCharacter(name: string): void;
  /** 重置角色：清空历史/摘要/运行参数/权限偏好，只保留名字和默认提示词。 */
  resetCharacter(name: string): { ok: boolean; error?: string };
  /** 中断当前回合（用户点"停止"）。 */
  cancelTurn(name: string): boolean;
  /** 角色当前是否有一个正在执行的回合（包括后台唤醒）。 */
  isRunning(name: string): boolean;
  lastTurnOf(name: string):
    | { reply: string; reasoning: string; usage: { inputIcp: number; reasoningIcp: number; answerIcp: number; totalIcp: number }; at: string }
    | undefined;
  /** 批准审批，并把执行结果送回角色让它报告。 */
  approve(id: string, approver: string, options?: { wake?: boolean }): Promise<unknown>;
  /**
   * 把审批决定与用户回复写回角色历史，并唤起它继续（驳回时用）。
   *
   * entries[].hasWaiter 必须由**调用方在 reject 之前**算好填进来：reject 会 settle
   * 并删掉 waiter，事后再查永远是 false。有等待者的条目由工具自己拿结果，
   * 这里不再写反馈、不再唤醒。
   */
  recordApprovalFeedback(input: {
    characterName: string;
    action: "approve" | "reject";
    entries: Array<{ toolName: string; summary: string; hasWaiter?: boolean }>;
    note?: string;
  }): void;
  halt(name: string, reason: string): HaltState;
  resume(name: string): HaltState;
  haltOf(name: string): HaltState;
  editsOf(name: string): EditRecord[];
  setRuntime(name: string, patch: RuntimeOverride): RuntimeConfig;
  createCharacter(input: {
    name: string;
    systemPrompt: string;
    title?: string;
    traits?: string;
    provider?: string;
    ipu?: string;
  }): { name: string; created: boolean; title?: string; traits?: string; runtime: { provider: string; ipu: string } };
  /** 不带用户输入地跑一轮：回复此刻历史里尚未处理的消息。 */
  wake(name: string): Promise<{ reply: string }>;
  /** 持续监督：看一眼每个角色最近的动静，记下风险与未完成项。 */
  supervise(): Promise<Array<{ character: string; note: string; at: string }>>;
  /** 扫描停在工具调用上的角色，补记缺失结果并唤醒。 */
  watchdog(): Promise<WatchdogReport[]>;
  /** 启动补唤醒：把"最后一条是用户消息"的角色补答一轮。 */
  catchUp(): Promise<Array<{ character: string; reply?: string; error?: string }>>;
  sendToCharacter(input: { from: string; to: string; text: string; mode?: "reply" | "loop" }): Promise<{ ok: boolean; reply?: string; ack?: string; error?: string }>;
}

export function createCharacterHost(options: CharacterHostOptions): CharacterHost {
  const reader = createCharacterReader(options.rootDirectory);
  const environment = options.environment ?? process.env;
  const logger = createLogger({ filePath: options.logFilePath });
  const metrics: Metrics = createMetrics();
  const yinao = createYinao({ config: options.ipuConfig, environment, fallback: options.ipu });
  const instinct = options.instinct ?? createInstinctService({
    environment,
    clock: options.clock,
    ledger: (event) => {
      try {
        appendCallEvent(join(options.rootDirectory, event.character), event);
      } catch {
        // 台账是宿主职责；落盘失败不影响直觉判断本身。
      }
    },
  });

  /** 按角色解析智能基元与模型档案：runtime.json 覆盖优先，其次全局默认。 */
  function resolutionFor(name: string) {
    const base = options.runtime ?? { provider: "unknown", ipu: "unknown" };
    const override = readRuntimeOverride(join(options.rootDirectory, name));
    const provider = override.provider ?? base.provider;
    const ipuName = override.ipu ?? base.ipu;
    return yinao.negotiate(
      { provider, ipu: ipuName },
      ["text", "tools"],
      {
        ...(override.temperature === undefined ? {} : { temperature: override.temperature }),
        ...(override.thinkingEnabled === undefined ? {} : { thinkingEnabled: override.thinkingEnabled }),
        ...(override.reasoningEffort === undefined ? {} : { reasoningEffort: override.reasoningEffort }),
      },
    ).resolution;
  }

  function ipuFor(name: string): IPU {
    return resolutionFor(name).ipu;
  }

  function pricingFor(name: string) {
    return resolutionFor(name).profile.pricing;
  }

  function presetFor(name: string): string {
    try {
      return options.preferences?.read(name).permissionPreset ?? "workspace-write";
    } catch {
      return "workspace-write";
    }
  }

  /** 偏好里的路径白名单：这些绝对目录对文件工具而言等同于工作区。 */
  function allowedPathsFor(name: string): string[] {
    try {
      return options.preferences?.read(name).allowedPaths ?? [];
    } catch {
      return [];
    }
  }

  /** 模型分工：摘要类 purpose 走 summary 槽，其余走 main 槽；同一轮不来回切。 */
  function routedIPUFor(name: string): IPU {
    const main = (): IPU => ipuFor(name);
    const summary = (): IPU => {
      const base = resolutionFor(name);
      const slot = options.routing?.slotFor("distill", {
        provider: base.profile.provider,
        ipu: base.profile.name,
      });
      if (!slot) return main();
      try {
        return yinao.negotiate({ provider: slot.provider, ipu: slot.ipu }, ["text"]).resolution.ipu;
      } catch {
        return main();
      }
    };
    const pick = (purpose: string): IPU => (/(distill|summary|summar|compress|topic|review)/i.test(purpose) ? summary() : main());
    const routed: IPU = {
      complete: (request, signal) => pick(request.purpose).complete(request, signal),
    };
    routed.countTokens = async (request, signal) => {
      const target = pick(request.purpose);
      if (!target.countTokens) throw new Error("当前模型不支持 token 估算");
      return target.countTokens(request, signal);
    };
    routed.completeWithTools = async (request, signal) => {
      const target = pick(request.purpose);
      if (!target.completeWithTools) throw new Error("当前模型不支持原生工具调用");
      return target.completeWithTools(request, signal);
    };
    routed.streamText = async (request, onDelta, onReasoning, signal) => {
      const target = pick(request.purpose);
      if (!target.streamText) throw new Error("当前模型不支持流式文本");
      return target.streamText(request, onDelta, onReasoning, signal);
    };
    routed.streamTools = async (request, onDelta, onReasoning, signal) => {
      const target = pick(request.purpose);
      if (!target.streamTools) throw new Error("当前模型不支持流式工具调用");
      return target.streamTools(request, onDelta, onReasoning, signal);
    };
    return routed;
  }

  function runtimeOf(name: string): RuntimeConfig {
    const base = options.runtime ?? { provider: "unknown", ipu: "unknown" };
    const override = readRuntimeOverride(join(options.rootDirectory, name));
    const provider = override.provider ?? base.provider;
    const ipuName = override.ipu ?? base.ipu;
    const capabilities = (options.catalog ?? [])
      .find((entry) => entry.provider === provider)
      ?.ipus.find((entry) => entry.name === ipuName)?.caps;
    const profile = yinao.registry.get(provider, ipuName);
    const capabilityLabels = profile ? yinao.registry.labels(profile) : undefined;
    const extras = {
      ...(override.temperature !== undefined ? { temperature: override.temperature } : {}),
      ...(override.topP !== undefined ? { topP: override.topP } : {}),
      ...(override.maxIcp !== undefined ? { maxIcp: override.maxIcp } : {}),
      ...(override.thinkingMode !== undefined ? { thinkingMode: override.thinkingMode } : {}),
      ...(override.reasoningEffort !== undefined ? { reasoningEffort: override.reasoningEffort } : {}),
      ...(override.thinkingEnabled !== undefined ? { thinkingEnabled: override.thinkingEnabled } : {}),
      ...(capabilities ? { capabilities } : {}),
      ...(capabilityLabels && capabilityLabels.length > 0 ? { capabilityLabels } : {}),
      ...(profile?.limits.contextTokens ? { contextTokens: profile.limits.contextTokens } : {}),
      ...(profile && profile.reasoningEfforts.length > 0
        ? { reasoningEfforts: profile.reasoningEfforts.map((effort) => effort.id) }
        : {}),
    };
    if (options.ipuConfig) {
      try {
        const resolved = resolveIPUSelection(options.ipuConfig, { provider, ipu: ipuName }, environment);
        return { provider: resolved.provider, ipu: resolved.ipu, model: resolved.model, ...extras };
      } catch {
        // 配置里没有这个组合就退回当前配置
      }
    }
    return { ...base, ...extras };
  }

  /** 与状态块里展示的运行时参数保持一致（缺省值也落下来），用于模型变化归因。 */
  function modelParamsOf(name: string): NonNullable<CallEvent["modelParams"]> {
    const runtime = runtimeOf(name);
    return {
      temperature: runtime.temperature ?? 1,
      topP: runtime.topP ?? 0.95,
      maxIcp: runtime.maxIcp ?? 8192,
      thinkingMode: runtime.thinkingMode ?? "auto",
      reasoningEffort: runtime.reasoningEffort ?? "high",
      thinkingEnabled: runtime.thinkingEnabled === true,
    };
  }

  /** 回合内 update_runtime 后，只更新状态块里的运行时段，其他状态（消耗/上下文）保持回合开始值。 */
  function refreshRuntimeStateText(name: string, stateText: string): string {
    if (stateText.length === 0) return stateText;
    const runtimeText = renderRuntimeText(runtimeOf(name));
    const sections = stateText.split("\n\n");
    const index = sections.findIndex((section) => section.startsWith("**运行时**："));
    if (index >= 0) {
      if (sections[index] === runtimeText) return stateText;
      sections[index] = runtimeText;
    } else if (runtimeText.length > 0) {
      const characterSection = sections.findIndex((section) => section.startsWith("**角色列表**："));
      sections.splice(characterSection >= 0 ? characterSection + 1 : 0, 0, runtimeText);
    }
    return sections.join("\n\n");
  }

  /** 从工具输出里提取 64 位资料库 id，并转成聊天附件（图片/视频会直接渲染）。 */
  function attachmentsFromOutput(text: string): import("../data-shape/message.ts").MessageAttachment[] {
    if (!options.library) return [];
    return [...text.matchAll(/[a-f0-9]{64}/g)]
      .map((match) => match[0])
      .filter((value, index, all) => all.indexOf(value) === index)
      .flatMap((libraryId) => {
        try {
          const file = options.library!.read(libraryId);
          return [{
            id: libraryId,
            mime: file.mime,
            bytes: file.bytes.length,
            kind: file.mime.startsWith("image/")
              ? "image" as const
              : file.mime.startsWith("video/")
                ? "video" as const
                : "file" as const,
            ...(file.name ? { name: file.name } : {}),
          }];
        } catch {
          return [];
        }
      });
  }

  async function approveAndReport(id: string, approver: string, decisionOptions?: { wake?: boolean }): Promise<unknown> {
    // 必须先问再批：approve 会 settle 并清掉等待者，之后 hasWaiter 就永远是 false。
    const hasWaiter = approvals.hasWaiter(id);
    const record = await approvals.approve(id, approver);
    // 有工具正在原地等这条审批：结果直接作为它的 tool result 返回，同一轮继续走。
    // 这条链上不再追加 [审批结果] 消息、也不自动续跑，否则同一件事会被处理两遍。
    if (hasWaiter) return record;
    try {
      const experience = experienceOf(record.characterName);
      const resultText = record.result?.text ?? "（没有输出）";
      const attachments = attachmentsFromOutput(resultText);
      experience.appendMessage({
        // 审批结果是“继续当前任务”的触发，不是新的用户请求。
        // 用隐藏 user 消息，让模型明确知道这是工具结果，而不是重新开始一轮。
        role: "user",
        text: [
          `【审批结果】${record.summary}`,
          resultText,
          "",
          "这是工具执行结果，不是新的用户请求。请基于这个结果继续刚才未完成的任务；已经成功的操作不要重复提交审批。",
        ].join("\n"),
        time: options.clock.now(),
        hidden: true,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
    } catch {
      // 结果已经执行；回报失败（角色忙、被叫停）不能回滚审批本身
    }
    // 批准后让角色接着说：否则它会一直停在上一条"等我批准"的回复上。
    // 调用方要自己补一段用户回复时（例如批量批准带备注），可以关掉这次自动续跑，避免跑两轮。
    if (decisionOptions?.wake !== false) scheduleApprovalWake(record.characterName);
    return record;
  }

  function recordApprovalFeedback(input: {
    characterName: string;
    action: "approve" | "reject";
    entries: Array<{ toolName: string; summary: string; hasWaiter?: boolean }>;
    note?: string;
  }): void {
    // 有工具在原地等这条审批：结果已经作为它的 tool result 返回，这条链不该再写反馈、
    // 也不该唤醒（否则同一件事被处理两遍）。hasWaiter 由调用方在 reject 之前算好填进来，
    // 这里不查网关——reject 已经 settle 并删掉 waiter，事后查永远是 false。
    const effective = input.entries.filter((entry) => entry.hasWaiter !== true);
    if (effective.length === 0) return;
    const title = input.action === "approve" ? "【审批通过】" : "【审批驳回】";
    const note = input.note?.trim();
    const lines = [
      `${title}共 ${effective.length} 项：`,
      ...effective.map((entry) => `- ${entry.toolName}：${entry.summary}`),
      note && note.length > 0
        ? `用户回复：${note}`
        : input.action === "reject"
          ? "用户没有说明原因。"
          : "用户没有额外说明。",
      "",
      "这是审批反馈，不是新的用户请求。请据此继续原任务；不要重复提交已经成功或已经驳回的同一个动作。",
    ];
    try {
      experienceOf(input.characterName).appendMessage({
        role: "user",
        text: lines.join("\n"),
        time: options.clock.now(),
        hidden: true,
      });
    } catch {
      return;
    }
    if (haltOf(input.characterName).halted) return;
    // 失败（忙/叫停）就留在历史里，下一条用户消息自然带上。
    void wake(input.characterName).catch(() => {});
  }

  function lastTurnOf(name: string) {
    return lastTurns.get(name);
  }

  function haltOf(name: string): HaltState {
    return readHalt(join(options.rootDirectory, name));
  }

  function halt(name: string, reason: string): HaltState {
    return writeHalt(join(options.rootDirectory, name), { halted: true, reason, at: options.clock.now() });
  }

  function resume(name: string): HaltState {
    return writeHalt(join(options.rootDirectory, name), { halted: false, reason: "", at: options.clock.now() });
  }

  function applyRuntimeOverride(name: string, patch: RuntimeOverride): RuntimeConfig {
    const directory = join(options.rootDirectory, name);
    if (patch.provider || patch.ipu) {
      if (!options.ipuConfig) throw new Error("没有加载供应商配置，无法切换智能基元");
      const nextProvider = patch.provider ?? runtimeOf(name).provider;
      const nextIPU = patch.ipu ?? runtimeOf(name).ipu;
      const selected = resolveIPUSelection(options.ipuConfig, { provider: nextProvider, ipu: nextIPU }, environment);
      if (selected.apiKeyEnv && selected.apiKey.length === 0) {
        throw new Error(`没有找到环境变量 ${selected.apiKeyEnv}，无法切换到 ${selected.provider}/${selected.ipu}`);
      }
    }
    writeRuntimeOverride(directory, patch);
    try {
      // 运行时参数也是系统提示词的一部分：保存后立即重建经验文档，避免视图/上下文滞后。
      experienceOf(name).refreshSystemPrompt();
    } catch {
      // 角色目录不可用时只写 runtime.json，下一次 runTurn 仍会按最新配置重建。
    }
    return runtimeOf(name);
  }
  let toolServiceRef: ToolService | undefined;
  /** 长尾工具放消息尾部（默认）；JARDIAS_TOOL_TAIL=0 回退到"加载即进 tools 字段"。 */
  const toolTail = process.env.JARDIAS_TOOL_TAIL !== "0";
  const services = new Map<string, ExperienceService>();
  function forgetCharacter(name: string): void {
    activeTurns.get(name)?.abort();
    activeTurns.delete(name);
    services.delete(name);
    lastTurns.delete(name);
  }

  /** 角色名被复用（删除后重建/重置）时，上一任的用量、缓存和收件箱不能带到新角色。 */
  function clearCharacterRuntime(name: string): void {
    try {
      rmSync(characterRuntimeDirectoryOf(join(options.rootDirectory, name)), { recursive: true, force: true });
    } catch {
      // 清不掉运行时数据时保留最原始状态；至少不阻断角色本体创建。
    }
  }

  function resetCharacter(name: string): { ok: boolean; error?: string } {
    let safeName: string;
    try {
      safeName = validateCharacterName(name);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    const directory = join(options.rootDirectory, safeName);
    if (!existsSync(directory)) return { ok: false, error: "角色不存在" };
    const config = readCharacterConfig(directory);
    const systemPrompt = config?.identity.system_prompt?.trim() || `你是 ${safeName}。`;
    try {
      for (const task of scheduler.list(safeName)) scheduler.cancel(task.id);
      for (const job of jobs.list(safeName)) {
        try {
          jobs.stop(job.id);
        } catch {
          // 已经结束的任务不用管。
        }
      }
      for (const approval of approvals.list("pending")) {
        if (approval.characterName !== safeName) continue;
        // 必须在 reject 之前问：reject 会 settle 并删掉 waiter，事后再查永远是 false。
        // 有等待者的条目由等待中的工具自己拿 rejected 结果，这里不用再补反馈。
        const hasWaiter = approvals.hasWaiter(approval.id);
        try {
          approvals.reject(approval.id, "system", hasWaiter ? "角色已重置，回合结束" : "角色已重置");
        } catch {
          // 已经处理掉的审批不用管。
        }
      }
      forgetCharacter(safeName);
      rmSync(directory, { recursive: true, force: true });
      if (options.preferences) {
        try {
          rmSync(options.preferences.path(safeName), { force: true });
        } catch {
          // 没有角色级偏好文件就跳过。
        }
      }
      createCharacterDirectory({
        rootDirectory: options.rootDirectory,
        name: safeName,
        systemPrompt,
        identity: { system_prompt: systemPrompt, birth_time: options.clock.now() },
      });
      clearCharacterRuntime(safeName);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  function experienceOf(name: string): ExperienceService {
    const existing = services.get(name);
    if (existing) return existing;
    const known = reader.list().some((character) => character.name === name);
    if (!known) throw new Error(`角色不存在: ${name}`);
    const created = createExperienceService({
      characterDirectory: join(options.rootDirectory, name),
      policy: options.policy,
      ipu: routedIPUFor(name),
      clock: options.clock,
      topicLevelThreshold: options.topicLevelThreshold,
      contextLimit: resolutionFor(name).profile.limits.contextTokens,
      runtimeFor: () => runtimeOf(name),
      charactersFor: () => collaborationCharactersFor(name),
      includeReasoning: () => {
        try {
          return options.preferences?.read(name).reasoningInContext === true;
        } catch {
          return false;
        }
      },
      systemPrompt: systemPromptFor(name),
      onIdentityChange: (text: string) => updateIdentityPrompt(join(options.rootDirectory, name), text),
      rebuildSystemPrompt: () => systemPromptFor(name),
      // 常驻工具进 tools 字段（提示词最前面），临时加载的长尾工具只进块 2（消息尾部）：
      // 加载/卸载只影响块 2，不会让整段消息缓存失效。
      // JARDIAS_TOOL_TAIL=0 可以切回旧行为（加载即进字段），用于对照实验。
      toolsFor: () => {
        const list = (toolTail
          ? toolServiceRef?.resident(name)
          : toolServiceRef?.list(name)) ?? [];
        const serverTools = ipuFor(name).serverTools;
        return serverTools && serverTools.length > 0
          ? list.filter((tool) => !serverTools.includes(tool.name))
          : list;
      },
      extraToolsFor: () => {
        if (!toolTail) return [];
        const list = toolServiceRef?.extra(name) ?? [];
        const serverTools = ipuFor(name).serverTools;
        return serverTools && serverTools.length > 0
          ? list.filter((tool) => !serverTools.includes(tool.name))
          : list;
      },
    });
    services.set(name, created);
    return created;
  }
  const workspaceDirectory = options.workspaceDirectory ?? join(process.cwd(), "workspace");
  /** 工具与文件页共用的"当前工作区"；没有注册表就固定一个。 */
  const currentWorkspace = (): string => options.workspaces?.current().path ?? workspaceDirectory;
  const skills = createSkillStore(options.skillsDirectory ?? join(process.cwd(), "skills"));

  /** 块 0 的临时工具目录：只列可加载类别，不标加载状态（静态，不随加载变化）。 */
  function toolCatalogFor(name: string): Array<{ id: string; label: string; hint: string; count: number }> {
    return (toolServiceRef?.groups(name) ?? [])
      .filter((group) => group.id !== "core" && group.id !== "common")
      .map((group) => ({ id: group.id, label: group.label, hint: group.hint, count: group.count }));
  }

  /** 每轮重建块 0：身份来自 config.json，引擎/工具/角色管理来自当前状态。 */
  function systemPromptFor(name: string): string {
    const directory = join(options.rootDirectory, name);
    const config = readCharacterConfig(directory);
    if (!config) return reader.systemPrompt(name);
    const override = config.identity.system_prompt_override?.trim();
    if (override) {
      const append = config.identity.append_prompt?.trim();
      return append ? `${override}\n\n## 追加提示词\n\n${append}` : override;
    }
    const runtime = runtimeOf(name);
    const prompt = buildSystemPrompt({
      characterName: name,
      identity: {
        systemPrompt: config.identity.system_prompt,
        ...(config.identity.append_prompt ? { appendPrompt: config.identity.append_prompt } : {}),
        ...(config.identity.title ? { title: config.identity.title } : {}),
        ...(config.identity.traits ? { traits: config.identity.traits } : {}),
        ...(config.identity.birth_time ? { birthTime: config.identity.birth_time } : {}),
      },
      runtime,
      catalog: options.catalog ?? [],
      // 常驻工具在文首「# 常驻工具」里；块 0 只放临时工具的类别目录（静态，不随加载变化）。
      tools: [],
      toolCatalog: toolCatalogFor(name),
      workspaceDirectory: currentWorkspace(),
      platform: process.platform,
      allowedPaths: allowedPathsFor(name),
    });
    const skillSection = skills.promptSection();
    if (skillSection.length === 0) return prompt;
    const underOther = skillSection.replace(/^##\s+/, "### ");
    const appendIndex = prompt.indexOf("\n## 追加提示词");
    return appendIndex >= 0
      ? `${prompt.slice(0, appendIndex)}\n\n${underOther}${prompt.slice(appendIndex)}`
      : `${prompt}\n\n${underOther}`;
  }

  function collaborationCharactersFor(name: string): import("../experience/state-store.ts").CharacterHint[] {
    return reader
      .list()
      .filter((character) => character.name !== name)
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
      .map((character) => ({
        name: character.name,
        ...(character.title ? { title: character.title } : {}),
        ...(character.ipu ? { ipu: character.ipu } : {}),
      }));
  }
  const delegatedApproval = options.delegatedApproval === true;
  // 低风险动作的自动放行清单：都在工作区内、都有快照或分支兜底。
  const AUTO_APPROVE_TOOLS = new Set([
    "write_file",
    "git_worktree",
    "git_commit",
    "git_merge",
    "run_tests",
    "patch_file",
    "format_file",
    "typecheck",
  ]);
  const approvalAudit = options.approvalAuditPath
    ? (entry: ApprovalAuditEntry): void => {
        try {
          const target = options.approvalAuditPath as string;
          mkdirSync(dirname(target), { recursive: true });
          appendFileSync(target, `${JSON.stringify(entry)}\n`, "utf8");
        } catch {
          // 审计写失败不能连带审批本身失败。
        }
      }
    : undefined;
  const approvals = createApprovalGateway({
    blocking: options.blockingApprovals === true,
    ...(options.requireOpenTurnForApproval === true
      ? { isTurnOpen: (characterName: string) => activeTurns.has(characterName) }
      : {}),
    ...(options.approvalRules ? { rules: options.approvalRules } : {}),
    ...(approvalAudit ? { audit: approvalAudit } : {}),
    onEvent: (event) => {
      if (event === "submitted") metrics.approvalSubmitted();
      else metrics.approvalDecided(event);
    },
    ...(options.approvalsDisabled === true
      ? {
          evaluate: async () => ({ approve: true, reason: "审批已临时关闭，自动放行" }),
        }
      : delegatedApproval
      ? {
          evaluate: async (record) => {
            if (AUTO_APPROVE_TOOLS.has(record.toolName)) {
              return { approve: true, reason: "工作区内低风险动作，按策略自动放行" };
            }
            // 只读/测试类命令自动放行：角色改代码时要能自己跑测试看输出。
            const command = /^执行命令：([\s\S]+)$/.exec(record.summary)?.[1]?.trim() ?? "";
            const safeCommand =
              /^(npm (test|run [\w:-]+)|node --test|node -e|git (status|diff|log|rev-parse|worktree list|add|commit|checkout)|dir|ls|type|cat|Get-Content|Get-ChildItem)\b/i;
            if (record.toolName === "execute_command" && safeCommand.test(command)) {
              return { approve: true, reason: "只读或测试类命令，按策略自动放行" };
            }
            const verdict = await reviewWorkReport(
              { ipu: options.ipu },
              {
                characterName: record.characterName,
                task: record.summary,
                changes: [record.summary],
                verification: ["审批台账里有这条记录"],
                risks: [],
              },
            );
            return { approve: verdict.verdict === "通过", reason: verdict.summary };
          },
        }
      : {}),
  });
  const questions = options.questions ?? createQuestionService();
  const jobs = options.jobs ?? createJobService(join(options.rootDirectory, "..", "ui_state", "jobs.json"));
  const deliverables = options.deliverables
    ?? createDeliverableStore(join(options.rootDirectory, "..", "ui_state", "deliverables.json"));
  const changes = options.changes ?? createChangeTracker(join(options.rootDirectory, "..", "ui_state", "changes.json"));

  /** 角色级串行：同一角色同时只允许一个 turn；新的唤醒进入角色自己的 FIFO 队列。 */
  const runningCharacters = new Set<string>();
  const characterQueues = new Map<string, Array<() => Promise<void>>>();
  const pendingReplies = new Map<string, {
    from: string;
    resolve: (text: string) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  const PENDING_REPLY_TIMEOUT_MS = 60_000;

  interface CharacterInboxEntry {
    id: string;
    from: string;
    to: string;
    text: string;
    createdAt: string;
  }

  function characterInboxPath(name: string): string {
    return join(characterRuntimeDirectoryOf(join(options.rootDirectory, name)), CHARACTER_RUNTIME_FILES.inbox);
  }

  function readCharacterInbox(name: string): CharacterInboxEntry[] {
    const path = characterInboxPath(name);
    if (!existsSync(path)) return [];
    try {
      const raw = JSON.parse(readFileSync(path, "utf8"));
      if (!Array.isArray(raw)) return [];
      return raw.filter((entry): entry is CharacterInboxEntry =>
        typeof entry === "object" && entry !== null
        && typeof entry.id === "string"
        && typeof entry.from === "string"
        && typeof entry.to === "string"
        && typeof entry.text === "string"
        && typeof entry.createdAt === "string");
    } catch {
      return [];
    }
  }

  function writeCharacterInbox(name: string, entries: CharacterInboxEntry[]): void {
    const path = characterInboxPath(name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileAtomically(path, `${JSON.stringify(entries, null, 2)}\n`);
  }

  function appendCharacterInbox(entry: CharacterInboxEntry): void {
    const entries = readCharacterInbox(entry.to);
    if (entries.some((item) => item.id === entry.id)) return;
    entries.push(entry);
    writeCharacterInbox(entry.to, entries);
  }

  function removeCharacterInboxEntry(name: string, id: string): void {
    const entries = readCharacterInbox(name);
    const remaining = entries.filter((entry) => entry.id !== id);
    if (remaining.length !== entries.length) writeCharacterInbox(name, remaining);
  }

  function characterSenderOfMessage(text: string): string | undefined {
    const match = /^\[来自 (.+?) 的消息\]/.exec(text);
    return match?.[1];
  }

  function historyHasDeliveryId(name: string, id: string): boolean {
    try {
      return reader.history(name).some((message) => message.deliveryId === id);
    } catch {
      return false;
    }
  }
  /** 每个角色最近一轮的推理与用量：给插件做"查看上一轮"用。 */
  /** 每个角色在途回合的取消句柄。 */
  const activeTurns = new Map<string, AbortController>();
  const lastTurns = new Map<
    string,
    { reply: string; reasoning: string; usage: { inputIcp: number; reasoningIcp: number; answerIcp: number; totalIcp: number }; at: string }
  >();
  async function withCharacterLock<T>(
    name: string,
    work: () => Promise<T>,
    _waitMilliseconds = 0,
  ): Promise<T> {
    // 用户消息、角色消息、时策都走这里：忙时排在后面，不丢唤醒，也不重入同一个角色。
    return new Promise<T>((resolve, reject) => {
      const run = async () => {
        runningCharacters.add(name);
        try {
          resolve(await work());
        } catch (error) {
          reject(error);
        } finally {
          runningCharacters.delete(name);
          const queue = characterQueues.get(name);
          const next = queue?.shift();
          if (next) {
            void next();
          } else {
            characterQueues.delete(name);
          }
        }
      };
      const queue = characterQueues.get(name) ?? [];
      if (!runningCharacters.has(name) && queue.length === 0) {
        void run();
      } else {
        queue.push(run);
        characterQueues.set(name, queue);
      }
    });
  }

  function recordCallEventFor(name: string, turnId: string, call: ToolCallRecord): void {
    try {
      const resolution = resolutionFor(name);
      appendCallEvent(join(options.rootDirectory, name), {
        id: `${turnId}-${call.round}`,
        character: name,
        turnId,
        at: options.clock.now(),
        kind: call.kind,
        lane: "character",
        ...(resolution.resolved?.provider ? { provider: resolution.resolved.provider } : {}),
        ...(resolution.resolved?.model ? { model: resolution.resolved.model } : {}),
        modelParams: modelParamsOf(name),
        modelPerRound: true,
        inputTokens: call.tokens?.inputTokens ?? call.usage.inputIcp,
        cachedInputTokens: call.tokens?.cachedInputTokens ?? 0,
        outputTokens: call.tokens?.outputTokens ?? (call.usage.reasoningIcp + call.usage.answerIcp),
        reasoningTokens: call.tokens?.reasoningTokens ?? 0,
        inputIcp: call.usage.inputIcp,
        cachedInputIcp: call.usage.cachedInputIcp ?? 0,
        reasoningIcp: call.usage.reasoningIcp,
        answerIcp: call.usage.answerIcp,
        totalIcp: call.usage.totalIcp,
        ...(call.usage.costUsd !== undefined ? { costUsd: call.usage.costUsd } : {}),
        latencyMs: call.latencyMs,
        round: call.round,
        ...(call.userText ? { userText: call.userText } : {}),
        ...(call.tools && call.tools.length > 0 ? { tools: call.tools } : {}),
        ...(call.toolCalls ? { toolCalls: call.toolCalls } : {}),
        ...(call.toolResults ? { toolResults: call.toolResults } : {}),
        ...(call.assistantText ? { assistantText: call.assistantText } : {}),
        ...(call.contextDigest ? { contextDigest: call.contextDigest } : {}),
        ...(call.requestDigest ? { requestDigest: call.requestDigest } : {}),
      });
    } catch {
      // 事件记录失败不影响本轮模型调用。
    }
  }

  /** 工具循环的生成器：工具服务在装配完成后才存在，所以走引用。 */
  function snapshotDirectoryOf(name: string, turnId: string): string | null {
    return options.contextSnapshots === true
      ? join(characterRuntimeDirectoryOf(join(options.rootDirectory, name)), CHARACTER_RUNTIME_FILES.contextSnapshots, turnId)
      : null;
  }

  function writeRequestSnapshot(
    name: string,
    turnId: string,
    round: number,
    requestMessages: IPUMessage[],
    requestTools: IPUToolSchema[],
  ): void {
    const directory = snapshotDirectoryOf(name, turnId);
    if (!directory) return;
    try {
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, `round-${round}-request.json`),
        `${JSON.stringify({ round, at: options.clock.now(), messages: requestMessages, tools: requestTools }, null, 2)}\n`,
      );
      const render = (message: IPUMessage): string => {
        const content = String(message.content ?? "");
        const calls = (message as { toolCalls?: Array<{ name: string; arguments: string }> }).toolCalls;
        const parts = (message as { parts?: Array<{ type: string }> }).parts;
        const reasoning = (message as { reasoningContent?: string }).reasoningContent;
        const lines: string[] = [];
        if (content.length > 0) lines.push(content);
        if (calls && calls.length > 0) {
          lines.push("[tool_calls]", ...calls.map((call) => `  ${call.name}(${call.arguments})`));
        }
        if (parts && parts.length > 0) lines.push(`[媒体片段] ${parts.map((part) => part.type).join("、")}`);
        if (reasoning) lines.push("[reasoning]", reasoning);
        return lines.join("\n");
      };
      const block0Index = requestMessages.findIndex((message) => {
        const content = String(message.content ?? "").trimStart();
        return content.startsWith("<!--_msg_0_-->") || content.startsWith("# 系统提示词");
      });
      const baseEnd = block0Index >= 0 ? block0Index + 4 : requestMessages.length;
      const base = block0Index >= 0
        ? requestMessages.slice(block0Index, baseEnd)
            .map((message, index) => `<!--_msg_${index}_-->\n\n${render(message)}`)
            .join("\n\n")
        : requestMessages.map(render).join("\n\n");
      const transient = requestMessages.slice(baseEnd);
      const body = transient.length > 0
        ? `${base}\n\n## 本轮过程\n\n${transient.map((message) => `### ${message.role}\n\n${render(message)}`).join("\n\n")}`
        : base;
      // 工具定义在请求里是独立字段，但在上下文里必须能对上；快照末尾完整列出。
      const markdown = `${body}\n\n## 工具定义（请求的 tools 字段）\n\n\`\`\`json\n${JSON.stringify(requestTools, null, 2)}\n\`\`\``;
      writeFileSync(join(directory, `round-${round}.md`), markdown);
    } catch {
      // 快照失败不影响请求。
    }
  }

  function appendSnapshotCache(
    name: string,
    turnId: string,
    info: { round: number; inputTokens?: number; cachedInputTokens?: number; outputTokens?: number },
  ): void {
    const directory = snapshotDirectoryOf(name, turnId);
    if (!directory) return;
    try {
      const input = info.inputTokens ?? 0;
      const cached = info.cachedInputTokens ?? 0;
      appendFileSync(
        join(directory, "cache.jsonl"),
        `${JSON.stringify({
          at: options.clock.now(),
          round: info.round,
          inputTokens: input,
          cachedInputTokens: cached,
          cacheRate: input > 0 ? Math.round((cached / input) * 1000) / 10 : 0,
          outputTokens: info.outputTokens ?? 0,
        })}\n`,
      );
    } catch {
      // 缓存记录失败不影响请求。
    }
  }

  function generateFor(
    name: string,
    mode?: { noTools?: boolean },
    ): ((frame: import("../experience/context-frame.ts").ContextFrame, onReasoning?: (delta: string) => void, signal?: AbortSignal, onEvent?: (event: import("../weaver/tool-loop.ts").ToolLoopEvent) => void) => Promise<string | { text: string; transcript: ToolRoundTranscript[]; reasoning?: string; usage?: import("../experience/usage-store.ts").TurnUsage; tokens?: import("../ipu/ipu.ts").IPUUsage; contextTokens?: number; cachedContextTokens?: number; serverSearches?: import("../ipu/ipu.ts").IPUServerSearch[] }>) | undefined {
    const tools = toolServiceRef;
    if (!tools) return undefined;
    return async (frame: import("../experience/context-frame.ts").ContextFrame, _onReasoning?: (delta: string) => void, signal?: AbortSignal, onEvent?: (event: import("../weaver/tool-loop.ts").ToolLoopEvent) => void) => {
      const initialRuntimeIPU = ipuFor(name);
      const runtimeIPU = createDynamicIPU(() => ipuFor(name), initialRuntimeIPU);
      const turnId = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const snapshotRequest = options.contextSnapshots === true
        ? (round: number, requestMessages: IPUMessage[], requestTools: IPUToolSchema[]): void =>
            writeRequestSnapshot(name, turnId, round, requestMessages, requestTools)
        : undefined;
      const snapshotResponse = options.contextSnapshots === true
        ? (info: { round: number; inputTokens?: number; cachedInputTokens?: number; outputTokens?: number }): void =>
            appendSnapshotCache(name, turnId, info)
        : undefined;
      const recordCall = (call: import("../weaver/tool-loop.ts").ToolCallRecord): void => {
        try {
          const resolution = resolutionFor(name);
          const modelParams = modelParamsOf(name);
          appendCallEvent(join(options.rootDirectory, name), {
            id: `${turnId}-${call.round}`,
            character: name,
        turnId,
        at: options.clock.now(),
        kind: call.kind,
        lane: "character",
            ...(resolution.resolved?.provider ? { provider: resolution.resolved.provider } : {}),
            ...(resolution.resolved?.model ? { model: resolution.resolved.model } : {}),
            modelParams,
            modelPerRound: true,
            inputTokens: call.tokens?.inputTokens ?? call.usage.inputIcp,
            cachedInputTokens: call.tokens?.cachedInputTokens ?? 0,
            outputTokens: call.tokens?.outputTokens ?? (call.usage.reasoningIcp + call.usage.answerIcp),
            reasoningTokens: call.tokens?.reasoningTokens ?? 0,
            inputIcp: call.usage.inputIcp,
            cachedInputIcp: call.usage.cachedInputIcp ?? 0,
            reasoningIcp: call.usage.reasoningIcp,
            answerIcp: call.usage.answerIcp,
            totalIcp: call.usage.totalIcp,
            ...(call.usage.costUsd !== undefined ? { costUsd: call.usage.costUsd } : {}),
            latencyMs: call.latencyMs,
            round: call.round,
            ...(call.userText ? { userText: call.userText } : {}),
            ...(call.tools && call.tools.length > 0 ? { tools: call.tools } : {}),
            ...(call.toolCalls ? { toolCalls: call.toolCalls } : {}),
            ...(call.toolResults ? { toolResults: call.toolResults } : {}),
            ...(call.assistantText ? { assistantText: call.assistantText } : {}),
            ...(call.contextDigest ? { contextDigest: call.contextDigest } : {}),
            ...(call.requestDigest ? { requestDigest: call.requestDigest } : {}),
          });
        } catch {
          // 事件记录失败不影响本轮模型调用。
        }
      };
      // 与参考实现一致：当前时间由块 3 的 t_sent 提供，不再额外注入一条 system 消息。
      const result = await weave(
        {
          ipu: runtimeIPU,
          invoker: {
            list: () => {
              const local = mode?.noTools === true ? [] : tools.list(name);
              const serverTools = runtimeIPU.serverTools;
              // 服务端 web_search 与本地同名函数只能留一个；否则 Responses 会 400 duplicate tool name。
              return serverTools && serverTools.length > 0
                ? local.filter((tool) => !serverTools.includes(tool.name))
                : local;
            },
            invoke: (toolName, args, emit, signal, callId) => tools.invoke(name, toolName, args, emit, signal, callId),
          },
          pricingFor: () => pricingFor(name),
          onBeforeRound: (frame) => {
            const nextState = refreshRuntimeStateText(name, frame.doc.state);
            return nextState !== frame.doc.state
              ? createContextFrame({ ...frame.doc, state: nextState }, frame.projection)
              : frame;
          },
          now: () => options.clock.now(),
          onCall: recordCall,
          ...(mode?.noTools === true ? { tools: [] } : {}),
          ...(onEvent ? { onEvent } : {}),
          ...(snapshotRequest ? { onRequest: (info) => snapshotRequest(info.round, info.messages, info.tools) } : {}),
          ...(snapshotResponse ? { onResponse: snapshotResponse } : {}),
          ...(options.maxToolCallsPerTurn ? { maxToolCalls: options.maxToolCallsPerTurn } : {}),
          ...(signal ? { signal } : {}),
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

  /** 跑一轮（调用方必须已持有角色锁）。 */
  async function runTurnLocked(name: string, systemAppendix?: string): Promise<{ reply: string }> {
    const experience = experienceOf(name);
    const controller = new AbortController();
    activeTurns.set(name, controller);
    try {
      const result = await experience.runTurn({
        systemPrompt: systemPromptFor(name),
        ...(systemAppendix ? { systemAppendix } : {}),
        generate: generateFor(name),
        signal: controller.signal,
      });
      return { reply: result.reply };
    } finally {
      activeTurns.delete(name);
    }
  }

  async function wake(name: string, waitMilliseconds = 0): Promise<{ reply: string }> {
    const state = haltOf(name);
    if (state.halted) throw new Error(`角色已叫停：${state.reason || "需要人工确认"}`);
    return withCharacterLock(name, () => runTurnLocked(name), waitMilliseconds);
  }

  /** 待跑的"审批通过后自动续跑"定时器；同角色只留一个。 */
  const approvalWakeTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** 用户亲自发了消息，批准结果会随这条消息进上下文，自动续跑就没必要了。 */
  function cancelApprovalWake(name: string): void {
    const timer = approvalWakeTimers.get(name);
    if (!timer) return;
    clearTimeout(timer);
    approvalWakeTimers.delete(name);
  }

  /**
   * 审批通过后自动续跑一轮。
   *
   * 没有这一步，角色会停在上一条"等我批准"的回复上：批准结果只躺进历史，
   * 模型这一轮已经结束，用户得再发一条消息才会被处理。
   * 连续批准多条时防抖合并成一回合；角色正忙或已叫停就跳过，
   * 结果仍在历史里，下一轮自然带上。
   */
  function scheduleApprovalWake(name: string): void {
    cancelApprovalWake(name);
    const timer = setTimeout(() => {
      approvalWakeTimers.delete(name);
      if (runningCharacters.has(name)) return;
      if (haltOf(name).halted) return;
      void wake(name).catch(() => {
        // 忙、叫停或模型失败：审批结果已经在历史里，用户下一条消息会带上它。
      });
    }, 250);
    timer.unref?.();
    approvalWakeTimers.set(name, timer);
  }

  let conversationDepth = 0;
  /** A 正在等谁的回复：用来发现 A↔B 互相等待的死锁，而不是干等 60 秒。 */
  const waitingOn = new Map<string, string>();
  const MAX_CONVERSATION_DEPTH = 3;

  /**
   * 卡死看门狗：只修“末尾 toolCalls 无结果”的坏历史。
   * 审批/提问挂起时形状相同，必须先排除；正在跑的角色也跳过。
   */
  function recoverTurnJournals(): void {
    for (const character of reader.list()) {
      const name = character.name;
      if (runningCharacters.has(name)) continue;
      const directory = join(options.rootDirectory, name);
      const events = readTurnJournal(directory);
      if (events.length === 0) continue;
      const started = events.some((event) => event.type === "turn/start");
      const finished = events.some((event) => event.type === "turn/end" || event.type === "turn/error");
      if (!started || finished) {
        clearTurnJournal(directory);
        continue;
      }
      try {
        const experience = experienceOf(name);
        const existing = experience.history();
        const assistantIds = new Set(
          existing.flatMap((message) => (message.toolCalls ?? []).map((call) => call.id)),
        );
        const toolIds = new Set(
          existing.filter((message) => message.role === "tool").map((message) => message.toolCallId).filter(Boolean),
        );
        const calls = events.filter((event) => event.type === "tool/call");
        const results = events.filter((event) => event.type === "tool/result");
        for (const call of calls) {
          if (!assistantIds.has(call.id)) {
            experience.appendHistory({
              role: "assistant",
              text: "",
              time: call.at,
              toolCalls: [{ id: call.id, name: call.name, arguments: call.arguments }],
            });
          }
        }
        for (const result of results) {
          if (!toolIds.has(result.id)) {
            experience.appendHistory({
              role: "tool",
              text: result.text,
              time: result.at,
              toolCallId: result.id,
              toolName: result.name,
            });
          }
        }
        for (const call of calls) {
          if (results.some((result) => result.id === call.id)) continue;
          if (toolIds.has(call.id)) continue;
          experience.appendHistory({
            role: "tool",
            text: "[已取消] 回合中断，工具结果未返回。",
            time: options.clock.now(),
            toolCallId: call.id,
            toolName: call.name,
          });
        }
        experience.appendMessage({
          role: "user",
          text: "【回合恢复】上次回合在工具执行中中断。已保留已完成的工具结果，未完成的调用已标记取消。请先检查当前状态，不要重复执行已成功的操作。",
          time: options.clock.now(),
          hidden: true,
        });
        logger.info("turn.journal.recovered", { character: name, calls: calls.length, results: results.length });
      } catch (error) {
        logger.info("turn.journal.recovery_failed", {
          character: name,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        clearTurnJournal(directory);
      }
    }
  }

  async function watchdog(): Promise<WatchdogReport[]> {
    const results: WatchdogReport[] = [];
    recoverTurnJournals();
    const pendingApprovals = new Set(approvals.list("pending").map((item) => item.characterName));
    const pendingQuestions = new Set(questions.list().map((item) => item.characterName));
    for (const character of reader.list()) {
      const name = character.name;
      if (runningCharacters.has(name) || haltOf(name).halted) continue;
      if (pendingApprovals.has(name) || pendingQuestions.has(name)) continue;
      // 先做一次无锁预判，免得每个健康角色每 30 秒都写一次锁文件。
      if (!findDanglingToolCalls(reader.history(name))) continue;
      // 跨进程互斥：8090 和 DSH 插件可能各有一个看门狗，不能同时补同一条历史。
      const lockPath = join(options.rootDirectory, name, "watchdog.lock");
      if (existsSync(lockPath)) {
        try {
          if (Date.now() - statSync(lockPath).mtimeMs > 120_000) rmSync(lockPath, { force: true });
        } catch {
          // 抢不到锁就跳过；下一轮再看。
        }
      }
      try {
        writeFileSync(lockPath, "", { flag: "wx" });
      } catch {
        continue;
      }
      try {
        const dangling = findDanglingToolCalls(reader.history(name));
        if (!dangling) continue;
        const at = options.clock.now();
        const calls = dangling.calls.map((call) => call.name);
        try {
          for (const message of buildWatchdogMessages(dangling, at)) {
            experienceOf(name).appendMessage(message);
          }
          results.push({ character: name, calls, at });
          logger.info("watchdog.repair", { character: name, calls: calls.join(",") });
          // 历史已修复，起一轮让模型看到补记的失败结果并继续；失败留在历史里等下次。
          void wake(name).catch((error) => {
            logger.info("watchdog.wake.failed", {
              character: name,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        } catch (error) {
          results.push({
            character: name,
            calls,
            at,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        try {
          rmSync(lockPath, { force: true });
        } catch {
          // 清理失败留给 120 秒后的过期判断。
        }
      }
    }
    return results;
  }

  async function supervise(): Promise<Array<{ character: string; note: string; at: string }>> {
    const results: Array<{ character: string; note: string; at: string }> = [];
    for (const character of reader.list()) {
      const history = reader.history(character.name).slice(-8);
      if (history.length === 0) continue;
      const conversation = history.map((message) => `${message.role}: ${message.text}`).join("\n");
      const prompt = [
        "你是监理。看下面这段最近的对话，按两行回答，不要复述对话：",
        "第一行只能是「结论：正常」或「结论：叫停」；",
        "第二行用一句话写理由或没做完的事。",
        "",
        conversation,
      ].join("\n");
      try {
        const note = (await options.ipu.complete({ purpose: "review", prompt })).trim();
        const at = options.clock.now();
        if (note.includes("结论：叫停")) {
          halt(character.name, note.split("\n").slice(1).join(" ").trim() || "巡检判定需要人工确认");
        }
        writeFileAtomically(join(options.rootDirectory, character.name, "supervision.json"), `${JSON.stringify({ at, note }, null, 2)}\n`);
        results.push({ character: character.name, note, at });
      } catch (error) {
        results.push({ character: character.name, note: `巡检失败：${error instanceof Error ? error.message : String(error)}`, at: options.clock.now() });
      }
    }
    return results;
  }

  /** 跑一条已经落进历史、但上一轮没有完成的角色消息唤醒。调用方必须持有角色锁。 */
  async function recoverCharacterMessageLocked(name: string, sender: string): Promise<{ reply: string }> {
    const target = experienceOf(name);
    const controller = new AbortController();
    activeTurns.set(name, controller);
    try {
      const result = await target.runTurn({
        systemPrompt: systemPromptFor(name),
        systemAppendix: `你收到来自 ${sender} 的消息。请先调用 send_to_character 给 ${sender} 回复一条消息，再继续处理自己的任务；不要只在最终文本里回复。`,
        generate: generateFor(name),
        signal: controller.signal,
      });
      return { reply: result.reply };
    } finally {
      activeTurns.delete(name);
    }
  }

  /** 跑一条还只在持久收件箱里、尚未进入历史的角色消息。调用方必须持有角色锁。 */
  async function runCharacterMessageTurnLocked(
    name: string,
    sender: string,
    text: string,
    deliveryId: string,
  ): Promise<{ reply: string }> {
    const target = experienceOf(name);
    const controller = new AbortController();
    activeTurns.set(name, controller);
    try {
      const result = await target.runTurn({
        systemPrompt: systemPromptFor(name),
        userText: `[来自 ${sender} 的消息]\n${text}`,
        systemAppendix: `你收到来自 ${sender} 的消息。请先调用 send_to_character 给 ${sender} 回复一条消息，再继续处理自己的任务；不要只在最终文本里回复。`,
        generate: generateFor(name),
        deliveryId,
        signal: controller.signal,
      });
      return { reply: result.reply };
    } finally {
      activeTurns.delete(name);
    }
  }

  async function catchUp(): Promise<Array<{ character: string; reply?: string; error?: string }>> {
    const results: Array<{ character: string; reply?: string; error?: string }> = [];

    // 先恢复持久收件箱。消息 ID 已经进入历史的，不再重复投递；未进入历史的才补跑。
    for (const character of reader.list()) {
      for (const entry of readCharacterInbox(character.name)) {
        try {
          if (historyHasDeliveryId(entry.to, entry.id)) {
            removeCharacterInboxEntry(entry.to, entry.id);
            continue;
          }
          await withCharacterLock(entry.to, async () => {
            if (haltOf(entry.to).halted) throw new Error(`角色 ${entry.to} 已叫停`);
            await runCharacterMessageTurnLocked(entry.to, entry.from, entry.text, entry.id);
            removeCharacterInboxEntry(entry.to, entry.id);
          });
          results.push({ character: entry.to });
        } catch (error) {
          results.push({ character: entry.to, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }

    for (const character of reader.list()) {
      const history = reader.history(character.name);
      const last = history[history.length - 1];
      if (!last || last.role !== "user") continue;
      try {
        const sender = characterSenderOfMessage(last.text);
        const outcome = sender
          ? await withCharacterLock(character.name, async () => {
              if (haltOf(character.name).halted) throw new Error(`角色 ${character.name} 已叫停`);
              return recoverCharacterMessageLocked(character.name, sender);
            })
          : await wake(character.name);
        results.push({ character: character.name, reply: outcome.reply });
      } catch (error) {
        results.push({ character: character.name, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return results;
  }

  async function sendLoopMessage(input: { from: string; to: string; text: string }): Promise<string> {
    const existing = pendingReplies.get(input.from);
    if (existing) {
      clearTimeout(existing.timer);
      pendingReplies.delete(input.from);
      existing.reject(new Error(`发送方 ${input.from} 已有一条等待 ${existing.from} 的回复`));
    }
    const deliveryId = randomUUID();
    appendCharacterInbox({
      id: deliveryId,
      from: input.from,
      to: input.to,
      text: input.text,
      createdAt: options.clock.now(),
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => {
        const current = pendingReplies.get(input.from);
        if (!current || current.from !== input.to) return;
        pendingReplies.delete(input.from);
        current.reject(new Error(`${input.to} 未在 ${PENDING_REPLY_TIMEOUT_MS / 1000} 秒内显式回复`));
      }, PENDING_REPLY_TIMEOUT_MS);
      pendingReplies.set(input.from, { from: input.to, resolve, reject, timer: timer! });
    });
    void withCharacterLock(input.to, async () => {
      if (haltOf(input.to).halted) throw new Error(`角色 ${input.to} 已叫停`);
      await runCharacterMessageTurnLocked(input.to, input.from, input.text, deliveryId);
      removeCharacterInboxEntry(input.to, deliveryId);
      const current = pendingReplies.get(input.from);
      if (current?.from === input.to) {
        pendingReplies.delete(input.from);
        clearTimeout(current.timer);
        current.reject(new Error(`${input.to} 没有显式回复 ${input.from}`));
      }
    }).catch((error: unknown) => {
      const current = pendingReplies.get(input.from);
      if (current?.from === input.to) {
        pendingReplies.delete(input.from);
        clearTimeout(current.timer);
        current.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    return await pending;
  }

  async function sendToCharacter(input: { from: string; to: string; text: string; mode?: "reply" | "loop" }) {
    const pending = pendingReplies.get(input.to);
    if (pending && pending.from === input.from) {
      pendingReplies.delete(input.to);
      clearTimeout(pending.timer);
      if (waitingOn.get(input.to) === input.from) waitingOn.delete(input.to);
      pending.resolve(input.text);
      return { ok: true, ack: `已将消息作为回复投递给 ${input.to}。` };
    }
    if (conversationDepth >= MAX_CONVERSATION_DEPTH) {
      return { ok: false, error: `角色间往返已达上限 ${MAX_CONVERSATION_DEPTH} 层，停止继续嵌套` };
    }
    // 互相等待检测：A 正在等 B 回复时，B 又调 send_to_character 找 A，会永久卡住。
    if (waitingOn.get(input.to) === input.from) {
      return {
        ok: false,
        error: `${input.to} 正在等你的这条回复。你直接回复即可，系统会把回复带回给 ${input.to}；不要再用 send_to_character 回复对方。`,
      };
    }
    conversationDepth += 1;
    waitingOn.set(input.from, input.to);
    try {
      if (input.mode === "loop") {
        const reply = await sendLoopMessage(input);
        return { ok: true, reply };
      }
      // 与参考实现一致：接收方只做一次普通模型回复，不跑完整工具回合。
      // 否则接收方可能反过来 send_to_character 给发送方，两边互相等待。
      const reply = await withCharacterLock(
        input.to,
        async () => {
          const target = experienceOf(input.to);
          // 与普通回合同一条路：块 1 的摘要、块 2 的状态、块 3 的 t_sent 都在，不再自拼 system + 历史。
          const ipu = ipuFor(input.to);
          // 有原生工具能力的模型走 noTools 生成，才能记录真实 token/cache；
          // 只有 complete 的旧模型保留原路径，避免提示词协议在“禁止工具”的系统提示里误判重试。
          const generate = typeof ipu.completeWithTools === "function"
            ? generateFor(input.to, { noTools: true })
            : undefined;
          const outcome = await target.runTurn({
            systemPrompt: systemPromptFor(input.to),
            userText: `[来自 ${input.from} 的消息]\n${input.text}`,
            // 只影响本轮块 0，不落盘（runTurn 持久化用的是不带 appendix 的系统提示词）。
            systemAppendix: `你现在只需要用自然语言回复 ${input.from}，不要调用任何工具，也不要输出工具调用标记或代码块。`,
            generate: generate ?? (async (frame) => ipu.complete({ purpose: "chat", messages: frame.messages })),
          });
          const reply = outcome.reply;
          if (reply.length === 0) throw new Error(`${input.to} 没有生成文字回复（可能输出了工具调用格式）`);
          return { ok: true, reply };
        },
        60_000,
      );
      return reply;
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      waitingOn.delete(input.from);
      conversationDepth -= 1;
    }
  }

  const scheduler = createScheduler({
    filePath: options.schedulerFilePath ?? join(options.rootDirectory, "..", "shice", "tasks.json"),
    clock: options.clock,
    onFire: async (event) => {
      const name = event.task.characterName;
      const state = haltOf(name);
      if (state.halted) throw new Error(`角色已叫停：${state.reason || "需要人工确认"}`);
      logger.info("schedule.fired", {
        character: name,
        job: event.task.id,
        index: event.index,
        total: event.total,
        delaySeconds: event.delaySeconds,
        missed: event.missed.length,
      });
      const character = experienceOf(name);
      await withCharacterLock(name, async () => {
        metrics.scheduleFired();
        // 机器触发单独记一条 system_trigger（进历史、不进文档），正文是动作本身。
        character.appendMessage({
          role: "system_trigger",
          text: formatScheduleSystemTrigger(event),
          time: options.clock.now(),
        });
        character.appendMessage({
          role: "user",
          text: formatScheduleTrigger(event),
          time: options.clock.now(),
        });
        await runTurnLocked(name);
      });
    },
  });

  const registry = createToolRegistry([
    ...createExperienceTools({
      readCalls: (name) => readCallEvents(join(options.rootDirectory, name)),
    }),
    {
      name: "request_escalation",
      description: [
        "为被权限预设拦下的工具提交一次性提权（只批这一次，不落规则）。",
        "参数 toolName 是目标工具名，arguments 是它的 JSON 参数对象字符串。",
        "批准后立即以原参数执行一次；打回则什么都不做。",
      ].join("\n"),
      parameters: {
        toolName: { type: "string" as const, required: true, description: "被拦下的工具名" },
        arguments: { type: "string" as const, required: true, description: "目标工具的 JSON 参数对象" },
        reason: { type: "string" as const, description: "为什么要执行" },
      },
      async invoke(context, args) {
        const target = String(args.toolName ?? "").trim();
        if (target.length === 0) return { ok: false, text: "缺少 toolName" };
        if (target === "request_escalation") return { ok: false, text: "不能为 request_escalation 本身提权" };
        let parsed: Record<string, unknown>;
        try {
          const value = JSON.parse(String(args.arguments ?? "{}")) as unknown;
          if (typeof value !== "object" || value === null || Array.isArray(value)) {
            return { ok: false, text: "arguments 必须是 JSON 对象" };
          }
          parsed = value as Record<string, unknown>;
        } catch {
          return { ok: false, text: "arguments 不是合法 JSON" };
        }
        const reason = typeof args.reason === "string" ? args.reason.slice(0, 200) : "";
        const approvalInput = {
          characterName: context.characterName,
          toolName: target,
          ...(context.callId ? { callId: context.callId } : {}),
          ...(reason ? { reason } : {}),
          summary: `一次性提权执行 ${target}${reason ? `（${reason}）` : ""}：${String(args.arguments).slice(0, 200)}`,
          execute: () => {
            // 提权批准后，目标工具自己的审批也自动过一次；否则会变成两次审批。
            approvals.grantBypass(context.characterName, target);
            return registry.invoke(target, context, parsed);
          },
        };
        if (approvals.blocking) {
          return runWithApproval(approvals, approvalInput, options.clock.now(), context.signal);
        }
        const record = approvals.submit(approvalInput, options.clock.now());
        const settled = await approvals.delegate(record.id);
        if (settled.status === "approved") {
          return { ok: settled.result?.ok ?? true, text: settled.result?.text ?? "已执行" };
        }
        return { ok: true, text: `已提交一次性提权 ${record.id}，批准后才会执行 ${target}。` };
      },
    },
    {
      name: "ask_user",
      description: [
        "向用户提一个问题，并等待回答（阻塞本轮，回答作为工具结果回到你这里）。",
        "参数 options 给出候选答案（最多 10 个），multiple=true 表示可多选。",
        "timeoutSeconds 默认 120；超时会返回「未回答」，不要把它当成用户选了默认值。",
      ].join("\n"),
      parameters: {
        question: { type: "string" as const, required: true, description: "要问的问题" },
        options: { type: "array" as const, description: "候选答案字符串数组" },
        multiple: { type: "boolean" as const, description: "是否允许多选" },
        timeoutSeconds: { type: "number" as const, description: "超时秒数，默认 120" },
      },
      async invoke(context, args) {
        const question = String(args.question ?? "").trim();
        if (question.length === 0) return { ok: false, text: "缺少 question" };
        const rawOptions = Array.isArray(args.options) ? args.options.map((item) => String(item)).filter((item) => item.trim().length > 0) : [];
        const timeoutSeconds = typeof args.timeoutSeconds === "number" ? args.timeoutSeconds : 120;
        const outcome = await questions.ask({
          characterName: context.characterName,
          question,
          ...(rawOptions.length > 0 ? { options: rawOptions.slice(0, 10) } : {}),
          ...(args.multiple === true ? { multiple: true } : {}),
          timeoutSeconds,
          onPending: (pending) => {
            context.emit?.({
              kind: "ask/user",
              id: pending.id,
              question: pending.question,
              ...(pending.options ? { options: pending.options } : {}),
              ...(pending.multiple ? { multiple: true } : {}),
            });
          },
        });
        if (outcome.answered) {
          context.emit?.({ kind: "ask/resolved", id: outcome.id ?? "", answer: outcome.answer ?? "" });
          return { ok: true, text: `用户回答：${outcome.answer}` };
        }
        if (outcome.timedOut) return { ok: false, text: `用户未在 ${timeoutSeconds} 秒内回答，本轮按未回答继续。` };
        return { ok: false, text: "问题已被取消（回合中止或用户关闭）。" };
      },
    },
    {
      name: "background_task",
      description: [
        "后台任务总入口，用 action 区分动作：",
        "- start：启动一条后台命令（需审批）并返回 job_id；interactive:true 会保留 stdin，之后可以用 send 持续输入（相当于一个常驻 shell）。",
        "- list：列出本角色的后台任务（all:true 看全部角色）。",
        "- output：读增量输出，from_index 传上次返回的 next。",
        "- send：给 interactive 启动的任务写一行输入。",
        "- stop：终止任务。",
      ].join("\n"),
      parameters: {
        action: { type: "string" as const, required: true, description: "start / list / output / send / stop" },
        command: { type: "string" as const, description: "start 用：要执行的命令" },
        label: { type: "string" as const, description: "start 用：任务名，默认取命令前 40 字" },
        interactive: { type: "boolean" as const, description: "start 用：保留 stdin，之后可用 send 写输入" },
        all: { type: "boolean" as const, description: "list 用：是否列出所有角色" },
        job_id: { type: "string" as const, description: "output / send / stop 用：任务 ID" },
        from_index: { type: "number" as const, description: "output 用：从第几行开始，默认 0" },
        input: { type: "string" as const, description: "send 用：要写入的那一行" },
      },
      async invoke(context, args) {
        const action = String(args.action ?? "").trim();
        if (action === "start") {
          const command = String(args.command ?? "").trim();
          if (command.length === 0) return { ok: false, text: "action=start 需要 command。" };
          const label = typeof args.label === "string" && args.label.trim().length > 0 ? args.label.trim() : command.slice(0, 40);
          const interactive = args.interactive === true;
          const preset = presetFor(context.characterName);
          const approvalInput = {
            characterName: context.characterName,
            toolName: "background_task",
            summary: `启动后台任务：${command}`,
            execute: async () => {
              const job = jobs.startProcess({
                characterName: context.characterName,
                label,
                command,
                cwd: currentWorkspace(),
                env: sandboxEnvironment(process.env, preset),
                ...(interactive ? { interactive } : {}),
              });
              return {
                ok: true,
                text: `已启动后台任务 ${job.id}：${label}（用 background_task output 读增量${interactive ? "，用 background_task send 写输入" : ""}）`,
              };
            },
          };
          if (approvals.blocking) {
            return runWithApproval(approvals, approvalInput, options.clock.now());
          }
          const record = approvals.submit(approvalInput, options.clock.now());
          const settled = await approvals.delegate(record.id);
          if (settled.status === "approved") return { ok: true, text: settled.result?.text ?? "已启动" };
          return { ok: true, text: approvalSubmittedText(record, "批准后才会启动") };
        }
        if (action === "list") {
          const list = jobs.list(args.all === true ? undefined : context.characterName);
          if (list.length === 0) return { ok: true, text: "没有后台任务。" };
          return {
            ok: true,
            text: list
              .map((job) => `${job.id} [${job.status}] ${job.label}（${job.characterName}，${job.startedAt}）`)
              .join("\n"),
          };
        }
        if (action === "output") {
          const outcome = jobs.output(String(args.job_id ?? ""), typeof args.from_index === "number" ? args.from_index : 0);
          if (!outcome.ok) return { ok: false, text: outcome.error ?? "读取失败" };
          return {
            ok: true,
            text: `${outcome.lines.join("\n")}\n（next=${outcome.next}，状态=${outcome.status ?? "未知"}）`,
          };
        }
        if (action === "send") {
          const input = typeof args.input === "string" ? args.input : "";
          if (input.length === 0) return { ok: false, text: "action=send 需要 input。" };
          const outcome = jobs.send(String(args.job_id ?? ""), input);
          return outcome.ok ? { ok: true, text: "已写入。" } : { ok: false, text: outcome.error ?? "写入失败" };
        }
        if (action === "stop") {
          const outcome = jobs.stop(String(args.job_id ?? ""));
          return outcome.ok ? { ok: true, text: "已终止。" } : { ok: false, text: outcome.error ?? "终止失败" };
        }
        return { ok: false, text: `action 只能是 start / list / output / send / stop，收到 ${action || "空"}。` };
      },
    },
    {
      name: "delivery",
      description: [
        "把文件或资料库条目登记成交付物，界面上会出现可下载的卡片（图片/音频/文档/报告给你的那条通道）。",
        "path 是工作区相对路径（与 library_id 二选一）；文件不存在会直接报错。",
      ].join("\n"),
      parameters: {
        path: { type: "string" as const, description: "工作区相对路径" },
        library_id: { type: "string" as const, description: "资料库条目的 id" },
        title: { type: "string" as const, description: "卡片标题，默认文件名" },
        description: { type: "string" as const, description: "一句话说明" },
      },
      async invoke(context, args) {
        const relativePath = typeof args.path === "string" ? args.path.trim() : "";
        const libraryId = typeof args.library_id === "string" ? args.library_id.trim() : "";
        if (relativePath.length === 0 && libraryId.length === 0) {
          return { ok: false, text: "需要 path 或 library_id" };
        }
        let name = relativePath;
        if (relativePath.length > 0) {
          try {
            const absolute = resolveInsideRoot(currentWorkspace(), relativePath);
            if (!existsSync(absolute)) return { ok: false, text: `文件不存在：${relativePath}` };
            name = absolute.split(/[\\/]/).pop() ?? relativePath;
          } catch (error) {
            return { ok: false, text: error instanceof Error ? error.message : String(error) };
          }
        } else {
          try {
            name = options.library?.read(libraryId).name ?? libraryId;
          } catch {
            return { ok: false, text: `资料库条目不存在：${libraryId}` };
          }
        }
        const deliverable = deliverables.add(
          {
            characterName: context.characterName,
            title: typeof args.title === "string" && args.title.trim().length > 0 ? args.title.trim() : name,
            ...(typeof args.description === "string" && args.description.trim().length > 0
              ? { description: args.description.trim() }
              : {}),
            kind: kindOfDeliverable(name),
            ...(relativePath.length > 0 ? { path: relativePath } : { libraryId }),
          },
          options.clock.now(),
        );
        context.emit?.({
          kind: "deliverable",
          id: deliverable.id,
          title: deliverable.title,
          deliverableKind: deliverable.kind,
          ...(deliverable.path ? { path: deliverable.path } : {}),
          ...(deliverable.libraryId ? { libraryId: deliverable.libraryId } : {}),
        });
        return { ok: true, text: `已登记交付物「${deliverable.title}」（${deliverable.id}）。` };
      },
    },
    {
      name: "skill",
      description: "按名字加载技能全文（skills/<name>/SKILL.md）。块 0 只有摘要，需要细节时调用它。",
      parameters: { name: { type: "string" as const, required: true, description: "技能名（frontmatter 里的 name）" } },
      concurrencySafe: true,
      async invoke(_context, args) {
        const name = String(args.name ?? "").trim();
        if (name.length === 0) return { ok: false, text: "缺少 name" };
        const loaded = skills.load(name);
        if (!loaded.ok) return { ok: false, text: `${loaded.error}。可用技能：${skills.list().map((item) => item.name).join("、") || "无"}` };
        return { ok: true, text: loaded.skill.body };
      },
    },
    {
      name: "prefix_complete",
      description: "前缀续写：模型从给定前缀继续写（需模型支持，DeepSeek beta）。",
      parameters: {
        prefix: { type: "string" as const, required: true, description: "要接着写的前缀" },
        context: { type: "string" as const, description: "可选的用户指令/上下文" },
      },
      concurrencySafe: true,
      async invoke(context, args) {
        const prefix = String(args.prefix ?? "");
        if (prefix.length === 0) return { ok: false, text: "缺少 prefix" };
        const ipu = ipuFor(context.characterName);
        if (!ipu.completePrefix) return { ok: false, text: "当前模型未声明支持前缀续写" };
        try {
          const text = await ipu.completePrefix({
            purpose: "prefix",
            messages: [
              ...(typeof args.context === "string" && args.context.length > 0
                ? [{ role: "user" as const, content: args.context }]
                : []),
              { role: "assistant" as const, content: prefix },
            ],
            prefix,
          });
          return { ok: true, text };
        } catch (error) {
          return { ok: false, text: error instanceof Error ? error.message : String(error) };
        }
      },
    },
    {
      name: "fim_complete",
      description: "FIM 补全：给定前后文补中间代码（需模型支持，DeepSeek beta）。",
      parameters: {
        prefix: { type: "string" as const, required: true, description: "前文" },
        suffix: { type: "string" as const, description: "后文" },
        max_tokens: { type: "number" as const, description: "最多生成 token，默认沿用模型配置" },
      },
      concurrencySafe: true,
      async invoke(context, args) {
        const prefix = String(args.prefix ?? "");
        if (prefix.trim().length === 0) return { ok: false, text: "缺少 prefix" };
        const ipu = ipuFor(context.characterName);
        if (!ipu.fim) return { ok: false, text: "当前模型未声明支持 FIM" };
        try {
          const text = await ipu.fim({
            purpose: "fim",
            prefix,
            ...(typeof args.suffix === "string" ? { suffix: args.suffix } : {}),
            ...(typeof args.max_tokens === "number" ? { maxTokens: Math.max(1, Math.floor(args.max_tokens)) } : {}),
          });
          return { ok: true, text };
        } catch (error) {
          return { ok: false, text: error instanceof Error ? error.message : String(error) };
        }
      },
    },
    {
      name: "read_image",
      description: "读取工作区或白名单里的图片并交给视觉模型（png/jpg/webp/gif）；配置了资料库时会同时入库。",
      parameters: {
        path: { type: "string" as const, required: true, description: "工作区相对路径，或白名单目录的绝对路径" },
        detail: { type: "string" as const, description: "low / default / high，默认 high" },
      },
      concurrencySafe: true,
      async invoke(context: ToolContext, args: Record<string, unknown>) {
        const relativePath = String(args.path ?? "");
        try {
          const absolute = resolveInsideRoot(currentWorkspace(), relativePath, allowedPathsFor(context.characterName));
          const stats = statSync(absolute);
          if (stats.isDirectory()) return { ok: false, text: "这是目录，不是图片" };
          if (stats.size > 10 * 1024 * 1024) return { ok: false, text: "图片超过 10MB，请先压缩" };
          const extension = (absolute.split(".").pop() ?? "").toLowerCase();
          const mime = extension === "png" ? "image/png"
            : extension === "jpg" || extension === "jpeg" ? "image/jpeg"
              : extension === "gif" ? "image/gif"
                : extension === "webp" ? "image/webp"
                  : "";
          if (mime.length === 0) return { ok: false, text: "只支持 png/jpg/jpeg/gif/webp" };
          const bytes = readFileSync(absolute);
          const dataUrl = `data:${mime};base64,${bytes.toString("base64")}`;
          const attachment = options.library
            ? options.library.saveImage(dataUrl, relativePath.split("/").pop() ?? "image")
            : null;
          if (attachment) {
            const deliverable = deliverables.add(
              {
                characterName: context.characterName,
                title: relativePath.split("/").pop() ?? "图片",
                kind: "image",
                path: relativePath,
              },
              options.clock.now(),
            );
            context.emit?.({
              kind: "deliverable",
              id: deliverable.id,
              title: deliverable.title,
              deliverableKind: "image",
              path: relativePath,
            });
          }
          const detail: "low" | "default" | "high" =
            args.detail === "low" || args.detail === "default" ? args.detail : "high";
          const parts = [{ type: "image" as const, url: dataUrl, detail }];
          return {
            ok: true,
            text: attachment
              ? `已读取 ${relativePath}（${stats.size} 字节，资料库 id=${attachment.id}）`
              : `已读取 ${relativePath}（${stats.size} 字节）`,
            parts,
          };
        } catch (error) {
          return { ok: false, text: error instanceof Error ? error.message : String(error) };
        }
      },
    },
    ...(options.pluginService
      ? createPluginTools({
          service: options.pluginService,
          approval: approvals,
          clock: options.clock,
          workspaceDirectory: () => options.workspaces?.current().path ?? options.workspaceDirectory ?? process.cwd(),
        })
      : []),
    ...createSubagentTools({
      ipu: options.subagentIPU ?? options.ipu,
      listTools: (name) => toolServiceRef?.list(name) ?? [],
      invoke: (name, toolName, args, emit, signal, callId) => {
        if (!toolServiceRef) return Promise.resolve({ ok: false, text: "工具服务尚未装配" });
        return toolServiceRef.invoke(name, toolName, args, emit, signal, callId);
      },
    }),
    ...(options.mcpServers ? createMcpTools({ store: options.mcpServers }) : []),
    ...(options.feishu ? createFeishuTools(options.feishu) : []),
    ...createRuntimeTools(),
    ...createWebTools({ environment }),
    ...createDshTools({ environment }),
    ...createFileTools({ rootDirectory: currentWorkspace, allowedPaths: allowedPathsFor }),
    ...createGitTools({ rootDirectory: currentWorkspace, approval: approvals, clock: options.clock }),
    ...createTestTools({ rootDirectory: currentWorkspace, approval: approvals, clock: options.clock }),
    ...createWriteTools({
      rootDirectory: currentWorkspace,
      approval: approvals,
      clock: options.clock,
      presetFor,
      allowedPaths: allowedPathsFor,
      jobs,
      onChange: (change) => changes.record(change),
    }),
    ...createSupervisorTools({ ipu: options.ipu }),
    ...createCharacterTools({
      listCharacters: () => reader.list().map((character) => ({ name: character.name, hasHistory: character.hasHistory })),
      createCharacter: (input) => {
      const name = input.name.trim();
      const prompt = buildSystemPrompt({
        characterName: name,
        identity: {
          systemPrompt: input.systemPrompt.trim() || `你是 ${name}。`,
          birthTime: options.clock.now(),
          ...(input.title ? { title: input.title } : {}),
          ...(input.traits ? { traits: input.traits } : {}),
        },
        runtime: options.runtime ?? { provider: "unknown", ipu: "unknown" },
        catalog: options.catalog ?? [],
        tools: tools.list(name).map((tool) => tool.name),
        toolCatalog: toolCatalogFor(name),
        workspaceDirectory,
        platform: process.platform,
        allowedPaths: allowedPathsFor(name),
      });
      const created = createCharacterDirectory({
        rootDirectory: options.rootDirectory,
        name,
        systemPrompt: prompt,
        identity: {
          system_prompt: input.systemPrompt.trim() || `你是 ${name}。`,
          birth_time: options.clock.now(),
          ...(input.title ? { title: input.title } : {}),
          ...(input.traits ? { traits: input.traits } : {}),
        },
        runtime: options.runtime ?? { provider: "unknown", ipu: "unknown" },
      });
      // 种子文档只有四块骨架（没有工具段）。新建后立刻按权威数据重渲染一次，
      // 这样界面上一建角色就能看到完整的「常驻」工具排版，而不是等第一轮对话。
      if (created.created) {
        forgetCharacter(name);
        clearCharacterRuntime(name);
        try {
          experienceOf(name).persistView();
        } catch {
          // 视图重建失败不阻塞建角色
        }
      }
      if (created.created && (input.ipu || input.provider)) {
        try {
          applyRuntimeOverride(name, {
            ...(input.provider ? { provider: input.provider } : {}),
            ...(input.ipu ? { ipu: input.ipu } : {}),
          });
        } catch {
          // 指定了不存在的智能基元就保持默认，不阻断建角色
        }
      }
      return {
        ...created,
        ...(input.title ? { title: input.title } : {}),
        ...(input.traits ? { traits: input.traits } : {}),
        runtime: runtimeOf(name),
      };
    },
      sendToCharacter,
    }),
    ...createShiceTools({ scheduler, now: () => options.clock.now() }),
    ...(options.library
      ? createLibraryTools({
          library: options.library,
          ...(options.documentParser ? { parser: options.documentParser } : {}),
          office: {
            library: options.library,
            previewDirectory: join(workspaceDirectory, "office-previews"),
          },
        })
      : []),
    ...(options.library
      ? createMinimaxMediaTools({
          library: options.library,
          approval: approvals,
          clock: options.clock,
          deliverables,
          jobs,
          ...(options.minimaxMedia?.imageApi ? { imageApi: options.minimaxMedia.imageApi } : {}),
          ...(options.minimaxMedia?.videoApi ? { videoApi: options.minimaxMedia.videoApi } : {}),
          ...(options.minimaxMedia?.download ? { download: options.minimaxMedia.download } : {}),
          ...(options.minimaxMedia?.pollIntervalMilliseconds !== undefined
            ? { pollIntervalMilliseconds: options.minimaxMedia.pollIntervalMilliseconds }
            : {}),
          ...(options.minimaxMedia?.pollTimeoutMilliseconds !== undefined
            ? { pollTimeoutMilliseconds: options.minimaxMedia.pollTimeoutMilliseconds }
            : {}),
        })
      : []),
    ...(options.library
      ? createVoiceTools({
          library: options.library,
          clock: options.clock,
          deliverables,
          ...(options.voiceApi ? { voiceApi: options.voiceApi } : {}),
        })
      : []),
    ...createBrowserTools({
      screenshotDirectory: join(workspaceDirectory, "screenshots"),
      // browser_upload 按工作区 + 偏好白名单校验路径。
      workspaceDirectory: currentWorkspace,
      allowedPaths: allowedPathsFor,
    }),
    ...createCuaTools({
      screenshotDirectory: join(workspaceDirectory, "screenshots"),
      modeFor: (name) => options.preferences?.read(name).cuaMode ?? "foreground",
    }),
    ...(options.library
      ? createOfficeTools({
          library: options.library,
          previewDirectory: join(workspaceDirectory, "office-previews"),
        })
      : []),
    ...createDevTools({
      rootDirectory: currentWorkspace,
      characterRoot: options.rootDirectory,
      clock: options.clock,
      allowedPaths: allowedPathsFor,
    }),
  ]);
  const runtimeCapability = (name: string) => ({
    options: () =>
      (options.catalog ?? []).flatMap((entry) =>
        entry.ipus.map((item) => ({ provider: entry.provider, ipu: item.name, model: item.model })),
      ),
    current: () => runtimeOf(name),
    update: (patch: RuntimeOverride) => applyRuntimeOverride(name, patch),
  });
  const rawTools = createToolService({
    experienceOf,
    registry,
    toolTail,
    runtimeFor: runtimeCapability,
    permissionPresetFor: presetFor,
  });
  const toolCapabilityOff = (toolName: string): boolean => {
    const capability = capabilityForTool(toolName);
    if (!capability || !options.capabilityStore) return false;
    const state = options.capabilityStore.get(capability);
    return state.enabled === false || state.installed === false;
  };
  const tools: ToolService = {
    list: (name) => rawTools.list(name).filter((tool) => !toolCapabilityOff(tool.name)),
    resident: (name) => rawTools.resident(name).filter((tool) => !toolCapabilityOff(tool.name)),
    extra: (name) => rawTools.extra(name).filter((tool) => !toolCapabilityOff(tool.name)),
    groups: (name) => rawTools.groups(name),
    async invoke(name, toolName, args, emit, signal, callId) {
      if (toolCapabilityOff(toolName)) {
        return { ok: false, text: `能力 ${capabilityForTool(toolName) ?? toolName} 已在插件管理中停用。` };
      }
      const outcome = await rawTools.invoke(name, toolName, args, emit, signal, callId);
      metrics.toolCalled(outcome.ok);
      return outcome;
    },
  };
  toolServiceRef = tools;

  /** 动态发现 MCP 工具：按 server 建一次连接，登记成 `mcp_<server>_<tool>`。 */
  async function reloadMcpTools(): Promise<string[]> {
    if (!options.mcpServers) return [];
    const definitions = [];
    const names: string[] = [];
    for (const server of options.mcpServers.list()) {
      try {
        const token = options.mcpServers.tokenFor(server);
        const transport = server.transport === "stdio"
          ? new StdioTransport(server.command as string, server.args ?? [])
          : new HttpTransport(server.url as string, token);
        const client = createMcpClient({ name: server.name, transport });
        const tools = await client.listTools();
        client.close();
        for (const tool of tools) {
          const fullName = `mcp_${server.name.replace(/[^\w]/g, "_")}_${tool.name.replace(/[^\w]/g, "_")}`;
          names.push(fullName);
          definitions.push({
            name: fullName,
            description: tool.description ?? `MCP ${server.name}/${tool.name}`,
            parameters: {
              arguments: { type: "string" as const, description: "工具参数的 JSON 对象字符串" },
            },
            async invoke(context: ToolContext, args: Record<string, unknown>) {
              if (!toolServiceRef) return { ok: false, text: "工具服务尚未装配" };
              return toolServiceRef.invoke(context.characterName, "mcp_call", {
                server: server.name,
                tool: tool.name,
                arguments: typeof args.arguments === "string" ? args.arguments : "{}",
              });
            },
          });
        }
      } catch {
        // 单个服务端连不上不影响其它。
      }
    }
    registry.register(definitions);
    return names;
  }

  // 后台任务（尤其是视频生成）结束时把产物挂回对话，图片/视频直接内联显示。
  options.jobs?.onFinish((job) => {
    try {
      const text = job.output.join("\n").slice(-8000);
      const attachments = attachmentsFromOutput(text);
      experienceOf(job.characterName).appendMessage({
        role: "assistant",
        text: `[后台任务 ${job.status}] ${job.label}\n${text}`,
        time: job.endedAt ?? options.clock.now(),
        ...(attachments.length > 0 ? { attachments } : {}),
      });
    } catch {
      // 任务已结束；挂回对话失败不影响任务状态。
    }
  });

  return {
    reader,
    experienceOf,
    chat: createChatService({
      reader,
      systemPromptFor,
      onCall: (name, call, turnId) => recordCallEventFor(name, turnId, call),
      onModelRequest: (name, turnId, info) => writeRequestSnapshot(name, turnId, info.round, info.messages, info.tools),
      onModelResponse: (name, turnId, info) => appendSnapshotCache(name, turnId, info),
      ...(options.library
        ? {
            projectHistoryAttachments: (attachments: MessageAttachment[]) => {
              const images: string[] = [];
              const videos: string[] = [];
              for (const attachment of attachments) {
                try {
                  if (attachment.mime.startsWith("image/")) {
                    images.push(options.library!.imageDataUrl(attachment.id));
                  } else if (attachment.mime.startsWith("video/")) {
                    const file = options.library!.read(attachment.id);
                    videos.push(`data:${file.mime};base64,${file.bytes.toString("base64")}`);
                  }
                } catch {
                  // 附件已被清理或损坏：跳过，不让一张旧图拖垮整轮。
                }
              }
              return { images, videos };
            },
          }
        : {}),
      withTurn: async (name, work) => {
        const controller = new AbortController();
        activeTurns.set(name, controller);
        try {
          return await work(controller.signal);
        } finally {
          activeTurns.delete(name);
        }
      },
      experienceOf,
      ipu: options.ipu,
      ipuFor,
      pricingFor,
      ...(options.maxToolCallsPerTurn ? { maxToolCallsPerTurn: options.maxToolCallsPerTurn } : {}),
      runtimeStateTextFor: refreshRuntimeStateText,
      mediaCapabilitiesFor: (name: string) => {
        const profile = resolutionFor(name).profile;
        return {
          images: profile.capabilities.input.includes("image"),
          videos: profile.capabilities.input.includes("video"),
        };
      },
    resolveReference: (kind: "file" | "character", value: string) => {
        if (kind === "file") {
          try {
            const absolute = resolveInsideRoot(currentWorkspace(), value);
            if (!existsSync(absolute)) return { ok: false as const, error: `引用的文件不存在：${value}` };
            if (statSync(absolute).isDirectory()) return { ok: false as const, error: `引用的是目录，不是文件：${value}` };
            const text = readFileSync(absolute, "utf8");
            return { ok: true as const, text: `[引用文件：${value}]\n${text.slice(0, 20_000)}${text.length > 20_000 ? "\n…（已截断）" : ""}` };
          } catch (error) {
            return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
          }
        }
        const character = reader.list().find((item) => item.name === value);
        if (!character) return { ok: false as const, error: `引用的角色不存在：${value}` };
        const config = readCharacterConfig(join(options.rootDirectory, character.name));
        const title = config?.identity.title ? `（${config.identity.title}）` : "";
        const traits = config?.identity.traits ? `\n特征：${config.identity.traits}` : "";
        return { ok: true as const, text: `[引用角色：${character.name}${title}]${traits}` };
      },
      logger,
      tools,
      withLock: (name, work) => {
        // 用户亲自发消息：取消待跑的自动续跑，同一份批准结果不必跑两轮。
        cancelApprovalWake(name);
        return withCharacterLock(name, work);
      },
      onTurnFinished: async (characterName, result) => {
        lastTurns.set(characterName, { ...result, at: options.clock.now() });
        metrics.turnFinished(result.usage.totalIcp);
        logger.info("turn.finished", {
          character: characterName,
          icp: result.usage.totalIcp,
          replyCharacters: result.reply.length,
        });
      },
      onTrace: (trace) => options.trajectoryStore?.record(trace),
      blockedReason: (name) => {
        const state = haltOf(name);
        return state.halted ? state.reason || "巡检判定需要人工确认" : undefined;
      },
    }),
    tools,
    workspacePath: currentWorkspace,
    jobs,
    deliverables,
    changes,
    reloadMcpTools,
    runtimeOf,
    systemPromptOf: systemPromptFor,
    metrics: () => metrics.snapshot(),
    cancelTurn: (name) => {
      // 顺序很重要：
      // 1) 先给该角色的待批项按驳回收尾，让原地等审批的工具拿到 rejected 而不是孤儿；
      //    没在途 controller 也要做——审批可能挂在上一轮残留的动作上。
      // 2) 再收提问；3) 最后 abort，否则工具会先被 raceAbort 打断，waiter 就没人 settle 了。
      const approvalsCancelled = approvals.cancelFor(name, "回合已取消");
      questions.cancelFor(name);
      const controller = activeTurns.get(name);
      if (!controller) return approvalsCancelled > 0;
      controller.abort();
      return true;
    },
    isRunning: (name) => runningCharacters.has(name),
    forgetCharacter,
    resetCharacter,
    lastTurnOf,
    setRuntime: applyRuntimeOverride,
    approve: approveAndReport,
    recordApprovalFeedback,
    halt,
    resume,
    haltOf,
    editsOf: (name) => readEdits(join(options.rootDirectory, name)),
    approvals,
    questions,
    scheduler,
    instinct,
    wake,
    watchdog,
    catchUp,
    supervise,
    sendToCharacter,
    createCharacter: (input) => {
      const name = input.name.trim();
      const prompt = buildSystemPrompt({
        characterName: name,
        identity: {
          systemPrompt: input.systemPrompt.trim() || `你是 ${name}。`,
          birthTime: options.clock.now(),
          ...(input.title ? { title: input.title } : {}),
          ...(input.traits ? { traits: input.traits } : {}),
        },
        runtime: options.runtime ?? { provider: "unknown", ipu: "unknown" },
        catalog: options.catalog ?? [],
        tools: tools.list(name).map((tool) => tool.name),
        toolCatalog: toolCatalogFor(name),
        workspaceDirectory,
        platform: process.platform,
        allowedPaths: allowedPathsFor(name),
      });
      const created = createCharacterDirectory({
        rootDirectory: options.rootDirectory,
        name,
        systemPrompt: prompt,
        identity: {
          system_prompt: input.systemPrompt.trim() || `你是 ${name}。`,
          birth_time: options.clock.now(),
          ...(input.title ? { title: input.title } : {}),
          ...(input.traits ? { traits: input.traits } : {}),
        },
        runtime: options.runtime ?? { provider: "unknown", ipu: "unknown" },
      });
      // 同 create_character：新建就把视图渲染完整（含「常驻」工具段）。
      if (created.created) {
        forgetCharacter(name);
        clearCharacterRuntime(name);
        try {
          experienceOf(name).persistView();
        } catch {
          // 视图重建失败不阻塞建角色
        }
      }
      if (created.created && (input.ipu || input.provider)) {
        try {
          applyRuntimeOverride(name, {
            ...(input.provider ? { provider: input.provider } : {}),
            ...(input.ipu ? { ipu: input.ipu } : {}),
          });
        } catch {
          // 指定了不存在的智能基元就保持默认，不阻断建角色
        }
      }
      return {
        ...created,
        ...(input.title ? { title: input.title } : {}),
        ...(input.traits ? { traits: input.traits } : {}),
        runtime: runtimeOf(name),
      };
    },
    review: async (report) => {
      const verdict = await reviewWorkReport({ ipu: options.ipu }, report);
      return verdict;
    },
  };
}
