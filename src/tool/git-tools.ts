/**
 * git 工具：只读的状态/差异，以及开发循环需要的 worktree、提交与测试。
 *
 * 写操作（worktree、commit）与执行动作（跑测试）都先提交审批；
 * 宿主给了代批策略时由监理自动放行，没给就需要人来批。
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { Clock } from "../common/clock.ts";
import type { ApprovalGateway } from "./approval.ts";
import { approvalSubmittedText, runWithApproval } from "./approval.ts";
import type { ToolContext, ToolDefinition, ToolResult } from "./registry.ts";
import { resolveInsideRoot, rootPath } from "./workspace.ts";
import type { RootDirectory } from "./workspace.ts";

const MAX_OUTPUT_BYTES = 40_000;

export interface GitToolOptions {
  rootDirectory: RootDirectory;
  timeoutMilliseconds?: number;
  /** 给了就要求审批；没给直接执行（测试或明确授权时）。 */
  approval?: ApprovalGateway;
  clock?: Clock;
}

function runGit(options: GitToolOptions, args: string[]): string {
  try {
    const output = execFileSync("git", args, {
      cwd: rootPath(options.rootDirectory),
      encoding: "utf8",
      timeout: options.timeoutMilliseconds ?? 10_000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return output.trim();
  } catch (error) {
    const failed = error as { stderr?: string; message?: string; killed?: boolean };
    if (failed.killed) throw new Error("git 命令超时");
    const stderr = (failed.stderr ?? "").trim();
    const code = (error as { code?: string }).code ?? "";
    const suffix = code.length > 0 ? `（${code}）` : "";
    throw new Error(
      `${stderr.length > 0 ? stderr : (failed.message ?? "git 命令失败")}${suffix}（cwd=${rootPath(options.rootDirectory)}）`,
    );
  }
}

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT_BYTES) return text;
  return `${text.slice(0, MAX_OUTPUT_BYTES)}\n…（已截断）`;
}

