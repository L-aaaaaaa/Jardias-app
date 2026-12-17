/**
 * 通用后台任务（job）：进程与函数两种。
 *
 * 只做单机场景：列表、增量输出、终止、重启对账。
 * 重启时把上次还标着 running 的任务改成 interrupted——不假装它们还在跑。
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export type JobKind = "process" | "function";
export type JobStatus = "running" | "succeeded" | "failed" | "stopped" | "interrupted";

export interface JobRecord {
  id: string;
  characterName: string;
  kind: JobKind;
  label: string;
  status: JobStatus;
  startedAt: string;
  endedAt?: string;
  exitCode?: number;
  command?: string;
  /** 输出按行保存；每行最多 4000 字符。 */
  output: string[];
}

export interface StartProcessInput {
  characterName: string;
  label: string;
  command: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** 保留 stdin，之后可以 send() 输入（需要持续交互时用）。 */
  interactive?: boolean;
}

export interface StartFunctionInput {
  characterName: string;
  label: string;
  run: (append: (line: string) => void) => Promise<void>;
}

export interface JobService {
  startProcess(input: StartProcessInput): JobRecord;
  startFunction(input: StartFunctionInput): JobRecord;
  list(characterName?: string): JobRecord[];
  get(id: string): JobRecord | undefined;
  /** 从 nextIndex 开始读增量；返回 next 供下次调用。 */
  output(id: string, fromIndex?: number): { ok: boolean; lines: string[]; next: number; status?: JobStatus; error?: string };
  /** 往交互式任务的 stdin 写一行（interactive:true 启动的任务）。 */
  send(id: string, input: string): { ok: boolean; error?: string };
  stop(id: string): { ok: boolean; error?: string };
  append(id: string, line: string): void;
  /** 任务结束时回调（成功/失败/停止都触发一次）。 */
  onFinish(listener: (job: JobRecord) => void): void;
  path(): string;
}

const MAX_OUTPUT_LINES = 2000;
const MAX_LINE_LENGTH = 4000;

