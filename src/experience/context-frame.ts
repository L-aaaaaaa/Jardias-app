/**
 * 上下文帧（ContextFrame）：本轮请求真正会发出去的上下文。
 *
 * 唯一性约定：
 *   - messages 只能由 `createContextFrame(doc)` 从经验文档渲染出来，类型是只读数组；
 *   - 本轮新增的过程消息（工具调用/结果/回忆产物）只能走 `withEntries()`，它会先写进
 *     `doc.transient` 再重渲染——"往 messages 里 push 一条"这个动作不存在；
 *   - 块 3 的正文、媒体片段都来自文档字段，不再在渲染之后替换消息。
 *
 * 为什么不是直接返回 `IPUMessage[]`：普通数组谁都能改。只要 AI 或人手上有可变数组，
 * "顺手塞一条"就是最省事的局部最优，而这条不变量又不会跨上下文存活。
 * 把追加收成方法、把数组收成只读，约束就从"记得别这样写"变成"写不出来"。
 *
 * digest 用于缓存对账：同一份文档渲染两次 hash 必须一致；块 1 hash 没变却掉缓存，
 * 问题就不在块 1。
 */

import { createHash } from "node:crypto";
import type { DocumentTool, ExperienceDocument, RenderedMessageInput } from "../data-shape/experience.ts";
import type { IPUMessage, IPUMessagePart, IPUToolSchema } from "../ipu/ipu.ts";
import { assembleMessages } from "./assemble-messages.ts";
import { renderAttachmentLine, renderExperience, splitDocument } from "./render-experience.ts";

export interface ContextBlockDigest {
  /** 0..3 是文档四块，4 起是本轮过程消息。 */
  index: number;
  role: IPUMessage["role"];
  characters: number;
  /** 随消息发送的媒体片段数（图片/视频），文本里看不出来，单独记。 */
  mediaParts: number;
  hash: string;
}

export interface ContextDigest {
  /** 全部内容的合并 hash：一轮请求一个指纹。 */
  totalHash: string;
  characters: number;
  blocks: ContextBlockDigest[];
  /** 工具定义数量与指纹（来自文档工具通道里每个工具末尾的 JSON，即请求的 tools 字段）。 */
  toolCount?: number;
  toolsHash?: string;
  /** 工具定义从正文投影到 tools 字段后，正文少掉的字符数。 */
  projectedCharacters?: number;
}

/**
 * 工具定义的传输方式：
 *   - `field`：从工具通道里每个工具末尾的 JSON 解析成请求的 tools 字段，整段正文丢掉（不重复进两次）；
 *   - `text`：留在块 2 正文里（提示词协议模型只能读文本）。
 */
export type ContextToolProjection = "field" | "text";

export interface ContextFrame {
  /** 本轮文档：唯一事实来源。 */
  readonly doc: ExperienceDocument;
  /** 实际发给模型的消息：四块 + 本轮过程消息；只读。 */
  readonly messages: readonly IPUMessage[];
  /** 从文档块 2 解析出来的工具定义；`field` 投影时随请求发送。 */
  readonly tools: readonly IPUToolSchema[];
  readonly projection: ContextToolProjection;
  readonly digest: ContextDigest;
  /** 追加本轮过程消息（先写 doc.transient，再重渲染）。 */
  withEntries(entries: RenderedMessageInput[]): ContextFrame;
  /** 往块 0 追加一段系统级补丁（例如提示词协议模型的工具目录）。 */
  withSystemAppendix(text: string): ContextFrame;
  /** 切换工具定义的传输方式（提示词协议走 text）。 */
  withProjection(mode: ContextToolProjection): ContextFrame;
}

function sha1(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 12);
}

/** 文档四块：transient 不重复渲染进块 1，它作为独立消息追加在后面。 */
function baseDocument(doc: ExperienceDocument): ExperienceDocument {
  return doc.transient.length === 0 ? doc : { ...doc, transient: [] };
}

function transientToWire(entry: RenderedMessageInput): IPUMessage | null {
  if (entry.role === "system_trigger") return null;
  const parts = entry.parts;
  const withParts = parts && parts.length > 0
    ? {
        parts: [
          ...(entry.text.length > 0 ? [{ type: "text" as const, text: entry.text }] : []),
          ...parts,
        ],
      }
    : {};
  if (entry.role === "tool") {
    return {
      role: "tool",
      content: entry.text,
      ...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {}),
      ...withParts,
    };
  }
  if (entry.toolCalls && entry.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: entry.text,
      toolCalls: entry.toolCalls,
      ...(entry.reasoningContent ? { reasoningContent: entry.reasoningContent } : {}),
      ...(entry.thinkingSignature ? { thinkingSignature: entry.thinkingSignature } : {}),
      ...withParts,
    };
  }
  return {
    role: entry.role === "assistant" ? "assistant" : "user",
    content: entry.text,
    ...withParts,
  };
}

