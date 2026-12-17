/**
 * 内置界面插件清单（src/server/static/plugins/*.js）。
 *
 * 这些不是插件市场里的可安装包，而是随仓库发布、由 index.html 直接加载的界面插件；
 * 它们的启停状态存在浏览器 localStorage，由 shell 在启动时应用。
 *
 * 每条还标了两件事，用来判断能不能搬去另一个宿主（DSH）：
 * - `portability`：这段界面依赖多少宿主私有的东西。direct = 只靠 slot / locale /
 *   webServer / tools 这类标准契约；partial = 能用，但数据或服务要换一套；
 *   incompatible = 长在佳递叶思的核心上（角色、四块经验文档、时策、额度、设置本体）。
 * - `touchesCore`：是否读佳递叶思的核心数据。
 */

export type UiPluginPortability = "direct" | "partial" | "incompatible";

export interface UiPluginInfo {
  id: string;
  label: string;
  description: string;
  /** 核心插件不允许关（关了就回不到设置页）。 */
  core?: boolean;
  /** 搬到另一个宿主的难度。 */
  portability: UiPluginPortability;
  /** 是否依赖佳递叶思的核心数据。 */
  touchesCore: boolean;
}

export const BUILTIN_UI_PLUGINS: UiPluginInfo[] = [
  { id: "ui", label: "界面增强", description: "主题、快捷键、断线重连状态", portability: "partial", touchesCore: true },
  { id: "characters", label: "角色列表", description: "角色列表、新建、置顶、归档、删除", portability: "incompatible", touchesCore: true },
  { id: "character-config", label: "角色档案", description: "标题、性格、身份正文、模型与采样", portability: "incompatible", touchesCore: true },
  { id: "chat", label: "对话", description: "消息流、Markdown、工具卡、朗读、录音", portability: "incompatible", touchesCore: true },
  { id: "plugin-market", label: "插件市场", description: "本地/远端插件安装与启停", portability: "incompatible", touchesCore: true },
  { id: "trajectory", label: "轨迹", description: "原始请求、工具轮与耗时", portability: "partial", touchesCore: true },
  { id: "context-view", label: "上下文查看", description: "四块文档、摘要与原文定位", portability: "incompatible", touchesCore: true },
  { id: "approvals", label: "审批", description: "待批列表、Always allow、审计", portability: "partial", touchesCore: true },
  { id: "notifications", label: "提示音", description: "完成/审批提示音与后台任务通知", portability: "partial", touchesCore: false },
  { id: "pages", label: "指标/时策/任务", description: "指标、时策、后台任务、任务清单", portability: "incompatible", touchesCore: true },
  { id: "files", label: "文件", description: "文件树、编辑、上传下载、改动与 worktree", portability: "partial", touchesCore: false },
  { id: "search", label: "搜索", description: "角色与消息全局搜索", portability: "partial", touchesCore: true },
];

/**
 * 内核插件：和界面插件一起展示，但没有拔插按钮——它们编译在身体里，
 * 只能随整份代码库一起替换。
 */
export const CORE_PLUGINS: UiPluginInfo[] = [
  { id: "settings", label: "设置", description: "所有设置分区的入口，关闭后就没有设置页", core: true, portability: "incompatible", touchesCore: true },
  { id: "ipu", label: "模型接口", description: "ipu 契约与 Chat/Responses/Anthropic 协议适配", core: true, portability: "incompatible", touchesCore: true },
  { id: "yinao", label: "义脑运行时", description: "模型档案、能力协商、协议注册与实例缓存", core: true, portability: "incompatible", touchesCore: true },
  { id: "experience", label: "经验文档", description: "四块上下文、摘要金字塔、归档与召回", core: true, portability: "incompatible", touchesCore: true },
  { id: "weaver", label: "工具循环", description: "Weaver：工具轮、搜索、子代理与取消", core: true, portability: "incompatible", touchesCore: true },
  { id: "host", label: "角色宿主", description: "角色生命周期、串行锁、审批与巡检", core: true, portability: "incompatible", touchesCore: true },
  { id: "tools", label: "工具注册表", description: "文件/git/开发/生成/语音等工具面", core: true, portability: "incompatible", touchesCore: true },
  { id: "shice", label: "时策调度", description: "绝对时间戳触发、错过补偿与落盘", core: true, portability: "incompatible", touchesCore: true },
  { id: "server", label: "HTTP 与界面壳", description: "HTTP/SSE 路由、静态页与插件壳", core: true, portability: "incompatible", touchesCore: true },
];

const PORTABILITY_NOTE: Record<UiPluginPortability, string> = {
  direct: "可直接兼容",
  partial: "部分兼容",
  incompatible: "涉及核心",
};

/** 给插件列表加一行中文备注，例如「部分兼容 · 涉及核心」。 */
export function uiPluginNote(plugin: UiPluginInfo): string {
  const parts = [PORTABILITY_NOTE[plugin.portability]];
  if (plugin.touchesCore && plugin.portability !== "incompatible") parts.push("涉及核心");
  return parts.join(" · ");
}
