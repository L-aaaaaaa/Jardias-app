/**
 * 写入类工具：write_file / restore_file / execute_command。
 *
 * 写入与执行都先提交审批，批准后才执行；唯一例外是 execute_command 里的只读命令：
 * 免审批就是免审批，它直接执行，既不进待批列表，也不产生一条"自动批准"的审批项。
 * 写入前留快照，所以每一步都可回滚。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { Clock } from "../common/clock.ts";
import type { ApprovalGateway } from "./approval.ts";
import { runShellCommand } from "./command.ts";
import { approvalSubmittedText, runWithApproval } from "./approval.ts";
import type { ToolContext, ToolDefinition, ToolResult } from "./registry.ts";
import { resolveInsideRoot, rootPath } from "./workspace.ts";
import type { RootDirectory } from "./workspace.ts";
import { isReadOnlyShellCommand, isolationStatus, sandboxEnvironment } from "./exec-policy.ts";
import type { JobService } from "../server/job-service.ts";
import { applyHunks, parsePatch } from "@deepseek-ai/dsh-fs-patch";
import type { PatchOperation } from "@deepseek-ai/dsh-fs-patch";

const MAX_OUTPUT_BYTES = 40_000;
const COMMAND_TIMEOUT_MILLISECONDS = 30_000;

export interface WriteToolOptions {
  rootDirectory: RootDirectory;
  approval: ApprovalGateway;
  clock: Clock;
  /** 当前角色的权限预设；命令的环境变量白名单按它决定。 */
  presetFor?: (characterName: string) => string;
  /** 后台任务；提供时 execute_command 可以 background=true。 */
  jobs?: JobService;
  /** 写入成功后记录改动集（供 diff 卡与回滚）。 */
  onChange?: (change: { characterName: string; tool: string; path: string; at: string; snapshotPath?: string }) => void;
  /** 额外允许写入的绝对目录（偏好里的白名单），按角色取。 */
  allowedPaths?: (characterName: string) => string[];
}

function snapshotDirectory(rootDirectory: string): string {
  return join(rootDirectory, ".snapshots");
}

function snapshotPathOf(rootDirectory: string, relativePath: string, stamp: string): string {
  const flattened = relativePath.split("/").join("__");
  return join(snapshotDirectory(rootDirectory), `${stamp}-${flattened}`);
}

/**
 * 快照文件名用的逻辑路径：工作区内保持原来的相对路径；
 * 白名单里的绝对路径没有共同相对路径，改用哈希 + 文件名（避免 Windows 盘符冒号）。
 */
function snapshotKeyOf(rootDirectory: string, target: string): string {
  const root = resolve(rootDirectory);
  const resolved = resolve(target);
  const rel = relative(root, resolved);
  if (rel.length > 0 && !rel.startsWith("..")) return rel.split(sep).join("/");
  const digest = createHash("sha1").update(resolved).digest("hex").slice(0, 12);
  return `abs-${digest}-${basename(resolved)}`;
}

