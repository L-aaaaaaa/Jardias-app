/**
 * 查看器入口：node src/server/main.ts [端口]
 *
 * 供应商与模型来自 ipu_config.json；密钥只从环境变量读（变量名写在配置里）。
 * 没配密钥时自动退回回声 ipu——链路照样能跑，只是回复是模板。
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveInsideRoot } from "../tool/workspace.ts";
import { readPinned, writePinned } from "../character/pinned-store.ts";
import { migrateCharacterRuntimeData } from "../character/migrate-character-runtime.ts";
import { characterRuntimeDirectoryOf } from "../character/character-paths.ts";
import { createSystemClock } from "../common/clock.ts";
import { readCharacterConfig, writeCharacterConfig } from "../character/config-store.ts";
import type { IPU } from "../ipu/ipu.ts";
import { createEchoIPU } from "../ipu/echo-ipu.ts";
import { createIPUFromConfig, describeIPUBundle, loadIPUConfig, resolveIPUSelection } from "../config/ipu-config.ts";
import { createModelRegistry } from "../yinao/registry.ts";
import { createLibraryStore } from "../library/attachment-store.ts";
import { createMineruCliParser, createMineruParser } from "../library/document-parser.ts";
import { createTrajectoryStore } from "./trajectory-store.ts";
import { createPluginManager } from "../plugin-manager/plugin-manager.ts";
import { createPluginService } from "../plugin-bundle/service.ts";
import { DEFAULT_POLICY } from "../data-shape/config.ts";
import { createCharacterHost } from "./host.ts";
import { startViewerServer } from "./server.ts";
import { createPreferencesStore } from "./preferences.ts";
import { createCapabilityStore } from "./capability-store.ts";
import { compareModels, probeModels } from "./model-probe.ts";
import { createApprovalRuleStore, defaultApprovalRulesPath } from "../tool/approval-rules.ts";
import { createWorkspaceStore } from "./workspaces.ts";
import { applyBuiltinToolOverride } from "../config/builtin-overrides.ts";
import { createJobService, defaultJobsPath } from "./job-service.ts";
import { createDeliverableStore, defaultDeliverablesPath } from "./deliverable-store.ts";
import { createChangeTracker, defaultChangesPath } from "./change-tracker.ts";
import { createVoiceApi, parseDataUrlAudio } from "../minimax/voice.ts";
import { createModelRoutingStore } from "./model-routing.ts";
import { createQuotaApi } from "../minimax/quota.ts";
import { readCallEvents } from "../experience/call-store.ts";
import { renderUserTurn } from "../experience/user-turn.ts";
import { compareDocumentToRequest, digestFromMarkdown } from "../experience/context-audit.ts";
import { messagesFromMarkdown } from "../experience/context-frame.ts";
import { createSkillStore } from "../skills/skill-store.ts";
import { createRemoteMarket } from "../plugin-manager/remote-market.ts";
import { addWorktree, listWorktrees, removeWorktree } from "./worktree.ts";
import {
  createMcpServerStore,
  defaultCredentialsPath,
  defaultMcpConfigPath,
} from "../mcp/mcp-store.ts";
import { createFeishuConnector, defaultConnectorsPath } from "../connectors/feishu.ts";
import { createArchiveStore } from "../character/archive-store.ts";
import {
  exportCharacterHistory,
  forkCharacterFromMessage,
  readCharacterTasks,
} from "./character-ops.ts";

interface ResolvedRuntime {
  ipu: IPU;
  config: import("../config/ipu-config.ts").IPUConfigFile;
  info: Record<string, unknown>;
  runtime: {
    provider: string;
    ipu: string;
    model?: string;
    capabilities?: string[];
    capabilityLabels?: string[];
    contextTokens?: number;
  };
  catalog: Array<{
    provider: string;
    ipus: Array<{ name: string; model: string; caps?: string[]; labels?: string[]; builtinTools?: string[] }>;
  }>;
}

function resolveIPU(): ResolvedRuntime {
  const configPath = process.env.IPU_CONFIG ?? join(process.cwd(), "ipu_config.json");
  try {
    const config = loadIPUConfig(configPath);
    applyBuiltinToolOverride(config, preferences.read().builtinTools);
    const bundle = createIPUFromConfig(
      config,
      { provider: process.env.JARDIAS_PROVIDER, ipu: process.env.JARDIAS_IPU },
      process.env,
    );
    const registry = createModelRegistry(config);
    const catalog = config.providers.map((provider) => ({
      provider: provider.name,
      ipus: Object.entries(provider.ipus).map(([name, entry]) => {
        const profile = registry.get(provider.name, name);
        return {
          name,
          model: typeof entry === "string" ? entry : entry.id,
          caps: typeof entry === "string" ? [] : entry.caps ?? [],
          builtinTools: typeof entry === "string" ? [] : entry.capabilities?.builtinTools ?? [],
          ...(profile ? { labels: registry.labels(profile) } : {}),
        };
      }),
    }));
    const currentProfile = bundle.resolved
      ? registry.get(bundle.resolved.provider, bundle.resolved.ipu)
      : undefined;
    const runtime = {
      provider: bundle.resolved?.provider ?? "unknown",
      ipu: bundle.resolved?.ipu ?? "unknown",
      model: bundle.resolved?.model,
      capabilities: catalog
        .find((entry) => entry.provider === bundle.resolved?.provider)
        ?.ipus.find((entry) => entry.name === bundle.resolved?.ipu)?.caps ?? [],
      ...(currentProfile ? { capabilityLabels: registry.labels(currentProfile) } : {}),
      ...(currentProfile?.limits.contextTokens ? { contextTokens: currentProfile.limits.contextTokens } : {}),
    };
    return { ipu: bundle.ipu ?? createEchoIPU(), config, info: describeIPUBundle(bundle), runtime, catalog };
  } catch (error) {
    return {
      ipu: createEchoIPU(),
      info: { configured: false, reason: error instanceof Error ? error.message : String(error) },
      runtime: { provider: "unknown", ipu: "unknown" },
      catalog: [],
      config: { version: 1, providers: [] },
    };
  }
}

/** 单轮工具调用上限：默认 200，只作死循环护栏。可用 JARDIAS_MAX_TOOL_CALLS 覆盖。 */
function readMaxToolCalls(): number {
  const raw = Number(process.env.JARDIAS_MAX_TOOL_CALLS ?? "200");
  if (!Number.isFinite(raw) || raw < 1) return 200;
  return Math.floor(raw);
}

