/**
 * 摘要提炼：摘要必须真压缩，禁止逐条复述。
 *
 * 校验是硬门槛：超过压缩比、输出工具调用、或长原文只回几十字，都直接报错，
 * 不静默接受"看起来像摘要的坏输出"。大段原文先分段提炼，再合并，避免长上下文
 * 只盯住最后一段。
 */

import type { IPU } from "../ipu/ipu.ts";

export type DistillKind = "history" | "topic";

export interface DistillRequest {
  level: number;
  kind: DistillKind;
  sourceText: string;
  compressionRatio: number;
  topicLabel?: string;
}

export interface DistillResult {
  summary: string;
  sourceLength: number;
  summaryLength: number;
}

/** 单次送进摘要模型的原文上限；再长就分段，避免尾部偏置。 */
const MAX_CHUNK_CHARS = 60_000;
/** 最终摘要的实际上限：允许压缩比，但不让摘要本身无限膨胀。 */
const MAX_SUMMARY_CHARS = 16_000;

function buildInstruction(request: DistillRequest, limit: number): string[] {
  const common = [
    `- 字数不超过 ${limit} 字（原文 ${request.sourceText.length} 字）；`,
    "- 只输出摘要正文，不要标题、不要解释、不要工具调用。",
    "- 必须保留：结论、用户明确约束/偏好、未决项、关键文件/命令/ID。",
    "- 区分「已改」与「已验证」；不要把推测、未跑通的验证写成事实。",
    "- 摘要越短越要保结论；详细摘要再保留关键依据和路径。",
  ];
  if (request.kind === "topic") {
    return [
      `你在为话题「${request.topicLabel ?? ""}」做索引（第 ${request.level} 层）。`,
      "要求：",
      "- 写「讨论了什么、得出什么结论、还留下什么未决问题」，不要逐条复述；",
      "- 优先保事实、偏好、约束和未决项；不要总结“用户要求归档/追加”这类指令本身，除非指令里有新事实。",
      "- 不要写“用户要求/已明确/本次追加/应包含”等元叙述；直接写事实、偏好、结论和未决项。",
      ...common,
    ];
  }
  return [
    `你在做记忆压缩（第 ${request.level} 层）。把下面的对话压成一段叙述。`,
    "要求：",
    "- 写「发生了什么、结论是什么」，不要逐条复述谁说了什么；",
    ...common,
  ];
}

