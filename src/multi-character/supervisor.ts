/**
 * 监理审查：把一份结构化工作汇报交给监理角色判。
 *
 * 默认打回——模型没写出明确的"结论：通过"就当作打回。
 * 这条不是悲观，是让"含糊"无法通过审查。
 */

import type { IPU } from "../ipu/ipu.ts";
import { SUPERVISOR_ROLE } from "../character/roles.ts";

export interface WorkReport {
  /** 谁做的这份工作；转移前要用它查审查台账。 */
  characterName?: string;
  task: string;
  changes: string[];
  verification: string[];
  risks?: string[];
}

export interface ReviewVerdict {
  verdict: "通过" | "打回";
  reasons: string[];
  summary: string;
  raw: string;
}

export function renderWorkReport(report: WorkReport): string {
  return [
    "【工作汇报】",
    `任务：${report.task}`,
    `改动：${report.changes.length > 0 ? report.changes.join("；") : "（未说明）"}`,
    `验证：${report.verification.length > 0 ? report.verification.join("；") : "（未说明）"}`,
    `风险：${report.risks && report.risks.length > 0 ? report.risks.join("；") : "（未说明）"}`,
  ].join("\n");
}

/** 解析监理输出；没有明确"结论：通过"一律打回。 */
export function parseReviewVerdict(text: string): ReviewVerdict {
  const verdictMatch = /结论[:：]\s*(通过|打回)/.exec(text);
  const verdict = verdictMatch?.[1] === "通过" ? "通过" : "打回";
  const reasons = [...text.matchAll(/理由[:：]\s*(.+)/g)].map((match) => match[1].trim()).filter((line) => line.length > 0);
  const summary = /汇总[:：]\s*(.+)/.exec(text)?.[1]?.trim() ?? "";
  return { verdict, reasons, summary, raw: text };
}

export interface ReviewOptions {
  ipu: IPU;
  systemPrompt?: string;
}

export async function reviewWorkReport(options: ReviewOptions, report: WorkReport): Promise<ReviewVerdict> {
  const systemPrompt = options.systemPrompt ?? SUPERVISOR_ROLE.systemPrompt;
  const prompt = [systemPrompt, "", renderWorkReport(report), "", "请按上面的输出格式给结论。"].join("\n");
  const raw = await options.ipu.complete({ purpose: "review", prompt });
  return parseReviewVerdict(raw.trim());
}
