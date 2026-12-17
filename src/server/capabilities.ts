/**
 * 插件管理窗口的统一能力目录。
 *
 * A：可无负担拔插；B：可启停、拔插需核心契约；C：核心，不可拔插。
 * 这里只描述“是什么、怎么用、影响什么”，开关状态由 capability-store 提供。
 */

import { BUILTIN_UI_PLUGINS, CORE_PLUGINS, type UiPluginInfo } from "./ui-plugins.ts";

export type CapabilityLevel = "A" | "B" | "C";

export interface CapabilityEntry {
  id: string;
  label: string;
  level: CapabilityLevel;
  category: "界面" | "能力" | "核心" | "连接器" | "可选后端";
  description: string;
  usage: string;
  dataImpact: string;
  core: boolean;
  canEnable: boolean;
  canInstall: boolean;
  portability: "direct" | "partial" | "incompatible";
  note: string;
}

const UI_LEVEL: Record<string, CapabilityLevel> = {
  ui: "A",
  notifications: "A",
  files: "A",
  search: "A",
  trajectory: "A",
  approvals: "B",
  characters: "B",
  "character-config": "B",
  chat: "B",
  "context-view": "B",
  pages: "B",
  "plugin-market": "B",
};

const UI_USAGE: Record<string, string> = {
  ui: "主题、字号、快捷键与断线重连状态。",
  characters: "角色列表、新建、置顶、归档和删除。",
  "character-config": "编辑角色身份、标题、性格、模型与采样。",
  chat: "消息流、工具卡、Markdown、朗读与录音。",
  "plugin-market": "安装、启停、卸载外部插件与内置 bundle。",
  trajectory: "查看每轮原始请求、工具轮与耗时。",
  "context-view": "查看四块经验文档、摘要和原文定位。",
  approvals: "查看待批、Always allow 和审批审计。",
  notifications: "完成/审批提示音与后台任务通知。",
  pages: "指标、时策、后台任务和任务清单。",
  files: "文件树、编辑、上传下载、改动和 worktree。",
  search: "角色与消息全局搜索。",
};

function fromUi(plugin: UiPluginInfo): CapabilityEntry {
  const level = UI_LEVEL[plugin.id] ?? (plugin.core ? "C" : "A");
  const core = level === "C" || plugin.core === true;
  return {
    id: `ui:${plugin.id}`,
    label: plugin.label,
    level,
    category: core ? "核心" : "界面",
    description: plugin.description,
    usage: UI_USAGE[plugin.id] ?? "在界面中使用。",
    dataImpact: level === "A" ? "不写角色数据；停用/拔插不影响历史与经验文档。" : "涉及角色界面或核心数据，停用前需确认影响。",
    core,
    canEnable: !core,
    canInstall: level === "A",
    portability: plugin.portability,
    note: plugin.portability === "direct" ? "可直接兼容" : plugin.portability === "partial" ? "部分兼容" : "涉及核心",
  };
}

