/**
 * 工具调用循环：优先用模型原生工具调用，不支持时退回提示词协议。
 *
 * 两种路径都遵守同一组约束：
 *   - 一轮只处理模型这次要的工具调用，结果回灌后继续；
 *   - 调用次数有上限；
 *   - 最终回答要清掉原生工具标记，不能把它们写进历史。
 */

import type { IPU, IPUMessage, IPUMessagePart, IPUServerSearch, IPUToolCall, IPUToolResult, IPUToolSchema, IPUUsage } from "../ipu/ipu.ts";
import { createHash } from "node:crypto";
import { looksLikeForeignToolCall, stripForeignToolMarkup } from "../ipu/tool-markup.ts";
import { estimateTurnUsage, usageFromTokens, type TurnUsage } from "../experience/usage-store.ts";
import type { ContextDigest, ContextFrame } from "../experience/context-frame.ts";
import { createLooseFrame } from "../experience/context-frame.ts";
import type { RenderedMessageInput } from "../data-shape/experience.ts";
import type { ToolResult, ToolSummary } from "../tool/registry.ts";
import { toIPUToolSchemas } from "../tool/schema.ts";

export { toIPUToolSchemas } from "../tool/schema.ts";

export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export type ToolLoopEvent =
  | { kind: "model/round"; round: number }
  | { kind: "step/start"; round: number }
  | { kind: "step/end"; round: number; ok: boolean; error?: string }
  | { kind: "tool/call"; id?: string; name: string; arguments: Record<string, unknown>; assistantText?: string }
  | { kind: "tool/result"; id?: string; name: string; ok: boolean; text: string }
  | { kind: "search/results"; searches: IPUServerSearch[] }
  | { kind: "ask/user"; id: string; question: string; options?: string[]; multiple?: boolean }
  | { kind: "ask/resolved"; id: string; answer: string }
  | { kind: "deliverable"; id: string; title: string; deliverableKind: string; path?: string; libraryId?: string };

export interface ToolInvoker {
  list(): ToolSummary[];
  invoke(
    name: string,
    args: Record<string, unknown>,
    emit?: (event: ToolLoopEvent) => void,
    signal?: AbortSignal,
    callId?: string,
  ): Promise<ToolResult>;
}

export interface ToolLoopOptions {
  ipu: IPU;
  invoker: ToolInvoker;
  /** 模型价格；给了就按缓存/输出单价折算智点，没给按 1 token = 1 智点。 */
  pricing?: {
    inputPerMillion?: number;
    cachedInputPerMillion?: number;
    outputPerMillion?: number;
  };
  /** 每轮重新取价（回合内切换模型时使用）；给了就优先于固定 pricing。 */
  pricingFor?: () => {
    inputPerMillion?: number;
    cachedInputPerMillion?: number;
    outputPerMillion?: number;
  } | undefined;
  maxToolCalls?: number;
  /** 过程消息的真实发生时间；用于历史落库，避免所有 tool 消息挤在同一秒。 */
  now?: () => string;
  /** 本轮实际发送的工具定义；给了就不再从 invoker 取，保证与经验文档一致。 */
  tools?: IPUToolSchema[];
  /** 外部取消信号：用户点"停止"时中断在途的模型请求。 */
  signal?: AbortSignal;
  /** 过程事件：给界面/日志用，不改变循环语义。 */
  onEvent?: (event: ToolLoopEvent) => void;
  /** 单个工具执行完成后的 hook（post-exec）；不改变循环语义。 */
  onToolResult?: (event: Extract<ToolLoopEvent, { kind: "tool/result" }>) => void;
  /** 正文增量回调：模型支持流式时逐字推给界面。 */
  onDelta?: (delta: string) => void;
  /** 推理增量回调（DeepSeek reasoning_content）。 */
  onReasoning?: (delta: string) => void;
  /** 每次真实模型请求完成后的回调（含工具续调），不含工具本地执行。 */
  onCall?: (call: ToolCallRecord) => void;
  /** 每次模型请求前：给快照/缓存对比用，拿到当时的 messages 与 tools。 */
  onRequest?: (info: { round: number; messages: IPUMessage[]; tools: IPUToolSchema[] }) => void;
  /** 每轮模型请求前刷新上下文帧（例如 update_runtime 后刷新状态块里的运行时）。 */
  onBeforeRound?: (frame: ContextFrame, round: number) => ContextFrame;
  /** 每次模型请求后：拿到该次请求真实 usage，用来和快照对账。 */
  onResponse?: (info: {
    round: number;
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
  }) => void;
}

