/**
 * 工具分组：控制哪些工具进入请求的 tools 字段和系统提示词。
 *
 * P0 = 旧佳递叶思内置，永久开启；
 * P1 = 通用增强，默认开启；
 * P2 = 场景类别，默认关闭，需要时通过 JARDIAS_TOOL_GROUPS 或后续的加载机制开启；
 * P3 = 低频/特殊，默认关闭。
 */
export type ToolTier = 0 | 1 | 2 | 3;

export interface ToolGroup {
  id: string;
  label: string;
  tier: ToolTier;
  /** 工具名精确匹配；与 pattern 二选一。 */
  names?: readonly string[];
  /** 工具名前缀/正则匹配。 */
  pattern?: RegExp;
  /** 给模型看的一句话场景说明。 */
  hint: string;
}

const CORE = [
  "read_file", "write_file", "get_directory_tree", "search_in_path", "search_in_content",
  "preview_page",
  "update_runtime", "update_identity", "summarize_conversation", "archive_recent_talk", "recall_topic",
  "create_character", "list_characters", "send_to_character",
  "shice_schedule_add", "shice_schedule_list", "shice_schedule_cancel",
  "execute_command", "web_fetch", "web_search", "load_tools",
] as const;

const COMMON = [
  "patch_file", "format_file", "restore_file", "read_image",
  "symbol_search", "dependency_graph", "style_check",
  "run_tests", "typecheck", "report_work", "goal",
  "ask_user", "request_escalation", "delivery",
  "background_task",
] as const;

export const TOOL_GROUPS: readonly ToolGroup[] = [
  { id: "core", label: "核心", tier: 0, names: CORE, hint: "文件、记忆、角色、时策、执行、网络" },
  { id: "common", label: "通用增强", tier: 1, names: COMMON, hint: "文件编辑、开发流程、交互与后台任务" },
  { id: "git", label: "Git操作", tier: 2, pattern: /^git_/, hint: "当前目录是 git 仓库时：状态、diff、分支、提交、worktree" },
  { id: "media", label: "音画能力", tier: 2, pattern: /^(image_|video_|tts_|transcribe|voice_)/, hint: "图片/视频生成、语音合成与转写" },
  { id: "library", label: "外部文档解析检索", tier: 2, pattern: /^(library_|office_)/, hint: "按 id 检索资料库、读文档、Office 预览" },
  { id: "browser", label: "浏览器操作", tier: 2, pattern: /^browser_/, hint: "打开页面、快照、截图、点击、输入" },
  { id: "computer", label: "电脑操作", tier: 2, pattern: /^computer_/, hint: "操作真实桌面窗口" },
  { id: "spawn", label: "临时工", tier: 3, names: ["spawn_subagent"], hint: "开子代理干脏活，只要结果" },
  { id: "skill", label: "技能", tier: 3, names: ["skill"], hint: "按需加载技能说明" },
  { id: "plugin", label: "插件", tier: 2, pattern: /^plugin_/, hint: "安装、卸载、启停、市场检索" },
  { id: "mcp", label: "MCP", tier: 2, pattern: /^mcp_/, names: ["mcp", "mcp_call"], hint: "外部 MCP 服务" },
  { id: "feishu", label: "IM", tier: 3, names: ["feishu_notify"], hint: "发飞书群通知" },
  { id: "model", label: "模型特殊能力", tier: 3, names: ["prefix_complete", "fim_complete"], hint: "前缀续写、FIM" },
] as const;

const byName = new Map<string, ToolGroup>();
for (const group of TOOL_GROUPS) {
  for (const name of group.names ?? []) byName.set(name, group);
}

/** 未知工具按核心处理，保证新加的工具不会因为忘了登记就消失。 */
export function groupOf(toolName: string): ToolGroup {
  const exact = byName.get(toolName);
  if (exact) return exact;
  for (const group of TOOL_GROUPS) {
    if (group.pattern?.test(toolName)) return group;
  }
  return TOOL_GROUPS[0]!;
}

/**
 * 生效的组：默认 core + common。
 * 环境变量 JARDIAS_TOOL_GROUPS 覆盖，逗号分隔；`all` 表示全部。
 */
