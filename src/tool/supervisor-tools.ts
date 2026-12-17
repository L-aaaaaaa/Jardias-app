/**
 * 监理类工具：执行角色用 report_work 提交工作汇报，拿到监理的结论。
 *
 * 这是"谁说了算"的落点：执行角色不能自己宣布通过，必须过审查。
 */

import type { IPU } from "../ipu/ipu.ts";
import { reviewWorkReport } from "../multi-character/supervisor.ts";
import type { ToolDefinition } from "./registry.ts";

function splitLines(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value
    .split(/\r?\n|；|;/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export interface SupervisorToolOptions {
  ipu: IPU;
}

export function createSupervisorTools(options: SupervisorToolOptions): ToolDefinition[] {
  const reportWork: ToolDefinition = {
    name: "report_work",
    description: "把工作汇报提交给监理角色审查，返回审查结论。没通过就要按理由返工。",
    parameters: {
      task: { type: "string", required: true, description: "任务是什么" },
      changes: { type: "string", required: true, description: "改了哪些文件，一行一条" },
      verification: { type: "string", required: true, description: "怎么验证的，一行一条" },
      risks: { type: "string", description: "没把握或遗留的部分" },
    },
    async invoke(context, args) {
      const verdict = await reviewWorkReport(
        { ipu: options.ipu },
        {
          characterName: context.characterName,
          task: String(args.task),
          changes: splitLines(args.changes),
          verification: splitLines(args.verification),
          risks: splitLines(args.risks),
        },
      );
      const reasons = verdict.reasons.length > 0 ? verdict.reasons.map((line) => `- ${line}`).join("\n") : "- （未给出理由）";
      return {
        ok: verdict.verdict === "通过",
        text: `审查结论：${verdict.verdict}\n理由：\n${reasons}${verdict.summary.length > 0 ? `\n汇总：${verdict.summary}` : ""}`,
      };
    },
  };
  return [reportWork];
}

