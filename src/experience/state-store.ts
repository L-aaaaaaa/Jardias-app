/**
 * 块 2「状态」：框架维护的结构化轮次状态。
 *
 * 状态不是角色可以自由书写的便签，也不参与归档：
 * 每个回合结束由 experience.runTurn 写入「上轮消耗 / 累计消耗 / 截断与错误」，
 * 下一轮原样进上下文。角色只读，没有 update_state 工具。
 */

import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomically } from "../common/atomic-write.ts";
import { CHARACTER_RUNTIME_FILES, characterRuntimePathOf } from "../character/character-paths.ts";
import type { RuntimeTunables } from "../data-shape/runtime.ts";

export interface StateRound {
  at: string;
  inputIcp: number;
  reasoningIcp: number;
  answerIcp: number;
  totalIcp: number;
  finishReason?: string;
  error?: string;
}

export interface StateCumulative {
  inputIcp: number;
  reasoningIcp: number;
  answerIcp: number;
  totalIcp: number;
}

export interface StateContext {
  /** 最近一次模型请求的输入 token（真实上下文规模）。 */
  usedTokens: number;
  /** 当前模型上下文上限；未知时不写。 */
  limitTokens?: number;
  /** usedTokens / limitTokens；未知上限时不写。 */
  percent?: number;
  at: string;
}

export interface CharacterState {
  lastRound: StateRound | null;
  cumulative: StateCumulative;
  context?: StateContext;
  updatedAt: string;
}

const FILE_NAME = CHARACTER_RUNTIME_FILES.state;

function pathOf(characterDirectory: string): string {
  return characterRuntimePathOf(characterDirectory, FILE_NAME);
}

