/**
 * 角色目录初始化：只写一份四块骨架，块 0 放系统提示词。
 * 已存在就不动——重跑不会覆盖人格。
 *
 * 骨架直接复用渲染器，避免"种子格式"和"渲染格式"两套走样。
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderExperience } from "./render-experience.ts";
import { CHARACTER_DATA_FILES } from "../character/character-paths.ts";

export function seedExperienceDocument(characterDirectory: string, systemPrompt: string): void {
  const filePath = join(characterDirectory, CHARACTER_DATA_FILES.experience);
  if (existsSync(filePath)) return;
  mkdirSync(characterDirectory, { recursive: true });
  const markdown = renderExperience({
    systemPrompt,
    state: "",
    tools: [],
    timeline: [],
    topics: [],
    documents: [],
    recent: [],
    transient: [],
    userMessage: null,
  });
  writeFileSync(filePath, markdown, "utf8");
}
