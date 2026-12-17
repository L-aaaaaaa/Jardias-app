/**
 * 角色回合日志：一轮工作从开始到结束的追加事件。
 *
 * 这不是 session：持久单位仍是角色，日志只服务于“回合中断后恢复”。
 * 一行一个 JSON 事件，进程崩溃时最多留下一个没有 turn/end 的文件。
 */

import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

export type TurnJournalEvent =
  | { type: "turn/start"; at: string; turnId: string; userText: string }
  | { type: "tool/call"; at: string; turnId: string; id: string; name: string; arguments: string }
  | { type: "tool/result"; at: string; turnId: string; id: string; name: string; text: string }
  | { type: "turn/end"; at: string; turnId: string }
  | { type: "turn/error"; at: string; turnId: string; error: string };

export interface TurnJournal {
  path: string;
  start(userText: string, at: string): void;
  toolCall(event: { id: string; name: string; arguments: string }, at: string): void;
  toolResult(event: { id: string; name: string; text: string }, at: string): void;
  end(at: string): void;
  error(at: string, error: string): void;
  finish(at: string, error?: string): void;
  events(): TurnJournalEvent[];
  clear(): void;
}

const FILE_NAME = ".turn-journal.jsonl";

export function createTurnJournal(characterDirectory: string, turnId: string): TurnJournal {
  const path = join(characterDirectory, FILE_NAME);
  const append = (event: TurnJournalEvent): void => {
    appendFileSync(path, `${JSON.stringify(event)}\n`, "utf8");
  };
  return {
    path,
    start(userText: string, at: string) {
      append({ type: "turn/start", at, turnId, userText });
    },
    toolCall(event, at) {
      append({ type: "tool/call", at, turnId, ...event });
    },
    toolResult(event, at) {
      append({ type: "tool/result", at, turnId, ...event });
    },
    end(at) {
      append({ type: "turn/end", at, turnId });
    },
    error(at, error) {
      append({ type: "turn/error", at, turnId, error });
    },
    finish(at, error) {
      if (error) this.error(at, error);
      else this.end(at);
      this.clear();
    },
    events() {
      if (!existsSync(path)) return [];
      return readFileSync(path, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as TurnJournalEvent];
          } catch {
            return [];
          }
        });
    },
    clear() {
      if (existsSync(path)) rmSync(path, { force: true });
    },
  };
}

export function readTurnJournal(characterDirectory: string): TurnJournalEvent[] {
  return createTurnJournal(characterDirectory, "recovery").events();
}

export function clearTurnJournal(characterDirectory: string): void {
  const path = join(characterDirectory, FILE_NAME);
  if (existsSync(path)) rmSync(path, { force: true });
}