export function createJobService(filePath: string, now: () => string = () => new Date().toISOString()): JobService {
  let counter = 0;
  const running = new Map<string, { stop: () => void; send?: (input: string) => boolean }>();
  const finishListeners: Array<(job: JobRecord) => void> = [];

  function readAll(): JobRecord[] {
    if (!existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is JobRecord => {
        if (typeof item !== "object" || item === null) return false;
        const record = item as Record<string, unknown>;
        return typeof record.id === "string" && typeof record.characterName === "string" && Array.isArray(record.output);
      });
    } catch {
      return [];
    }
  }

  function writeAll(jobs: JobRecord[]): void {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileAtomically(filePath, `${JSON.stringify(jobs.slice(-200), null, 2)}\n`);
  }

  /** 启动时对账：上次没结束的任务一律标记为中断。 */
  const jobs = readAll().map((job) =>
    job.status === "running" ? { ...job, status: "interrupted" as const, endedAt: now() } : job,
  );
  writeAll(jobs);

  function find(id: string): JobRecord | undefined {
    return jobs.find((job) => job.id === id);
  }

  function touch(job: JobRecord): void {
    writeAll(jobs);
    void job;
  }

  function appendLine(job: JobRecord, line: string): void {
    for (const part of String(line).split(/\r?\n/)) {
      if (part.length === 0) continue;
      job.output.push(part.slice(0, MAX_LINE_LENGTH));
    }
    if (job.output.length > MAX_OUTPUT_LINES) job.output.splice(0, job.output.length - MAX_OUTPUT_LINES);
  }

  function finish(job: JobRecord, status: JobStatus, exitCode?: number): void {
    job.status = status;
    job.endedAt = now();
    if (exitCode !== undefined) job.exitCode = exitCode;
    running.delete(job.id);
    touch(job);
    for (const listener of finishListeners) {
      try { listener(job); } catch { /* 观察者失败不影响任务状态 */ }
    }
  }

  function create(kind: JobKind, characterName: string, label: string, command?: string): JobRecord {
    counter += 1;
    const job: JobRecord = {
      id: `job-${Date.now().toString(36)}-${counter}`,
      characterName,
      kind,
      label,
      status: "running",
      startedAt: now(),
      output: [],
      ...(command ? { command } : {}),
    };
    jobs.push(job);
    return job;
  }

  return {
    startProcess(input) {
      const job = create("process", input.characterName, input.label, input.command);
      touch(job);
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(input.command, {
          cwd: input.cwd,
          shell: true,
          env: input.env ?? process.env,
          stdio: [input.interactive === true ? "pipe" : "ignore", "pipe", "pipe"],
          windowsHide: true,
        });
      } catch (error) {
        appendLine(job, `启动失败：${error instanceof Error ? error.message : String(error)}`);
        finish(job, "failed");
        return job;
      }
      running.set(job.id, {
        stop: () => {
          if (process.platform === "win32" && child.pid) {
            spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
          } else {
            child.kill();
          }
        },
        ...(input.interactive === true && child.stdin
          ? {
              send: (line: string) => {
                if (!child.stdin || child.stdin.destroyed) return false;
                child.stdin.write(line.endsWith("\n") ? line : `${line}\n`);
                return true;
              },
            }
          : {}),
      });
      child.stdout?.on("data", (chunk: Buffer) => {
        appendLine(job, chunk.toString("utf8"));
        touch(job);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        appendLine(job, chunk.toString("utf8"));
        touch(job);
      });
      child.on("error", (error) => {
        appendLine(job, `进程错误：${error.message}`);
        finish(job, "failed");
      });
      child.on("exit", (code) => {
        if (job.status === "stopped") return;
        finish(job, code === 0 ? "succeeded" : "failed", code ?? undefined);
      });
      return job;
    },
    startFunction(input) {
      const job = create("function", input.characterName, input.label);
      touch(job);
      const append = (line: string): void => {
        appendLine(job, line);
        touch(job);
      };
      void input
        .run(append)
        .then(() => {
          if (job.status === "running") finish(job, "succeeded");
        })
        .catch((error: unknown) => {
          appendLine(job, `任务失败：${error instanceof Error ? error.message : String(error)}`);
          if (job.status === "running") finish(job, "failed");
        });
      running.set(job.id, { stop: () => finish(job, "stopped") });
      return job;
    },
    list(characterName) {
      const filtered = characterName
        ? jobs.filter((job) => job.characterName === characterName)
        : jobs;
      return [...filtered].reverse();
    },
    get(id) {
      return find(id);
    },
    output(id, fromIndex = 0) {
      const job = find(id);
      if (!job) return { ok: false, lines: [], next: 0, error: "没有这个 job" };
      const start = Math.max(0, Math.floor(fromIndex));
      return { ok: true, lines: job.output.slice(start), next: job.output.length, status: job.status };
    },
    send(id, input) {
      const job = find(id);
      if (!job) return { ok: false, error: "没有这个 job" };
      if (job.status !== "running") return { ok: false, error: `job 已经是 ${job.status}` };
      const sender = running.get(id)?.send;
      if (!sender) return { ok: false, error: "这个 job 不是交互式启动的（要 interactive:true 才能写输入）" };
      return sender(input) ? { ok: true } : { ok: false, error: "stdin 已关闭" };
    },
    stop(id) {
      const job = find(id);
      if (!job) return { ok: false, error: "没有这个 job" };
      if (job.status !== "running") return { ok: false, error: `job 已经是 ${job.status}` };
      running.get(id)?.stop();
      finish(job, "stopped");
      return { ok: true };
    },
    append(id, line) {
      const job = find(id);
      if (!job) return;
      appendLine(job, line);
      touch(job);
    },
    onFinish(listener) {
      finishListeners.push(listener);
    },
    path: () => filePath,
  };
}

export function defaultJobsPath(uiStateDirectory: string): string {
  return join(uiStateDirectory, "jobs.json");
}
