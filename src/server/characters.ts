/**
 * 角色发现与只读读取：查看器不持有业务服务，只读磁盘上的产物。
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { HistoryMessage } from "../data-shape/message.ts";
import { parseStoredMessages } from "../experience/history-store.ts";
import { extractSystemPrompt } from "../experience/system-prompt.ts";
import { readCharacterConfig } from "../character/config-store.ts";

export interface CharacterSummary {
  name: string;
  hasExperience: boolean;
  hasHistory: boolean;
  updatedAt: string;
  /** 来自 config.json；没有配置的旧角色为 undefined。 */
  title?: string;
  /** 来自 runtime.json 的当前智能基元。 */
  ipu?: string;
}

function readRuntingIPU(directory: string): string | undefined {
  const filePath = join(directory, "runtime.json");
  if (!existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as { ipu?: unknown };
    return typeof parsed.ipu === "string" ? parsed.ipu : undefined;
  } catch {
    return undefined;
  }
}

export interface HistoryStats {
  timelineCount: number;
  topicCount: number;
  documentCount: number;
  recentCount: number;
}

export interface CharacterReader {
  list(): CharacterSummary[];
  experience(name: string): { markdown: string; stats: HistoryStats };
  history(name: string): HistoryMessage[];
  /** 从经验文档块 0 读系统提示词；没有就用默认。 */
  systemPrompt(name: string): string;
}

const SAFE_NAME = /^[\w\u4e00-\u9fa5.\- ]+$/;

function latestModified(directory: string, names: string[]): string {
  let latest = 0;
  for (const name of names) {
    const filePath = join(directory, name);
    if (!existsSync(filePath)) continue;
    latest = Math.max(latest, statSync(filePath).mtimeMs);
  }
  if (latest === 0) return "";
  return new Date(latest).toISOString();
}

function sectionOf(block: string, header: string, nextHeaders: string[]): string {
  const start = block.indexOf(header);
  if (start === -1) return "";
  const rest = block.slice(start + header.length);
  let end = rest.length;
  for (const next of nextHeaders) {
    const index = rest.indexOf(next);
    if (index !== -1 && index < end) end = index;
  }
  return rest.slice(0, end);
}

function countSummaryEntries(section: string): number {
  const fenceStart = section.indexOf("```json");
  if (fenceStart === -1) return 0;
  const contentStart = section.indexOf("\n", fenceStart);
  const fenceEnd = section.indexOf("```", contentStart);
  if (contentStart === -1 || fenceEnd === -1) return 0;
  try {
    const parsed = JSON.parse(section.slice(contentStart, fenceEnd).trim()) as unknown;
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

function blockOf(markdown: string, index: number): string {
  const newStart = markdown.indexOf(`<!--_msg_${index}_-->`);
  const oldStart = markdown.indexOf(`<!-- message${index} -->`);
  const start = newStart !== -1 ? newStart : oldStart;
  if (start === -1) return "";
  const newEnd = markdown.indexOf(`<!--_msg_${index + 1}_-->`);
  const oldEnd = markdown.indexOf(`<!-- message${index + 1} -->`);
  const end = newEnd !== -1 ? newEnd : oldEnd;
  return markdown.slice(start, end === -1 ? markdown.length : end);
}

export function summarizeHistoryBlock(markdown: string): HistoryStats {
  const block = blockOf(markdown, 1);
  const summary = sectionOf(block, "## 摘要", ["## 近期对话原文"]);
  const recent = sectionOf(block, "## 近期对话原文", []);
  let entries: Array<{ id?: string }> = [];
  const contentStart = summary.indexOf("```json");
  if (contentStart !== -1) {
    const from = summary.indexOf("\n", contentStart) + 1;
    const fenceEnd = summary.indexOf("```", from);
    try {
      const parsed = JSON.parse(summary.slice(from, fenceEnd === -1 ? undefined : fenceEnd).trim()) as unknown;
      if (Array.isArray(parsed)) entries = parsed as Array<{ id?: string }>;
    } catch {
      entries = [];
    }
  }
  const isTopic = (entry: { id?: string }) => typeof entry.id === "string" && entry.id.startsWith("T-");
  return {
    timelineCount: entries.filter((entry) => !isTopic(entry)).length,
    topicCount: entries.filter(isTopic).length,
    documentCount: 0,
    recentCount: (recent.match(/^### \[/gm) ?? []).length,
  };
}

function fallbackSystemPrompt(name: string): string {
  return `你是 ${name}。`;
}

export function createCharacterReader(rootDirectory: string): CharacterReader {
  function directoryOf(name: string): string {
    if (!SAFE_NAME.test(name)) throw new Error(`非法角色名: ${name}`);
    const directory = join(rootDirectory, name);
    if (!existsSync(directory) || !statSync(directory).isDirectory()) throw new Error(`角色不存在: ${name}`);
    return directory;
  }
  return {
    list() {
      if (!existsSync(rootDirectory)) return [];
      return readdirSync(rootDirectory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => {
          const directory = join(rootDirectory, entry.name);
          const config = readCharacterConfig(directory);
          return {
            name: entry.name,
            hasExperience: existsSync(join(directory, "experience.md")),
            hasHistory: existsSync(join(directory, "history.json")),
            updatedAt: latestModified(directory, ["experience.md", "history.json"]),
            ...(config?.identity.title ? { title: config.identity.title } : {}),
            ...(readRuntingIPU(directory) ? { ipu: readRuntingIPU(directory) } : {}),
          };
        })
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    },
    experience(name) {
      const directory = directoryOf(name);
      const filePath = join(directory, "experience.md");
      if (!existsSync(filePath)) throw new Error(`角色 ${name} 还没有经验文档`);
      const markdown = readFileSync(filePath, "utf8");
      return { markdown, stats: summarizeHistoryBlock(markdown) };
    },
    history(name) {
      const directory = directoryOf(name);
      const filePath = join(directory, "history.json");
      if (!existsSync(filePath)) return [];
      return parseStoredMessages(readFileSync(filePath, "utf8"));
    },
    systemPrompt(name) {
      const directory = directoryOf(name);
      const filePath = join(directory, "experience.md");
      if (!existsSync(filePath)) return fallbackSystemPrompt(name);
      const extracted = extractSystemPrompt(readFileSync(filePath, "utf8"));
      return extracted.length > 0 ? extracted : fallbackSystemPrompt(name);
    },
  };
}