/** 消息数组 → 逐块指纹；`context-audit` 用它把磁盘文档和真实请求放在同一把尺子上。 */
export function digestMessages(
  messages: readonly IPUMessage[],
  meta?: { tools?: readonly IPUToolSchema[]; projectedCharacters?: number },
): ContextDigest {
  const blocks = messages.map((message, index) => ({
    index,
    role: message.role,
    characters: message.content.length,
    mediaParts: (message.parts ?? []).filter((part) => part.type !== "text").length,
    hash: sha1(`${message.role}\u0000${message.content}`),
  }));
  const messageHash = sha1(messages.map((message) => `${message.role}\u0000${message.content}`).join("\u0001"));
  const tools = meta?.tools ?? [];
  const toolsHash = tools.length > 0 ? sha1(JSON.stringify(tools)) : undefined;
  return {
    totalHash: toolsHash ? sha1(`${messageHash}\u0002${toolsHash}`) : messageHash,
    characters: messages.reduce((sum, message) => sum + message.content.length, 0),
    blocks,
    ...(toolsHash ? { toolCount: tools.length, toolsHash } : {}),
    ...(meta?.projectedCharacters ? { projectedCharacters: meta.projectedCharacters } : {}),
  };
}

/**
 * 工具通道里每个工具末尾的 json 围栏 → 请求的 tools 字段。
 *
 * 只认围栏、不认标题：这样文档排版（组名、层级、加粗）随便改都不影响解析。
 * 描述里如果也有 json 片段，它不是工具定义（没有 name），跳过即可。
 */
function parseToolDefinitions(toolsText: string): IPUToolSchema[] {
  const tools: IPUToolSchema[] = [];
  const pattern = /\n(`{3,})json\r?\n([\s\S]*?)\r?\n\1(?:\r?\n|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(toolsText)) !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[2].trim());
    } catch (error) {
      throw new Error(`工具定义不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
    }
    const record = parsed as { name?: unknown; description?: unknown; parameters?: unknown } | null;
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    if (typeof record.name !== "string" || record.name.length === 0) {
      // 有 parameters/description 却缺 name，说明是我们自己写坏了，不能当描述里的 json 跳过。
      if ("parameters" in record || "description" in record) throw new Error("工具定义缺少 name");
      continue;
    }
    tools.push({
      name: record.name,
      description: typeof record.description === "string" ? record.description : "",
      parameters: (record.parameters ?? {}) as Record<string, unknown>,
    });
  }
  if (tools.length === 0) throw new Error("工具通道里没有可解析的工具定义 JSON");
  return tools;
}

export interface RenderedContext {
  messages: readonly IPUMessage[];
  tools: IPUToolSchema[];
  projectedCharacters: number;
}

/**
 * 经验文档 → 四条消息 + 工具定义。
 *
 * 这是"文档是上下文唯一来源"的落点：tools 字段不是别处算好传进来的，而是从块 2 的
 * 工具通道里每个工具末尾的 JSON 解析出来的；解析后正文整段丢掉，避免一份内容进两次上下文。
 */
export function messagesFromMarkdown(markdown: string, projection: ContextToolProjection): RenderedContext {
  const { toolsText, messagesMarkdown } = splitDocument(markdown);
  const messages: IPUMessage[] = assembleMessages(messagesMarkdown);
  if (toolsText.length === 0) return { messages, tools: [], projectedCharacters: 0 };
  if (projection === "field") {
    return { messages, tools: parseToolDefinitions(toolsText), projectedCharacters: toolsText.length };
  }
  // 文本模式：工具定义并入块 0 之前（保持"工具在消息最前面"的顺序，消息数不变）。
  messages[0] = { ...messages[0], content: `${toolsText}\n\n${messages[0].content}` };
  return { messages, tools: [], projectedCharacters: 0 };
}

/**
 * 把历史媒体插回历史块里对应消息的附件行之后。
 * 历史仍然是一整块文本（Jardias 的经验文档模型），但图片属于原消息，不属于本轮输入。
 */
function attachHistoryMedia(
  message: IPUMessage,
  recent: ExperienceDocument["recent"],
  media: NonNullable<ExperienceDocument["historyMedia"]>,
): IPUMessage {
  if (media.length === 0 || (message.parts && message.parts.length > 0)) return message;
  const partsByAttachment = new Map<string, IPUMessagePart[]>();
  for (const item of media) {
    const list = partsByAttachment.get(item.attachmentId) ?? [];
    list.push(item.part);
    partsByAttachment.set(item.attachmentId, list);
  }
  const content = message.content;
  let cursor = 0;
  const parts: IPUMessagePart[] = [];
  for (const recentMessage of recent) {
    if (recentMessage.role === "system_trigger") continue;
    const attachments = recentMessage.attachments ?? [];
    if (attachments.length === 0) continue;
    const mediaParts = attachments.flatMap((attachment) => partsByAttachment.get(attachment.id) ?? []);
    if (mediaParts.length === 0) continue;
    const line = renderAttachmentLine(attachments);
    if (line.length === 0) continue;
    const heading = `### [${recentMessage.time}] ${recentMessage.role === "tool" ? `tool(${recentMessage.toolName ?? ""})` : recentMessage.role}`;
    const headingAt = content.indexOf(heading, cursor);
    if (headingAt < 0) continue;
    const lineAt = content.indexOf(line, headingAt + heading.length);
    if (lineAt < 0) continue;
    const lineEnd = lineAt + line.length;
    if (lineAt > cursor) parts.push({ type: "text", text: content.slice(cursor, lineAt) });
    parts.push({ type: "text", text: line });
    parts.push(...mediaParts);
    cursor = lineEnd;
  }
  if (parts.length === 0) return message;
  if (cursor < content.length) parts.push({ type: "text", text: content.slice(cursor) });
  return { ...message, parts };
}