function numberField(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function emptyState(): CharacterState {
  return {
    lastRound: null,
    cumulative: { inputIcp: 0, reasoningIcp: 0, answerIcp: 0, totalIcp: 0 },
    updatedAt: "",
  };
}

export function readState(characterDirectory: string): CharacterState {
  const path = pathOf(characterDirectory);
  if (!existsSync(path)) return emptyState();
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    // 旧版本把 state.json 当人工便签（{ text }）；那不是结构化状态，直接忽略。
    const last = typeof parsed.lastRound === "object" && parsed.lastRound !== null
      ? parsed.lastRound as Record<string, unknown>
      : null;
    const cumulative = typeof parsed.cumulative === "object" && parsed.cumulative !== null
      ? parsed.cumulative as Record<string, unknown>
      : {};
    return {
      lastRound: last === null || typeof last.at !== "string"
        ? null
        : {
            at: last.at,
            inputIcp: numberField(last.inputIcp),
            reasoningIcp: numberField(last.reasoningIcp),
            answerIcp: numberField(last.answerIcp),
            totalIcp: numberField(last.totalIcp),
            ...(typeof last.finishReason === "string" ? { finishReason: last.finishReason } : {}),
            ...(typeof last.error === "string" && last.error.length > 0 ? { error: last.error } : {}),
          },
      cumulative: {
        inputIcp: numberField(cumulative.inputIcp),
        reasoningIcp: numberField(cumulative.reasoningIcp),
        answerIcp: numberField(cumulative.answerIcp),
        totalIcp: numberField(cumulative.totalIcp),
      },
      ...(typeof parsed.context === "object" && parsed.context !== null
        ? (() => {
            const context = parsed.context as Record<string, unknown>;
            const usedTokens = numberField(context.usedTokens);
            if (usedTokens <= 0) return {};
            const limitTokens = numberField(context.limitTokens);
            const percent = numberField(context.percent);
            return {
              context: {
                usedTokens,
                ...(limitTokens > 0 ? { limitTokens } : {}),
                ...(percent > 0 ? { percent } : {}),
                at: typeof context.at === "string" ? context.at : "",
              },
            };
          })()
        : {}),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return emptyState();
  }
}

export function writeState(characterDirectory: string, state: CharacterState): CharacterState {
  writeFileAtomically(pathOf(characterDirectory), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

function formatRound(round: StateRound): string {
  const sentence = [`**上轮消耗**：本轮输入 ${round.inputIcp} 智点`];
  if (round.reasoningIcp > 0) {
    sentence.push(`输出 ${round.reasoningIcp} 智点的思考，${round.answerIcp} 智点的回答`);
  } else if (round.answerIcp > 0) {
    sentence.push(`输出 ${round.answerIcp} 智点的回答`);
  }
  if (round.totalIcp > 0) sentence.push(`合计 ${round.totalIcp} 智点`);
  return `${sentence.join("，")}。`;
}

function formatCumulative(cumulative: StateCumulative): string | null {
  if (cumulative.totalIcp <= 0) return null;
  const sentence = [`**累计消耗**：累计输入 ${cumulative.inputIcp} 智点`];
  if (cumulative.reasoningIcp > 0) {
    sentence.push(`含 ${cumulative.reasoningIcp} 智点的思考和 ${cumulative.answerIcp} 智点的回答`);
  } else if (cumulative.answerIcp > 0) {
    sentence.push(`含 ${cumulative.answerIcp} 智点的回答`);
  }
  sentence.push(`累计合计 ${cumulative.totalIcp} 智点`);
  return `${sentence.join("，")}。`;
}

export interface CurrentContextHint {
  usedTokens: number;
  limitTokens?: number;
  percent?: number;
  /** true 表示按已拼上下文估算，不是供应商实测。 */
  estimated?: boolean;
}

/** 运行时配置：易变但频率低于智点，放在状态块最前面。 */
export interface RuntimeHint extends RuntimeTunables {
  provider?: string;
  ipu?: string;
  model?: string;
  contextTokens?: number;
}

export interface CharacterHint {
  name: string;
  title?: string;
  ipu?: string;
}

function formatCharacters(characters: CharacterHint[]): string {
  const lines = characters.length > 0
    ? characters.map((character) => `${character.name}${character.title ? `: ${character.title}` : ""}${character.ipu ? ` (${character.ipu})` : ""}`)
    : ["暂无其他角色"];
  return ["**角色列表**：", "可用角色：", ...lines.map((line) => `  ${line}`)].join("\n");
}

function formatRuntime(runtime: RuntimeHint): string {
  const thinking = [
    `mode=${runtime.thinkingMode ?? "auto"}`,
    `effort=${runtime.reasoningEffort ?? "high"}`,
    `enabled=${runtime.thinkingEnabled === true ? "Yes" : "No"}`,
  ].join("，");
  return [
    "**运行时**：",
    `智能基元 ${runtime.model ?? runtime.ipu ?? "unknown"}（provider=${runtime.provider ?? "unknown"}）；`,
    `temperature=${runtime.temperature ?? 1}，top_p=${runtime.topP ?? 0.95}，max_icp=${runtime.maxIcp ?? 8192}`,
    runtime.contextTokens ? `，context=${runtime.contextTokens}` : "",
    `；思考 ${thinking}。`,
  ].join("");
}

/** 单独渲染状态块里的运行时段，供回合内切模型后刷新状态块。 */
export function renderRuntimeText(runtime?: RuntimeHint): string {
  return runtime ? formatRuntime(runtime) : "";
}

/** 块 2 的正文：只由结构化状态渲染，不接受角色自由文本。 */
export function renderStateText(state: CharacterState, current?: CurrentContextHint, runtime?: RuntimeHint, characters?: CharacterHint[]): string {
  if (state.lastRound === null && current === undefined && runtime === undefined && characters === undefined) return "";
  const parts: string[] = [];
  if (characters) parts.push(formatCharacters(characters));
  if (runtime) parts.push(formatRuntime(runtime));
  if (state.lastRound !== null) parts.push(formatRound(state.lastRound));
  const cumulative = formatCumulative(state.cumulative);
  if (cumulative !== null) parts.push(cumulative);
  const context = current ?? state.context;
  if (context) {
    const percent = context.percent !== undefined
      ? `（${(context.percent * 100).toFixed(1)}%）`
      : "";
    const limit = context.limitTokens !== undefined
      ? ` / 上限 ${context.limitTokens.toLocaleString("en-US")} token`
      : "";
    const label = current?.estimated === true ? "本轮请求（按已拼上下文估算）" : "上次请求";
    const actual = current?.estimated === true && state.context
      ? `；上轮实测 ${state.context.usedTokens.toLocaleString("en-US")} token`
      : "";
    parts.push(`**上下文**：${label} ${context.usedTokens.toLocaleString("en-US")} token${limit}${percent}${actual}。`);
  }
  if (state.lastRound?.finishReason === "length") {
    parts.push("⚠️ **上轮回复被截断**（达到 max_icp 限制）。你可能需要调用 update_runtime 放宽 max_icp，或在后续回复中更精简。");
  }
  if (state.lastRound?.error) parts.push(`⚠️ **上轮调用异常**：${state.lastRound.error}`);
  return parts.join("\n\n");
}
