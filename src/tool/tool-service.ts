/**
 * 工具服务：把"某个角色调用某个工具"变成一次上下文内的调用。
 *
 * 角色与服务的对应关系由宿主提供；这里只做路由与上下文打包。
 */

import { classifyError } from "../common/errors.ts";
import type { ExperienceService } from "../plugins/experience-plugin.ts";
import type { RuntimeCapability, ToolRegistry, ToolResult, ToolSummary } from "./registry.ts";
import { accessOfTool, presetAllows } from "./access.ts";
import type { ToolAccess } from "./access.ts";
import { activeToolGroups, groupOf, isToolEnabled, TOOL_GROUPS } from "./catalog.ts";

export interface ToolService {
  list(characterName: string): ToolSummary[];
  /** 常驻工具：只来自默认分组，固定进请求的 tools 字段。 */
  resident(characterName: string): ToolSummary[];
  /** 临时加载的工具：定义进块 2（消息尾部），不进 tools 字段。 */
  extra(characterName: string): ToolSummary[];
  /** 工具类别：哪些已加载（进 tools 字段）、哪些可加载（只出现在块 2 文本里）。 */
  groups(characterName: string): ToolGroupState[];
  invoke(
    characterName: string,
    toolName: string,
    args: Record<string, unknown>,
    emit?: (event: import("../weaver/tool-loop.ts").ToolLoopEvent) => void,
    signal?: AbortSignal,
    callId?: string,
  ): Promise<ToolResult>;
}

export interface ToolGroupState {
  id: string;
  label: string;
  hint: string;
  count: number;
  loaded: boolean;
}

export interface ToolServiceOptions {
  experienceOf: (name: string) => ExperienceService;
  registry: ToolRegistry;
  /** 长尾工具是否放消息尾部（默认 true）；false 时 load_tools 仍进 tools 字段。 */
  toolTail?: boolean;
  /** 让角色能改自己的运行参数；没给就没有 update_runtime。 */
  runtimeFor?: (name: string) => RuntimeCapability;
  /** 当前生效的权限预设；默认 workspace-write。 */
  permissionPresetFor?: (name: string) => string;
  /** 工具访问分类；默认用 access.ts 的全量表。 */
  accessOf?: (toolName: string, args?: Record<string, unknown>) => ToolAccess;
}

const RETRYABLE_READ_TOOLS = new Set([
  "read_file",
  "get_directory_tree",
  "search_in_path",
  "search_in_content",
  "git_status",
  "git_diff",
  "symbol_search",
  "dependency_graph",
  "style_check",
]);

/** 只读工具遇到网络/超时类失败才重试；写操作与业务失败一律不重试。 */
export function shouldRetryTool(toolName: string, text: string): boolean {
  return RETRYABLE_READ_TOOLS.has(toolName) && classifyError(text).retryable;
}

