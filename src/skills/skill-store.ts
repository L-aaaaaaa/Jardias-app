/**
 * Skills：`skills/<name>/SKILL.md`，frontmatter 里写 name/description。
 *
 * prompt 里只放摘要；全文由 `skill` 工具按需加载，避免一上来把上下文撑满。
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";

export interface SkillSummary {
  name: string;
  description: string;
  directory: string;
}

export interface Skill extends SkillSummary {
  body: string;
}

export interface SkillStore {
  list(): SkillSummary[];
  load(name: string): { ok: true; skill: Skill } | { ok: false; error: string };
  /** 块 0 用的摘要段落；没有技能返回空串。 */
  promptSection(): string;
  directory(): string;
}

function parseFrontmatter(text: string): { name?: string; description?: string; body: string } | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return null;
  try {
    const fields = load(match[1]);
    if (typeof fields !== "object" || fields === null) return null;
    const record = fields as Record<string, unknown>;
    return {
      ...(typeof record.name === "string" ? { name: record.name } : {}),
      ...(typeof record.description === "string" ? { description: record.description } : {}),
      body: match[2] ?? "",
    };
  } catch {
    // 坏 YAML 的单个技能直接跳过，不影响其它技能。
    return null;
  }
}

export function createSkillStore(directory: string): SkillStore {
  function list(): SkillSummary[] {
    if (!existsSync(directory)) return [];
    const results: SkillSummary[] = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = join(directory, entry.name, "SKILL.md");
      if (!existsSync(file)) continue;
      try {
        const parsed = parseFrontmatter(readFileSync(file, "utf8"));
        if (!parsed?.name) continue;
        results.push({
          name: parsed.name,
          description: parsed.description ?? "",
          directory: join(directory, entry.name),
        });
      } catch {
        // 单个技能坏了不影响其它技能。
      }
    }
    return results.sort((left, right) => left.name.localeCompare(right.name));
  }

  return {
    list,
    load(name) {
      const summary = list().find((skill) => skill.name === name);
      if (!summary) return { ok: false, error: `没有这个技能：${name}` };
      try {
        const parsed = parseFrontmatter(readFileSync(join(summary.directory, "SKILL.md"), "utf8"));
        if (!parsed?.name) return { ok: false, error: `技能 ${name} 缺少 frontmatter` };
        return { ok: true, skill: { ...summary, body: parsed.body.trim() } };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    promptSection() {
      const skills = list();
      if (skills.length === 0) return "";
      return [
        "## 可用技能",
        "需要时用 `skill` 工具加载全文；这里只列摘要。",
        ...skills.map((skill) => `- ${skill.name}：${skill.description}`),
      ].join("\n");
    },
    directory: () => directory,
  };
}
