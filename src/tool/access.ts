/**
 * 工具访问分类：给权限预设用。
 *
 * 分类是显式的，不按工具名做前缀猜测——新增工具忘了登记时默认按 write 处理，
 * 宁可多拦一次，也不让 read-only 模式漏掉写操作。
 */

export type ToolAccess = "read" | "write" | "execute";

const READ_TOOLS = new Set([
  "list_characters",
  "get_directory_tree",
  "read_file",
  "search_in_path",
  "search_in_content",
  "style_check",
  "symbol_search",
  "dependency_graph",
  "git_status",
  "git_diff",
  "git_log",
  "git_blame",
  "library_search",
  "library_read",
  "library_preview",
  "browser_snapshot",
  "browser_screenshot",
  "browser_scroll",
  "browser_wait",
  "preview_page",
  "computer_screenshot",
  "computer_windows",
  "computer_ax",
  "shice_schedule_list",
  "recall_topic",
  "web_search",
  "web_fetch",
  "request_escalation",
  "delivery",
  "skill",
  "mcp_call",
  "read_image",
  "prefix_complete",
  "fim_complete",
  "plugin_market_search",
  "plugin_list",
]);

const EXECUTE_TOOLS = new Set([
  "execute_command",
  "run_tests",
  "typecheck",
  "background_task",
  "browser_open",
  "browser_click",
  "browser_type",
  "browser_press",
  "browser_hover",
  "browser_drag",
  "browser_select",
  "browser_upload",
  "browser_close",
  "computer_activate",
  "computer_click",
  "computer_click_element",
  "computer_key",
  "computer_type",
  "computer_type_element",
  "spawn_subagent",
]);

/**
 * 合并工具里哪些 action 只读。
 *
 * 工具按 action 合成一个入口后，不能整条按最重的那个动作算——否则 read-only 预设
 * 连"看一眼任务清单"都会被拒。这里只登记确定无副作用的分支。
 */
const READ_ACTIONS: Record<string, readonly string[]> = {
  goal: ["list"],
  background_task: ["list", "output"],
  git_branch: ["list"],
  git_worktree: ["list"],
  mcp: ["list", "tools"],
};

export function accessOfTool(toolName: string, args?: Record<string, unknown>): ToolAccess {
  if (READ_TOOLS.has(toolName)) return "read";
  const readActions = READ_ACTIONS[toolName];
  if (readActions && typeof args?.action === "string" && readActions.includes(args.action)) return "read";
  if (EXECUTE_TOOLS.has(toolName)) return "execute";
  return "write";
}

/** 权限预设能做什么：read-only 只读，workspace-write 读写与命令，danger 全放。 */
export function presetAllows(preset: string, access: ToolAccess): boolean {
  if (preset === "read-only") return access === "read";
  if (preset === "danger") return true;
  return true;
}