export interface ToolCallRecord {
  round: number;
  kind: "chat" | "tool";
  usage: TurnUsage;
  tokens?: IPUUsage;
  latencyMs: number;
  /** 本次响应请求的工具；用于用量图 hover。 */
  tools?: string[];
  /** 本轮用户消息，截断后展示。 */
  userText?: string;
  /** 本次响应请求的工具及参数。 */
  toolCalls?: Array<{ name: string; arguments: string }>;
  /** 本次请求所消费的上一步工具结果。 */
  toolResults?: Array<{ name: string; text: string }>;
  /** 本次响应的正文（最终回答，或工具调用的说明文字）。 */
  assistantText?: string;
  /** 本轮请求的上下文指纹：和 cache 对账用。 */
  contextDigest?: ContextDigest;
  /** 本次请求的消息摘要；只用于诊断缓存前缀，不写入上下文。 */
  requestDigest?: Array<{ role: string; length: number; preview: string; hash: string }>;
}

function digestRequest(messages: readonly IPUMessage[]): Array<{ role: string; length: number; preview: string; hash: string }> {
  return messages.map((message) => {
    const content = String(message.content ?? "");
    return {
      role: message.role,
      length: content.length,
      preview: content.slice(0, 160),
      hash: createHash("sha1").update(content).digest("hex").slice(0, 12),
    };
  });
}