const EXTRA: CapabilityEntry[] = [
  {
    id: "cap:markdown",
    label: "Markdown 渲染",
    level: "A",
    category: "能力",
    description: "消息正文的 Markdown 解析与 DOM 渲染。",
    usage: "所有助手消息自动使用；修改后可用 npm run build:markdown 重建。",
    dataImpact: "不写角色数据；渲染器失败只影响显示。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "direct",
    note: "UI 资源",
  },
  {
    id: "cap:web",
    label: "Web 抓取 / 搜索",
    level: "A",
    category: "能力",
    description: "web_fetch 与 web_search，抓取网页或搜索资料。",
    usage: "需要时由模型调用 web_fetch / web_search；搜索需配置 BRAVE_API_KEY。",
    dataImpact: "不写角色数据；结果只进本轮工具历史。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "partial",
    note: "可选后端",
  },
  {
    id: "cap:browser",
    label: "浏览器",
    level: "A",
    category: "能力",
    description: "Playwright 浏览器操作与截图。",
    usage: "模型调用 browser_* 工具；自检场景优先用 preview_page 只读截图。",
    dataImpact: "截图写工作区；不写角色历史之外的数据。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "partial",
    note: "可选后端",
  },
  {
    id: "cap:cua",
    label: "电脑操作 CUA",
    level: "A",
    category: "能力",
    description: "Windows UIA/pyautogui 桌面操作。",
    usage: "模型调用 CUA 工具；需要桌面权限。",
    dataImpact: "可能改动桌面/文件；不写角色上下文。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "partial",
    note: "可选后端",
  },
  {
    id: "cap:office",
    label: "Office 预览",
    level: "A",
    category: "能力",
    description: "把资料库里的 docx/xlsx/pptx 转成 HTML 预览。",
    usage: "模型调用 library_preview；需要 LibreOffice 或 Python 边车。",
    dataImpact: "预览文件写在 workspace；不写角色历史。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "partial",
    note: "可选后端",
  },
  {
    id: "cap:feishu-notify",
    label: "飞书通知",
    level: "A",
    category: "连接器",
    description: "向飞书群机器人 webhook 发文本通知。",
    usage: "配置 FEISHU_WEBHOOK_URL 后，模型调用 feishu_notify。",
    dataImpact: "不写角色数据；只发外部消息。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "partial",
    note: "可选连接器",
  },
  {
    id: "cap:mcp",
    label: "MCP",
    level: "A",
    category: "能力",
    description: "连接 MCP server，发现并调用其工具。",
    usage: "在 MCP 配置中添加 stdio/HTTP server，工具自动登记。",
    dataImpact: "配置在 ui_state；不写角色历史。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "partial",
    note: "可选后端",
  },
  {
    id: "cap:skills",
    label: "Skills",
    level: "A",
    category: "能力",
    description: "发现 skills/ 下的 SKILL.md，按需加载全文。",
    usage: "模型调用 skill 工具；prompt 只列摘要。",
    dataImpact: "只读技能文件；不写角色历史。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "direct",
    note: "可选能力",
  },
  {
    id: "cap:subagent",
    label: "子代理",
    level: "A",
    category: "能力",
    description: "独立上下文跑子任务，只回传最终结果。",
    usage: "模型调用 spawn_subagent；最多 3 个并发。",
    dataImpact: "不写父角色历史；只产生工具结果。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "partial",
    note: "可选能力",
  },
  {
    id: "cap:media",
    label: "图片 / 视频生成",
    level: "A",
    category: "能力",
    description: "MiniMax 图片和视频生成工具。",
    usage: "模型调用媒体生成工具；需要配置 MiniMax 凭据。",
    dataImpact: "产物写资料库/工作区；不写角色历史。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "partial",
    note: "可选后端",
  },
  {
    id: "cap:voice",
    label: "语音 TTS / ASR",
    level: "A",
    category: "能力",
    description: "文本转语音与语音识别。",
    usage: "模型或界面调用语音能力；需要 MiniMax 凭据。",
    dataImpact: "音频落输出目录；不写角色历史。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "partial",
    note: "可选后端",
  },
  {
    id: "cap:i18n",
    label: "多语言资源",
    level: "A",
    category: "能力",
    description: "界面中英文资源与插件文案贡献。",
    usage: "设置里切换语言；插件注册 locale key。",
    dataImpact: "无角色数据影响。",
    core: false,
    canEnable: true,
    canInstall: true,
    portability: "direct",
    note: "UI 资源",
  },
  {
    id: "cap:shell",
    label: "Shell / 命令执行",
    level: "B",
    category: "能力",
    description: "execute_command 后台/同步命令执行。",
    usage: "需审批；只读命令可按策略免审批。",
    dataImpact: "可改工作区文件；安全策略属于核心。",
    core: false,
    canEnable: true,
    canInstall: false,
    portability: "incompatible",
    note: "需核心契约",
  },
  {
    id: "cap:fs",
    label: "文件写入 / patch",
    level: "B",
    category: "能力",
    description: "写文件、精确 patch、apply_patch、快照与版本守卫。",
    usage: "模型调用 write_file / patch_file / apply_patch；写入需审批。",
    dataImpact: "直接改工作区；版本/快照属于核心。",
    core: false,
    canEnable: true,
    canInstall: false,
    portability: "incompatible",
    note: "需核心契约",
  },
  {
    id: "cap:llm",
    label: "LLM 协议适配",
    level: "B",
    category: "核心",
    description: "OpenAI Chat / Responses / Anthropic 协议适配。",
    usage: "由 Yinao 按模型配置选择；模型切换在角色/设置里。",
    dataImpact: "影响所有模型请求；属于核心路径。",
    core: true,
    canEnable: true,
    canInstall: false,
    portability: "incompatible",
    note: "涉及核心",
  },
  {
    id: "cap:approval",
    label: "审批",
    level: "B",
    category: "核心",
    description: "工具审批、一次性提权、审计与监理。",
    usage: "写入/命令等动作触发；界面显示审批卡。",
    dataImpact: "审批记录/审计；安全策略属于核心。",
    core: true,
    canEnable: true,
    canInstall: false,
    portability: "incompatible",
    note: "涉及核心",
  },
  {
    id: "cap:jobs",
    label: "后台 Jobs",
    level: "B",
    category: "能力",
    description: "后台进程/函数任务、增量输出、终止、重启对账。",
    usage: "模型调用 background_task；或由时策/工具启动。",
    dataImpact: "jobs.json 持久任务与输出。",
    core: false,
    canEnable: true,
    canInstall: false,
    portability: "incompatible",
    note: "需核心契约",
  },
  {
    id: "cap:goal",
    label: "Goal / 任务清单",
    level: "B",
    category: "能力",
    description: "角色跨轮任务清单（todo/doing/done/blocked）。",
    usage: "模型调用 goal 工具；数据存角色 tasks.json。",
    dataImpact: "角色任务数据；删工具不删数据。",
    core: false,
    canEnable: true,
    canInstall: false,
    portability: "incompatible",
    note: "涉及角色数据",
  },
  {
    id: "cap:feishu-full",
    label: "完整飞书连接器",
    level: "B",
    category: "连接器",
    description: "lark-cli、账号登录、文档/表格/日历等完整飞书操作。",
    usage: "需要安装 lark-cli、链接应用并登录；当前未接入。",
    dataImpact: "外部账号与凭据；不写角色历史。",
    core: false,
    canEnable: true,
    canInstall: false,
    portability: "incompatible",
    note: "需额外运行时",
  },
  {
    id: "cap:plugin-manager",
    label: "插件管理器",
    level: "B",
    category: "核心",
    description: "安装/启停/卸载外部 bundle 与界面插件。",
    usage: "设置 → 插件管理；它是加载其他插件的内核。",
    dataImpact: "插件安状态与包目录；属于核心特权层。",
    core: true,
    canEnable: true,
    canInstall: false,
    portability: "incompatible",
    note: "涉及核心",
  },
  {
    id: "cap:character",
    label: "角色 / 角色宿主",
    level: "C",
    category: "核心",
    description: "角色目录、身份、生命周期、串行锁。",
    usage: "所有对话的持久单位；不通过插件开关操作。",
    dataImpact: "角色数据/历史全在这里。",
    core: true,
    canEnable: false,
    canInstall: false,
    portability: "incompatible",
    note: "核心",
  },
  {
    id: "cap:experience",
    label: "经验文档 / 四块上下文",
    level: "C",
    category: "核心",
    description: "模型上下文的唯一来源与四块结构。",
    usage: "每轮自动渲染；不通过插件开关操作。",
    dataImpact: "上下文核心。",
    core: true,
    canEnable: false,
    canInstall: false,
    portability: "incompatible",
    note: "核心",
  },
  {
    id: "cap:memory",
    label: "摘要金字塔 / 归档召回",
    level: "C",
    category: "核心",
    description: "历史只增不减，摘要金字塔、话题归档与回忆。",
    usage: "模型调用 archive/recall；阈值触发归档。",
    dataImpact: "角色记忆核心。",
    core: true,
    canEnable: false,
    canInstall: false,
    portability: "incompatible",
    note: "核心",
  },
  {
    id: "cap:yinao",
    label: "义脑 Yinao",
    level: "C",
    category: "核心",
    description: "模型注册、能力协商、路由、usage、换脑。",
    usage: "由角色配置和模型设置驱动。",
    dataImpact: "模型调用核心。",
    core: true,
    canEnable: false,
    canInstall: false,
    portability: "incompatible",
    note: "核心",
  },
  {
    id: "cap:weaver",
    label: "思绪编织 Weaver",
    level: "C",
    category: "核心",
    description: "一轮工作如何从经验文档织出来，工具循环与中止。",
    usage: "每轮自动执行；不通过插件开关操作。",
    dataImpact: "回合主路径。",
    core: true,
    canEnable: false,
    canInstall: false,
    portability: "incompatible",
    note: "核心",
  },
  {
    id: "cap:turn-journal",
    label: "回合日志 / 恢复",
    level: "C",
    category: "核心",
    description: "CharacterTurnJournal 记录未完成回合并恢复。",
    usage: "崩溃/重启时自动恢复；无用户开关。",
    dataImpact: "角色连续性。",
    core: true,
    canEnable: false,
    canInstall: false,
    portability: "incompatible",
    note: "核心",
  },
  {
    id: "cap:shice",
    label: "时策",
    level: "C",
    category: "核心",
    description: "语义时策：绝对时间戳、第几项、错过、补发。",
    usage: "模型调用 shice_* 工具注册；到点触发完整回合。",
    dataImpact: "时策任务数据与角色回合。",
    core: true,
    canEnable: false,
    canInstall: false,
    portability: "incompatible",
    note: "核心",
  },
];