function restartServer(): void {
  setTimeout(() => {
    const child = spawn(process.execPath, process.argv.slice(1), {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    process.exit(0);
  }, 250);
}

const port = Number(process.env.PORT ?? process.argv[2] ?? 8090);
const rootDirectory = process.env.CHARACTER_ROOT ?? join(process.cwd(), "character_data");
const workspaceDirectory = process.env.WORKSPACE_ROOT ?? join(process.cwd(), "workspace");
const uiStateDirectory = process.env.UI_STATE_ROOT ?? join(process.cwd(), "ui_state");
const shiceDirectory = process.env.SHICE_ROOT ?? join(process.cwd(), "shice");
const libraryDirectory = process.env.LIBRARY_ROOT ?? join(process.cwd(), "library");
for (const result of migrateCharacterRuntimeData(rootDirectory)) {
  if (result.moved.length > 0) console.log(`已迁移旧角色运行时文件：${result.character}（${result.moved.length} 项）`);
  if (result.conflicts.length > 0) console.log(`角色运行时文件迁移冲突：${result.character}（${result.conflicts.join("、")}）`);
}
mkdirSync(workspaceDirectory, { recursive: true });
mkdirSync(uiStateDirectory, { recursive: true });
mkdirSync(shiceDirectory, { recursive: true });
mkdirSync(libraryDirectory, { recursive: true });
const library = createLibraryStore(libraryDirectory);
const preferences = createPreferencesStore(join(uiStateDirectory, "preferences.json"), {
  characterDirectory: join(uiStateDirectory, "character-preferences"),
});
const capabilities = createCapabilityStore(join(uiStateDirectory, "capabilities.json"));
const approvalRules = createApprovalRuleStore(defaultApprovalRulesPath(uiStateDirectory));
const workspaceStore = createWorkspaceStore(
  join(uiStateDirectory, "workspaces.json"),
  workspaceDirectory,
  new Date().toISOString(),
);
const jobService = createJobService(defaultJobsPath(uiStateDirectory));
const deliverableStore = createDeliverableStore(defaultDeliverablesPath(uiStateDirectory));
const changeTracker = createChangeTracker(defaultChangesPath(uiStateDirectory));
const modelRouting = createModelRoutingStore(join(uiStateDirectory, "model-routing.json"));
const skills = createSkillStore(join(process.cwd(), "skills"));
const mcpServers = createMcpServerStore(
  defaultMcpConfigPath(uiStateDirectory),
  defaultCredentialsPath(uiStateDirectory),
  process.env,
);
const feishu = createFeishuConnector(defaultConnectorsPath(uiStateDirectory), process.env);
const archived = createArchiveStore(join(uiStateDirectory, "archived.json"));
const feedbackPath = join(uiStateDirectory, "feedback.json");
function readFeedback(): Record<string, Record<string, "up" | "down">> {
  try {
    return JSON.parse(readFileSync(feedbackPath, "utf8")) as Record<string, Record<string, "up" | "down">>;
  } catch {
    return {};
  }
}
function writeFeedback(value: Record<string, Record<string, "up" | "down">>): void {
  mkdirSync(uiStateDirectory, { recursive: true });
  writeFileSync(feedbackPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}
const mineruCli = process.env.MINERU_CLI ?? "D:\\B\\Python3.10\\Scripts\\mineru-kit.exe";
const documentParser = process.env.MINERU_API_URL
  ? createMineruParser({
      baseUrl: process.env.MINERU_API_URL,
      ...(process.env.MINERU_API_KEY ? { apiKey: process.env.MINERU_API_KEY } : {}),
    })
  : existsSync(mineruCli)
    ? createMineruCliParser({ command: mineruCli, outputDirectory: join(process.cwd(), "library", "mineru-output") })
    : undefined;
const trajectoryStore = createTrajectoryStore();
const pluginRoot = process.env.PLUGIN_ROOT ?? join(process.cwd(), "plugins");
const plugins = createPluginManager(pluginRoot);
const seededPlugins = plugins.seedBuiltins();
if (seededPlugins.length > 0) {
  console.log(`内置插件已安装：${seededPlugins.map((plugin) => `${plugin.name}@${plugin.version}`).join("、")}`);
}
const pluginMarket = createRemoteMarket({ plugins, rootDirectory: pluginRoot });
const pluginService = await createPluginService({
  rootDirectory: join(process.cwd(), "plugins", "dsh"),
  workspacePath: () => workspaceStore.current().path,
  ...(process.env.JARDIAS_PLUGIN_MARKET_URL ? { marketUrl: process.env.JARDIAS_PLUGIN_MARKET_URL } : {}),
  ...(process.env.JARDIAS_NPM_REGISTRY ? { npmRegistry: process.env.JARDIAS_NPM_REGISTRY } : {}),
});
// 随仓库发布的 DSH bundle：首次启动装一次，之后尊重用户的卸载。
const seededBundles = await pluginService.seedBuiltins([
  // 适配层要排在前面装载，否则市场插件先跑、拿到的是空服务。
  join(process.cwd(), "plugins", "builtin-dsh", "dj-market"),
  join(process.cwd(), "plugins", "builtin-dsh", "usage"),
]);
if (seededBundles.length > 0) {
  console.log(`内置 DSH 插件已安装：${seededBundles.map((bundle) => `${bundle.id}@${bundle.version}`).join("、")}`);
}
await pluginService.host.reload();
// 一次性迁移：旧版本把 UI 置顶/时策放在 character_data 根目录。
for (const [from, to] of [
  [join(rootDirectory, "pinned.json"), join(uiStateDirectory, "pinned.json")],
  [join(rootDirectory, "schedule.json"), join(shiceDirectory, "tasks.json")],
] as const) {
  if (!existsSync(to) && existsSync(from)) {
    try { writeFileSync(to, readFileSync(from)); } catch { /* 迁移失败不阻塞启动 */ }
  }
}
const resolved = resolveIPU();
const host = createCharacterHost({
  rootDirectory,
  policy: DEFAULT_POLICY,
  ipu: resolved.ipu,
  clock: createSystemClock(),
  workspaceDirectory,
  schedulerFilePath: join(shiceDirectory, "tasks.json"),
  library,
  ...(documentParser ? { documentParser } : {}),
  trajectoryStore,
  runtime: resolved.runtime,
  catalog: resolved.catalog,
  ipuConfig: resolved.config,
  delegatedApproval: process.env.JARDIAS_DELEGATED_APPROVAL === "1",
  // DSH 语义：审批在工具调用内原地等待，批准后同一个工具调用直接拿到结果。
  // 设置 JARDIAS_BLOCKING_APPROVALS=0 可回到非阻塞 pending 语义做对照。
  blockingApprovals: process.env.JARDIAS_BLOCKING_APPROVALS !== "0",
  approvalsDisabled: process.env.JARDIAS_APPROVALS_DISABLED === "1",
  requireOpenTurnForApproval: true,
  contextSnapshots: process.env.JARDIAS_CONTEXT_SNAPSHOTS !== "0",
  preferences,
  capabilityStore: capabilities,
  approvalRules,
  approvalAuditPath: join(uiStateDirectory, "approvals", "audit.jsonl"),
  workspaces: workspaceStore,
  jobs: jobService,
  deliverables: deliverableStore,
  changes: changeTracker,
  routing: modelRouting,
  skillsDirectory: join(process.cwd(), "skills"),
  mcpServers,
  feishu,
  plugins,
  pluginRoot,
  pluginService,
  environment: process.env,
  // 单轮工具调用上限：痛点是"总是停"而不是"总是不停"，默认开到 200。
  // 上限只防死循环，不是节流器；需要收紧时用 JARDIAS_MAX_TOOL_CALLS。
  maxToolCallsPerTurn: readMaxToolCalls(),
});

// 视图是派生数据：启动时按权威数据重渲染一遍，避免历史版本留下的旧块内容
// （例如已取消的角色写状态）继续显示在上下文里。
for (const character of host.reader.list()) {
  try {
    host.experienceOf(character.name).persistView();
  } catch {
    // 单个角色视图重建失败不阻塞启动。
  }
}

const server = await startViewerServer({
  reader: host.reader,
  pluginService,
  library,
  preferences,
  capabilities,
  approvalRules,
  approvalAuditPath: join(uiStateDirectory, "approvals", "audit.jsonl"),
  workspaces: workspaceStore,
  workspacePath: () => workspaceStore.current().path,
  jobs: jobService,
  deliverables: deliverableStore,
  changes: changeTracker,
  routing: modelRouting,
  ...(process.env.JARDIAS_AUTH_TOKEN ? { authToken: process.env.JARDIAS_AUTH_TOKEN } : {}),
  synthesizeVoice: async (input) => {
    const stored = preferences.read();
    const result = await createVoiceApi().speak({
      text: input.text,
      ...(input.voiceId ?? stored.voiceId ? { voiceId: input.voiceId ?? stored.voiceId } : {}),
      ...(input.speed ?? stored.voiceSpeed ? { speed: input.speed ?? stored.voiceSpeed } : {}),
      ...(input.volume ?? stored.voiceVolume ? { volume: input.volume ?? stored.voiceVolume } : {}),
    });
    return {
      base64: result.base64,
      mime: result.mime,
      ...(result.durationMilliseconds !== undefined ? { durationMilliseconds: result.durationMilliseconds } : {}),
    };
  },
  transcribeAudio: async (input) => {
    const audio = parseDataUrlAudio(input.dataUrl);
    const result = await createVoiceApi().transcribe({
      bytes: audio.bytes,
      mime: audio.mime,
      ...(input.language ? { language: input.language } : {}),
    });
    return { text: result.text };
  },
  listVoices: async () => {
    const voices = await createVoiceApi().listVoices();
    return voices.map((voice) => ({
      voiceId: voice.voiceId,
      type: voice.type,
      ...(voice.name ? { name: voice.name } : {}),
    }));
  },
  validateModelSlot: (slot) => {
    try {
      resolveIPUSelection(resolved.config, slot, process.env);
      return true;
    } catch {
      return false;
    }
  },
  quota: async (characterName) => {
    let provider = resolved.runtime.provider;
    if (characterName) {
      try {
        provider = host.runtimeOf(characterName).provider;
      } catch {
        provider = resolved.runtime.provider;
      }
    }
    // 套餐额度只属于 MiniMax；DeepSeek 等供应商没有这个套餐，不要拿 MiniMax 的数字冒充。
    if (provider !== "minimax") return null;
    return createQuotaApi().remains();
  },
  skills,
  market: pluginMarket,
  ...(process.env.JARDIAS_PLUGIN_MARKET_URL ? { marketUrl: process.env.JARDIAS_PLUGIN_MARKET_URL } : {}),
  exportCharacter: (name, format) => exportCharacterHistory(rootDirectory, name, format),
  archivedList: () => archived.list(),
  setArchived: (name, value) => archived.setArchived(name, value),
  forkCharacter: (name, newName, messageId) => forkCharacterFromMessage(rootDirectory, name, newName, messageId),
  tasksOf: (name) => readCharacterTasks(rootDirectory, name),
  setFeedback: (name, messageId, value) => {
    const all = readFeedback();
    const current = all[name] ?? {};
    if (value === null) delete current[String(messageId)];
    else current[String(messageId)] = value;
    all[name] = current;
    writeFeedback(all);
    return current;
  },
  feedbackOf: (name) => readFeedback()[name] ?? {},
  translate: async (text) => {
    const result = await resolved.ipu.complete({
      purpose: "translate",
      prompt: `把下面的内容翻译成简体中文，只输出译文，不要解释：\n\n${text}`,
    });
    return result.trim();
  },
  listWorktrees: () => listWorktrees(workspaceStore.current().path),
  addWorktree: (input) => addWorktree(workspaceStore.current().path, input),
  removeWorktree: (path) => removeWorktree(workspaceStore.current().path, path),
  modelsProbe: async () => {
    const provider = resolved.config.providers.find((entry) => (process.env[entry.api_key_env] ?? "").length > 0);
    if (!provider) throw new Error("没有可用的 API Key 环境变量，无法探测模型目录");
    const models = await probeModels({
      baseUrl: provider.base_url,
      apiKey: process.env[provider.api_key_env] as string,
    });
    const configured = Object.values(provider.ipus).map((entry) => (typeof entry === "string" ? entry : entry.id));
    return compareModels(models, configured);
  },
  trajectoryStore,
  plugins,
  officePreviewDirectory: join(workspaceDirectory, "office-previews"),
  restart: restartServer,
  chat: host.chat,
  tools: host.tools,
  approvals: host.approvals,
  instinct: host.instinct,
  questions: host.questions,
  review: host.review,
  runtime: {
    ipu: resolved.info,
    characterRoot: rootDirectory,
    workspaceRoot: workspaceDirectory,
  },
  createCharacter: host.createCharacter,
  catchUp: host.catchUp,
  supervise: host.supervise,
  usageOf: (name) => host.experienceOf(name).usage(),
  approve: host.approve,
  haltOf: host.haltOf,
  halt: host.halt,
  resume: host.resume,
  editsOf: host.editsOf,
  editMessage: (name, id, text) => host.experienceOf(name).editMessage(id, text),
  runtimeOf: host.runtimeOf,
  catalog: resolved.catalog,
  identityOf: (name: string) => readCharacterConfig(join(rootDirectory, name))?.identity ?? null,
  systemPromptOf: (name: string) => host.systemPromptOf(name),
  callsOf: (name: string) => readCallEvents(join(rootDirectory, name)),
  updateIdentity: (name: string, patch: Record<string, unknown>) => {
    const current = readCharacterConfig(join(rootDirectory, name));
    const base = current?.identity ?? { system_prompt: `你是 ${name}。` };
    const identity = {
      ...base,
      ...(typeof patch.system_prompt === "string" ? { system_prompt: patch.system_prompt } : {}),
      ...(typeof patch.append_prompt === "string" ? { append_prompt: patch.append_prompt } : {}),
      ...(typeof patch.system_prompt_override === "string" ? { system_prompt_override: patch.system_prompt_override } : {}),
      ...(typeof patch.title === "string" ? { title: patch.title } : {}),
      ...(typeof patch.traits === "string" ? { traits: patch.traits } : {}),
    };
    writeCharacterConfig(join(rootDirectory, name), { ...(current ?? {}), identity });
    return identity;
  },
  metrics: () => host.metrics() as unknown as Record<string, number>,
  scheduleList: () => host.scheduler.list(),
  cancelSchedule: (id: string) => host.scheduler.cancel(id),
  listFiles: (path: string) => {
    const directory = resolveInsideRoot(workspaceStore.current().path, path || ".");
    return readdirSync(directory, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      type: entry.isDirectory() ? "directory" as const : "file" as const,
      ...(entry.isFile() ? { size: statSync(join(directory, entry.name)).size } : {}),
    }));
  },
  readWorkspaceFile: (path: string) => {
    try {
      return { ok: true, text: readFileSync(resolveInsideRoot(workspaceStore.current().path, path), "utf8") };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  writeWorkspaceFile: (path: string, content: string) => {
    try {
      const target = resolveInsideRoot(workspaceStore.current().path, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  search: (query: string) => {
    const needle = query.toLowerCase();
    const results: Array<{ character: string; role?: string; id?: number; text: string }> = [];
    for (const character of host.reader.list()) {
      if (character.name.toLowerCase().includes(needle)) {
        results.push({ character: character.name, text: character.name });
      }
      for (const message of host.reader.history(character.name)) {
        if (message.text.toLowerCase().includes(needle)) {
          results.push({
            character: character.name,
            role: message.role,
            id: message.id,
            text: message.text.slice(0, 200),
          });
        }
        if (results.length >= 50) return results;
      }
      if (results.length >= 50) return results;
    }
    return results;
  },
  decideApprovals: async (ids: string[], action: "approve" | "reject", approver: string, note?: string) => {
    const results: Array<{ id: string; status: string }> = [];
    // 每个角色的决定汇总成一条反馈，避免一次批量审批写出一堆消息。
    const feedback = new Map<string, Array<{ toolName: string; summary: string; hasWaiter?: boolean }>>();
    const trimmedNote = note?.trim();
    for (const id of ids) {
      const record = host.approvals.get(id);
      // 必须在 approve/reject 之前问：两者都会 settle 并删掉 waiter，事后再查永远是 false。
      const hadWaiter = host.approvals.hasWaiter(id);
      try {
        if (action === "approve") {
          // 带回复时先不自动续跑，等反馈消息写好后再统一唤起，避免同一决定跑两轮。
          await host.approve(id, approver, { wake: trimmedNote ? false : true });
        } else {
          host.approvals.reject(id, approver, trimmedNote);
        }
        results.push({ id, status: "done" });
        if (record && (action === "reject" || trimmedNote) && !(action === "approve" && hadWaiter)) {
          const entries = feedback.get(record.characterName) ?? [];
          entries.push({ toolName: record.toolName, summary: record.summary, hasWaiter: hadWaiter });
          feedback.set(record.characterName, entries);
        }
      } catch {
        results.push({ id, status: "error" });
      }
    }
    for (const [characterName, entries] of feedback) {
      try {
        host.recordApprovalFeedback({
          characterName,
          action,
          entries,
          ...(trimmedNote ? { note: trimmedNote } : {}),
        });
      } catch {
        // 反馈写失败不影响审批本身。
      }
    }
    return results;
  },
  rejectApproval: (id: string, approver: string, reason?: string) => {
    const record = host.approvals.get(id);
    const hadWaiter = host.approvals.hasWaiter(id);
    const rejected = host.approvals.reject(id, approver, reason);
    if (record) {
      try {
        host.recordApprovalFeedback({
          characterName: record.characterName,
          action: "reject",
          entries: [{ toolName: record.toolName, summary: record.summary, hasWaiter: hadWaiter }],
          ...(reason ? { note: reason } : {}),
        });
      } catch {
        // 反馈失败不影响驳回本身。
      }
    }
    return rejected;
  },
  setRuntime: (name: string, patch: Record<string, unknown>) => host.setRuntime(name, patch as never),
  cancelTurn: host.cancelTurn,
  runningOf: host.isRunning,
  pinned: () => readPinned(uiStateDirectory),
  setPinned: (name: string, pinned: boolean) => {
    const current = readPinned(uiStateDirectory).filter((item) => item !== name);
    if (pinned) current.push(name);
    return writePinned(uiStateDirectory, current);
  },
  deleteCharacter: (name: string) => {
    if (name.trim().length === 0 || /[\\\\/]/.test(name) || name === "." || name === "..") {
      return { ok: false, error: "角色名不合法" };
    }
    const target = join(rootDirectory, name);
    if (!existsSync(target)) return { ok: false, error: "角色不存在" };
    try {
      // 先取消这个角色的时策任务，再删目录；删了目录再取消就没有归属信息了。
      for (const task of host.scheduler.list(name)) host.scheduler.cancel(task.id);
      host.forgetCharacter(name);
      rmSync(target, { recursive: true, force: true });
      rmSync(characterRuntimeDirectoryOf(target), { recursive: true, force: true });
      try {
        rmSync(preferences.path(name), { force: true });
      } catch {
        // 没有角色级偏好文件就跳过。
      }
    writePinned(uiStateDirectory, readPinned(uiStateDirectory).filter((item) => item !== name));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  resetCharacter: (name: string) => host.resetCharacter(name),
  contextPreview: (name: string) => {
    const service = host.experienceOf(name);
    const history = service.history();
    const lastUser = [...history].reverse().find((message) => message.role === "user");
    const request = {
      systemPrompt: host.systemPromptOf(name),
      ...(lastUser
        ? { userMessage: renderUserTurn({ text: lastUser.text, time: lastUser.time }), excludeMessageIds: [lastUser.id] }
        : {}),
    };
    const runtime = host.runtimeOf(name);
    const markdown = service.markdown(request);
    // 与真实请求同一把尺子：文档指纹 + 上次请求指纹 + 两者的差异。
    const digest = digestFromMarkdown(markdown);
    // 与真实请求一致：正文里不含工具定义，tools 是从块 2 的「定义」解析出来的。
    const rendered = messagesFromMarkdown(markdown, "field");
    const calls = readCallEvents(join(rootDirectory, name)).filter((event) => event.contextDigest);
    const lastCall = calls.at(-1);
    return {
      character: name,
      model: runtime.model ?? runtime.ipu,
      markdown,
      messages: rendered.messages,
      tools: rendered.tools,
      digest,
      ...(lastCall
        ? {
            lastCall: {
              at: lastCall.at,
              contextDigest: lastCall.contextDigest,
              comparison: compareDocumentToRequest(digest, lastCall.contextDigest!),
            },
          }
        : {}),
    };
  },
  port,
});

host.scheduler.start();
void host.reloadMcpTools().then((names) => {
  if (names.length > 0) console.log(`MCP 工具已登记：${names.join("、")}`);
});

console.log(`上下文查看器: ${server.url}`);
// 定期巡检：设置 JARDIAS_SUPERVISE_MINUTES 后，每隔几分钟看一次各角色的动静。
const superviseMinutes = Number(process.env.JARDIAS_SUPERVISE_MINUTES ?? "0");
if (Number.isFinite(superviseMinutes) && superviseMinutes > 0) {
  const timer = setInterval(() => {
    void host.supervise().then((results) => {
      for (const result of results) console.log(`巡检 ${result.character}：${result.note.slice(0, 60)}`);
    });
  }, superviseMinutes * 60_000);
  timer.unref?.();
  console.log(`定期巡检已启用：每 ${superviseMinutes} 分钟一次`);
}

// 卡死看门狗：只修“末尾 toolCalls 无结果”的坏历史；默认 30 秒，设为 0 可关闭。
const watchdogSeconds = Number(process.env.JARDIAS_WATCHDOG_SECONDS ?? "30");
if (Number.isFinite(watchdogSeconds) && watchdogSeconds > 0) {
  let watchdogBusy = false;
  const timer = setInterval(() => {
    if (watchdogBusy) return;
    watchdogBusy = true;
    void host.watchdog()
      .then((results) => {
        for (const result of results) {
          const calls = result.calls.length > 0 ? result.calls.join("、") : "（无）";
          console.log(`看门狗 ${result.character}：补记 ${calls}${result.error ? `（失败：${result.error}）` : ""}`);
        }
      })
      .catch((error) => {
        console.error(`看门狗失败：${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        watchdogBusy = false;
      });
  }, watchdogSeconds * 1000);
  timer.unref?.();
  console.log(`卡死看门狗已启用：每 ${watchdogSeconds} 秒扫描一次`);
}

// 启动补唤醒：上次没答完的角色，这次开机补上（失败只记日志，不影响服务）。
void host.catchUp().then((results) => {
  for (const result of results) {
    if (result.reply) console.log(`补唤醒 ${result.character}：${result.reply.slice(0, 60)}`);
    if (result.error) console.log(`补唤醒 ${result.character} 失败：${result.error}`);
  }
});
console.log(`角色目录: ${rootDirectory}`);
console.log(`工作区: ${workspaceDirectory}`);
console.log(`ipu: ${String(resolved.info.reason ?? "未知")}`);