function abortError(): Error {
  const error = new Error("已停止生成");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

/**
 * 让一次等待也能被中止：模型请求和工具执行都套这一层。
 *
 * 没有它的话，一个不理会 signal 的工具（或供应商连接）会把整轮拖住，
 * 角色锁不释放，用户后面的消息全部"没反应"。
 */
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * 工具循环的输入：**生产路径只能给 frame**。
 * `legacyMessages` 仅用于单测夹具（生产代码由测试扫描禁止使用）。
 */
export interface ToolLoopInput {
  frame?: ContextFrame;
  legacyMessages?: readonly IPUMessage[];
}

export interface ToolRoundTranscript {
  /** 这一轮 assistant 的正文（通常为空）。 */
  assistantText: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  results: Array<{ id: string; name: string; text: string; time?: string }>;
  /** 这一轮模型响应实际发生时间；历史落库用它，而不是落库时的统一 now。 */
  time?: string;
  /** 这一轮供应商服务端工具（web_search）发起的检索。 */
  serverSearches?: IPUServerSearch[];
  /** 这一轮模型调用的智点估算（输入/思考/回答）。 */
  usage?: TurnUsage;
  /** 供应商返回的真实 token；没有时由 usage 估算兜底。 */
  tokens?: IPUUsage;
}

export interface ToolLoopResult {
  finalText: string;
  calls: Array<{ call: ToolCall; result: ToolResult }>;
  rounds: number;
  /** 工具调用过程，按轮次记录，供历史与渲染使用。 */
  transcript: ToolRoundTranscript[];
  /** 整轮累积的思考过程。 */
  reasoning: string;
  /** 整轮所有模型调用的智点合计。 */
  usage?: TurnUsage;
  /** 整轮真实 token 合计。 */
  tokens?: IPUUsage;
  /** 最后一次模型请求的输入 token：这才是"当前上下文多大"；累计值会把同一段历史重复计。 */
  contextTokens?: number;
  /** 最后一次请求里命中缓存的部分；和 contextTokens 一起画"缓存 / 新增"两段。 */
  cachedContextTokens?: number;
  /** 本轮供应商服务端搜索汇总；历史落库后供刷新回看。 */
  serverSearches?: IPUServerSearch[];
  /** 最后一次请求的上下文指纹。 */
  contextDigest?: ContextDigest;
}

export function parseToolCall(reply: string): { call: ToolCall } | { error: string } | null {
  const fenced = /```tool[^\n]*\n([\s\S]*?)```/.exec(reply);
  if (!fenced) return null;
  const body = fenced[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { error: "工具调用不是合法 JSON" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { error: "工具调用必须是 JSON 对象" };
  const record = parsed as Record<string, unknown>;
  const name = record.name;
  if (typeof name !== "string" || name.length === 0) return { error: "工具调用缺少 name" };
  const args = record.arguments ?? {};
  if (typeof args !== "object" || args === null || Array.isArray(args)) return { error: "arguments 必须是对象" };
  return { call: { name, arguments: args as Record<string, unknown> } };
}

/**
 * 从正文里解析文本工具调用（可能多个）。
 *
 * 长尾工具不在 `tools` 字段里（否则加载一个类别就让整段消息缓存失效），
 * 只能靠块 2 的定义 + 这种文本协议调用。
 */
export function parseTextToolCalls(content: string): Array<{ call: ToolCall; arguments: string } | { error: string }> {
  const blocks = [...content.matchAll(/```tool[^\n]*\n([\s\S]*?)```/g)];
  return blocks.map((match) => {
    const body = match[1].trim();
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return { error: "工具调用不是合法 JSON" };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { error: "工具调用必须是 JSON 对象" };
    }
    const record = parsed as Record<string, unknown>;
    if (typeof record.name !== "string" || record.name.length === 0) {
      return { error: "工具调用缺少 name" };
    }
    const args = record.arguments ?? {};
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      return { error: "arguments 必须是对象" };
    }
    return {
      call: { name: record.name, arguments: args as Record<string, unknown> },
      arguments: JSON.stringify(args),
    };
  });
}

export function buildToolCatalog(tools: ToolSummary[]): string {
  const lines = [
    "可用工具（需要时按下面的格式调用，一次只调一个）：",
    "```tool",
    '{"name":"工具名","arguments":{...}}',
    "```",
    "只允许这一种格式。不要输出任何原生函数调用标记（例如 DSML、function_call、<|...|>）——",
    "那些不会被识别，还会污染对话。",
  ];
  for (const tool of tools) {
    const parameters = Object.entries(tool.parameters)
      .map(([key, schema]) => `${key}${schema.required ? "（必填）" : ""}`)
      .join("、");
    lines.push(`- ${tool.name}(${parameters})：${tool.description}`);
  }
  lines.push("拿到工具结果后继续；不需要工具就直接回答。");
  return lines.join("\n");
}

/**
 * 提示词协议只要"调用格式"：工具清单与参数已经在文首「常驻」里，
 * 再列一遍就是同一份内容进两次上下文。
 */
export function buildToolFormatHint(): string {
  return [
    "可用工具见文首「常驻」与块 2「工具清单」。需要时按下面的格式调用，一次只调一个：",
    "```tool",
    '{"name":"工具名","arguments":{...}}',
    "```",
    "只允许这一种格式。不要输出任何原生函数调用标记（例如 DSML、function_call、<|...|>）——",
    "那些不会被识别，还会污染对话。",
  ].join("\n");
}

function parseArguments(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {  try {
    const parsed = JSON.parse(raw.length > 0 ? raw : "{}") as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "参数必须是 JSON 对象" };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: "参数不是合法 JSON" };
  }
}

function resolveFrame(input: ToolLoopInput): ContextFrame {
  if (input.frame) return input.frame;
  return createLooseFrame(input.legacyMessages ?? []);
}

/** 工具定义从文档工具通道里解析而来（context-frame 负责），这里只在缺失时兜底。 */
function schemasOf(frame: ContextFrame, fallback: ToolSummary[]): IPUToolSchema[] {
  if (frame.tools.length > 0) return [...frame.tools];
  if (frame.doc.tools.length > 0) return toIPUToolSchemas(frame.doc.tools as unknown as ToolSummary[]);
  return toIPUToolSchemas(fallback);
}

