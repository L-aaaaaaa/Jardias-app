/**
 * 只读 HTTP 服务：零依赖（node:http），只服务查看器需要的三个接口与静态页。
 */

import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { spawn } from "node:child_process";
import { errorPayload } from "../common/errors.ts";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CharacterReader } from "./characters.ts";
import type { ChatService } from "./chat.ts";
import type { ApprovalGateway } from "../tool/approval.ts";
import type { ApprovalAuditEntry } from "../tool/approval.ts";
import type { ApprovalRuleStore } from "../tool/approval-rules.ts";
import type { QuestionService } from "./question-service.ts";
import type { WorkspaceStore } from "./workspaces.ts";
import type { JobService } from "./job-service.ts";
import type { DeliverableStore } from "./deliverable-store.ts";
import type { ChangeTracker } from "./change-tracker.ts";
import { diffForFile } from "./change-tracker.ts";
import type { ModelRoutingStore } from "./model-routing.ts";
import type { QuotaSnapshot } from "../minimax/quota.ts";
import type { SkillStore } from "../skills/skill-store.ts";
import type { ExportResult, ForkOutcome } from "./character-ops.ts";
import { BUILTIN_UI_PLUGINS, CORE_PLUGINS, uiPluginNote } from "./ui-plugins.ts";
import { capabilityCatalog } from "./capabilities.ts";
import type { CapabilityStore } from "./capability-store.ts";
import type { PluginService } from "../plugin-bundle/service.ts";
import { readManifest } from "../plugin-bundle/manifest.ts";
import type { WorktreeEntry } from "./worktree.ts";
import type { ToolService } from "../tool/tool-service.ts";
import type { ReviewVerdict, WorkReport } from "../multi-character/supervisor.ts";
import type { TurnEvent } from "./chat.ts";
import type { LibraryStore } from "../library/attachment-store.ts";
import type { MessageAttachment } from "../data-shape/message.ts";
import type { TrajectoryStore } from "./trajectory-store.ts";
import type { PluginManager } from "../plugin-manager/plugin-manager.ts";
import type { RemoteMarket } from "../plugin-manager/remote-market.ts";
import type { PreferencesStore } from "./preferences.ts";
import type { ModelComparison } from "./model-probe.ts";
import type { InstinctRequest, InstinctService } from "../instinct/index.ts";
import { BUILTIN_COMMANDS } from "./commands.ts";
import { resolveShortcuts } from "./shortcuts.ts";
import { convertOfficeFile, officeKindOf } from "../integrations/office-convert.ts";
import { resolveInsideRoot } from "../tool/workspace.ts";

export interface ServerOptions {
  reader: CharacterReader;
  /** 每次模型调用的原始事件；没有时图表回退到历史 usage。 */
  callsOf?: (name: string) => unknown[];
  /** 直觉层能力服务；没接时 /api/instinct/* 返回 503。 */
  instinct?: InstinctService;
  /** DSH 同构插件服务：安装、启停、服务端半边路由与客户端资源。 */
  pluginService?: PluginService;
  chat?: ChatService;
  tools?: ToolService;
  library?: LibraryStore;
  trajectoryStore?: TrajectoryStore;
  plugins?: PluginManager;
  /** 全局偏好；没接时 /api/preferences 返回 503。 */
  preferences?: PreferencesStore;
  /** 插件管理窗口的能力状态。 */
  capabilities?: CapabilityStore;
  /** Always allow 规则；没接时 /api/approval-rules 返回 503。 */
  approvalRules?: ApprovalRuleStore;
  /** 审批审计文件（JSONL）；没接时 /api/approvals/audit 返回空列表。 */
  approvalAuditPath?: string;
  /** 提问卡；没接时 /api/questions 返回 503。 */
  questions?: QuestionService;
  /** 设置了就要求 token；默认不设（只监听 127.0.0.1）。 */
  authToken?: string;
  /** 多工作区注册表；没接时 /api/workspaces 返回 503。 */
  workspaces?: WorkspaceStore;
  /** 当前工作区绝对路径（文件操作越界校验用）。 */
  workspacePath?: () => string;
  /** 后台任务；没接时 /api/jobs 返回 503。 */
  jobs?: JobService;
  /** 交付物登记；没接时 /api/deliverables 返回 503。 */
  deliverables?: DeliverableStore;
  /** 改动集；没接时 /api/changes 返回 503。 */
  changes?: ChangeTracker;
  /** 朗读合成（由宿主接 MiniMax）；没接时 /api/tts 返回 503。 */
  synthesizeVoice?: (input: { text: string; voiceId?: string; speed?: number; volume?: number }) => Promise<{
    base64: string;
    mime: string;
    durationMilliseconds?: number;
  }>;
  /** 音频转写；没接时 /api/asr 返回 503。 */
  transcribeAudio?: (input: { dataUrl: string; language?: string }) => Promise<{ text: string }>;
  /** 音色列表；没接时 /api/voices 返回 503。 */
  listVoices?: () => Promise<Array<{ voiceId: string; name?: string; type: string }>>;
  /** 模型分工槽；没接时 /api/model-routing 返回 503。 */
  routing?: ModelRoutingStore;
  /** 校验槽位是否在模型目录里；不提供就只校验形状。 */
  validateModelSlot?: (slot: { provider: string; ipu: string }) => boolean;
  /** 套餐额度；按角色当前供应商返回，null 表示当前供应商没有套餐额度。 */
  quota?: (characterName?: string) => Promise<QuotaSnapshot | null>;
  /** 技能目录；没接时 /api/skills 返回 503。 */
  skills?: SkillStore;
  /** 远端插件市场；没接时市场接口 503。 */
  market?: RemoteMarket;
  /** 默认市场索引地址（可被请求参数覆盖）。 */
  marketUrl?: string;
  /** 角色历史导出；没接时导出接口 503。 */
  exportCharacter?: (name: string, format: "markdown" | "json") => ExportResult;
  /** 归档列表与切换。 */
  archivedList?: () => string[];
  setArchived?: (name: string, archived: boolean) => void;
  /** 从某条消息分叉出新角色。 */
  forkCharacter?: (name: string, newName: string, messageId: number) => ForkOutcome;
  /** 角色任务清单（tasks.json）。 */
  tasksOf?: (name: string) => unknown[];
  /** 消息点赞/点踩记录。 */
  setFeedback?: (name: string, messageId: number, value: "up" | "down" | null) => Record<string, "up" | "down">;
  feedbackOf?: (name: string) => Record<string, "up" | "down">;
  /** 思考翻译（可选）；没接时 /api/translate 返回 503。 */
  translate?: (text: string) => Promise<string>;
  /** git worktree 面板；没接时 /api/worktrees 返回 503。 */
  listWorktrees?: () => WorktreeEntry[];
  addWorktree?: (input: { path: string; branch?: string; newBranch?: boolean }) => WorktreeEntry;
  removeWorktree?: (path: string) => void;
  /** 平台模型目录探测；没接时 /api/models 返回 503。 */
  modelsProbe?: () => Promise<ModelComparison> | ModelComparison;
  officePreviewDirectory?: string;
  approvals?: ApprovalGateway;
  review?: (report: WorkReport) => Promise<ReviewVerdict>;
  /** 重启当前服务（由宿主注入；用于插件安装/配置变更后生效）。 */
  restart?: () => void;
  /** 运行环境信息（供应商、模型、路径），不含任何密钥。 */
  runtime?: Record<string, unknown>;
  createCharacter?: (input: {
    name: string;
    systemPrompt: string;
    title?: string;
    traits?: string;
    provider?: string;
    ipu?: string;
  }) => { name: string; created: boolean; title?: string; traits?: string; runtime?: { provider: string; ipu: string } };
  catchUp?: () => Promise<Array<{ character: string; reply?: string; error?: string }>>;
  supervise?: () => Promise<Array<{ character: string; note: string; at: string }>>;
  usageOf?: (name: string) => { turns: number; promptCharacters: number; replyCharacters: number; icp: number };
  approve?: (id: string, approver: string) => Promise<unknown>;
  haltOf?: (name: string) => { halted: boolean; reason: string; at: string };
  halt?: (name: string, reason: string) => { halted: boolean; reason: string; at: string };
  resume?: (name: string) => { halted: boolean; reason: string; at: string };
  editsOf?: (name: string) => Array<{ id: number; before: string; after: string; at: string }>;
  editMessage?: (name: string, id: number, text: string) => { ok: boolean; error?: string };
  runtimeOf?: (name: string) => {
    provider: string;
    ipu: string;
    model?: string;
    temperature?: number;
    topP?: number;
    maxIcp?: number;
    thinkingMode?: string;
    reasoningEffort?: string;
    thinkingEnabled?: boolean;
    capabilities?: string[];
  };
  /** 可切换的智能基元目录。 */
  catalog?: Array<{ provider: string; ipus: Array<{ name: string; model: string; caps?: string[]; labels?: string[] }> }>;
  identityOf?: (name: string) => { system_prompt: string; append_prompt?: string; system_prompt_override?: string; title?: string; traits?: string } | null;
  systemPromptOf?: (name: string) => string;
  updateIdentity?: (name: string, patch: { system_prompt?: string; append_prompt?: string; system_prompt_override?: string; title?: string; traits?: string }) => {
    system_prompt: string;
    title?: string;
    traits?: string;
  };
  metrics?: () => Record<string, number>;
  setRuntime?: (name: string, patch: Record<string, unknown>) => unknown;
  /** 中断指定角色的在途回合；返回是否真的中断了一个在途回合。 */
  cancelTurn?: (name: string) => boolean;
  runningOf?: (name: string) => boolean;
  /** 时策任务列表。 */
  scheduleList?: () => Array<{ id: string; characterName: string; label: string; timestamps: string[]; firedIndices: number[] }>;
  /** 取消一个时策任务。 */
  cancelSchedule?: (id: string) => boolean;
  /** 工作区目录列表（相对路径）。 */
  listFiles?: (path: string) => Array<{ name: string; type: "file" | "directory"; size?: number }>;
  /** 读工作区文件。 */
  readWorkspaceFile?: (path: string) => { ok: boolean; text?: string; error?: string };
  /** 写工作区文件。 */
  writeWorkspaceFile?: (path: string, content: string) => { ok: boolean; error?: string };
  /** 置顶角色名列表。 */
  pinned?: () => string[];
  /** 置顶/取消置顶。 */
  setPinned?: (name: string, pinned: boolean) => string[];
  /** 删除角色目录（不可恢复）。 */
  deleteCharacter?: (name: string) => { ok: boolean; error?: string };
  /** 重置角色：清空历史与设置，只保留名字和默认提示词。 */
  resetCharacter?: (name: string) => { ok: boolean; error?: string };
  /** 导出某角色“下一次请求”的真实上下文（经验文档 + messages + tools）。 */
  contextPreview?: (name: string) => unknown;
  /** 全局搜索（角色名与消息内容）。 */
  search?: (query: string) => Array<{ character: string; role?: string; id?: number; text: string }>;
  /** 批量审批。 */
  decideApprovals?: (
    ids: string[],
    action: "approve" | "reject",
    approver: string,
    note?: string,
  ) => Promise<Array<{ id: string; status: string }>>;
  /** 单条驳回（不回传理由时也走这里，宿主可把决定写回角色历史）。 */
  rejectApproval?: (id: string, approver: string, reason?: string) => unknown;
  port: number;
  host?: string;
  staticDirectory?: string;
}

