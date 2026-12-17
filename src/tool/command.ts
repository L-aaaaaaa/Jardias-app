/**
 * 异步命令执行：超时与外部中止都能真正杀掉子进程。
 *
 * 为什么不能再用 `execSync`：它会阻塞整个事件循环。一次 30 秒的命令执行期间，
 * HTTP 请求（包括"停止生成"和用户的下一条消息）都进不来，表现就是"点了停止没反应、
 * 后面的消息全卡住"。
 */

import { spawn } from "node:child_process";

export interface ShellCommandOptions {
  command: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMilliseconds: number;
  /** 输出上限（字节）；超出部分丢弃，避免一条命令把内存打满。 */
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface ShellCommandOutcome {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  /** 被外部中止（用户点停止）。 */
  aborted: boolean;
  error?: string;
}

/** 杀整棵进程树：Windows 上 cmd.exe 的子进程不会跟着 shell 一起退出。 */
function killTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      return;
    } catch {
      // 落到 child.kill()
    }
  }
  try {
    child.kill();
  } catch {
    // 已经退出。
  }
}

export function runShellCommand(options: ShellCommandOptions): Promise<ShellCommandOutcome> {
  return new Promise<ShellCommandOutcome>((resolve) => {
    const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const child = spawn(options.command, {
      cwd: options.cwd,
      env: options.env,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const append = (current: string, chunk: Buffer): string => {
      if (current.length >= maxBytes) return current;
      return current + chunk.toString("utf8").slice(0, maxBytes - current.length);
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });

    const onAbort = (): void => {
      aborted = true;
      killTree(child);
    };
    if (options.signal) {
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener("abort", onAbort, { once: true });
    }

    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, options.timeoutMilliseconds);
    timer.unref?.();

    const finish = (code: number | null, error?: string): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({
        stdout,
        stderr,
        code,
        timedOut,
        aborted,
        ...(error ? { error } : {}),
      });
    };

    child.once("error", (error) => finish(null, error.message));
    child.once("close", (code) => finish(code));
  });
}