function build(doc: ExperienceDocument, projection: ContextToolProjection): {
  messages: readonly IPUMessage[];
  tools: IPUToolSchema[];
  digest: ContextDigest;
} {
  const rendered = messagesFromMarkdown(renderExperience(baseDocument(doc)), projection);
  const messages: IPUMessage[] = [...rendered.messages];
  if ((doc.historyMedia?.length ?? 0) > 0) {
    const historyIndex = messages.findIndex(
      (message) => message.role === "user" && message.content.startsWith("# 历史"),
    );
    if (historyIndex >= 0) {
      messages[historyIndex] = attachHistoryMedia(messages[historyIndex]!, doc.recent, doc.historyMedia!);
    }
  }
  // 块 4（本次用户消息）的媒体：文本在正文里，字节挂在 parts 上；两者都来自文档。
  const media = doc.userMedia ?? [];
  const userBlockIndex = messages.length - 1;
  if (media.length > 0 && userBlockIndex >= 0) {
    const last = messages[userBlockIndex]!;
    messages[userBlockIndex] = {
      ...last,
      parts: [
        ...(last.content.length > 0 ? [{ type: "text" as const, text: last.content }] : []),
        ...media,
      ],
    };
  }
  for (const entry of doc.transient) {
    const message = transientToWire(entry);
    if (message) messages.push(message);
  }
  return {
    messages,
    tools: rendered.tools,
    digest: digestMessages(messages, {
      tools: rendered.tools,
      ...(rendered.projectedCharacters > 0 ? { projectedCharacters: rendered.projectedCharacters } : {}),
    }),
  };
}

export function createContextFrame(doc: ExperienceDocument, projection: ContextToolProjection = "field"): ContextFrame {
  const { messages, tools, digest } = build(doc, projection);
  return {
    doc,
    messages,
    tools,
    projection,
    digest,
    withEntries(entries) {
      if (entries.length === 0) return createContextFrame(doc, projection);
      const next: ExperienceDocument = { ...doc, transient: [...doc.transient, ...entries] };
      return createContextFrame(next, projection);
    },
    withSystemAppendix(text) {
      const appendix = text.trim();
      if (appendix.length === 0) return createContextFrame(doc, projection);
      const systemPrompt = doc.systemPrompt.length > 0 ? `${doc.systemPrompt}\n\n${appendix}` : appendix;
      return createContextFrame({ ...doc, systemPrompt }, projection);
    },
    withProjection(mode) {
      return mode === projection ? createContextFrame(doc, projection) : createContextFrame(doc, mode);
    },
  };
}

export interface ScratchFrameInput {
  systemPrompt: string;
  /** 单条用户输入，原样进块 3（不套 `## 本次用户消息` 包装）。 */
  userText: string;
  tools?: DocumentTool[];
}

/**
 * 非角色上下文（子代理等）：同一个渲染器，保证"能发出去的消息"只有一个出口。
 * 它没有历史/摘要/状态，四块里块 1、块 2 是占位。
 */
export function createScratchFrame(input: ScratchFrameInput): ContextFrame {
  return createContextFrame({
    systemPrompt: input.systemPrompt,
    state: "",
    tools: input.tools ?? [],
    timeline: [],
    topics: [],
    documents: [],
    recent: [],
    transient: [],
    userMessage: input.userText.length > 0 ? input.userText : null,
  });
}

/**
 * 宽松帧：调用方已经自带完整消息（**只给测试夹具与工具单测用**）。
 *
 * 生产代码不允许走这个入口——`tests/context-frame.test.ts` 会扫描 `src/**` 里的兼容字段名。
 * 它存在的唯一理由是：工具循环的单测只关心循环语义，不关心文档四块长什么样。
 */
export function createLooseFrame(messages: readonly IPUMessage[]): ContextFrame {
  const doc: ExperienceDocument = {
    systemPrompt: "",
    state: "",
    tools: [],
    timeline: [],
    topics: [],
    documents: [],
    recent: [],
    transient: [],
    userMessage: null,
  };
  const wire: IPUMessage[] = [...messages];
  return {
    doc,
    messages: wire,
    tools: [],
    projection: "text",
    digest: digestMessages(wire),
    withEntries(next) {
      return createLooseFrame([
        ...wire,
        ...next.flatMap((entry) => {
          const message = transientToWire(entry);
          return message ? [message] : [];
        }),
      ]);
    },
    withSystemAppendix(text) {
      return createLooseFrame([{ role: "system", content: text }, ...wire]);
    },
    withProjection() {
      // 宽松帧的消息已经定死，没有块 2 可解析；投影方式对它没有意义。
      return createLooseFrame(wire);
    },
  };
}
