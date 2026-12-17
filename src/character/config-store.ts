/**
 * 角色配置：人格的身份字段与运行时参数落盘在 `config.json`。
 *
 * 之前这些字段只"烘焙"进块 0 的提示词里，读不回来也改不了；
 * 现在身份成为数据：建角色时写入，块 0 每轮从它重建，角色管理能列出头衔与智能基元。
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";
import { CHARACTER_DATA_FILES } from "./character-paths.ts";

export interface CharacterIdentityConfig {
  /** 用户写的身份正文，可含 #{characterName} 占位符。 */
  system_prompt: string;
  /** 追加在完整系统提示词末尾的补充指令；默认编辑入口。 */
  append_prompt?: string;
  /** 完整系统提示词的覆盖版本；有值时不再自动重建块 0。 */
  system_prompt_override?: string;
  title?: string;
  traits?: string;
  max_iterations?: number;
  birth_time?: string;
}

export interface CharacterConfig {
  identity: CharacterIdentityConfig;
  runtime?: CharacterRuntimeConfig;
}

/** 角色配置里保存的运行时参数；字段是磁盘上的 snake_case。 */
export interface CharacterRuntimeConfig {
  provider?: string;
  ipu?: string;
  temperature?: number;
  top_p?: number;
  max_icp?: number;
  thinking_mode?: string;
  reasoning_effort?: string;
  thinking_enabled?: boolean;
}

export function characterConfigPath(characterDirectory: string): string {
  return join(characterDirectory, CHARACTER_DATA_FILES.config);
}

export function readCharacterConfig(characterDirectory: string): CharacterConfig | null {
  const filePath = characterConfigPath(characterDirectory);
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as CharacterConfig;
    if (!parsed || typeof parsed !== "object" || typeof parsed.identity?.system_prompt !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeCharacterConfig(characterDirectory: string, config: CharacterConfig): void {
  writeFileAtomically(characterConfigPath(characterDirectory), `${JSON.stringify(config, null, 2)}\n`);
}

/** 只改身份正文，保留头衔/特质/出生时间等其他字段。 */
export function updateIdentityPrompt(characterDirectory: string, systemPrompt: string): void {
  const existing = readCharacterConfig(characterDirectory);
  const identity: CharacterIdentityConfig = {
    ...(existing?.identity ?? { system_prompt: systemPrompt }),
    system_prompt: systemPrompt,
  };
  writeCharacterConfig(characterDirectory, { ...(existing ?? {}), identity });
}
