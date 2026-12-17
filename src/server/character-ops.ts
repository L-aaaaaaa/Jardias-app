/**
 * 角色维度操作：导出历史、归档、从消息分叉、读任务清单。
 *
 * 全部围绕 character_data/<name>：不改历史格式，不引入 session 概念。
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseStoredMessages } from "../experience/history-store.ts";
import { readCharacterConfig } from "../character/config-store.ts";
import { createCharacterDirectory } from "../character/create.ts";
import { CHARACTER_DATA_FILES } from "../character/character-paths.ts";

export interface ExportResult {
  filename: string;
  content: string;
  mime: string;
}

export function exportCharacterHistory(
  rootDirectory: string,
  name: string,
  format: "markdown" | "json",
): ExportResult {
  const directory = join(rootDirectory, name);
  const historyPath = join(directory, CHARACTER_DATA_FILES.history);
  if (!existsSync(historyPath)) throw new Error("这个角色还没有历史");
  const messages = parseStoredMessages(readFileSync(historyPath, "utf8"));
  if (format === "json") {
    return {
      filename: `${name}-history.json`,
      content: `${JSON.stringify(messages, null, 2)}\n`,
      mime: "application/json; charset=utf-8",
    };
  }
  const lines = [`# ${name} 历史导出`, ""];
  for (const message of messages) {
    const role = message.role === "user" ? "用户" : message.role === "assistant" ? "助手" : message.role;
    lines.push(`## ${role} · ${message.time}`);
    lines.push("");
    lines.push(message.text);
    lines.push("");
    if (message.attachments && message.attachments.length > 0) {
      lines.push(`附件：${message.attachments.map((item) => `${item.name ?? item.mime}(${item.id.slice(0, 8)})`).join("、")}`);
      lines.push("");
    }
  }
  return {
    filename: `${name}-history.md`,
    content: lines.join("\n"),
    mime: "text/markdown; charset=utf-8",
  };
}

export interface ForkOutcome {
  ok: boolean;
  error?: string;
  created?: string;
}

export function forkCharacterFromMessage(
  rootDirectory: string,
  sourceName: string,
  newName: string,
  messageId: number,
): ForkOutcome {
  if (sourceName === newName) return { ok: false, error: "新角色名不能和原角色相同" };
  if (!/^[\w\u4e00-\u9fa5.\- ]+$/.test(newName) || newName.trim().length === 0) {
    return { ok: false, error: "新角色名不合法" };
  }
  const sourceDirectory = join(rootDirectory, sourceName);
  const historyPath = join(sourceDirectory, CHARACTER_DATA_FILES.history);
  if (!existsSync(historyPath)) return { ok: false, error: "原角色还没有历史" };
  const config = readCharacterConfig(sourceDirectory);
  if (!config) return { ok: false, error: "原角色配置缺失" };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(historyPath, "utf8"));
  } catch {
    return { ok: false, error: "原角色历史损坏" };
  }
  if (!Array.isArray(raw)) return { ok: false, error: "原角色历史格式不对" };
  const index = raw.findIndex((item, position) => {
    const record = item as { id?: unknown };
    return (typeof record.id === "number" ? record.id : position) === messageId;
  });
  if (index === -1) return { ok: false, error: `没有 id=${messageId} 的消息` };
  const sliced = raw.slice(0, index + 1);
  const targetDirectory = join(rootDirectory, newName);
  if (existsSync(targetDirectory)) return { ok: false, error: "目标角色已存在" };

  const created = createCharacterDirectory({
    rootDirectory,
    name: newName,
    systemPrompt: config.identity.system_prompt,
    identity: {
      ...config.identity,
      system_prompt: config.identity.system_prompt,
    },
    runtime: config.runtime ?? { provider: "unknown", ipu: "unknown" },
  });
  if (!created.created) return { ok: false, error: "创建角色失败" };
  mkdirSync(targetDirectory, { recursive: true });
  writeFileSync(join(targetDirectory, CHARACTER_DATA_FILES.history), `${JSON.stringify(sliced, null, 2)}\n`, "utf8");
  // 历史里引用的附件仍指向资料库，无需复制。
  for (const optional of [CHARACTER_DATA_FILES.experience, CHARACTER_DATA_FILES.summaries, CHARACTER_DATA_FILES.topics]) {
    const source = join(sourceDirectory, optional);
    if (!existsSync(source)) continue;
    try {
      copyFileSync(source, join(targetDirectory, optional));
    } catch {
      // 目录类（summaries）复制失败不影响分叉主体。
    }
  }
  return { ok: true, created: newName };
}

export function readCharacterTasks(rootDirectory: string, name: string): unknown[] {
  const path = join(rootDirectory, name, CHARACTER_DATA_FILES.tasks);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