export function capabilityCatalog(): CapabilityEntry[] {
  const ui = [...BUILTIN_UI_PLUGINS, ...CORE_PLUGINS].map(fromUi);
  // 这些核心边界已经由 CORE_PLUGINS 展示，避免同一能力在窗口里出现两次。
  const coveredByCore = new Set([
    "cap:character",
    "cap:experience",
    "cap:yinao",
    "cap:weaver",
    "cap:shice",
    "cap:llm",
  ]);
  // 完整飞书目前没有运行时；不能给一个假开关，等接入后再出现。
  const deferred = new Set(["cap:feishu-full"]);
  return [...ui, ...EXTRA.filter((entry) => !coveredByCore.has(entry.id) && !deferred.has(entry.id))];
}

/** 工具名 → 能力 id。未列出的工具属于核心常驻工具，不受插件开关影响。 */
export function capabilityForTool(toolName: string): string | undefined {
  if (toolName === "web_fetch" || toolName === "web_search") return "cap:web";
  if (toolName.startsWith("browser_") || toolName === "preview_page") return "cap:browser";
  if (toolName.startsWith("computer_")) return "cap:cua";
  if (toolName === "library_preview") return "cap:office";
  if (toolName === "feishu_notify") return "cap:feishu-notify";
  if (toolName.startsWith("mcp_")) return "cap:mcp";
  if (toolName === "skill") return "cap:skills";
  if (toolName === "spawn_subagent") return "cap:subagent";
  if (
    toolName === "image_generate" ||
    toolName === "image_edit" ||
    toolName === "video_generate" ||
    toolName === "image_enhance_prompt" ||
    toolName === "video_enhance_prompt"
  ) return "cap:media";
  if (
    toolName === "tts_speak" ||
    toolName === "transcribe" ||
    toolName.startsWith("voice_")
  ) return "cap:voice";
  if (toolName === "execute_command") return "cap:shell";
  if (
    toolName === "write_file" ||
    toolName === "patch_file" ||
    toolName === "apply_patch" ||
    toolName === "format_file" ||
    toolName === "restore_file"
  ) return "cap:fs";
  if (toolName === "goal") return "cap:goal";
  if (toolName === "background_task") return "cap:jobs";
  if (toolName === "request_escalation") return "cap:approval";
  if (toolName === "prefix_complete" || toolName === "fim_complete") return "cap:llm";
  return undefined;
}