function readStringList(value: unknown): string[] {
  if (typeof value === "string") return value.split(/\r?\n|；|;/).map((line) => line.trim()).filter((line) => line.length > 0);
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return [];
}

export interface RunningServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

const defaultStaticDirectory = join(fileURLToPath(new URL(".", import.meta.url)), "static");

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    // 这些接口返回的是"刚刚发生的事实"，被浏览器缓存就会表现为"要刷新才看到回复"。
    "cache-control": "no-store",
  });
  response.end(body);
}

function sendFile(response: ServerResponse, filePath: string): void {
  const extension = filePath.slice(filePath.lastIndexOf("."));
  try {
    const body = readFileSync(filePath);
    response.writeHead(200, {
      "content-type": CONTENT_TYPES[extension] ?? "application/octet-stream",
      // 开发期页面脚本随时会改，宁可每次都取新的。
      "cache-control": "no-cache",
    });
    response.end(body);
  } catch {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("not found");
  }
}

function matchCharacter(pathname: string): { name: string; resource: string } | null {
  const matched = /^\/api\/characters\/([^/]+)\/(experience|history|messages|calls)$/.exec(pathname);
  if (!matched) return null;
  return { name: decodeURIComponent(matched[1]), resource: matched[2] };
}

function matchTools(pathname: string): { name: string; toolName: string | null } | null {
  const matched = /^\/api\/characters\/([^/]+)\/tools(?:\/([^/]+))?$/.exec(pathname);
  if (!matched) return null;
  return { name: decodeURIComponent(matched[1]), toolName: matched[2] ? decodeURIComponent(matched[2]) : null };
}

function matchApproval(pathname: string): { id: string; action: "approve" | "reject" } | null {
  const matched = /^\/api\/approvals\/([^/]+)\/(approve|reject)$/.exec(pathname);
  if (!matched) return null;
  return { id: decodeURIComponent(matched[1]), action: matched[2] as "approve" | "reject" };
}

function matchStream(pathname: string): string | null {
  const matched = /^\/api\/characters\/([^/]+)\/messages\/stream$/.exec(pathname);
  return matched ? decodeURIComponent(matched[1]) : null;
}

const MAX_BODY_BYTES = 128 * 1024 * 1024;

/** 外部来源标识：只允许短标签，避免把任意文本塞进上下文/UI。 */
function readSource(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const source = value.trim();
  if (source.length === 0 || source.length > 40) return undefined;
  return /^[\w\u4e00-\u9fa5 ._-]+$/.test(source) ? source : undefined;
}

function readAttachments(body: Record<string, unknown>, library: LibraryStore | undefined): {
  images: string[];
  videos: string[];
  attachments: MessageAttachment[];
} {
  const hasImages = Array.isArray(body.images) && body.images.length > 0;
  const hasVideos = Array.isArray(body.videos) && body.videos.length > 0;
  const hasFiles = Array.isArray(body.files) && body.files.length > 0;
  if (!hasImages && !hasVideos && !hasFiles) return { images: [], videos: [], attachments: [] };
  if (!library) throw new Error("附件库未启用");
  const images: string[] = [];
  const videos: string[] = [];
  const attachments: MessageAttachment[] = [];
  for (const item of Array.isArray(body.images) ? body.images : []) {
    if (typeof item !== "string") throw new Error("images 必须是 data URL 字符串");
    const saved = library.saveImage(item);
    images.push(item);
    attachments.push({
      id: saved.id,
      mime: saved.mime,
      bytes: saved.bytes,
      kind: "image",
      ...(saved.name ? { name: saved.name } : {}),
    });
  }
  for (const item of Array.isArray(body.videos) ? body.videos : []) {
    if (typeof item !== "string") throw new Error("videos 必须是 data URL 字符串");
    const saved = library.save(item);
    if (saved.kind !== "video") throw new Error("videos 只接受视频文件");
    videos.push(item);
    attachments.push({
      id: saved.id,
      mime: saved.mime,
      bytes: saved.bytes,
      kind: "video",
      ...(saved.name ? { name: saved.name } : {}),
    });
  }
  for (const item of Array.isArray(body.files) ? body.files : []) {
    const record = typeof item === "string" ? { dataUrl: item } : item;
    if (typeof record !== "object" || record === null || typeof record.dataUrl !== "string") {
      throw new Error("files 必须是 { dataUrl, name } 对象");
    }
    const saved = library.save(record.dataUrl, typeof record.name === "string" ? record.name : undefined);
    if (saved.kind === "video") videos.push(record.dataUrl);
    attachments.push({
      id: saved.id,
      mime: saved.mime,
      bytes: saved.bytes,
      kind: saved.kind,
      ...(saved.name ? { name: saved.name } : {}),
    });
  }
  return { images, videos, attachments };
}

function isDetail(value: unknown): value is "low" | "default" | "high" {
  return value === "low" || value === "default" || value === "high";
}

/** 本轮媒体参数：请求体优先，其次角色/全局偏好，最后交给供应商默认。 */
function readMediaSettings(
  body: Record<string, unknown>,
  preferences: PreferencesStore | undefined,
  character: string,
): {
  imageDetail?: "low" | "default" | "high";
  imageMaxLongSidePixel?: number;
  videoDetail?: "low" | "default" | "high";
  videoFps?: number;
} {
  let stored: ReturnType<PreferencesStore["read"]> | undefined;
  try {
    stored = preferences?.read(character);
  } catch {
    stored = undefined;
  }
  const pixels = Number(body.imageMaxLongSidePixel);
  const fps = Number(body.videoFps);
  return {
    ...(isDetail(body.imageDetail) ? { imageDetail: body.imageDetail } : stored?.imageDetail ? { imageDetail: stored.imageDetail } : {}),
    ...(Number.isInteger(pixels) && pixels >= 256 && pixels <= 8192
      ? { imageMaxLongSidePixel: pixels }
      : stored?.imageMaxLongSidePixel !== undefined
        ? { imageMaxLongSidePixel: stored.imageMaxLongSidePixel }
        : {}),
    ...(isDetail(body.videoDetail) ? { videoDetail: body.videoDetail } : stored?.videoDetail ? { videoDetail: stored.videoDetail } : {}),
    ...(Number.isFinite(fps) && fps >= 0.2 && fps <= 5
      ? { videoFps: fps }
      : stored?.videoFps !== undefined
        ? { videoFps: stored.videoFps }
        : {}),
  };
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error("请求体过大");
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw.length === 0) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== "object" || parsed === null) throw new Error("请求体必须是 JSON 对象");
  return parsed as Record<string, unknown>;
}

function readAuthToken(request: IncomingMessage, url: URL): string | undefined {
  const header = request.headers.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) return header.slice(7).trim();
  const cookie = request.headers.cookie;
  if (typeof cookie === "string") {
    for (const part of cookie.split(";")) {
      const [key, ...rest] = part.trim().split("=");
      if (key === "jardias_token") return decodeURIComponent(rest.join("="));
    }
  }
  return url.searchParams.get("token") ?? undefined;
}

function collectReferenceFiles(root: string, limit = 200): string[] {
  const results: string[] = [];
  const walk = (directory: string, depth: number): void => {
    if (results.length >= limit || depth > 4) return;
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (["node_modules", ".git", ".snapshots", "office-previews", "screenshots"].includes(entry.name)) continue;
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else {
        results.push(relative(root, fullPath).split("\\").join("/"));
      }
      if (results.length >= limit) return;
    }
  };
  walk(root, 0);
  return results;
}