/** 工具次数用尽时，再要一次"不带工具的最终回答"，而不是甩一句系统提示给用户。 */
async function finalAnswerWithoutTools(options: ToolLoopOptions, frame: ContextFrame, maxToolCalls: number): Promise<string> {
  try {
    const finalFrame = frame.withEntries([{
      role: "user",
      text: `（本轮工具调用已达上限 ${maxToolCalls} 次。请不要再调用工具，基于已经拿到的信息直接给出最终回答。）`,
      time: "",
    }]);
    const final = await raceAbort(
      options.ipu.complete({ purpose: "chat", messages: finalFrame.messages }),
      options.signal,
    );
    return stripForeignToolMarkup(final.trim());
  } catch {
    return `（工具调用已达上限 ${maxToolCalls} 次，且未能生成最终回答）`;
  }
}

async function runNativeLoop(options: ToolLoopOptions, input: ToolLoopInput): Promise<ToolLoopResult> {
  const ipu = options.ipu;
  const maxToolCalls = options.maxToolCalls ?? 20;
  /** 上下文帧是唯一来源：每轮的过程消息都先写进文档 transient，再重渲染出消息。 */
  let frame = resolveFrame(input);
  const schemas = options.tools ?? schemasOf(frame, options.invoker.list());
  const calls: Array<{ call: ToolCall; result: ToolResult }> = [];
  const transcript: ToolRoundTranscript[] = [];
  const allSearches: IPUServerSearch[] = [];
  const reasoningParts: string[] = [];
  const usedTools: string[] = [];
  const totalUsage: TurnUsage = { inputIcp: 0, reasoningIcp: 0, answerIcp: 0, totalIcp: 0 };
  const totalTokens: IPUUsage = { inputTokens: 0, outputTokens: 0 };
  let lastInputTokens: number | undefined;
  let lastCachedInputTokens: number | undefined;
  const addUsage = (usage: TurnUsage): TurnUsage => {
    totalUsage.inputIcp += usage.inputIcp;
    totalUsage.reasoningIcp += usage.reasoningIcp;
    totalUsage.answerIcp += usage.answerIcp;
    totalUsage.totalIcp += usage.totalIcp;
    if (usage.cachedInputIcp) totalUsage.cachedInputIcp = (totalUsage.cachedInputIcp ?? 0) + usage.cachedInputIcp;
    if (usage.costUsd) totalUsage.costUsd = (totalUsage.costUsd ?? 0) + usage.costUsd;
    return usage;
  };
  const addTokens = (tokens: IPUUsage | undefined): void => {
    if (!tokens) return;
    totalTokens.inputTokens += tokens.inputTokens;
    totalTokens.outputTokens += tokens.outputTokens;
    totalTokens.totalTokens = (totalTokens.totalTokens ?? 0) + (tokens.totalTokens ?? 0);
    if (tokens.cachedInputTokens) totalTokens.cachedInputTokens = (totalTokens.cachedInputTokens ?? 0) + tokens.cachedInputTokens;
    if (tokens.reasoningTokens) totalTokens.reasoningTokens = (totalTokens.reasoningTokens ?? 0) + tokens.reasoningTokens;
  };
  let rounds = 0;
  for (;;) {
    rounds += 1;
    throwIfAborted(options.signal);
    options.onEvent?.({ kind: "model/round", round: rounds });
    options.onEvent?.({ kind: "step/start", round: rounds });
    frame = options.onBeforeRound?.(frame, rounds) ?? frame;
    if (rounds > maxToolCalls + 2) {
      return {
        finalText: await finalAnswerWithoutTools(options, frame, maxToolCalls),
        calls,
        rounds,
        transcript,
        reasoning: reasoningParts.join(""),
        usage: totalUsage,
        tokens: totalTokens,
        contextDigest: frame.digest,
        ...(lastInputTokens !== undefined ? { contextTokens: lastInputTokens } : {}),
        ...(lastCachedInputTokens !== undefined ? { cachedContextTokens: lastCachedInputTokens } : {}),
        ...(allSearches.length > 0 ? { serverSearches: allSearches } : {}),
      };
    }
    const messages = frame.messages;
    const request = { purpose: "chat", messages, tools: schemas };
    options.onRequest?.({ round: rounds, messages: [...messages], tools: schemas });
    const roundInput = messages.map((message) => message.content).join("\n");
    const startedAt = Date.now();
    let result: IPUToolResult;
    try {
      result = options.onDelta && ipu.streamTools
        ? await raceAbort(ipu.streamTools(request, options.onDelta, options.onReasoning, options.signal), options.signal)
        : await raceAbort(ipu.completeWithTools!(request, options.signal), options.signal);
    } catch (error) {
      options.onEvent?.({
        kind: "step/end",
        round: rounds,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    options.onEvent?.({ kind: "step/end", round: rounds, ok: true });
    addTokens(result.usage);
    options.onResponse?.({
      round: rounds,
      ...(result.usage?.inputTokens !== undefined ? { inputTokens: result.usage.inputTokens } : {}),
      ...(result.usage?.cachedInputTokens !== undefined ? { cachedInputTokens: result.usage.cachedInputTokens } : {}),
      ...(result.usage?.outputTokens !== undefined ? { outputTokens: result.usage.outputTokens } : {}),
    });
    if (result.usage?.inputTokens !== undefined) lastInputTokens = result.usage.inputTokens;
    if (result.usage?.cachedInputTokens !== undefined) lastCachedInputTokens = result.usage.cachedInputTokens;
    const roundPricing = options.pricingFor?.() ?? options.pricing;
    const roundUsage = addUsage(
      result.usage
        ? usageFromTokens(result.usage, result.reasoning ?? "", result.content ?? "", roundPricing)
        : estimateTurnUsage(roundInput, result.reasoning ?? "", result.content ?? ""),
    );
    options.onCall?.({
      round: rounds,
      kind: rounds === 1 ? "chat" : "tool",
      usage: roundUsage,
      ...(result.usage ? { tokens: result.usage } : {}),
      latencyMs: Date.now() - startedAt,
      ...(result.toolCalls.length > 0
        ? { tools: [...new Set([...usedTools, ...result.toolCalls.map((call) => call.name)])] }
        : usedTools.length > 0 ? { tools: [...usedTools] } : {}),
      ...(() => {
        const lastUser = [...messages].reverse().find((message) => message.role === "user");
        return lastUser?.content ? { userText: lastUser.content } : {};
      })(),
      ...(result.toolCalls.length > 0
        ? {
            toolCalls: result.toolCalls.map((toolCall) => ({
              name: toolCall.name,
              arguments: toolCall.arguments,
            })),
          }
        : {}),
      ...(result.content ? { assistantText: result.content } : {}),
      contextDigest: frame.digest,
      requestDigest: digestRequest(messages),
    });
    if (result.reasoning) reasoningParts.push(result.reasoning);
    if (result.serverSearches && result.serverSearches.length > 0) {
      allSearches.push(...result.serverSearches);
      options.onEvent?.({ kind: "search/results", searches: result.serverSearches });
    }
    // 长尾工具走文本协议：模型在正文里输出 ```tool 块（它们不在 tools 字段里）。
    if (result.toolCalls.length === 0) {
      const textCalls = parseTextToolCalls(result.content);
      if (textCalls.length > 0) {
        const remaining = Math.max(0, maxToolCalls - calls.length);
        if (remaining === 0) {
          return {
            finalText: await finalAnswerWithoutTools(options, frame, maxToolCalls),
            calls,
            rounds,
            transcript,
            reasoning: reasoningParts.join(""),
            usage: totalUsage,
            tokens: totalTokens,
            contextDigest: frame.digest,
            ...(lastInputTokens !== undefined ? { contextTokens: lastInputTokens } : {}),
            ...(lastCachedInputTokens !== undefined ? { cachedContextTokens: lastCachedInputTokens } : {}),
            ...(allSearches.length > 0 ? { serverSearches: allSearches } : {}),
          };
        }
        const acceptedText = textCalls.slice(0, remaining);
        const round: ToolRoundTranscript = {
          assistantText: result.content ?? "",
          toolCalls: [],
          results: [],
          time: options.now?.() ?? "",
          usage: roundUsage,
          ...(result.usage ? { tokens: result.usage } : {}),
        };
        frame = frame.withEntries([{ role: "assistant", text: result.content ?? "", time: "" }]);
        const entries: RenderedMessageInput[] = [];
        for (const [index, entry] of acceptedText.entries()) {
          const id = `text-${rounds}-${index}`;
          if ("error" in entry) {
            const text = `工具调用格式错误：${entry.error}。请按块 2「临时工具定义」的格式重试。`;
            entries.push({ role: "user", text, time: "" });
            continue;
          }
          const name = entry.call.name;
          const args = entry.call.arguments;
          options.onEvent?.({ kind: "tool/call", id, name, arguments: args, assistantText: result.content ?? "" });
          const outcome = await raceAbort(
            options.invoker.invoke(name, args, options.onEvent, options.signal, id),
            options.signal,
          );
          options.onEvent?.({ kind: "tool/result", id, name, ok: outcome.ok, text: outcome.text });
          calls.push({ call: entry.call, result: outcome });
          usedTools.push(name);
          round.toolCalls.push({ id, name, arguments: entry.arguments });
          round.results.push({ id, name, text: outcome.text, time: options.now?.() ?? "" });
          entries.push({ role: "user", text: `[工具结果：${name}]\n${outcome.text}`, time: "" });
        }
        transcript.push(round);
        frame = frame.withEntries(entries);
        continue;
      }
      return {
        finalText: stripForeignToolMarkup(result.content.trim()),
        calls,
        rounds,
        transcript,
        reasoning: reasoningParts.join(""),
        usage: totalUsage,
        tokens: totalTokens,
        contextDigest: frame.digest,
        ...(lastInputTokens !== undefined ? { contextTokens: lastInputTokens } : {}),
        ...(lastCachedInputTokens !== undefined ? { cachedContextTokens: lastCachedInputTokens } : {}),
        ...(allSearches.length > 0 ? { serverSearches: allSearches } : {}),
      };
    }
    if (calls.length >= maxToolCalls) {
      return {
        finalText: await finalAnswerWithoutTools(options, frame, maxToolCalls),
        calls,
        rounds,
        transcript,
        reasoning: reasoningParts.join(""),
        usage: totalUsage,
        tokens: totalTokens,
        contextDigest: frame.digest,
        ...(lastInputTokens !== undefined ? { contextTokens: lastInputTokens } : {}),
        ...(lastCachedInputTokens !== undefined ? { cachedContextTokens: lastCachedInputTokens } : {}),
        ...(allSearches.length > 0 ? { serverSearches: allSearches } : {}),
      };
    }
    const accepted: IPUToolCall[] = result.toolCalls.slice(0, maxToolCalls - calls.length);
    usedTools.push(...accepted.map((call) => call.name));
    const assistantEntry: RenderedMessageInput = {
      role: "assistant",
      text: result.content ?? "",
      time: "",
      toolCalls: accepted.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments })),
      // 思考模型（DeepSeek thinking）要求把 reasoning_content 原样回传，否则 400。
      ...(result.reasoning ? { reasoningContent: result.reasoning } : {}),
      ...(result.thinkingSignature ? { thinkingSignature: result.thinkingSignature } : {}),
    };
    frame = frame.withEntries([assistantEntry]);
    const round: ToolRoundTranscript = {
      assistantText: result.content ?? "",
      toolCalls: accepted.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments })),
      results: [],
      time: options.now?.() ?? "",
      ...(result.serverSearches && result.serverSearches.length > 0
        ? { serverSearches: result.serverSearches }
        : {}),
      usage: roundUsage,
      ...(result.usage ? { tokens: result.usage } : {}),
    };
    transcript.push(round);
    const summaries = new Map(options.invoker.list().map((tool) => [tool.name, tool]));
    const prepared = accepted.map((toolCall) => ({
      toolCall,
      parsed: parseArguments(toolCall.arguments),
    }));
    for (const entry of prepared) {
      const args = entry.parsed.ok ? entry.parsed.value : {};
      options.onEvent?.({
        kind: "tool/call",
        id: entry.toolCall.id,
        name: entry.toolCall.name,
        arguments: args,
        assistantText: result.content ?? "",
      });
    }
    // 只读工具同一轮并行跑；只要有写操作就按声明顺序串行，避免互相踩。
    const canRunInParallel =
      prepared.length > 1 &&
      prepared.every((entry) => entry.parsed.ok && summaries.get(entry.toolCall.name)?.concurrencySafe === true);
    const outcomes: ToolResult[] = canRunInParallel
      ? await Promise.all(
          prepared.map((entry) =>
            raceAbort(
              options.invoker.invoke(
                entry.toolCall.name,
                entry.parsed.ok ? entry.parsed.value : {},
                options.onEvent,
                options.signal,
                entry.toolCall.id,
              ),
              options.signal,
            ),
          ),
        )
      : [];
    if (!canRunInParallel) {
      for (const entry of prepared) {
        throwIfAborted(options.signal);
        outcomes.push(
          entry.parsed.ok
            ? await raceAbort(
                options.invoker.invoke(entry.toolCall.name, entry.parsed.value, options.onEvent, options.signal, entry.toolCall.id),
                options.signal,
              )
            : { ok: false, text: `工具参数不合法：${entry.parsed.error}` },
        );
      }
    }
    throwIfAborted(options.signal);
    const resultEntries: RenderedMessageInput[] = [];
    // 同一轮可能并行调用多个工具；所有 tool 结果必须先连续回灌，
    // 再追加媒体 user 消息，否则供应商会判定“assistant tool_calls 后缺少 tool 结果”。
    const mediaParts: IPUMessagePart[] = [];
    for (let index = 0; index < prepared.length; index += 1) {
      const entry = prepared[index];
      const outcome = outcomes[index];
      const args = entry.parsed.ok ? entry.parsed.value : {};
      options.onEvent?.({ kind: "tool/result", id: entry.toolCall.id, name: entry.toolCall.name, ok: outcome.ok, text: outcome.text });
      calls.push({ call: { name: entry.toolCall.name, arguments: args }, result: outcome });
      round.results.push({ id: entry.toolCall.id, name: entry.toolCall.name, text: outcome.text, time: options.now?.() ?? "" });
      resultEntries.push({
        role: "tool",
        text: outcome.text,
        time: "",
        toolCallId: entry.toolCall.id,
        toolName: entry.toolCall.name,
      });
      if (outcome.parts && outcome.parts.length > 0) {
        mediaParts.push(...outcome.parts);
      }
    }
    // 工具带回的图片等片段：等所有 tool 结果到齐后，作为一条 user 消息注入，让视觉模型真的看到。
    if (mediaParts.length > 0) {
      resultEntries.push({ role: "user", text: "[工具返回的媒体]", time: "", parts: mediaParts });
    }
    frame = frame.withEntries(resultEntries);
  }
}