function invalidReason(summary: string, limit: number, sourceLength: number, sourceText: string): string | null {
  if (summary.length === 0) return "摘要为空";
  if (summary.length > limit) return `摘要未压缩：${summary.length} 字 > 上限 ${limit} 字（原文 ${sourceLength} 字）`;
  // 模型偶尔把工具调用/DSML 标签当摘要正文输出；这种必须重试，不能落盘。
  if (/DSML|\[tool_calls\]|```tool\b|<function_calls>|<invoke\b/i.test(summary)) {
    return "摘要像工具调用，不是正文";
  }
  // 长原文只回几十字，基本等于丢信息；允许 810 字这类正常短摘要，但挡住 343 字的坏输出。
  // 长但高度重复的噪音，只值得很短的摘要；用去重字符数区分“内容多”和“块头大”。
  const uniqueChars = new Set(sourceText).size;
  const minimum = sourceLength >= 100_000
    ? Math.max(80, Math.min(500, uniqueChars))
    : sourceLength >= 5_000 ? 80 : 1;
  if (summary.length < minimum) return `摘要过短：${summary.length} 字 < 最低 ${minimum} 字`;
  return null;
}

function splitSource(text: string): string[] {
  const lines = text.split("\n");
  const chunks: string[] = [];
  let current = "";
  for (const line of lines) {
    if (current.length > 0 && current.length + line.length + 1 > MAX_CHUNK_CHARS) {
      chunks.push(current);
      current = "";
    }
    current = current.length > 0 ? `${current}\n${line}` : line;
  }
  if (current.length > 0) chunks.push(current);
  return chunks.length > 0 ? chunks : [text];
}

async function completeValidSummary(
  ipu: IPU,
  purpose: string,
  prompt: string,
  limit: number,
  sourceLength: number,
  sourceText: string,
): Promise<string> {
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const retryHint = attempt === 0
      ? ""
      : lastError.startsWith("摘要未压缩")
        ? `\n\n上一次输出 ${lastError}。这次必须压到 ${limit} 字以内：删掉逐条复述和重复细节，只保留结论、约束、未决项、关键路径。只输出摘要正文，不要标题、解释或工具调用。`
        : "\n\n上一次输出不是合格摘要正文（可能是工具调用、过短或过长）。只输出一段摘要正文，不要任何工具调用、标题或解释。";
    const raw = await ipu.complete({ purpose, prompt: `${prompt}${retryHint}` });
    const summary = raw.trim();
    const reason = invalidReason(summary, limit, sourceLength, sourceText);
    if (reason === null) return summary;
    lastError = reason;
    // 超长只多给一次严格压缩机会；第二次仍超长就失败，避免无限重试。
  }
  throw new Error(`摘要输出不合格：${lastError}`);
}

export async function distillSummary(ipu: IPU, request: DistillRequest): Promise<DistillResult> {
  if (request.sourceText.trim().length === 0) throw new Error("提炼输入为空");
  const rawLimit = Math.floor(request.sourceText.length * request.compressionRatio);
  // 短原文按比例会把上限压到几十字，正常摘要反而过不了；给短原文一个
  // “最多 320 字、至少 2×原文”的下限。只对话题索引生效；时间线摘要仍严格
  // 按比例压缩，避免把“未压缩复述”误放进来。
  const topicShortFloor = request.kind === "topic"
    ? Math.min(320, Math.max(80, request.sourceText.length * 2))
    : 0;
  const limit = Math.max(
    1,
    Math.min(Math.max(rawLimit, topicShortFloor), MAX_SUMMARY_CHARS),
  );
  const purpose = `distill_${request.kind}`;

  if (request.sourceText.length <= MAX_CHUNK_CHARS) {
    const prompt = [...buildInstruction(request, limit), "", request.sourceText].join("\n");
    const summary = await completeValidSummary(ipu, purpose, prompt, limit, request.sourceText.length, request.sourceText);
    return { summary, sourceLength: request.sourceText.length, summaryLength: summary.length };
  }

  const chunks = splitSource(request.sourceText);
  const partials: string[] = [];
  // 每个分段的预算合起来不超过最终上限，避免最后还需要一次不可靠的全局模型合并。
  const chunkTarget = Math.max(200, Math.floor(MAX_SUMMARY_CHARS / chunks.length));
  for (const [index, chunk] of chunks.entries()) {
    const chunkLimit = Math.max(120, Math.min(chunkTarget, Math.floor(chunk.length * request.compressionRatio)));
    const chunkRequest: DistillRequest = { ...request, sourceText: chunk };
    const prompt = [
      ...buildInstruction(chunkRequest, chunkLimit),
      `这是第 ${index + 1}/${chunks.length} 段，只总结本段；不要写工具调用，不要只写最后一段。`,
      "",
      chunk,
    ].join("\n");
    partials.push(await completeValidSummary(ipu, purpose, prompt, chunkLimit, chunk.length, chunk));
  }

  // 不再让模型做一次“全局合并”：实测长上下文里它会只保留最后一小段。
  // 直接按段拼接，每一段都有摘要，覆盖是确定的；L2 以后再做真正的跨段压缩。
  const summary = partials
    .map((partial, index) => `【分段 ${index + 1}/${partials.length}】\n${partial}`)
    .join("\n\n");
  return { summary, sourceLength: request.sourceText.length, summaryLength: summary.length };
}
