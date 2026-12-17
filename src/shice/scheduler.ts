/**
 * 时策调度：按绝对时间点队列触发，并把"第几项 / 共几项 / 延迟 / 错过 / 剩余"如实报出。
 *
 * 框架不做"要不要补发、要不要改间隔"的判断——那是角色的语义工作；
 * 这里只保证报出的字段足够它判断，并且同一时间点不会重复报。
 *
 * 落盘即送达：触发成功后把索引写进 firedIndices，崩溃会重新报一次（至少一次语义）。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";
import type { Clock } from "../common/clock.ts";
import { formatDatetime, toEpochSeconds } from "../data-shape/time.ts";

/** onFire 用它表示"角色正忙，这次先不触发"：任务保留，下一 tick 记为错过。 */
export const CHARACTER_BUSY = "CHARACTER_BUSY";

export function characterBusyError(): Error {
  const error = new Error("角色正在处理中");
  (error as Error & { code?: string }).code = CHARACTER_BUSY;
  return error;
}

export function isCharacterBusy(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === CHARACTER_BUSY;
}

export interface ScheduleTask {
  /** 8 位十六进制，对齐参考实现的 job_id。 */
  id: string;
  /** 任务要做什么（参考实现里的 message）。 */
  label: string;
  characterName: string;
  timestamps: string[];
  /** 已触发的时间点下标；用下标而不是时间值，重复时间点也能区分。 */
  firedIndices: number[];
}

interface StoredTask {
  id: string;
  label: string;
  characterName: string;
  timestamps: string[];
  firedIndices?: number[];
  /** 旧格式兼容：按时间值记录。 */
  fired?: string[];
}

export interface FireEvent {
  task: ScheduleTask;
  /** 本次是第几项（1 起）。 */
  index: number;
  total: number;
  /** 本次实际比计划晚多少秒。 */
  delaySeconds: number;
  /** 本次之前被跳过、需要补的项（1 起）。 */
  missed: number[];
  /** 本次触发后还剩几项。 */
  remaining: number;
  now: string;
}

export interface AddTaskInput {
  characterName: string;
  label: string;
  timestamps: string[];
}

export interface Scheduler {
  add(input: AddTaskInput): ScheduleTask;
  list(characterName?: string): ScheduleTask[];
  cancel(id: string): boolean;
  tick(now: string): Promise<FireEvent[]>;
  start(): void;
  stop(): void;
}

export interface SchedulerOptions {
  filePath: string;
  clock: Clock;
  onFire: (event: FireEvent) => Promise<void>;
  tickIntervalMilliseconds?: number;
}

function normalize(task: StoredTask): ScheduleTask {
  if (Array.isArray(task.firedIndices)) {
    return {
      id: task.id,
      label: task.label,
      characterName: task.characterName,
      timestamps: [...task.timestamps],
      firedIndices: [...task.firedIndices],
    };
  }
  const firedIndices = (task.fired ?? [])
    .map((time) => task.timestamps.indexOf(time))
    .filter((index) => index >= 0);
  return {
    id: task.id,
    label: task.label,
    characterName: task.characterName,
    timestamps: [...task.timestamps],
    firedIndices,
  };
}

function readTasks(filePath: string): ScheduleTask[] {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, "utf8").trim();
  if (raw.length === 0) return [];
  return (JSON.parse(raw) as StoredTask[]).map(normalize);
}

function writeTasks(filePath: string, tasks: ScheduleTask[]): void {
  writeFileAtomically(filePath, JSON.stringify(tasks, null, 2));
}

/** 8 位十六进制 job_id，避开已用过的。 */
function createJobId(used: Set<string>): string {
  for (;;) {
    const candidate = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0");
    if (!used.has(candidate)) return candidate;
  }
}

export function createScheduler(options: SchedulerOptions): Scheduler {
  mkdirSync(dirname(options.filePath), { recursive: true });
  const tasks = readTasks(options.filePath);
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking = false;

  function save(): void {
    writeTasks(options.filePath, tasks);
  }

  return {
    add(input) {
      if (input.timestamps.length === 0) throw new Error("时策任务至少要有一个时间点");
      if (input.label.trim().length === 0) throw new Error("时策任务必须写清要做什么（message）");
      for (const timestamp of input.timestamps) toEpochSeconds(timestamp);
      const task: ScheduleTask = {
        id: createJobId(new Set(tasks.map((item) => item.id))),
        label: input.label.trim(),
        characterName: input.characterName,
        timestamps: [...input.timestamps],
        firedIndices: [],
      };
      tasks.push(task);
      save();
      return task;
    },
    list(characterName) {
      if (characterName === undefined) return tasks;
      return tasks.filter((task) => task.characterName === characterName);
    },
    cancel(id) {
      const index = tasks.findIndex((task) => task.id === id);
      if (index === -1) return false;
      tasks.splice(index, 1);
      save();
      return true;
    },
    async tick(now) {
      // 上一次 tick 的 onFire 还等着（唤醒一个角色可能要几秒），这次直接跳过，
      // 否则同一个时间点会被重复触发。
      if (ticking) return [];
      ticking = true;
      try {
        const fired: FireEvent[] = [];
        const nowSeconds = toEpochSeconds(now);
        for (const task of tasks) {
          const dueIndices = task.timestamps
            .map((timestamp, index) => ({ timestamp, index }))
            .filter((entry) => !task.firedIndices.includes(entry.index))
            .filter((entry) => toEpochSeconds(entry.timestamp) <= nowSeconds)
            .sort((left, right) => toEpochSeconds(left.timestamp) - toEpochSeconds(right.timestamp))
            .map((entry) => entry.index);
          if (dueIndices.length === 0) continue;

          // 最晚到期的那个当作"本次"，更早的算错过，一并标记为已触发（补发由角色决定）。
          const index = dueIndices[dueIndices.length - 1];
          const missed = dueIndices.slice(0, -1).map((item) => item + 1);
          const delaySeconds = Math.max(0, nowSeconds - toEpochSeconds(task.timestamps[index]));
          const event: FireEvent = {
            task,
            index: index + 1,
            total: task.timestamps.length,
            delaySeconds,
            missed,
            remaining: task.timestamps.length - (task.firedIndices.length + dueIndices.length),
            now,
          };
          try {
            await options.onFire(event);
          } catch (error) {
            // 角色正忙：不标记已触发，留给下一 tick 变成"错过 + 本次"一起报。
            if (isCharacterBusy(error)) continue;
            console.error(`[schedule] 任务 ${task.id} 触发失败`, error);
            continue;
          }
          task.firedIndices.push(...dueIndices);
          save();
          fired.push(event);
        }
        return fired;
      } finally {
        ticking = false;
      }
    },
    start() {
      if (timer !== null) return;
      const interval = options.tickIntervalMilliseconds ?? 1000;
      timer = setInterval(() => {
        this.tick(options.clock.now()).catch((error: unknown) => {
          console.error("[schedule] 触发失败", error);
        });
      }, interval);
      timer.unref?.();
    },
    stop() {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    },
  };
}

/** 把毫秒时间戳转成统一格式；模型传的是 epoch 毫秒。 */
export function millisecondsToTimestamp(milliseconds: number): string {
  return formatDatetime(new Date(milliseconds));
}