async function runPromptLoop(options: ToolLoopOptions, input: ToolLoopInput): Promise<ToolLoopResult> {
  // 提示词协议没有 tools 字段：工具定义留在块 2 正文里，只在块 0 追加调用格式。
  let frame = resolveFrame(input).withProjection("text").withSystemAppendix(buildToolFormatHint());
  const calls: Array<{ call: ToolCall; result: ToolResult }> = [];
  const maxToolCalls = options.maxToolCalls ?? 8;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    throwIfAborted(options.signal);
    options.onEvent?.({ kind: "model/round", round: attempts });
    options.onEvent?.({ kind: "step/start", round: attempts });
    frame = options.onBeforeRound?.(frame, attempts) ?? frame;
    options.onRequest?.({ round: attempts, messages: [...frame.messages], tools: [] });
    let reply: string;
    try {
      reply =
        options.onDelta && options.ipu.streamText
          ? (await raceAbort(
              options.ipu.streamText({ purpose: "chat", messages: frame.messages }, options.onDelta),
              options.signal,
            )).trim()
          : (await raceAbort(
              options.ipu.complete({ purpose: "chat", messages: frame.messages }),
              options.signal,
            )).trim();
    } catch (error) {
      options.onEvent?.({
        kind: "step/end",
        round: attempts,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    options.onEvent?.({ kind: "step/end", round: attempts, ok: true });
    options.onResponse?.({ round: attempts });
    const parsed = parseToolCall(reply);
    if (parsed === null) {
      if (looksLikeForeignToolCall(reply)) {
        frame = frame.withEntries([
          { role: "assistant", text: reply, time: "" },
          {
            role: "user",
            time: "",
            text:
              "你刚才用的是原生函数调用格式，这里不识别。请改用 ```tool 代码块：\n```tool\n{\"name\":\"工具名\",\"arguments\":{...}}\n```",
          },
        ]);
        continue;
      }
      return {
        finalText: stripForeignToolMarkup(reply),
        calls,
        rounds: attempts,
        transcript: [],
        reasoning: "",
        contextDigest: frame.digest,
      };
    }
    if (attempts > maxToolCalls + 2) {
      return {
        finalText: await finalAnswerWithoutTools(options, frame, maxToolCalls),
        calls,
        rounds: attempts,
        transcript: [],
        reasoning: "",
        contextDigest: frame.digest,
      };
    }
    if ("error" in parsed) {
      frame = frame.withEntries([
        { role: "assistant", text: reply, time: "" },
        { role: "user", text: `工具调用格式错误：${parsed.error}。请按目录里的格式重试。`, time: "" },
      ]);
      continue;
    }
    if (calls.length >= maxToolCalls) {
      return {
        finalText: await finalAnswerWithoutTools(options, frame, maxToolCalls),
        calls,
        rounds: attempts,
        transcript: [],
        reasoning: "",
        contextDigest: frame.digest,
      };
    }
    const parsedCallId = (parsed.call as { id?: string }).id;
    options.onEvent?.({ kind: "tool/call", ...(parsedCallId ? { id: parsedCallId } : {}), name: parsed.call.name, arguments: parsed.call.arguments });
    const result = await raceAbort(
      options.invoker.invoke(parsed.call.name, parsed.call.arguments, options.onEvent, options.signal, parsedCallId),
      options.signal,
    );
    options.onEvent?.({ kind: "tool/result", ...(parsedCallId ? { id: parsedCallId } : {}), name: parsed.call.name, ok: result.ok, text: result.text });
    calls.push({ call: parsed.call, result });
    frame = frame.withEntries([
      { role: "assistant", text: reply, time: "" },
      { role: "user", text: `[工具结果：${parsed.call.name}]\n${result.text}`, time: "" },
    ]);
  }
}

export async function runToolLoop(options: ToolLoopOptions, input: ToolLoopInput): Promise<ToolLoopResult> {
  let partialText = "";
  const withPartial = options.onDelta
    ? {
        ...options,
        onDelta: (delta: string) => {
          partialText += delta;
          options.onDelta?.(delta);
        },
      }
    : options;
  try {
    if (options.ipu.completeWithTools || (options.onDelta && options.ipu.streamTools)) {
      return await runNativeLoop(withPartial, input);
    }
    return await runPromptLoop(withPartial, input);
  } catch (error) {
    // DSH 契约：取消时保留已经流给用户的正文，不能连历史一起丢。
    if (error instanceof Error && error.name === "AbortError" && partialText.length > 0) {
      (error as Error & { partialText?: string }).partialText = partialText;
    }
    throw error;
  }
}