export function createToolService(options: ToolServiceOptions): ToolService {
  /** 每角色额外加载的工具组：只在本进程内有效，重启回到默认分组。 */
  const extraGroups = new Map<string, Set<string>>();
  function groupsFor(characterName: string): Set<string> {
    const defaults = activeToolGroups();
    const extra = extraGroups.get(characterName);
    return extra ? new Set([...defaults, ...extra]) : defaults;
  }
  const toolTail = options.toolTail !== false;
  const loadToolsSummary = (mode: boolean) => ({
    name: "load_tools",
    description: mode
      ? "按类别加载长尾工具。加载后定义会出现在块 2「临时工具定义」里（不占 tools 字段，避免整段缓存失效），下一轮起可直接调用：按块 2 的格式输出文本工具调用，不要用 execute_command 等常驻工具代替。可用类别见块 2「可加载」。"
      : "按类别加载工具。加载后从下一轮起进入 tools 字段，可直接原生调用。可用类别见块 2「可加载」。",
    parameters: {
      categories: {
        type: "array" as const,
        required: true,
        description: "要加载的类别 id，例如 [\"git\",\"media\"]",
      },
    },
  });
  const summarize = (characterName: string, groups: Set<string>, includeLoadTools: boolean): ToolSummary[] => {
    const tools = options.registry.list()
      .filter((tool) => isToolEnabled(tool.name, groups))
      .map((tool) => {
        if (!mayNeedApproval(tool.name)) return tool;
        return {
          ...tool,
          parameters: {
            ...tool.parameters,
            _why: {
              type: "string" as const,
              description: "可选：一句话说明为什么要做这件事、会影响什么；只显示在审批卡上，不会传给工具本身。",
            },
          },
        };
      });
    if (includeLoadTools && !tools.some((tool) => tool.name === "load_tools")) {
      tools.push(loadToolsSummary(toolTail));
    }
    return tools;
  };
  return {
    groups(characterName: string) {
      const enabled = groupsFor(characterName);
      const names = options.registry.list().map((tool) => tool.name);
      return TOOL_GROUPS
        .map((group) => ({
          id: group.id,
          label: group.label,
          hint: group.hint,
          count: names.filter((name) => groupOf(name).id === group.id).length,
          loaded: enabled.has(group.id),
        }))
        .filter((group) => group.count > 0);
    },
    // 只有可能触发审批的工具才声明 `_why`，避免给 100 多个工具都加参数、白耗 schema。
    list: (name) => summarize(name, groupsFor(name), true),
    resident: (name) => summarize(name, activeToolGroups(), true),
    extra(characterName) {
      const defaults = activeToolGroups();
      const extra = [...(extraGroups.get(characterName) ?? [])].filter((id) => !defaults.has(id));
      return summarize(characterName, new Set(extra), false);
    },
    async invoke(characterName, toolName, args, emit, signal, callId) {
      if (toolName === "load_tools") {
        const requested = Array.isArray(args.categories) ? args.categories.map(String) : [];
        const known = new Map(TOOL_GROUPS.map((group) => [group.id, group]));
        const unknown = requested.filter((id) => !known.has(id));
        if (unknown.length > 0) {
          return {
            ok: false,
            text: `未知类别：${unknown.join("、")}。可用类别：${[...known.keys()].join("、")}`,
          };
        }
        const extra = extraGroups.get(characterName) ?? new Set<string>();
        const fresh: string[] = [];
        for (const id of requested) {
          if (!extra.has(id)) fresh.push(id);
          extra.add(id);
        }
        extraGroups.set(characterName, extra);
        if (fresh.length === 0) return { ok: true, text: "这些类别已经加载，无需重复操作。" };
        const lines = fresh.map((id) => {
          const group = known.get(id)!;
          const names = options.registry.list()
            .filter((tool) => isToolEnabled(tool.name, new Set([id])))
            .map((tool) => tool.name);
          return `- ${group.label}（${names.length}）：${names.join("、")}`;
        });
        return {
          ok: true,
          text: (toolTail
            ? [
                "已加载（下一轮起定义出现在块 2「临时工具定义」）。",
                "下一轮请直接输出文本工具调用，不要用 execute_command 等常驻工具代替。",
              ]
            : ["已加载（下一轮起这些工具进入 tools 字段，直接原生调用即可）。"]).concat(lines).join("\n"),
        };
      }
      // `_why` 是给审批卡看的说明，不是工具参数：剥掉再校验，避免"多余参数"报错。
      const forwarded: Record<string, unknown> = { ...args };
      delete forwarded._why;
      const preset = options.permissionPresetFor?.(characterName) ?? "workspace-write";
      const access = (options.accessOf ?? accessOfTool)(toolName, forwarded);
      if (!presetAllows(preset, access)) {
        const label = access === "read" ? "只读" : access === "write" ? "写入" : "执行命令";
        return {
          ok: false,
          text: `权限预设 ${preset} 不允许${label}类工具 ${toolName}。如确需执行，可调用 request_escalation 提交一次性提权（只对本次生效）。`,
        };
      }
      let experience: ExperienceService;
      try {
        experience = options.experienceOf(characterName);
      } catch (error) {
        return { ok: false, text: `角色不可用：${error instanceof Error ? error.message : String(error)}` };
      }
      const runtime = options.runtimeFor?.(characterName);
      const context = {
        characterName,
        ...(typeof args._why === "string" && args._why.trim().length > 0 ? { why: args._why.trim() } : {}),
        ...(callId ? { callId } : {}),
        experience,
        ...(runtime ? { runtime } : {}),
        ...(emit ? { emit } : {}),
        ...(signal ? { signal } : {}),
      };
      const result = await options.registry.invoke(toolName, context, forwarded);
      if (!result.ok && shouldRetryTool(toolName, result.text)) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return options.registry.invoke(toolName, context, forwarded);
      }
      return result;
    },
  };
}

/** 这些工具可能走审批；只有它们需要 `_why`。 */
function mayNeedApproval(toolName: string): boolean {
  return /^(write_file|patch_file|format_file|restore_file|execute_command|typecheck|background_task|request_escalation|git_|plugin_|image_|video_|voice_|tts|asr)/.test(toolName);
}