export function createViewerServer(options: ServerOptions): Server {
  const staticDirectory = options.staticDirectory ?? defaultStaticDirectory;

  return createServer(async (request: IncomingMessage, response: ServerResponse) => {
    if (options.pluginService && (await options.pluginService.host.handle(request, response))) return;
    try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    let pathname = url.pathname;
    // DSH 插件用 /jardias/api/*；8090 自己的接口是 /api/*，这里做只读/同构别名。
    if (pathname.startsWith("/jardias/api/")) {
      pathname = `/api${pathname.slice("/jardias/api".length)}`;
    }
    // 可选 token 门禁：只保护 API；静态页保持可打开，方便输入 token。
    if (options.authToken) {
      const protectedPath = pathname.startsWith("/api/") || pathname === "/api" || pathname.startsWith("/jardias/api/");
      if (protectedPath) {
        const provided = readAuthToken(request, url);
        if (provided !== options.authToken) {
          return sendJson(response, 401, { error: "需要鉴权：请在请求头带 Bearer token，或用 ?token= 打开一次" });
        }
        if (url.searchParams.get("token") !== null) {
          response.setHeader("set-cookie", `jardias_token=${encodeURIComponent(options.authToken)}; Path=/; HttpOnly; SameSite=Lax`);
        }
      }
    }
    if (pathname === "/") return sendFile(response, join(staticDirectory, "index.html"));
    if (pathname === "/dsh-runtime.js") return sendFile(response, join(staticDirectory, "dsh-runtime.js"));
    if (pathname === "/vendor/preact.umd.js") {
      return sendFile(response, join(process.cwd(), "node_modules", "preact", "dist", "preact.umd.js"));
    }
    if (pathname === "/vendor/preact-hooks.umd.js") {
      return sendFile(response, join(process.cwd(), "node_modules", "preact", "hooks", "dist", "hooks.umd.js"));
    }
    if (pathname === "/vendor/preact-compat.umd.js") {
      return sendFile(response, join(process.cwd(), "node_modules", "preact", "compat", "dist", "compat.umd.js"));
    }
    if (pathname === "/vendor/preact-jsx-runtime.umd.js") {
      return sendFile(response, join(process.cwd(), "node_modules", "preact", "jsx-runtime", "dist", "jsxRuntime.umd.js"));
    }
    const dshAssetMatch = /^\/dsh\/plugins\/([^/]+)\/(.+)$/.exec(pathname);
    if (dshAssetMatch && options.pluginService) {
      let slug: string;
      let relativePath: string;
      try {
        slug = decodeURIComponent(dshAssetMatch[1]);
        relativePath = decodeURIComponent(dshAssetMatch[2]);
      } catch {
        return sendJson(response, 400, { error: "插件资源路径编码不合法" });
      }
      const file = options.pluginService.host.clientFile(slug, relativePath);
      if (file === null) return sendJson(response, 404, { error: "插件资源不存在" });
      return sendFile(response, file);
    }
    if (pathname === "/shell.js") return sendFile(response, join(staticDirectory, "shell.js"));
    if (pathname === "/markdown.js") return sendFile(response, join(staticDirectory, "markdown.js"));
    if (pathname === "/i18n.js") return sendFile(response, join(staticDirectory, "i18n.js"));
    if (pathname === "/style.css") return sendFile(response, join(staticDirectory, "style.css"));
    if (pathname === "/katex.min.css") return sendFile(response, join(staticDirectory, "katex.min.css"));
    const fontMatch = /^\/fonts\/([A-Za-z0-9_-]+\.(?:woff2|woff|ttf))$/.exec(pathname);
    if (fontMatch) return sendFile(response, join(staticDirectory, "fonts", fontMatch[1]));
    if (pathname === "/plugins/installed.js") {
      response.writeHead(200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store" });
      response.end(options.plugins?.enabledScripts() ?? "");
      return;
    }
    const packageMatch = /^\/plugins\/package\/([a-z0-9][a-z0-9-]*)\.js$/.exec(pathname);
    if (packageMatch) {
      const script = options.plugins?.scriptOf(packageMatch[1]) ?? null;
      if (script === null) return sendJson(response, 404, { error: "插件未安装或入口缺失" });
      response.writeHead(200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store" });
      response.end(script);
      return;
    }
    const pluginMatch = /^\/plugins\/([\w-]+)\.js$/.exec(pathname);
    if (pluginMatch) return sendFile(response, join(staticDirectory, "plugins", `${pluginMatch[1]}.js`));
    const editMatch = /^\/api\/characters\/([^/]+)\/messages\/(\d+)$/.exec(pathname);
    if (editMatch) {
      if (request.method !== "PATCH") return sendJson(response, 405, { error: "只接受 PATCH" });
      if (!options.editMessage) return sendJson(response, 503, { error: "编辑接口未启用" });
      let name: string;
      try {
        name = decodeURIComponent(editMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      const body = await readJsonBody(request);
      const text = typeof body.text === "string" ? body.text : "";
      const outcome = options.editMessage(name, Number(editMatch[2]), text);
      return sendJson(response, outcome.ok ? 200 : 400, outcome.ok ? { ok: true } : { error: outcome.error });
    }
    if (pathname === "/api/instinct/status") {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.instinct) return sendJson(response, 503, { error: "直觉层未启用" });
      const instinct = options.instinct;
      return sendJson(response, 200, {
        enabled: instinct.enabled,
        provider: instinct.provider,
        model: instinct.model,
        maxCallsPerTurn: instinct.maxCallsPerTurn,
        timeoutMs: instinct.timeoutMs,
        capabilities: instinct.capabilities(),
      });
    }
    if (pathname === "/api/instinct/decide") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.instinct) return sendJson(response, 503, { error: "直觉层未启用" });
      const body = await readJsonBody(request);
      const character = typeof body.character === "string" ? body.character.trim() : "";
      const turnId = typeof body.turnId === "string" ? body.turnId.trim() : "";
      const capability = typeof body.capability === "string" ? body.capability.trim() : "";
      if (character.length === 0) return sendJson(response, 400, { error: "缺少 character" });
      if (turnId.length === 0) return sendJson(response, 400, { error: "缺少 turnId" });
      if (capability.length === 0) return sendJson(response, 400, { error: "缺少 capability" });
      if (!options.reader.list().some((entry) => entry.name === character)) {
        return sendJson(response, 404, { error: "角色不存在" });
      }
      if (!options.instinct.capabilities().includes(capability as never)) {
        return sendJson(response, 400, { error: `未知的直觉能力：${capability}` });
      }
      if (body.input === null || typeof body.input !== "object" || Array.isArray(body.input)) {
        return sendJson(response, 400, { error: "input 必须是对象" });
      }
      const instinctRequest = {
        capability: capability as never,
        role: character,
        turnId,
        input: body.input as never,
        ...(typeof body.purpose === "string" && body.purpose.trim().length > 0
          ? { purpose: body.purpose.trim() }
          : {}),
      } as InstinctRequest;
      const result = await options.instinct.call(instinctRequest);
      return sendJson(response, 200, result);
    }
    if (pathname === "/api/supervise") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.supervise) return sendJson(response, 503, { error: "巡检未启用" });
      return sendJson(response, 200, { results: await options.supervise() });
    }
    if (pathname === "/api/system/restart") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.restart) return sendJson(response, 503, { error: "重启接口未启用" });
      options.restart();
      return sendJson(response, 200, { ok: true });
    }
    if (pathname === "/api/dsh/plugins") {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.pluginService) return sendJson(response, 503, { error: "插件服务未启用" });
      // 适配层（例如 DJ市场）必须排在市场插件前面：它要先注册模块、服务和主题变量。
      const isAdapter = (packageDir: string) => {
        try {
          return readManifest(packageDir).dsh?.client?.adapter === true;
        } catch {
          return false;
        }
      };
      const bundles = options.pluginService
        .list()
        .map((bundle) => ({ bundle, adapter: isAdapter(bundle.packageDir) }))
        .sort((left, right) => Number(right.adapter) - Number(left.adapter));
      return sendJson(response, 200, {
        plugins: bundles.map(({ bundle, adapter }) => ({
          id: bundle.id,
          name: bundle.slug,
          version: bundle.version,
          description: bundle.description ?? "",
          enabled: bundle.enabled,
          source: bundle.source,
          adapter,
          hasClient: bundle.clientEntry !== null,
          clientUrl: bundle.enabled && bundle.clientEntry !== null ? `/dsh/plugins/${bundle.slug}/client.js` : null,
        })),
        status: options.pluginService.status(),
      });
    }
    if (pathname === "/api/dsh/plugins/search") {
      if (!options.pluginService) return sendJson(response, 503, { error: "插件服务未启用" });
      const query = url.searchParams.get("q") ?? "";
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? "20") || 20, 1), 50);
      return void options.pluginService
        .search(query, limit)
        .then((plugins) => sendJson(response, 200, { plugins }))
        .catch((error: unknown) => sendJson(response, 502, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/dsh/plugins/install") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.pluginService) return sendJson(response, 503, { error: "插件服务未启用" });
      return void readJsonBody(request)
        .then(async (body) => {
          const source = typeof body.source === "string" ? body.source.trim() : "";
          if (source.length === 0) return sendJson(response, 400, { error: "source 不能为空" });
          const plugin = await options.pluginService!.install(source);
          return sendJson(response, 200, { plugin });
        })
        .catch((error: unknown) => sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) }));
    }
    const dshPluginAction = /^\/api\/dsh\/plugins\/([^/]+)\/(enable|disable)$/.exec(pathname);
    if (dshPluginAction) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.pluginService) return sendJson(response, 503, { error: "插件服务未启用" });
      try {
        const id = decodeURIComponent(dshPluginAction[1]);
        const plugin = await options.pluginService.setEnabled(id, dshPluginAction[2] === "enable");
        return sendJson(response, 200, { plugin });
      } catch (error) {
        return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    const dshPluginRemove = /^\/api\/dsh\/plugins\/([^/]+)$/.exec(pathname);
    if (dshPluginRemove) {
      if (request.method !== "DELETE") return sendJson(response, 405, { error: "只接受 DELETE" });
      if (!options.pluginService) return sendJson(response, 503, { error: "插件服务未启用" });
      try {
        const removed = await options.pluginService.remove(decodeURIComponent(dshPluginRemove[1]));
        return sendJson(response, 200, { removed });
      } catch (error) {
        return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (pathname === "/api/plugins/market") {
      if (!options.market) return sendJson(response, 503, { error: "远端插件市场未启用" });
      const indexUrl = url.searchParams.get("url") ?? options.marketUrl ?? "";
      if (indexUrl.length === 0) return sendJson(response, 400, { error: "缺少市场索引地址（?url= 或 JARDIAS_PLUGIN_MARKET_URL）" });
      return void options
        .market.list(indexUrl)
        .then((plugins) => sendJson(response, 200, { plugins }))
        .catch((error: unknown) => sendJson(response, 502, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/ui-plugins") {
      // note 是给界面看的中文备注（部分兼容 / 涉及核心…），判断能不能搬到另一个宿主。
      const withNote = (plugin: (typeof BUILTIN_UI_PLUGINS)[number]) => ({ ...plugin, note: uiPluginNote(plugin) });
      const state = options.capabilities?.read() ?? {};
      return sendJson(response, 200, {
        plugins: BUILTIN_UI_PLUGINS.map(withNote),
        core: CORE_PLUGINS.map(withNote),
        capabilities: capabilityCatalog().map((entry) => ({
          ...entry,
          ...(state[entry.id] ?? { enabled: true, installed: true }),
        })),
      });
    }
    const capabilityMatch = /^\/api\/capabilities\/([^/]+)$/.exec(pathname);
    if (capabilityMatch) {
      if (!options.capabilities) return sendJson(response, 503, { error: "能力状态接口未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      const id = decodeURIComponent(capabilityMatch[1]!);
      const entry = capabilityCatalog().find((item) => item.id === id);
      if (!entry) return sendJson(response, 404, { error: `没有这个能力：${id}` });
      if (entry.level === "C") return sendJson(response, 403, { error: "C 级核心能力不可切换" });
      const body = await readJsonBody(request).catch(() => ({} as Record<string, unknown>));
      const patch: { enabled?: boolean; installed?: boolean } = {};
      if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
      if (typeof body.installed === "boolean") patch.installed = body.installed;
      if (Object.keys(patch).length === 0) return sendJson(response, 400, { error: "没有可更新的开关" });
      if (entry.level === "B" && patch.installed !== undefined) {
        return sendJson(response, 403, { error: "B 级卸载/安装待讨论，本轮只允许启用/停用" });
      }
      return sendJson(response, 200, { capability: { ...entry, ...options.capabilities.update(id, patch) } });
    }
    if (pathname === "/api/plugins/market/install") {
      if (!options.market) return sendJson(response, 503, { error: "远端插件市场未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      return void readJsonBody(request)
        .then(async (body) => {
          const indexUrl = typeof body.url === "string" && body.url.length > 0 ? body.url : options.marketUrl ?? "";
          const id = typeof body.id === "string" ? body.id : "";
          if (indexUrl.length === 0) return sendJson(response, 400, { error: "缺少市场索引地址" });
          if (id.length === 0) return sendJson(response, 400, { error: "缺少插件 id" });
          const plugin = await options.market!.install(indexUrl, id);
          return sendJson(response, 200, { plugin, restartRequired: true });
        })
        .catch((error: unknown) => sendJson(response, 502, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/plugins") {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.plugins) return sendJson(response, 503, { error: "插件管理器未启用" });
      return sendJson(response, 200, { installed: options.plugins.list(), catalog: options.plugins.catalog() });
    }
    if (pathname === "/api/plugins/install") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.plugins) return sendJson(response, 503, { error: "插件管理器未启用" });
      return void readJsonBody(request)
        .then((body) => {
          const source = typeof body.source === "string" ? body.source : "";
          if (!source) return sendJson(response, 400, { error: "source 不能为空" });
          return sendJson(response, 200, { plugin: options.plugins!.install(source) });
        })
        .catch((error: unknown) => {
          sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        });
    }
    const pluginActionMatch = /^\/api\/plugins\/([a-z0-9-]+)\/(enable|disable)$/.exec(pathname);
    if (pluginActionMatch) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.plugins) return sendJson(response, 503, { error: "插件管理器未启用" });
      try {
        return sendJson(response, 200, { plugin: options.plugins.enable(pluginActionMatch[1], pluginActionMatch[2] === "enable") });
      } catch (error) {
        return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    const pluginRemoveMatch = /^\/api\/plugins\/([a-z0-9-]+)$/.exec(pathname);
    if (pluginRemoveMatch) {
      if (request.method !== "DELETE") return sendJson(response, 405, { error: "只接受 DELETE" });
      if (!options.plugins) return sendJson(response, 503, { error: "插件管理器未启用" });
      return sendJson(response, 200, { removed: options.plugins.remove(pluginRemoveMatch[1]) });
    }
    const controlMatch = /^\/api\/characters\/([^/]+)\/(halt|resume|edits)$/.exec(pathname);
    if (controlMatch) {
      let name: string;
      try {
        name = decodeURIComponent(controlMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      const action = controlMatch[2];
      if (action === "edits") {
        if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
        if (!options.editsOf) return sendJson(response, 503, { error: "编辑日志未启用" });
        return sendJson(response, 200, { edits: options.editsOf(name) });
      }
      if (action === "halt") {
        if (request.method === "GET") {
          if (!options.haltOf) return sendJson(response, 503, { error: "叫停接口未启用" });
          return sendJson(response, 200, { state: options.haltOf(name) });
        }
        if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 GET / POST" });
        if (!options.halt) return sendJson(response, 503, { error: "叫停接口未启用" });
        const body = await readJsonBody(request);
        const reason = typeof body.reason === "string" ? body.reason : "人工叫停";
        return sendJson(response, 200, { state: options.halt(name, reason) });
      }
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.resume) return sendJson(response, 503, { error: "叫停接口未启用" });
      return sendJson(response, 200, { state: options.resume(name) });
    }
    const usageMatch = /^\/api\/characters\/([^/]+)\/usage$/.exec(pathname);
    if (usageMatch) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.usageOf) return sendJson(response, 503, { error: "用量接口未启用" });
      let name: string;
      try {
        name = decodeURIComponent(usageMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      return sendJson(response, 200, { usage: options.usageOf(name) });
    }
    if (pathname === "/api/catch-up") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.catchUp) return sendJson(response, 503, { error: "补唤醒未启用" });
      const results = await options.catchUp();
      return sendJson(response, 200, { results });
    }
    const runtimeMatch = /^\/api\/characters\/([^/]+)\/runtime$/.exec(pathname);
    if (runtimeMatch) {
      const raw = runtimeMatch[1];
      let name: string;
      try {
        name = decodeURIComponent(raw);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      if (request.method === "GET") {
        if (!options.runtimeOf) return sendJson(response, 503, { error: "运行时接口未启用" });
        try {
          return sendJson(response, 200, {
            runtime: options.runtimeOf(name),
            running: options.runningOf?.(name) === true,
          });
        } catch (error) {
          return sendJson(response, 404, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (request.method === "PUT") {
        if (!options.setRuntime) return sendJson(response, 503, { error: "运行时接口未启用" });
        const body = await readJsonBody(request);
        try {
          return sendJson(response, 200, { runtime: options.setRuntime(name, body as { provider?: string; ipu?: string; temperature?: number }) });
        } catch (error) {
          return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      return sendJson(response, 405, { error: "只接受 GET / PUT" });
    }
    if (pathname === "/api/workspaces") {
      if (!options.workspaces) return sendJson(response, 503, { error: "多工作区未启用" });
      const store = options.workspaces;
      if (request.method === "GET") {
        return sendJson(response, 200, { workspaces: store.list(), current: store.current() });
      }
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 GET / POST" });
      return void readJsonBody(request)
        .then((body) => {
          const path = typeof body.path === "string" ? body.path : "";
          const alias = typeof body.alias === "string" ? body.alias : undefined;
          const entry = store.add({ path, ...(alias ? { alias } : {}) }, new Date().toISOString());
          return sendJson(response, 200, { workspace: entry, workspaces: store.list() });
        })
        .catch((error: unknown) => {
          sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        });
    }
    if (pathname === "/api/worktrees") {
      if (!options.listWorktrees) return sendJson(response, 503, { error: "worktree 面板未启用" });
      if (request.method === "GET") {
        try {
          return sendJson(response, 200, { worktrees: options.listWorktrees() });
        } catch (error) {
          return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (request.method === "DELETE") {
        if (!options.removeWorktree) return sendJson(response, 503, { error: "worktree 删除未启用" });
        const target = url.searchParams.get("path") ?? "";
        try {
          options.removeWorktree(target);
          return sendJson(response, 200, { ok: true, worktrees: options.listWorktrees() });
        } catch (error) {
          return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 GET / POST / DELETE" });
      if (!options.addWorktree) return sendJson(response, 503, { error: "worktree 创建未启用" });
      return void readJsonBody(request)
        .then((body) => {
          const path = typeof body.path === "string" ? body.path : "";
          const branch = typeof body.branch === "string" ? body.branch : undefined;
          const entry = options.addWorktree!({ path, ...(branch ? { branch } : {}), ...(body.newBranch === true ? { newBranch: true } : {}) });
          return sendJson(response, 200, { worktree: entry, worktrees: options.listWorktrees!() });
        })
        .catch((error: unknown) => sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/workspaces/current") {
      if (!options.workspaces) return sendJson(response, 503, { error: "多工作区未启用" });
      if (request.method !== "PUT") return sendJson(response, 405, { error: "只接受 PUT" });
      return void readJsonBody(request)
        .then((body) => {
          const id = typeof body.id === "string" ? body.id : "";
          const entry = options.workspaces!.setCurrent(id, new Date().toISOString());
          return sendJson(response, 200, { current: entry, workspaces: options.workspaces!.list() });
        })
        .catch((error: unknown) => {
          sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        });
    }
    const workspaceMatch = /^\/api\/workspaces\/([\w-]+)$/.exec(pathname);
    if (workspaceMatch) {
      if (!options.workspaces) return sendJson(response, 503, { error: "多工作区未启用" });
      if (request.method !== "DELETE") return sendJson(response, 405, { error: "只接受 DELETE" });
      if (!options.workspaces.remove(workspaceMatch[1])) return sendJson(response, 400, { error: "不能删除这个工作区" });
      return sendJson(response, 200, { ok: true, workspaces: options.workspaces.list() });
    }
    if (pathname === "/api/files") {
      if (request.method === "POST") {
        if (!options.workspacePath) return sendJson(response, 503, { error: "文件写入未启用" });
        const body = await readJsonBody(request);
        const target = typeof body.path === "string" ? body.path : "";
        const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
        if (target.length === 0) return sendJson(response, 400, { error: "缺少 path" });
        const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
        if (!match) return sendJson(response, 400, { error: "dataUrl 必须是 base64 data URL" });
        try {
          const absolute = resolveInsideRoot(options.workspacePath(), target);
          mkdirSync(dirname(absolute), { recursive: true });
          writeFileSync(absolute, Buffer.from(match[2].replace(/\s+/g, ""), "base64"));
          return sendJson(response, 200, { ok: true, path: target, bytes: statSync(absolute).size });
        } catch (error) {
          return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (request.method === "DELETE") {
        if (!options.workspacePath) return sendJson(response, 503, { error: "文件删除未启用" });
        const target = url.searchParams.get("path") ?? "";
        if (target.length === 0) return sendJson(response, 400, { error: "缺少 path" });
        try {
          const absolute = resolveInsideRoot(options.workspacePath(), target);
          rmSync(absolute, { recursive: true, force: true });
          return sendJson(response, 200, { ok: true });
        } catch (error) {
          return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (request.method === "PUT") {
        if (!options.workspacePath) return sendJson(response, 503, { error: "文件重命名未启用" });
        const body = await readJsonBody(request);
        const from = typeof body.from === "string" ? body.from : "";
        const to = typeof body.to === "string" ? body.to : "";
        if (from.length === 0 || to.length === 0) return sendJson(response, 400, { error: "需要 from 与 to" });
        try {
          const root = options.workspacePath();
          const source = resolveInsideRoot(root, from);
          const target = resolveInsideRoot(root, to);
          mkdirSync(dirname(target), { recursive: true });
          renameSync(source, target);
          return sendJson(response, 200, { ok: true });
        } catch (error) {
          return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (!options.listFiles) return sendJson(response, 503, { error: "文件接口未启用" });
      const target = url.searchParams.get("path") ?? ".";
      try {
        return sendJson(response, 200, { path: target, entries: options.listFiles(target) });
      } catch (error) {
        return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (pathname === "/api/files/download" || pathname === "/api/files/raw") {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.workspacePath) return sendJson(response, 503, { error: "文件下载未启用" });
      const target = url.searchParams.get("path") ?? "";
      if (target.length === 0) return sendJson(response, 400, { error: "缺少 path" });
      try {
        const absolute = resolveInsideRoot(options.workspacePath(), target);
        const bytes = readFileSync(absolute);
        const name = absolute.split(/[\\/]/).pop() ?? "file";
        const inline = pathname === "/api/files/raw";
        const extension = name.includes(".") ? name.split(".").pop()?.toLowerCase() : "";
        const mime = extension === "png" ? "image/png"
          : extension === "jpg" || extension === "jpeg" ? "image/jpeg"
            : extension === "gif" ? "image/gif"
              : extension === "webp" ? "image/webp"
                : extension === "svg" ? "image/svg+xml"
                  : extension === "pdf" ? "application/pdf"
                    : "application/octet-stream";
        response.writeHead(200, {
          "content-type": mime,
          "content-length": bytes.length,
          "cache-control": "no-store",
          ...(inline ? {} : { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}` }),
        });
        response.end(bytes);
      } catch (error) {
        sendJson(response, 404, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (pathname === "/api/files/open") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.workspacePath) return sendJson(response, 503, { error: "本机打开未启用" });
      const body = await readJsonBody(request);
      const target = typeof body.path === "string" ? body.path : "";
      try {
        const absolute = resolveInsideRoot(options.workspacePath(), target);
        if (!existsSync(absolute)) return sendJson(response, 404, { error: "文件不存在" });
        if (process.platform === "win32") {
          const child = spawn("cmd", ["/c", "start", "", absolute], { detached: true, stdio: "ignore", windowsHide: true });
          child.unref();
        } else {
          const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [absolute], { detached: true, stdio: "ignore" });
          child.unref();
        }
        return sendJson(response, 200, { ok: true });
      } catch (error) {
        return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (pathname === "/api/files/content") {
      const target = url.searchParams.get("path") ?? "";
      if (target.length === 0) return sendJson(response, 400, { error: "缺少 path" });
      if (request.method === "GET") {
        if (!options.readWorkspaceFile) return sendJson(response, 503, { error: "文件接口未启用" });
        const result = options.readWorkspaceFile(target);
        return sendJson(response, result.ok ? 200 : 400, result.ok ? { path: target, text: result.text ?? "" } : { error: result.error });
      }
      if (request.method !== "PUT" && request.method !== "POST") return sendJson(response, 405, { error: "只接受 GET/PUT" });
      if (!options.writeWorkspaceFile) return sendJson(response, 503, { error: "文件接口未启用" });
      const body = await readJsonBody(request);
      const text = typeof body.text === "string" ? body.text : "";
      const result = options.writeWorkspaceFile(target, text);
      return sendJson(response, result.ok ? 200 : 400, result.ok ? { ok: true } : { error: result.error });
    }
    if (pathname === "/api/search") {
      if (!options.search) return sendJson(response, 503, { error: "搜索接口未启用" });
      const query = (url.searchParams.get("q") ?? "").trim();
      if (query.length === 0) return sendJson(response, 200, { results: [] });
      return sendJson(response, 200, { results: options.search(query) });
    }
    if (pathname === "/api/references") {
      const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const files = options.workspacePath ? collectReferenceFiles(options.workspacePath()) : [];
      const items = [
        ...files.map((file) => ({ kind: "file" as const, value: file, label: file })),
        ...options.reader.list().map((character) => ({
          kind: "role" as const,
          value: character.name,
          label: character.name,
        })),
      ].filter((item) => query.length === 0 || item.label.toLowerCase().includes(query));
      return sendJson(response, 200, { references: items.slice(0, 50) });
    }
    if (pathname === "/api/approvals/bulk") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.decideApprovals) return sendJson(response, 503, { error: "批量审批未启用" });
      const body = await readJsonBody(request);
      const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
      const action = body.action === "reject" ? "reject" : "approve";
      const approver = typeof body.approver === "string" ? body.approver : "user";
      const note = typeof body.note === "string" ? body.note.slice(0, 2000) : undefined;
      return sendJson(response, 200, { results: await options.decideApprovals(ids, action, approver, note) });
    }
    if (pathname === "/api/schedule") {
      if (!options.scheduleList) return sendJson(response, 503, { error: "时策接口未启用" });
      return sendJson(response, 200, { tasks: options.scheduleList() });
    }
    if (pathname === "/api/changes") {
      if (!options.changes) return sendJson(response, 503, { error: "改动集未启用" });
      const character = url.searchParams.get("character") ?? "";
      if (character.length === 0) return sendJson(response, 400, { error: "缺少 character" });
      const entries = options.changes.list(character).slice(0, 50).map((entry) => ({
        ...entry,
        diff: options.workspacePath ? diffForFile(options.workspacePath(), entry.path) : "",
      }));
      return sendJson(response, 200, { changes: entries });
    }
    const rollbackMatch = /^\/api\/changes\/([\w-]+)\/rollback$/.exec(pathname);
    if (rollbackMatch) {
      if (!options.changes) return sendJson(response, 503, { error: "改动集未启用" });
      if (!options.workspacePath) return sendJson(response, 503, { error: "工作区未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      const outcome = options.changes.rollback(rollbackMatch[1], options.workspacePath());
      return sendJson(response, outcome.ok ? 200 : 400, outcome);
    }
    if (pathname === "/api/jobs") {
      if (!options.jobs) return sendJson(response, 503, { error: "后台任务未启用" });
      const character = url.searchParams.get("character") ?? undefined;
      const jobs = options.jobs.list(character);
      const schedules = url.searchParams.get("kind") === "process" || !options.scheduleList
        ? []
        : options.scheduleList().map((task) => ({
            id: task.id,
            characterName: task.characterName,
            kind: "schedule" as const,
            label: task.label,
            status: "running" as const,
            startedAt: task.timestamps[0] ?? "",
            output: [],
          }));
      return sendJson(response, 200, { jobs: [...jobs, ...schedules] });
    }
    if (pathname === "/api/deliverables") {
      if (!options.deliverables) return sendJson(response, 503, { error: "交付物未启用" });
      const character = url.searchParams.get("character") ?? undefined;
      return sendJson(response, 200, { deliverables: options.deliverables.list(character) });
    }
    const deliverableMatch = /^\/api\/deliverables\/([\w-]+)\/download$/.exec(pathname);
    if (deliverableMatch) {
      if (!options.deliverables) return sendJson(response, 503, { error: "交付物未启用" });
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      const deliverable = options.deliverables.get(deliverableMatch[1]);
      if (!deliverable) return sendJson(response, 404, { error: "没有这个交付物" });
      try {
        let bytes: Buffer;
        if (deliverable.libraryId) {
          if (!options.library) return sendJson(response, 503, { error: "资料库未启用" });
          bytes = options.library.read(deliverable.libraryId).bytes;
        } else if (deliverable.path) {
          if (!options.workspacePath) return sendJson(response, 503, { error: "工作区未启用" });
          bytes = readFileSync(resolveInsideRoot(options.workspacePath(), deliverable.path));
        } else {
          return sendJson(response, 400, { error: "交付物没有可下载内容" });
        }
        const name = deliverable.path?.split("/").pop() ?? deliverable.title;
        response.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": bytes.length,
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
          "cache-control": "no-store",
        });
        response.end(bytes);
      } catch (error) {
        sendJson(response, 404, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    const jobOutputMatch = /^\/api\/jobs\/([\w-]+)\/output$/.exec(pathname);
    if (jobOutputMatch) {
      if (!options.jobs) return sendJson(response, 503, { error: "后台任务未启用" });
      const from = Number(url.searchParams.get("from") ?? 0);
      const outcome = options.jobs.output(jobOutputMatch[1], Number.isFinite(from) ? from : 0);
      return sendJson(response, outcome.ok ? 200 : 404, outcome);
    }
    const jobStopMatch = /^\/api\/jobs\/([\w-]+)\/stop$/.exec(pathname);
    if (jobStopMatch) {
      if (!options.jobs) return sendJson(response, 503, { error: "后台任务未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      const outcome = options.jobs.stop(jobStopMatch[1]);
      return sendJson(response, outcome.ok ? 200 : 400, outcome);
    }
    const cancelScheduleMatch = /^\/api\/schedule\/([\w-]+)\/cancel$/.exec(pathname);
    if (cancelScheduleMatch) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.cancelSchedule) return sendJson(response, 503, { error: "时策接口未启用" });
      const cancelled = options.cancelSchedule(cancelScheduleMatch[1]);
      return sendJson(response, cancelled ? 200 : 404, cancelled ? { ok: true } : { error: "没有这个任务" });
    }
    if (pathname === "/api/metrics") {
      if (!options.metrics) return sendJson(response, 503, { error: "指标接口未启用" });
      return sendJson(response, 200, { metrics: options.metrics() });
    }
    if (pathname === "/api/runtime") {
      return sendJson(response, 200, { runtime: options.runtime ?? {} });
    }
    if (pathname === "/api/preferences") {
      if (!options.preferences) return sendJson(response, 503, { error: "偏好接口未启用" });
      const queryCharacter = url.searchParams.get("character") ?? undefined;
      if (request.method === "GET") {
        return sendJson(response, 200, {
          preferences: options.preferences.read(queryCharacter),
          layers: options.preferences.layers(queryCharacter),
        });
      }
      if (request.method === "DELETE") {
        const keys = url.searchParams.getAll("key");
        const outcome = options.preferences.clear(keys, queryCharacter);
        if (!outcome.ok) return sendJson(response, 400, { error: outcome.error });
        return sendJson(response, 200, { preferences: outcome.preferences });
      }
      if (request.method !== "PUT" && request.method !== "POST") {
        return sendJson(response, 405, { error: "只接受 GET / PUT / DELETE" });
      }
      const body = await readJsonBody(request);
      const character = queryCharacter ?? (typeof body.character === "string" ? body.character : undefined);
      const patch = { ...body };
      delete patch.character;
      const outcome = options.preferences.update(patch, character);
      if (!outcome.ok) return sendJson(response, 400, { error: outcome.error });
      return sendJson(response, 200, { preferences: outcome.preferences });
    }
    if (pathname === "/api/commands") {
      return sendJson(response, 200, { commands: BUILTIN_COMMANDS });
    }
    if (pathname === "/api/models") {
      if (!options.modelsProbe) return sendJson(response, 503, { error: "模型目录探测未启用" });
      try {
        return sendJson(response, 200, { probe: await options.modelsProbe() });
      } catch (error) {
        return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (pathname === "/api/shortcuts") {
      const overrides = options.preferences?.read().shortcuts;
      return sendJson(response, 200, resolveShortcuts(overrides));
    }
    if (pathname === "/api/ipu-catalog") {
      return sendJson(response, 200, { catalog: options.catalog ?? [] });
    }
    const identityMatch = /^\/api\/characters\/([^/]+)\/identity$/.exec(pathname);
    const systemPromptMatch = /^\/api\/characters\/([^/]+)\/system-prompt$/.exec(pathname);
    if (systemPromptMatch) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.systemPromptOf) return sendJson(response, 503, { error: "系统提示词接口未启用" });
      let name: string;
      try {
        name = decodeURIComponent(systemPromptMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      try {
        return sendJson(response, 200, { systemPrompt: options.systemPromptOf(name) });
      } catch (error) {
        return sendJson(response, 404, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (identityMatch) {
      let name: string;
      try {
        name = decodeURIComponent(identityMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      if (request.method === "GET") {
        if (!options.identityOf) return sendJson(response, 503, { error: "身份接口未启用" });
        return sendJson(response, 200, { identity: options.identityOf(name) });
      }
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 GET 或 POST" });
      const body = await readJsonBody(request);
      try {
        if (!options.updateIdentity) return sendJson(response, 503, { error: "身份接口未启用" });
        return sendJson(response, 200, { identity: options.updateIdentity(name, body) });
      } catch (error) {
        return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }    const pinMatch = /^\/api\/characters\/([^/]+)\/pin$/.exec(pathname);
    if (pinMatch) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.setPinned) return sendJson(response, 503, { error: "置顶接口未启用" });
      let name: string;
      try {
        name = decodeURIComponent(pinMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      const body = await readJsonBody(request);
      try {
        const pinned = options.setPinned(name, body.pinned !== false);
        return sendJson(response, 200, { pinned });
      } catch (error) {
        return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    const deleteCharacterMatch = /^\/api\/characters\/([^/]+)$/.exec(pathname);
    if (deleteCharacterMatch) {
      if (request.method !== "DELETE") return sendJson(response, 405, { error: "只接受 DELETE" });
      if (!options.deleteCharacter) return sendJson(response, 503, { error: "删除接口未启用" });
      let name: string;
      try {
        name = decodeURIComponent(deleteCharacterMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      const outcome = options.deleteCharacter(name);
      return sendJson(response, outcome.ok ? 200 : 400, outcome.ok ? { ok: true } : { error: outcome.error });
    }
    const resetCharacterMatch = /^\/api\/characters\/([^/]+)\/reset$/.exec(pathname);
    if (resetCharacterMatch) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.resetCharacter) return sendJson(response, 503, { error: "重置接口未启用" });
      let name: string;
      try {
        name = decodeURIComponent(resetCharacterMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      const outcome = options.resetCharacter(name);
      return sendJson(response, outcome.ok ? 200 : 400, outcome.ok ? { ok: true } : { error: outcome.error });
    }
    const contextPreviewMatch = /^\/api\/characters\/([^/]+)\/context$/.exec(pathname);
    if (contextPreviewMatch) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.contextPreview) return sendJson(response, 503, { error: "上下文导出未启用" });
      let name: string;
      try {
        name = decodeURIComponent(contextPreviewMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      try {
        return sendJson(response, 200, options.contextPreview(name));
      } catch (error) {
        return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    const exportMatch = /^\/api\/characters\/([^/]+)\/export$/.exec(pathname);
    if (exportMatch) {
      if (!options.exportCharacter) return sendJson(response, 503, { error: "导出未启用" });
      const name = decodeURIComponent(exportMatch[1]);
      const format = url.searchParams.get("format") === "json" ? "json" : "markdown";
      try {
        const exported = options.exportCharacter(name, format);
        response.writeHead(200, {
          "content-type": exported.mime,
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
          "cache-control": "no-store",
        });
        response.end(exported.content);
      } catch (error) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    const forkMatch = /^\/api\/characters\/([^/]+)\/fork$/.exec(pathname);
    if (forkMatch) {
      if (!options.forkCharacter) return sendJson(response, 503, { error: "分叉未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      return void readJsonBody(request)
        .then((body) => {
          const newName = typeof body.newName === "string" ? body.newName.trim() : "";
          const messageId = Number(body.messageId);
          if (newName.length === 0) return sendJson(response, 400, { error: "缺少 newName" });
          if (!Number.isInteger(messageId) || messageId < 0) return sendJson(response, 400, { error: "messageId 必须是非负整数" });
          const outcome = options.forkCharacter!(decodeURIComponent(forkMatch[1]), newName, messageId);
          return sendJson(response, outcome.ok ? 200 : 400, outcome);
        })
        .catch((error: unknown) => sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) }));
    }
    const archiveMatch = /^\/api\/characters\/([^/]+)\/archive$/.exec(pathname);
    if (archiveMatch) {
      if (!options.setArchived) return sendJson(response, 503, { error: "归档未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      return void readJsonBody(request)
        .then((body) => {
          const archived = body.archived !== false;
          options.setArchived!(decodeURIComponent(archiveMatch[1]), archived);
          return sendJson(response, 200, { ok: true, archived });
        })
        .catch((error: unknown) => sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/archived") {
      if (!options.archivedList) return sendJson(response, 503, { error: "归档未启用" });
      return sendJson(response, 200, { archived: options.archivedList() });
    }
    const tasksMatch = /^\/api\/characters\/([^/]+)\/tasks$/.exec(pathname);
    if (tasksMatch) {
      if (!options.tasksOf) return sendJson(response, 503, { error: "任务清单未启用" });
      return sendJson(response, 200, { tasks: options.tasksOf(decodeURIComponent(tasksMatch[1])) });
    }
    const feedbackMatch = /^\/api\/characters\/([^/]+)\/feedback$/.exec(pathname);
    if (feedbackMatch) {
      if (!options.setFeedback) return sendJson(response, 503, { error: "反馈未启用" });
      const name = decodeURIComponent(feedbackMatch[1]);
      if (request.method === "GET") return sendJson(response, 200, { feedback: options.feedbackOf?.(name) ?? {} });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 GET / POST" });
      return void readJsonBody(request)
        .then((body) => {
          const messageId = Number(body.messageId);
          if (!Number.isInteger(messageId) || messageId < 0) return sendJson(response, 400, { error: "messageId 必须是非负整数" });
          const value = body.value === "up" || body.value === "down" ? body.value : null;
          return sendJson(response, 200, { feedback: options.setFeedback!(name, messageId, value) });
        })
        .catch((error: unknown) => sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/characters") {
      if (request.method === "POST") {
        if (!options.createCharacter) return sendJson(response, 503, { error: "创建角色未启用" });
        const createCharacter = options.createCharacter;
        return void readJsonBody(request)
          .then((body) => {
            const name = typeof body.name === "string" ? body.name : "";
            const systemPrompt = typeof body.systemPrompt === "string" ? body.systemPrompt : "";
            const result = createCharacter({
              name,
              systemPrompt,
              ...(typeof body.title === "string" ? { title: body.title } : {}),
              ...(typeof body.traits === "string" ? { traits: body.traits } : {}),
              ...(typeof body.provider === "string" ? { provider: body.provider } : {}),
              ...(typeof body.ipu === "string" ? { ipu: body.ipu } : {}),
            });
            return sendJson(response, 200, { character: result });
          })
          .catch((error: unknown) => {
            sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
          });
      }
      try {
        const pinnedNames = options.pinned?.() ?? [];
        const archived = options.archivedList?.() ?? [];
        const includeArchived = url.searchParams.get("include") === "archived";
        const characters = options.reader
          .list()
          .filter((character) => includeArchived || !archived.includes(character.name))
          .map((character) => ({
            ...character,
            pinned: pinnedNames.includes(character.name),
            archived: archived.includes(character.name),
          }));
        return sendJson(response, 200, { characters });
      } catch (error) {
        return sendJson(response, 500, { error: String(error) });
      }
    }
    const cancelCharacterMatch = /^\/api\/characters\/([^/]+)\/cancel$/.exec(pathname);
    if (cancelCharacterMatch) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      let name: string;
      try {
        name = decodeURIComponent(cancelCharacterMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      const cancelled = options.cancelTurn?.(name) ?? false;
      return sendJson(response, 200, { ok: true, cancelled });
    }
    const streamName = matchStream(pathname);
    if (streamName) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.chat) return sendJson(response, 503, { error: "对话服务未启用" });
      const chat = options.chat;
      return void readJsonBody(request)
        .then(async (body) => {
          const text = typeof body.text === "string" ? body.text : "";
          const source = readSource(body.source);
          const { images, videos, attachments } = readAttachments(body, options.library);
          const media = readMediaSettings(body, options.preferences, streamName);
          if (text.trim().length === 0 && attachments.length === 0) return sendJson(response, 400, { error: "消息不能为空" });
          response.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
          });
          const push = (event: TurnEvent): void => {
            if (response.writableEnded) return;
            response.write(`event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`);
          };
          // 刷新/关页会断开 SSE，但回合本身应继续跑：审批卡必须留在服务端，
          // 刷新后还能继续处理。用户点"停止"走显式 /cancel，不靠断流判断。
          await chat.send({
            name: streamName,
            text,
            ...(images.length > 0 ? { images } : {}),
            ...(videos.length > 0 ? { videos } : {}),
            ...media,
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(source ? { source } : {}),
          }, push);
          response.end();
        })
        .catch((error: unknown) => {
          if (!response.headersSent) sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
          else response.end();
        });
    }
    const trajectoryMatch = /^\/api\/characters\/([^/]+)\/trajectory$/.exec(pathname);
    if (trajectoryMatch) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.trajectoryStore) return sendJson(response, 503, { error: "轨迹未启用" });
      let name: string;
      try {
        name = decodeURIComponent(trajectoryMatch[1]);
      } catch {
        return sendJson(response, 400, { error: "角色名编码不合法" });
      }
      const limit = Number(url.searchParams.get("limit") ?? 1);
      const traces = options.trajectoryStore.list(name, Number.isFinite(limit) ? limit : 1);
      return sendJson(response, 200, { traces });
    }
    if (pathname === "/api/review") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.review) return sendJson(response, 503, { error: "监理审查未启用" });
      const review = options.review;
      return void readJsonBody(request)
        .then(async (body) => {
          const report: WorkReport = {
            characterName: typeof body.character === "string" && body.character.length > 0 ? body.character : undefined,
            task: typeof body.task === "string" ? body.task : "",
            changes: readStringList(body.changes),
            verification: readStringList(body.verification),
            risks: readStringList(body.risks),
          };
          if (report.task.trim().length === 0) return sendJson(response, 400, { error: "task 不能为空" });
          const verdict = await review(report);
          return sendJson(response, 200, { verdict });
        })
        .catch((error: unknown) => {
          sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        });
    }
    if (pathname === "/api/approvals") {
      if (!options.approvals) return sendJson(response, 503, { error: "审批服务未启用" });
      return sendJson(response, 200, { approvals: options.approvals.list() });
    }
    if (pathname === "/api/approval-rules") {
      if (!options.approvalRules) return sendJson(response, 503, { error: "审批规则未启用" });
      const store = options.approvalRules;
      if (request.method === "GET") return sendJson(response, 200, { rules: store.list() });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 GET / POST" });
      return void readJsonBody(request)
        .then((body) => {
          const toolName = typeof body.toolName === "string" ? body.toolName : "";
          const pathPrefix = typeof body.pathPrefix === "string" ? body.pathPrefix : undefined;
          const hours = body.hours === undefined ? 24 : Number(body.hours);
          const rule = store.add({ toolName, ...(pathPrefix ? { pathPrefix } : {}), hours }, new Date().toISOString());
          return sendJson(response, 200, { rule, rules: store.list() });
        })
        .catch((error: unknown) => {
          sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        });
    }
    const ruleMatch = /^\/api\/approval-rules\/([\w-]+)$/.exec(pathname);
    if (ruleMatch) {
      if (!options.approvalRules) return sendJson(response, 503, { error: "审批规则未启用" });
      if (request.method !== "DELETE") return sendJson(response, 405, { error: "只接受 DELETE" });
      const removed = options.approvalRules.revoke(ruleMatch[1]);
      if (!removed) return sendJson(response, 404, { error: "没有这条规则" });
      return sendJson(response, 200, { ok: true, rules: options.approvalRules.list() });
    }
    if (pathname === "/api/approvals/audit") {
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50), 1), 500);
      const entries: ApprovalAuditEntry[] = [];
      if (options.approvalAuditPath && existsSync(options.approvalAuditPath)) {
        try {
          const lines = readFileSync(options.approvalAuditPath, "utf8").split("\n").filter((line) => line.trim().length > 0);
          for (const line of lines.slice(-limit)) {
            try {
              entries.push(JSON.parse(line) as ApprovalAuditEntry);
            } catch {
              // 单行坏了不拖垮整页审计。
            }
          }
        } catch {
          // 读不到就返回空。
        }
      }
      return sendJson(response, 200, { entries });
    }
    if (pathname === "/api/questions") {
      if (!options.questions) return sendJson(response, 503, { error: "提问服务未启用" });
      return sendJson(response, 200, { questions: options.questions.list() });
    }
    if (pathname === "/api/voices") {
      if (!options.listVoices) return sendJson(response, 503, { error: "语音服务未启用" });
      return void options
        .listVoices()
        .then((voices) => sendJson(response, 200, { voices }))
        .catch((error: unknown) => sendJson(response, 502, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/model-routing") {
      if (!options.routing) return sendJson(response, 503, { error: "模型分工未启用" });
      if (request.method === "GET") return sendJson(response, 200, { routing: options.routing.read() });
      if (request.method !== "PUT") return sendJson(response, 405, { error: "只接受 GET / PUT" });
      return void readJsonBody(request)
        .then((body) => {
          for (const key of ["main", "summary", "subagent"] as const) {
            const value = body[key];
            if (value === undefined) continue;
            if (value === null) continue;
            if (typeof value !== "object" || value === null) return sendJson(response, 400, { error: `${key} 必须是 { provider, ipu }` });
            const slot = value as { provider?: unknown; ipu?: unknown };
            if (typeof slot.provider !== "string" || typeof slot.ipu !== "string") {
              return sendJson(response, 400, { error: `${key} 必须是 { provider, ipu }` });
            }
            if (options.validateModelSlot && !options.validateModelSlot({ provider: slot.provider, ipu: slot.ipu })) {
              return sendJson(response, 400, { error: `模型不在目录里：${slot.provider}/${slot.ipu}` });
            }
          }
          const patch: Record<string, { provider: string; ipu: string } | null> = {};
          for (const key of ["main", "summary", "subagent"] as const) {
            const value = body[key];
            if (value === undefined) continue;
            patch[key] = value === null ? null : { provider: String((value as { provider: string }).provider), ipu: String((value as { ipu: string }).ipu) };
          }
          const routing = options.routing!.update(patch as never);
          return sendJson(response, 200, { routing });
        })
        .catch((error: unknown) => sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/quota") {
      if (!options.quota) return sendJson(response, 503, { error: "额度接口未启用" });
      const character = url.searchParams.get("character") ?? undefined;
      return void options
        .quota(character)
        .then((snapshot) => sendJson(response, 200, { quota: snapshot }))
        .catch((error: unknown) => sendJson(response, 502, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/skills") {
      if (!options.skills) return sendJson(response, 503, { error: "技能未启用" });
      return sendJson(response, 200, { skills: options.skills.list() });
    }
    const skillMatch = /^\/api\/skills\/([\w-]+)$/.exec(pathname);
    if (skillMatch) {
      if (!options.skills) return sendJson(response, 503, { error: "技能未启用" });
      const loaded = options.skills.load(skillMatch[1]);
      return loaded.ok
        ? sendJson(response, 200, { skill: loaded.skill })
        : sendJson(response, 404, { error: loaded.error });
    }
    if (pathname === "/api/tts") {
      if (!options.synthesizeVoice) return sendJson(response, 503, { error: "语音合成未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      return void readJsonBody(request)
        .then(async (body) => {
          const text = typeof body.text === "string" ? body.text.trim() : "";
          if (text.length === 0) return sendJson(response, 400, { error: "缺少 text" });
          if (text.length > 2000) return sendJson(response, 400, { error: "朗读文本过长（最多 2000 字）" });
          const result = await options.synthesizeVoice!({
            text,
            ...(typeof body.voiceId === "string" ? { voiceId: body.voiceId } : {}),
            ...(typeof body.speed === "number" ? { speed: body.speed } : {}),
            ...(typeof body.volume === "number" ? { volume: body.volume } : {}),
          });
          if (!options.library) {
            return sendJson(response, 200, { dataUrl: `data:${result.mime};base64,${result.base64}` });
          }
          const extension = result.mime.includes("wav") ? "wav" : result.mime.includes("flac") ? "flac" : "mp3";
          const attachment = options.library.save(`data:${result.mime};base64,${result.base64}`, `speech-${Date.now()}.${extension}`);
          return sendJson(response, 200, {
            id: attachment.id,
            url: `/api/library/${attachment.id}`,
            ...(result.durationMilliseconds !== undefined ? { durationMilliseconds: result.durationMilliseconds } : {}),
          });
        })
        .catch((error: unknown) => sendJson(response, 502, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/translate") {
      if (!options.translate) return sendJson(response, 503, { error: "思考翻译未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      return void readJsonBody(request)
        .then(async (body) => {
          const text = typeof body.text === "string" ? body.text.trim() : "";
          if (text.length === 0) return sendJson(response, 400, { error: "缺少 text" });
          if (text.length > 20_000) return sendJson(response, 400, { error: "文本过长" });
          const translated = await options.translate!(text);
          return sendJson(response, 200, { text: translated });
        })
        .catch((error: unknown) => sendJson(response, 502, { error: error instanceof Error ? error.message : String(error) }));
    }
    if (pathname === "/api/asr") {
      if (!options.transcribeAudio) return sendJson(response, 503, { error: "语音识别未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      return void readJsonBody(request)
        .then(async (body) => {
          const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
          if (dataUrl.length === 0) return sendJson(response, 400, { error: "缺少 dataUrl" });
          const result = await options.transcribeAudio!({
            dataUrl,
            ...(typeof body.language === "string" ? { language: body.language } : {}),
          });
          return sendJson(response, 200, result);
        })
        .catch((error: unknown) => sendJson(response, 502, { error: error instanceof Error ? error.message : String(error) }));
    }
    const questionMatch = /^\/api\/questions\/([\w-]+)$/.exec(pathname);
    if (questionMatch) {
      if (!options.questions) return sendJson(response, 503, { error: "提问服务未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      const questions = options.questions;
      return void readJsonBody(request)
        .then((body) => {
          const answer = typeof body.answer === "string" ? body.answer : "";
          const outcome = questions.answer(questionMatch[1], answer);
          return sendJson(response, outcome.ok ? 200 : 400, outcome);
        })
        .catch((error: unknown) => {
          sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        });
    }
    const approvalTarget = matchApproval(pathname);
    if (approvalTarget) {
      if (!options.approvals) return sendJson(response, 503, { error: "审批服务未启用" });
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      const gateway = options.approvals;
      return void readJsonBody(request)
        .then(async (body) => {
          const approver = typeof body.approver === "string" && body.approver.length > 0 ? body.approver : "user";
          if (approvalTarget.action === "reject") {
            const reason = typeof body.reason === "string" ? body.reason : undefined;
            const approval = options.rejectApproval
              ? await Promise.resolve(options.rejectApproval(approvalTarget.id, approver, reason))
              : gateway.reject(approvalTarget.id, approver, reason);
            return sendJson(response, 200, { approval });
          }
          const approval = options.approve
            ? await options.approve(approvalTarget.id, approver)
            : await gateway.approve(approvalTarget.id, approver);
          return sendJson(response, 200, { approval });
        })
        .catch((error: unknown) => {
          sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        });
    }
    const toolsTarget = matchTools(pathname);
    if (toolsTarget) {
      if (!options.tools) return sendJson(response, 503, { error: "工具服务未启用" });
      if (toolsTarget.toolName === null) {
        if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
        return sendJson(response, 200, { tools: options.tools.list(toolsTarget.name) });
      }
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      const toolService = options.tools;
      const toolName = toolsTarget.toolName;
      return void readJsonBody(request)
        .then(async (body) => {
          const outcome = await toolService.invoke(toolsTarget.name, toolName, body);
          return sendJson(response, outcome.ok ? 200 : 400, outcome);
        })
        .catch((error: unknown) => {
          sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        });
    }
    if (pathname === "/api/library") {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.library) return sendJson(response, 503, { error: "附件库未启用" });
      const kind = url.searchParams.get("kind");
      return sendJson(response, 200, {
        attachments: options.library.list({
          ...(url.searchParams.get("q") ? { query: url.searchParams.get("q") ?? "" } : {}),
          ...(kind === "image" || kind === "file" ? { kind } : {}),
          ...(url.searchParams.get("limit") ? { limit: Number(url.searchParams.get("limit")) } : {}),
        }),
      });
    }
    const libraryMatch = /^\/api\/library\/([a-f0-9]{64})$/.exec(pathname);
    if (libraryMatch) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.library) return sendJson(response, 503, { error: "附件库未启用" });
      try {
        const file = options.library.read(libraryMatch[1]);
        response.writeHead(200, {
          "content-type": file.mime,
          "content-length": file.bytes.length,
          "cache-control": "private, max-age=31536000, immutable",
          "content-disposition": `${file.mime.startsWith("image/") ? "inline" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.name ?? libraryMatch[1])}`,
        });
        response.end(file.bytes);
      } catch (error) {
        sendJson(response, 404, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    const officeMatch = /^\/api\/office\/([a-f0-9]{64})$/.exec(pathname);
    if (officeMatch) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "只接受 GET" });
      if (!options.library || !options.officePreviewDirectory) return sendJson(response, 503, { error: "Office 预览未启用" });
      try {
        const file = options.library.read(officeMatch[1]);
        const kind = officeKindOf(file.mime);
        if (!kind) return sendJson(response, 400, { error: "不是 Office 文档" });
        const converted = convertOfficeFile({
          path: file.path,
          kind,
          previewPath: join(options.officePreviewDirectory, `${officeMatch[1]}.html`),
        });
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        response.end(converted.html);
      } catch (error) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    const target = matchCharacter(pathname);
    if (!target) return sendJson(response, 404, { error: "没有这个接口" });
    if (target.resource === "messages") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "只接受 POST" });
      if (!options.chat) return sendJson(response, 503, { error: "对话服务未启用" });
      return void readJsonBody(request)
        .then(async (body) => {
          const text = typeof body.text === "string" ? body.text : "";
          const source = readSource(body.source);
          const { images, videos, attachments } = readAttachments(body, options.library);
          const media = readMediaSettings(body, options.preferences, target.name);
          if (text.trim().length === 0 && attachments.length === 0) return sendJson(response, 400, { error: "消息不能为空" });
          const outcome = await options.chat!.send({
            name: target.name,
            text,
            ...(images.length > 0 ? { images } : {}),
            ...(videos.length > 0 ? { videos } : {}),
            ...media,
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(source ? { source } : {}),
          });
          return sendJson(response, outcome.ok ? 200 : 400, outcome);
        })
        .catch((error: unknown) => {
          sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
        });
    }
    if (target.resource === "experience") {
      try {
        const result = options.reader.experience(target.name);
        return sendJson(response, 200, { name: target.name, ...result });
      } catch (error) {
        return sendJson(response, 404, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (target.resource === "calls") {
      if (!options.callsOf) return sendJson(response, 503, { error: "调用事件未启用" });
      return sendJson(response, 200, { name: target.name, calls: options.callsOf(target.name) });
    }
    try {
      return sendJson(response, 200, { name: target.name, messages: options.reader.history(target.name) });
    } catch (error) {
      return sendJson(response, 404, { error: error instanceof Error ? error.message : String(error) });
    }
    } catch (error) {
      // 兜底：任何未捕获的异常都变成 500，别把连接悬着。
      if (!response.writableEnded) {
        sendJson(response, 500, errorPayload(error));
      }
    }
  });
}

export async function startViewerServer(options: ServerOptions): Promise<RunningServer> {
  const server = createViewerServer(options);
  await new Promise<void>((resolve, reject) => {
    // 监听失败（端口被占、权限不足）要明确报错，不能留下一个 http://…:0 的地址。
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(options.port, options.host ?? "127.0.0.1", () => {
      server.removeListener("error", onError);
      resolve();
    });
  });
  const address = server.address();
  if (typeof address !== "object" || address === null || address.port === 0) {
    throw new Error("服务启动后没有拿到有效端口");
  }
  const port = address.port;
  return {
    url: `http://${options.host ?? "127.0.0.1"}:${port}`,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        // 事件流是长连接，不主动断开的话 close() 会一直等下去。
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