export function activeToolGroups(environment: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = environment.JARDIAS_TOOL_GROUPS?.trim();
  if (!raw) return new Set(["core", "common"]);
  if (raw === "all") return new Set(TOOL_GROUPS.map((group) => group.id));
  return new Set(raw.split(",").map((item) => item.trim()).filter(Boolean));
}

export function isToolEnabled(toolName: string, groups: Set<string> = activeToolGroups()): boolean {
  return groups.has(groupOf(toolName).id);
}

/** 块 2 用的工具清单：按组聚合，并标明可用/未加载。 */
export function groupTools(
  toolNames: readonly string[],
  groups: Set<string> = activeToolGroups(),
): Array<{ group: ToolGroup; tools: string[]; loaded: boolean }> {
  const result: Array<{ group: ToolGroup; tools: string[]; loaded: boolean }> = [];
  for (const group of TOOL_GROUPS) {
    const tools = toolNames.filter((name) => groupOf(name).id === group.id);
    if (tools.length === 0) continue;
    result.push({ group, tools, loaded: groups.has(group.id) });
  }
  return result;
}

/**
 * 常驻工具的**功能域**：只用于经验文档的排版，不参与加载与权限判断。
 *
 * 为什么另起一张表：`TOOL_GROUPS` 是 `load_tools` 的加载类别（tier 决定常驻/可加载），
 * 拆细会破坏 `load_tools(["core"])` 这种语义；而文档给人看时，44 个常驻工具挤在两个组里
 * 根本没法读。两张表各管一件事。
 *
 * 顺序即文档里的顺序；不在表里的工具落到「其他」。
 */
export interface ResidentDomain {
  id: string;
  label: string;
  hint: string;
  names: readonly string[];
}

export const RESIDENT_DOMAINS: readonly ResidentDomain[] = [
  {
    id: "memory",
    label: "经验管理",
    hint: "时间线摘要、按话题归档、回忆",
    names: ["summarize_conversation", "archive_recent_talk", "recall_topic"],
  },
  {
    id: "self",
    label: "自我手术",
    hint: "改身份、改运行时、加载临时工具",
    names: ["update_identity", "update_runtime", "load_tools"],
  },
  {
    id: "characters",
    label: "角色协作",
    hint: "建角色、给角色发消息、把活交给监理审",
    names: ["list_characters", "create_character", "send_to_character", "report_work"],
  },
  {
    id: "schedule",
    label: "时策任务",
    hint: "跨轮待办清单、定时任务",
    names: ["goal", "shice_schedule_add", "shice_schedule_list", "shice_schedule_cancel"],
  },
  {
    id: "files",
    label: "文件读写（涉及审批）",
    hint: "读写改文件、遍历目录、全文检索、看图",
    names: [
      "read_file",
      "write_file",
      "patch_file",
      "format_file",
      "restore_file",
      "get_directory_tree",
      "search_in_path",
      "search_in_content",
      "read_image",
    ],
  },
  {
    id: "execution",
    label: "执行与验证",
    hint: "跑命令与后台任务、跑测试、类型/风格检查、符号与依赖",
    names: [
      "execute_command",
      "background_task",
      "run_tests",
      "typecheck",
      "style_check",
      "symbol_search",
      "dependency_graph",
    ],
  },
  {
    id: "network",
    label: "网络",
    hint: "抓网页、搜资料",
    names: ["web_fetch", "web_search"],
  },
  {
    id: "approval",
    label: "请示审批",
    hint: "问用户、申请提权、登记交付物",
    names: ["ask_user", "request_escalation", "delivery"],
  },
] as const;

const DOMAIN_BY_NAME = new Map<string, ResidentDomain>();
for (const domain of RESIDENT_DOMAINS) {
  for (const name of domain.names) DOMAIN_BY_NAME.set(name, domain);
}

const OTHER_DOMAIN: ResidentDomain = { id: "other", label: "其他", hint: "未归类的常驻工具", names: [] };

/** 常驻工具 → 功能域；没登记的落「其他」，保证文档里不会漏工具。 */
export function domainOf(toolName: string): ResidentDomain {
  return DOMAIN_BY_NAME.get(toolName) ?? OTHER_DOMAIN;
}