export function createWriteTools(options: WriteToolOptions): ToolDefinition[] {
  const allowedFor = (characterName: string): string[] => options.allowedPaths?.(characterName) ?? [];

  /** 在工作区跑一条命令并整理输出：审批放行与免审批直接执行共用这一份。 */
  async function runInWorkspace(
    context: ToolContext,
    command: string,
    timeoutMilliseconds: number,
  ): Promise<ToolResult> {
    const preset = options.presetFor?.(context.characterName) ?? "workspace-write";
    const outcome = await runShellCommand({
      command,
      cwd: rootPath(options.rootDirectory),
      env: sandboxEnvironment(process.env, preset),
      timeoutMilliseconds,
      signal: context.signal,
    });
    if (outcome.aborted) return { ok: false, text: "已停止（用户中断）" };
    if (outcome.timedOut) return { ok: false, text: `命令超时（${Math.round(timeoutMilliseconds / 1000)} 秒）` };
    const combined = `${outcome.stdout}${outcome.stderr}`.trim();
    if (outcome.code !== 0) {
      return {
        ok: false,
        text: (combined || outcome.error || `命令失败（退出码 ${outcome.code ?? "unknown"}）`).slice(0, MAX_OUTPUT_BYTES),
      };
    }
    const body = outcome.stdout.trim().slice(0, MAX_OUTPUT_BYTES) || "（命令执行成功，没有输出）";
    const isolation = isolationStatus();
    return { ok: true, text: isolation.isolated ? body : `${body}\n（${isolation.reason}）` };
  }

  /** 起一个后台任务：免审批的只读命令与批准后的后台命令都走这里。 */
  function startBackgroundJob(context: ToolContext, command: string): ToolResult {
    const jobs = options.jobs;
    if (!jobs) return { ok: false, text: "后台任务未启用。" };
    const preset = options.presetFor?.(context.characterName) ?? "workspace-write";
    try {
      const job = jobs.startProcess({
        characterName: context.characterName,
        label: command.slice(0, 40),
        command,
        cwd: rootPath(options.rootDirectory),
        env: sandboxEnvironment(process.env, preset),
      });
      return { ok: true, text: `已启动后台任务 ${job.id}：${command}（用 background_task action=output 读增量）` };
    } catch (error) {
      return { ok: false, text: `后台任务启动失败：${error instanceof Error ? error.message : String(error)}` };
    }
  }

  function textHash(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
  }

  async function submitWrite(
    context: ToolContext,
    relativePath: string,
    content: string,
    toolName = "write_file",
    expectedBaseHash?: string | null,
    reason = "",
  ): Promise<ToolResult> {
    const target = resolveInsideRoot(options.rootDirectory, relativePath, allowedFor(context.characterName));
    if (existsSync(target) && statSync(target).isDirectory()) {
      return { ok: false, text: "这是一个目录，不能写入。" };
    }
    const baseHash = expectedBaseHash !== undefined
      ? expectedBaseHash
      : (existsSync(target) ? textHash(readFileSync(target, "utf8")) : null);
    const stamp = options.clock.now().replace(/[: ]/g, "-");
    const backup = existsSync(target)
      ? snapshotPathOf(rootPath(options.rootDirectory), snapshotKeyOf(rootPath(options.rootDirectory), target), stamp)
      : null;
    const approvalInput = {
      characterName: context.characterName,
      toolName,
      ...(context.callId ? { callId: context.callId } : {}),
      ...(reason ? { reason } : {}),
      summary: `写入 ${relativePath}（${content.length} 字符）${backup ? "，会先留快照" : ""}`,
      execute: async () => {
        const currentHash = existsSync(target) ? textHash(readFileSync(target, "utf8")) : null;
        if (currentHash !== baseHash) {
          return {
            ok: false,
            text: `[FS_STALE_VERSION] ${relativePath} 在审批期间已被修改；为避免覆盖别人的改动，本次写入已拒绝。请重新读取文件后再提交。`,
          };
        }
        if (backup) {
          mkdirSync(snapshotDirectory(rootPath(options.rootDirectory)), { recursive: true });
          writeFileSync(backup, readFileSync(target));
        }
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content, "utf8");
        options.onChange?.({
          characterName: context.characterName,
          tool: toolName,
          path: relativePath,
          at: options.clock.now(),
          ...(backup ? { snapshotPath: backup } : {}),
        });
        return { ok: true, text: `已写入 ${relativePath}${backup ? "（已留快照）" : ""}` };
      },
    };
    if (options.approval.blocking) {
      return runWithApproval(options.approval, approvalInput, options.clock.now(), context.signal);
    }
    const record = options.approval.submit(approvalInput, options.clock.now());
    const settled = await options.approval.delegate(record.id);
    if (settled.status === "approved") {
      return { ok: true, text: `${settled.result?.text ?? "已执行"}（${settled.approver} 代批，审批项 ${settled.id}）` };
    }
    return { ok: true, text: approvalSubmittedText(record) };
  }

  async function gatedCommand(
    context: ToolContext,
    toolName: string,
    summary: string,
    command: string,
    timeout: number,
  ): Promise<ToolResult> {
    const approvalInput = {
      characterName: context.characterName,
      toolName,
      ...(context.callId ? { callId: context.callId } : {}),
      summary: `${summary}：${command}`,
      execute: () => runInWorkspace(context, command, timeout),
    };
    if (options.approval.blocking) {
      return runWithApproval(options.approval, approvalInput, options.clock.now(), context.signal);
    }
    const record = options.approval.submit(approvalInput, options.clock.now());
    const settled = await options.approval.delegate(record.id);
    if (settled.status === "approved") {
      return { ok: settled.result?.ok ?? true, text: settled.result?.text ?? "已执行" };
    }
    return { ok: true, text: approvalSubmittedText(record) };
  }
  const writeFile: ToolDefinition = {
    name: "write_file",
    description: "写入文本文件（需审批；覆盖前会自动留快照）。路径是工作区相对路径，或白名单目录的绝对路径。",
    parameters: {
      path: { type: "string", required: true, description: "相对工作区的路径" },
      content: { type: "string", required: true, description: "完整文件内容" },
      _why: { type: "string", description: "一句话说明：要做什么、为什么做、影响哪些目录" },
    },
    async invoke(context, args) {
      // 审批阻塞开关打开时，原地等结果；关闭时保留旧的 pending 语义。
      return submitWrite(context, String(args.path), String(args.content), "write_file", undefined, context.why ?? "");
    },
  };

  const patchFile: ToolDefinition = {
    name: "patch_file",
    description: [
      "按原文精确替换：把文件里**唯一出现**的一段旧文本换成新文本。",
      "",
      "用途是改局部代码，避免整文件重写。旧文本出现 0 次或多次都会拒绝，不会猜。",
      "覆盖前自动留快照，可 restore_file 回滚。",
    ].join("\n"),
    parameters: {
      path: { type: "string", required: true, description: "相对工作区的路径" },
      old_text: { type: "string", required: true, description: "要被替换的原文（必须唯一出现）" },
      new_text: { type: "string", required: true, description: "替换后的文本" },
      _why: { type: "string", description: "一句话说明：要做什么、为什么做、影响哪些目录" },
    },
    async invoke(context, args) {
      const relativePath = String(args.path ?? "");
      const oldText = String(args.old_text ?? "");
      if (oldText.length === 0) return { ok: false, text: "[ERR] old_text 不能为空。" };
      let current: string;
      try {
        current = readFileSync(
          resolveInsideRoot(options.rootDirectory, relativePath, allowedFor(context.characterName)),
          "utf8",
        );
      } catch (error) {
        return { ok: false, text: `[ERR] 读不到文件：${error instanceof Error ? error.message : String(error)}` };
      }
      // 与 DSH 保持一致：CRLF 文件按 LF 匹配，写回时恢复原文件的换行风格。
      const lineEndings = current.includes("\r\n") ? "CRLF" : "LF";
      const normalized = current.replace(/\r\n/g, "\n");
      const normalizedOld = oldText.replace(/\r\n/g, "\n");
      const occurrences = normalized.split(normalizedOld).length - 1;
      if (occurrences !== 1) {
        return { ok: false, text: `[ERR] old_text 出现了 ${occurrences} 次，必须恰好 1 次；请给更长的上下文。` };
      }
      const normalizedNew = String(args.new_text ?? "").replace(/\r\n/g, "\n");
      const replaced = normalized.replace(normalizedOld, normalizedNew);
      const next = lineEndings === "CRLF" ? replaced.replace(/\n/g, "\r\n") : replaced;
      return submitWrite(context, relativePath, next, "patch_file", textHash(current), context.why ?? "");
    },
  };
  const formatFile: ToolDefinition = {
    name: "format_file",
    description: "基础格式化：Tab 转两个空格、去行尾空白、统一 LF、补末尾换行。覆盖前留快照。",
    parameters: {
      path: { type: "string", required: true, description: "相对工作区的文件路径" },
      _why: { type: "string", description: "一句话说明：要做什么、为什么做、影响哪些目录" },
    },
    async invoke(context, args) {
      const relativePath = String(args.path ?? "");
      try {
        const current = readFileSync(
          resolveInsideRoot(options.rootDirectory, relativePath, allowedFor(context.characterName)),
          "utf8",
        );
        const formatted = current
          .replace(/\r\n/g, "\n")
          .split("\n")
          .map((line) => line.replace(/\t/g, "  ").replace(/[ \t]+$/, ""))
          .join("\n")
          .replace(/\n*$/, "\n");
        if (formatted === current) return { ok: true, text: "[OK] 已经是规范格式。" };
        return submitWrite(context, relativePath, formatted, "format_file", undefined, context.why ?? "");
      } catch (error) {
        return { ok: false, text: `[ERR] ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
  const restoreFile: ToolDefinition = {
    name: "restore_file",
    description: "把文件恢复到最近一次快照（需审批）。",
    parameters: {
      path: { type: "string", required: true, description: "相对工作区的路径" },
    },
    async invoke(context, args) {
      const relativePath = String(args.path);
      const target = resolveInsideRoot(options.rootDirectory, relativePath, allowedFor(context.characterName));
      const directory = snapshotDirectory(rootPath(options.rootDirectory));
      const prefix = snapshotKeyOf(rootPath(options.rootDirectory), target).split("/").join("__");
      if (!existsSync(directory)) return { ok: false, text: "没有可用的快照。" };
      const candidates = listSnapshots(directory)
        .filter((name) => name.endsWith(`-${prefix}`))
        .sort();
      const latest = candidates[candidates.length - 1];
      if (!latest) return { ok: false, text: `没有 ${relativePath} 的快照。` };
      const snapshot = join(directory, latest);
      const approvalInput = {
        characterName: context.characterName,
        toolName: "restore_file",
        ...(context.callId ? { callId: context.callId } : {}),
        summary: `把 ${relativePath} 恢复到快照 ${latest}`,
        execute: async () => {
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, readFileSync(snapshot));
          return { ok: true, text: `已把 ${relativePath} 恢复到快照 ${latest}` };
        },
      };
      if (options.approval.blocking) {
        return runWithApproval(options.approval, approvalInput, options.clock.now(), context.signal);
      }
      const record = options.approval.submit(approvalInput, options.clock.now());
      const settled = await options.approval.delegate(record.id);
    if (settled.status === "approved") {
      return { ok: true, text: `${settled.result?.text ?? "已执行"}（${settled.approver} 代批，审批项 ${settled.id}）` };
    }
    return { ok: true, text: approvalSubmittedText(record) };
    },
  };

  const typecheck: ToolDefinition = {
    name: "typecheck",
    description: "在工作区跑 `npm run typecheck`（tsc --noEmit），返回类型错误列表。",
    parameters: {},
    concurrencySafe: true,
    async invoke(context) {
      return gatedCommand(context, "typecheck", "运行类型检查", "npm run typecheck", 180_000);
    },
  };
  const runCommand: ToolDefinition = {
    name: "execute_command",
    description: "在工作区执行一条命令（只读命令免审批直接执行，其余需审批；30 秒超时；输出会截断）。",
    parameters: {
      command: { type: "string", required: true, description: "要执行的命令" },
      background: { type: "boolean", description: "true 时转成后台任务（需 job 服务）" },
    },
    async invoke(context, args) {
      const command = String(args.command);
      if (looksLikeToolSimulation(command)) {
        return {
          ok: false,
          text: "不要用 execute_command echo 一个工具 JSON 来模拟工具调用。临时工具请按块 2 的文本协议直接输出 ```tool JSON；常驻工具请直接走原生 tool_calls。",
        };
      }
      if (/^\s*git\s+status\b/i.test(command)) {
        return {
          ok: false,
          text: "不要用 execute_command 跑 git status。请先 load_tools([\"git\"])，再按块 2 的文本协议调用临时工具 git_status。",
        };
      }
      // date / time 在 Windows 上会进入"修改系统时间"的交互，既危险又卡住；
      // 当前时间本来就在上下文里，直接回给它。
      if (looksLikeClockCommand(command)) {
        return {
          ok: false,
          text: `不要执行 ${command.trim()}。当前时间是 ${options.clock.now()}（上下文最后一条系统消息里也有）。`,
        };
      }
      // 免审批就是免审批：只读命令直接执行，不建审批项、不留一条"自动批准"的记录。
      const readOnly = isReadOnlyShellCommand(command);
      if (args.background === true) {
        if (!options.jobs) return { ok: false, text: "后台任务未启用。" };
        if (readOnly) return startBackgroundJob(context, command);
        const approvalInput = {
          characterName: context.characterName,
          toolName: "execute_command",
          ...(context.callId ? { callId: context.callId } : {}),
          summary: `后台执行命令：${command}`,
          execute: async () => startBackgroundJob(context, command),
        };
        if (options.approval.blocking) {
          return runWithApproval(options.approval, approvalInput, options.clock.now(), context.signal);
        }
        const record = options.approval.submit(approvalInput, options.clock.now());
        const settled = await options.approval.delegate(record.id);
        if (settled.status === "approved") return { ok: true, text: settled.result?.text ?? "已启动" };
        return { ok: true, text: approvalSubmittedText(record, "批准后才会启动") };
      }
      if (readOnly) return runInWorkspace(context, command, COMMAND_TIMEOUT_MILLISECONDS);
      const approvalInput = {
        characterName: context.characterName,
        toolName: "execute_command",
        ...(context.callId ? { callId: context.callId } : {}),
        summary: `执行命令：${command}`,
        execute: () => runInWorkspace(context, command, COMMAND_TIMEOUT_MILLISECONDS),
      };
      if (options.approval.blocking) {
        return runWithApproval(options.approval, approvalInput, options.clock.now(), context.signal);
      }
      const record = options.approval.submit(approvalInput, options.clock.now());
      const settled = await options.approval.delegate(record.id);
      if (settled.status === "approved") {
        return { ok: true, text: `${settled.result?.text ?? "已执行"}（${settled.approver} 代批，审批项 ${settled.id}）` };
      }
      return { ok: true, text: approvalSubmittedText(record) };
    },
  };

  /**
   * DSH Codex-style apply_patch：语法解析和 hunk 匹配直接复用
   * @deepseek-ai/dsh-fs-patch，不再自己写多文件/多 hunk 解析。
   * 本工具只负责路径边界、快照、版本校验和审批。
   */
  const applyPatch: ToolDefinition = {
    name: "apply_patch",
    description: "按 DSH/Codex 风格补丁修改多个文件（*** Begin Patch / *** Update File / @@）。复用 DSH fs-patch 解析与匹配；需审批，覆盖前留快照。",
    parameters: {
      patch: { type: "string", required: true, description: "完整补丁文本" },
      _why: { type: "string", description: "一句话说明：要做什么、为什么做、影响哪些目录" },
    },
    async invoke(context, args) {
      const patchText = String(args.patch ?? "");
      let operations: PatchOperation[];
      try {
        operations = parsePatch(patchText);
      } catch (error) {
        return { ok: false, text: `[ERR] 补丁语法错误：${error instanceof Error ? error.message : String(error)}` };
      }
      if (operations.length === 0) return { ok: false, text: "[ERR] 补丁里没有任何文件操作。" };

      type Plan = {
        operation: PatchOperation;
        target: string;
        baseHash: string | null;
        next?: string;
        destination?: string;
      };
      const plans: Plan[] = [];
      const seen = new Set<string>();
      for (const operation of operations) {
        const target = resolveInsideRoot(options.rootDirectory, operation.path, allowedFor(context.characterName));
        if (seen.has(target)) return { ok: false, text: `[ERR] 同一补丁重复操作文件：${operation.path}` };
        seen.add(target);
        if (operation.kind === "add") {
          if (existsSync(target)) return { ok: false, text: `[ERR] Add 目标已存在：${operation.path}` };
          plans.push({ operation, target, baseHash: null, next: operation.content });
          continue;
        }
        if (!existsSync(target)) return { ok: false, text: `[ERR] 目标不存在：${operation.path}` };
        const current = readFileSync(target, "utf8");
        if (operation.kind === "delete") {
          plans.push({ operation, target, baseHash: textHash(current) });
          continue;
        }
        const lineEndings = current.includes("\r\n") ? "CRLF" : "LF";
        const normalized = current.replace(/\r\n/g, "\n");
        const applied = applyHunks(normalized, operation.hunks);
        if (!applied.ok) {
          const failure = applied.failure;
          return {
            ok: false,
            text: `[ERR] hunk 匹配失败：${operation.path}，补丁第 ${failure.hunkLineNumber} 行，阶段 ${failure.stage}，从第 ${failure.searchStart} 行开始找不到旧内容。`,
          };
        }
        let destination: string | undefined;
        if (operation.moveTo) {
          destination = resolveInsideRoot(options.rootDirectory, operation.moveTo, allowedFor(context.characterName));
          if (existsSync(destination)) return { ok: false, text: `[ERR] Move 目标已存在：${operation.moveTo}` };
        }
        const next = lineEndings === "CRLF" ? applied.after.replace(/\n/g, "\r\n") : applied.after;
        plans.push({ operation, target, baseHash: textHash(current), next, ...(destination ? { destination } : {}) });
      }

      const execute = async (): Promise<ToolResult> => {
        const stamp = options.clock.now().replace(/[: ]/g, "-");
        for (const plan of plans) {
          const currentHash = existsSync(plan.target) ? textHash(readFileSync(plan.target, "utf8")) : null;
          if (currentHash !== plan.baseHash) {
            return {
              ok: false,
              text: `[FS_STALE_VERSION] ${plan.operation.path} 在审批期间已被修改；补丁未写入。请重新读取后重试。`,
            };
          }
          if (plan.operation.kind !== "add") {
            const root = rootPath(options.rootDirectory);
            const backup = snapshotPathOf(root, snapshotKeyOf(root, plan.target), stamp);
            mkdirSync(snapshotDirectory(root), { recursive: true });
            writeFileSync(backup, readFileSync(plan.target));
          }
        }
        const changed: Array<{ path: string; snapshotPath?: string }> = [];
        for (const plan of plans) {
          if (plan.operation.kind === "delete") {
            rmSync(plan.target, { force: true });
            changed.push({ path: plan.operation.path });
            continue;
          }
          const destination = plan.destination;
          const writeTarget = destination ?? plan.target;
          mkdirSync(dirname(writeTarget), { recursive: true });
          writeFileSync(writeTarget, plan.next ?? "", "utf8");
          if (destination) rmSync(plan.target, { force: true });
          const moveTo = plan.operation.kind === "update" ? plan.operation.moveTo : undefined;
          changed.push({ path: destination ? `${plan.operation.path} -> ${moveTo}` : plan.operation.path });
        }
        for (const item of changed) {
          options.onChange?.({
            characterName: context.characterName,
            tool: "apply_patch",
            path: item.path,
            at: options.clock.now(),
          });
        }
        return { ok: true, text: `已应用补丁：${plans.length} 个文件操作` };
      };

      const approvalInput = {
        characterName: context.characterName,
        toolName: "apply_patch",
        ...(context.callId ? { callId: context.callId } : {}),
        ...(context.why ? { reason: context.why } : {}),
        summary: `应用补丁：${plans.map((plan) => plan.operation.path).join("、")}（${textHash(patchText).slice(0, 8)}）`,
        execute,
      };
      if (options.approval.blocking) return runWithApproval(options.approval, approvalInput, options.clock.now(), context.signal);
      const record = options.approval.submit(approvalInput, options.clock.now());
      const settled = await options.approval.delegate(record.id);
      if (settled.status === "approved") return settled.result ?? { ok: true, text: "已应用补丁" };
      return { ok: true, text: approvalSubmittedText(record) };
    },
  };

  return [writeFile, patchFile, applyPatch, formatFile, restoreFile, runCommand, typecheck];
}

/** 只读时间命令：这些既不需要审批，也不该真跑（Windows 上 date/time 会进改时间的交互）。 */
export function looksLikeClockCommand(command: string): boolean {
  const text = command.trim();
  if (/^(date|time)\b/i.test(text)) return true;
  if (/\b(get-date|getdate|datetime\.now|date\.now)\b/i.test(text)) return true;
  if (/%date%|%time%|\$\(date\)|`date`/i.test(text)) return true;
  if (/\b(date|time)\s*\/t\b/i.test(text)) return true;
  return false;
}

/** 把 `echo {"name":"git_status",...}` 当成工具调用：这是绕过文本协议的常见错误。 */
export function looksLikeToolSimulation(command: string): boolean {
  const match = /^\s*echo\s+([\s\S]+?)\s*$/i.exec(command.trim());
  if (!match) return false;
  let raw = match[1].trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1);
  }
  raw = raw.replace(/\\"/g, '"');
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      && typeof (parsed as { name?: unknown }).name === "string";
  } catch {
    return false;
  }
}

function listSnapshots(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory);
}
