/**
 * 角色创建：一个目录就是一个人格。
 *
 * 名字允许中文，但必须是安全的目录名（不能带路径分隔符/非法字符）。
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { seedExperienceDocument } from "../experience/seed.ts";
import { writeCharacterConfig } from "./config-store.ts";
import type { CharacterIdentityConfig } from "./config-store.ts";

const UNSAFE_NAME = /[/\\:*?"<>|]|\.\./;

export interface CreateCharacterInput {
  rootDirectory: string;
  name: string;
  systemPrompt: string;
  /** 身份字段：写进 config.json，块 0 每轮从它重建。 */
  identity?: CharacterIdentityConfig;
  runtime?: { provider?: string; ipu?: string };
}

export interface CreateCharacterResult {
  name: string;
  directory: string;
  created: boolean;
}

export function validateCharacterName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error("角色名不能为空");
  if (trimmed.length > 60) throw new Error("角色名不能超过 60 个字符");
  if (UNSAFE_NAME.test(trimmed)) throw new Error('角色名不能包含路径分隔符或这些字符: / \\ : * ? " < > |');
  if (trimmed.startsWith(".")) throw new Error("角色名不能以 . 开头");
  return trimmed;
}

export function createCharacterDirectory(input: CreateCharacterInput): CreateCharacterResult {
  const name = validateCharacterName(input.name);
  const directory = join(input.rootDirectory, name);
  if (existsSync(directory)) return { name, directory, created: false };
  seedExperienceDocument(directory, input.systemPrompt.trim() || `你是 ${name}。`);
  if (input.identity) {
    writeCharacterConfig(directory, {
      identity: input.identity,
      ...(input.runtime ? { runtime: input.runtime } : {}),
    });
  }
  return { name, directory, created: true };
}

