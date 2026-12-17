import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createSkillStore } from "../src/skills/skill-store.ts";

function writeSkill(root: string, name: string, description: string, body: string): void {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n${body}`, "utf8");
}

test("技能：发现摘要、按名加载全文、缺 frontmatter 不收录", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-skills-"));
  writeSkill(root, "release", "发布流程", "# 发布\n1. 跑测试");
  writeSkill(root, "triage", "问题分诊", "# 分诊\n先看日志");
  mkdirSync(join(root, "broken"), { recursive: true });
  writeFileSync(join(root, "broken", "SKILL.md"), "没有 frontmatter", "utf8");

  const store = createSkillStore(root);
  assert.deepEqual(store.list().map((skill) => skill.name), ["release", "triage"]);
  const loaded = store.load("release");
  assert.equal(loaded.ok, true);
  if (loaded.ok) assert.match(loaded.skill.body, /# 发布/);
  const missing = store.load("nope");
  assert.equal(missing.ok, false);
  const section = store.promptSection();
  assert.match(section, /release：发布流程/);
  assert.doesNotMatch(section, /先看日志/, "prompt 里只有摘要，不放全文");
});

test("技能：skill 工具返回全文，找不到时列出可用技能", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-skills-host-"));
  const skills = join(root, "skills");
  writeSkill(skills, "release", "发布流程", "# 发布\n1. 跑测试\n2. 打包");
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-09 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
    skillsDirectory: skills,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const loaded = await host.tools.invoke("甲", "skill", { name: "release" });
  assert.equal(loaded.ok, true);
  assert.match(loaded.text, /2\. 打包/);
  const missing = await host.tools.invoke("甲", "skill", { name: "nope" });
  assert.equal(missing.ok, false);
  assert.match(missing.text, /可用技能/);
});

test("技能：frontmatter 用 YAML 解析，描述里的冒号不会截断", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-skills-yaml-"));
  writeSkill(root, "release", '"发布: 先跑测试再打包"', "# 发布\nbody");
  const store = createSkillStore(root);
  const summary = store.list().find((skill) => skill.name === "release");
  assert.equal(summary?.description, "发布: 先跑测试再打包");
});