export function createGitTools(options: GitToolOptions): ToolDefinition[] {
  const recordName = ["-c", "user.name=Jardias3", "-c", "user.email=jardias3@local"];

  async function gated(
    context: ToolContext,
    input: { toolName: string; summary: string; execute: () => Promise<ToolResult> },
  ): Promise<ToolResult> {
    if (!options.approval || !options.clock) return input.execute();
    const approvalInput = {
      characterName: context.characterName,
      toolName: input.toolName,
      summary: input.summary,
      execute: input.execute,
    };
    if (options.approval.blocking) {
      return runWithApproval(options.approval, approvalInput, options.clock.now());
    }
    const record = options.approval.submit(approvalInput, options.clock.now());
    const settled = await options.approval.delegate(record.id);
    if (settled.status === "approved") {
      return { ok: true, text: `${settled.result?.text ?? "已执行"}（${settled.approver} 代批，审批项 ${settled.id}）` };
    }
    return { ok: true, text: approvalSubmittedText(record) };
  }

  const gitStatus: ToolDefinition = {
    name: "git_status",
    description: "查看工作区的 git 状态（当前分支与改动文件）。",
    concurrencySafe: true,
    parameters: {},
    async invoke() {
      const output = runGit(options, ["status", "--short", "--branch"]);
      return { ok: true, text: output.length > 0 ? truncate(output) : "工作区干净，没有改动。" };
    },
  };

  const gitDiff: ToolDefinition = {
    name: "git_diff",
    description: "查看工作区的改动差异；可指定相对路径只看某个文件。",
    concurrencySafe: true,
    parameters: {
      path: { type: "string", description: "相对工作区的路径，省略则看全部" },
    },
    async invoke(_context, args) {
      const extra = typeof args.path === "string" ? [resolveInsideRoot(rootPath(options.rootDirectory), args.path)] : [];
      const output = runGit(options, ["diff", ...extra]);
      return { ok: true, text: output.length > 0 ? truncate(output) : "没有未提交的差异。" };
    },
  };

  const gitWorktree: ToolDefinition = {
    name: "git_worktree",
    description: [
      "多工作区（git worktree）操作，用 action 区分：",
      "- add：在指定路径检出独立分支，主仓库不动，适合多分支并行开发；",
      "- list：列出所有 worktree；",
      "- remove：移除一个 worktree（force），分支保留。",
    ].join("\n"),
    parameters: {
      action: { type: "string", required: true, description: "add / list / remove" },
      path: { type: "string", description: "add / remove 用：工作区相对路径，例如 bodies/experiment-1" },
      branch: { type: "string", description: "add 用：新分支名，例如 exp/experiment-1" },
      base: { type: "string", description: "add 用：基于哪个引用创建，默认 HEAD" },
    },
    async invoke(context, args) {
      const action = String(args.action ?? "").trim();
      if (action === "list") {
        try {
          const output = runGit(options, ["worktree", "list", "--porcelain"]);
          const entries = output
            .split(/\r?\n\r?\n/)
            .filter((block) => block.trim().length > 0)
            .map((block) => {
              const lines = block.split(/\r?\n/);
              const entryPath = lines.find((line) => line.startsWith("worktree "))?.slice(9) ?? "";
              const entryBranch = lines.find((line) => line.startsWith("branch "))?.slice(7) ?? "(detached)";
              return `${entryPath}｜${entryBranch}`;
            });
          return { ok: true, text: entries.length > 0 ? entries.join("\n") : "没有 worktree。" };
        } catch (error) {
          return { ok: false, text: `[ERR] ${error instanceof Error ? error.message : String(error)}` };
        }
      }
      if (action === "add") {
        const branch = String(args.branch ?? "").trim();
        if (!/^[\w./-]+$/.test(branch)) return { ok: false, text: "[ERR] 分支名不合法。" };
        const target = resolveInsideRoot(rootPath(options.rootDirectory), String(args.path ?? ""));
        if (existsSync(target)) return { ok: false, text: `[ERR] 路径已存在：${String(args.path)}` };
        const base = typeof args.base === "string" && args.base.length > 0 ? args.base : "HEAD";
        return gated(context, {
          toolName: "git_worktree",
          summary: `创建工作区 ${String(args.path)}（分支 ${branch}，基于 ${base}）`,
          execute: async () => {
            try {
              runGit(options, ["worktree", "add", "-b", branch, target, base]);
              return { ok: true, text: `[OK] 已创建工作区 ${String(args.path)}，分支 ${branch}` };
            } catch (error) {
              return { ok: false, text: `[ERR] ${error instanceof Error ? error.message : String(error)}` };
            }
          },
        });
      }
      if (action === "remove") {
        const target = resolveInsideRoot(rootPath(options.rootDirectory), String(args.path ?? ""));
        return gated(context, {
          toolName: "git_worktree",
          summary: `移除工作区 ${String(args.path)}`,
          execute: async () => {
            try {
              runGit(options, ["worktree", "remove", "--force", target]);
              return { ok: true, text: `[OK] 已移除 ${String(args.path)}` };
            } catch (error) {
              return { ok: false, text: `[ERR] ${error instanceof Error ? error.message : String(error)}` };
            }
          },
        });
      }
      return { ok: false, text: `action 只能是 add / list / remove，收到 ${action || "空"}。` };
    },
  };

  const gitCommit: ToolDefinition = {
    name: "git_commit",
    description: "把工作区的全部改动提交到当前分支。提交信息要写清做了什么与验证方式。",
    parameters: {
      message: { type: "string", required: true, description: "提交信息" },
    },
    async invoke(context, args) {
      const message = String(args.message ?? "").trim();
      if (message.length === 0) return { ok: false, text: "[ERR] 提交信息不能为空。" };
      return gated(context, {
        toolName: "git_commit",
        summary: `提交改动：${message.split("\n")[0]}`,
        execute: async () => {
          try {
            runGit(options, ["add", "-A"]);
            const output = runGit(options, [...recordName, "commit", "-m", message]);
            const firstLine = output.split(/\r?\n/)[0] ?? "";
            return { ok: true, text: `[OK] 已提交：${firstLine}` };
          } catch (error) {
            return { ok: false, text: `[ERR] ${error instanceof Error ? error.message : String(error)}` };
          }
        },
      });
    },
  };

  const gitMerge: ToolDefinition = {
    name: "git_merge",
    description: "把一个分支合并进当前分支（--no-ff）。冲突时中止合并并报错，不会留下半成品。",
    parameters: {
      branch: { type: "string", required: true, description: "要合并进来的分支名" },
    },
    async invoke(context, args) {
      const branch = String(args.branch ?? "").trim();
      if (!/^[\w./-]+$/.test(branch)) return { ok: false, text: "[ERR] 分支名不合法。" };
      return gated(context, {
        toolName: "git_merge",
        summary: `合并分支 ${branch} 到当前分支`,
        execute: async () => {
          try {
            const output = runGit(options, [...recordName, "merge", "--no-ff", branch, "-m", `合并分支 ${branch}`]);
            return { ok: true, text: `[OK] 已合并 ${branch}\n${truncate(output)}` };
          } catch (error) {
            try {
              runGit(options, ["merge", "--abort"]);
            } catch {
              // 没有进行中的合并就没得中止
            }
            return { ok: false, text: `[ERR] 合并失败（已尝试中止）：${error instanceof Error ? error.message : String(error)}` };
          }
        },
      });
    },
  };
  const gitBranch: ToolDefinition = {
    name: "git_branch",
    description: [
      "分支操作，用 action 区分：",
      "- list：列出本地与远端分支，当前分支带 *；",
      "- switch：切换分支（有未提交改动时 git 会拒绝，不会强切）；",
      "- delete：删除本地分支（-D），当前分支会被 git 拒绝。",
    ].join("\n"),
    parameters: {
      action: { type: "string", required: true, description: "list / switch / delete" },
      branch: { type: "string", description: "switch / delete 用：分支名" },
    },
    async invoke(context, args) {
      const action = String(args.action ?? "").trim();
      if (action === "list") {
        try {
          return { ok: true, text: runGit(options, ["branch", "--all", "--no-color"]) };
        } catch (error) {
          return { ok: false, text: `[ERR] ${error instanceof Error ? error.message : String(error)}` };
        }
      }
      if (action === "switch" || action === "delete") {
        const branch = String(args.branch ?? "").trim();
        if (!/^[\w./-]+$/.test(branch)) return { ok: false, text: "[ERR] 分支名不合法。" };
        return gated(context, {
          toolName: "git_branch",
          summary: action === "switch" ? `切换到分支 ${branch}` : `删除本地分支 ${branch}`,
          execute: async () => {
            try {
              if (action === "switch") {
                runGit(options, ["checkout", branch]);
                return { ok: true, text: `[OK] 已切换到 ${branch}` };
              }
              runGit(options, ["branch", "-D", branch]);
              return { ok: true, text: `[OK] 已删除分支 ${branch}` };
            } catch (error) {
              return { ok: false, text: `[ERR] ${error instanceof Error ? error.message : String(error)}` };
            }
          },
        });
      }
      return { ok: false, text: `action 只能是 list / switch / delete，收到 ${action || "空"}。` };
    },
  };
  const gitLog: ToolDefinition = {
    name: "git_log",
    description: "看最近提交（--oneline），可限定文件。",
    parameters: {
      limit: { type: "number", description: "条数，默认 20" },
      path: { type: "string", description: "只看这个路径的提交" },
    },
    concurrencySafe: true,
    async invoke(_context, args) {
      const limit = Math.max(1, Math.min(100, Number(args.limit ?? 20)));
      const path = typeof args.path === "string" ? args.path : "";
      try {
        return { ok: true, text: runGit(options, ["log", "--oneline", `-n${limit}`, ...(path ? ["--", path] : [])]) };
      } catch (error) {
        return { ok: false, text: `[ERR] ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };

  const gitBlame: ToolDefinition = {
    name: "git_blame",
    description: "看某几行是谁、哪次提交改的（git blame -L start,end）。",
    parameters: {
      path: { type: "string", required: true, description: "文件路径" },
      start: { type: "number", description: "起始行，默认 1" },
      end: { type: "number", description: "结束行，默认 start+30" },
    },
    concurrencySafe: true,
    async invoke(_context, args) {
      const path = String(args.path ?? "");
      const start = Math.max(1, Number(args.start ?? 1));
      const end = Math.max(start, Number(args.end ?? start + 30));
      try {
        return { ok: true, text: runGit(options, ["blame", "-L", `${start},${end}`, "--", path]) };
      } catch (error) {
        return { ok: false, text: `[ERR] ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
  return [gitStatus, gitDiff, gitWorktree, gitCommit, gitMerge, gitBranch, gitLog, gitBlame];
}






