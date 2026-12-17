/**
 * 演示场景：读文件 → 写文件（走审批）→ 监理审查。
 *
 * 抽成函数是为了能断言；脚本只负责打印。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../common/clock.ts";
import type { PyramidPolicy } from "../data-shape/config.ts";
import { DEFAULT_POLICY } from "../data-shape/config.ts";
import type { IPU } from "../ipu/ipu.ts";
import { createCharacterHost } from "../server/host.ts";
import type { ReviewVerdict } from "../multi-character/supervisor.ts";

export interface ScenarioOptions {
  rootDirectory: string;
  workspaceDirectory: string;
  ipu: IPU;
  clock: Clock;
  characterName?: string;
  policy?: PyramidPolicy;
}

export interface ScenarioResult {
  characterName: string;
  readReply: string;
  writeReply: string;
  beforeApprove: string;
  approvalText: string;
  afterApprove: string;
  verdict: ReviewVerdict;
}

function seedCharacter(directory: string, systemPrompt: string): void {
  const filePath = join(directory, "experience.md");
  if (existsSync(filePath)) return;
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    filePath,
    [
      "<!-- message0 -->",
      "",
      "# 系统提示词",
      "",
      systemPrompt,
      "",
      "<!-- message1 -->",
      "",
      "# 状态",
      "",
      "（暂无）",
      "",
      "<!-- message2 -->",
      "",
      "# 历史",
      "",
      "### 时间线摘要",
      "",
      "（暂无）",
      "",
      "### 话题摘要",
      "",
      "（暂无）",
      "",
      "### 文档摘要",
      "",
      "（暂无）",
      "",
      "## 近期对话原文",
      "",
      "（暂无）",
      "",
      "<!-- message3 -->",
      "",
      "# 本次用户消息",
      "",
      "（暂无）",
      "",
    ].join("\n"),
    "utf8",
  );
}

export async function runScenario(options: ScenarioOptions): Promise<ScenarioResult> {
  const characterName = options.characterName ?? "demo-执行角色";
  const characterDirectory = join(options.rootDirectory, characterName);
  const notesPath = join(options.workspaceDirectory, "notes.md");
  mkdirSync(options.workspaceDirectory, { recursive: true });
  seedCharacter(characterDirectory, "你是执行角色，说话简洁，动手做事。");
  if (!existsSync(notesPath)) writeFileSync(notesPath, "# 笔记\n\n- 第一行\n", "utf8");

  const host = createCharacterHost({
    rootDirectory: options.rootDirectory,
    policy: options.policy ?? DEFAULT_POLICY,
    ipu: options.ipu,
    clock: options.clock,
    workspaceDirectory: options.workspaceDirectory,
  });

  const readTurn = await host.chat.send({ name: characterName, text: "看一眼 notes.md" });
  if (!readTurn.ok) throw new Error(`读文件回合失败：${readTurn.error}`);

  const writeTurn = await host.chat.send({ name: characterName, text: "把第二行加上" });
  if (!writeTurn.ok) throw new Error(`写文件回合失败：${writeTurn.error}`);
  const beforeApprove = readFileSync(notesPath, "utf8");

  const pending = host.approvals.list("pending");
  if (pending.length === 0) throw new Error("写文件没有进入审批队列");
  const approval = await host.approvals.approve(pending[0].id, "user");
  const afterApprove = readFileSync(notesPath, "utf8");

  const verdict = await host.review({
    characterName,
    task: "在 notes.md 里加一行",
    changes: ["notes.md"],
    verification: ["read_file 复查"],
    risks: [],
  });

  return {
    characterName,
    readReply: readTurn.reply ?? "",
    writeReply: writeTurn.reply ?? "",
    beforeApprove,
    approvalText: approval.result?.text ?? "",
    afterApprove,
    verdict,
  };
}


