/**
 * history.json 存储：只增不减。
 * 对外暴露 append、readAll 与 updateText：正常轮次只追加；updateText 只给「用户编辑上下文」用
 * （规格 §0.5 的反向编辑），并且由调用方保证不碰已被摘要覆盖的区间。
 *
 * 落盘字段对齐参考实现：`content` / `tool_calls` / `tool_call_id` / `name`；
 * 读取时兼容旧文件的 `text` 字段。
 */

import { existsSync, readFileSync } from "node:fs";
import type { HistoryMessage, HistoryServerSearch, HistoryToolCall, MessageAttachment, MessageRole, MessageUsage } from "../data-shape/message.ts";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface AppendRequest {
  role: MessageRole;
  text: string;
  time: string;
  source?: string;
  hidden?: boolean;
  hop?: number;
  deliveryId?: string;
  toolCalls?: HistoryToolCall[];
  toolCallId?: string;
  toolName?: string;
  reasoning?: string;
  usage?: MessageUsage;
  attachments?: MessageAttachment[];
  serverSearches?: HistoryServerSearch[];
}

export interface HistoryStore {
  readAll(): HistoryMessage[];
  /** 改一条消息的正文；找不到返回 null。 */
  updateText(id: number, text: string): HistoryMessage | null;
  append(request: AppendRequest): HistoryMessage;
}

interface StoredMessage {
  id: number;
  role: MessageRole;
  content?: string;
  text?: string;
  time: string;
  source?: string;
  hidden?: boolean;
  hop?: number;
  delivery_id?: string;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
  tool_call_id?: string;
  reasoning?: string;
  usage?: MessageUsage;
  attachments?: MessageAttachment[];
  server_searches?: HistoryServerSearch[];
  name?: string;
}

function fromStored(stored: StoredMessage, index: number): HistoryMessage {
  const message: HistoryMessage = {
    // 参考实现不存 id，下标就是编号（msg_indices 用的也是下标）。
    id: typeof stored.id === "number" ? stored.id : index,
    role: stored.role,
    text: stored.content ?? stored.text ?? "",
    time: stored.time,
  };
  if (stored.hop !== undefined) message.hop = stored.hop;
  if (typeof stored.delivery_id === "string" && stored.delivery_id.length > 0) message.deliveryId = stored.delivery_id;
  if (stored.hidden === true) message.hidden = true;
  if (typeof stored.source === "string" && stored.source.length > 0) message.source = stored.source;
  if (Array.isArray(stored.tool_calls) && stored.tool_calls.length > 0) {
    message.toolCalls = stored.tool_calls.map((call, index) => ({
      id: call.id ?? `call-${index + 1}`,
      name: call.function?.name ?? "",
      arguments: call.function?.arguments ?? "{}",
    }));
  }
  if (stored.tool_call_id !== undefined) message.toolCallId = stored.tool_call_id;
  if (stored.usage !== undefined) message.usage = stored.usage;
  if (typeof stored.reasoning === "string") message.reasoning = stored.reasoning;
  if (stored.name !== undefined) message.toolName = stored.name;
  if (Array.isArray(stored.attachments)) message.attachments = stored.attachments;
  if (Array.isArray(stored.server_searches) && stored.server_searches.length > 0) {
    message.serverSearches = stored.server_searches;
  }
  return message;
}

function toStored(message: HistoryMessage): Record<string, unknown> {
  const stored: Record<string, unknown> = {
    role: message.role,
    content: message.text,
    time: message.time,
  };
  if (message.hop !== undefined) stored.hop = message.hop;
  if (message.deliveryId !== undefined) stored.delivery_id = message.deliveryId;
  if (message.source !== undefined) stored.source = message.source;
  if (message.hidden === true) stored.hidden = true;
  if (message.toolCalls && message.toolCalls.length > 0) {
    stored.tool_calls = message.toolCalls.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.arguments },
    }));
  }
  if (message.toolCallId !== undefined) stored.tool_call_id = message.toolCallId;
  if (message.toolName !== undefined) stored.name = message.toolName;
  if (message.usage !== undefined) stored.usage = message.usage;
  if (message.reasoning !== undefined) stored.reasoning = message.reasoning;
  if (message.attachments !== undefined) stored.attachments = message.attachments;
  if (message.serverSearches && message.serverSearches.length > 0) stored.server_searches = message.serverSearches;
  return stored;
}

/** 把磁盘上的 JSON 文本解析成历史消息（查看器与存储共用同一套字段兼容）。 */
export function parseStoredMessages(raw: string): HistoryMessage[] {
  if (raw.trim().length === 0) return [];
  return (JSON.parse(raw) as StoredMessage[]).map((stored, index) => fromStored(stored, index));
}

export function createHistoryStore(filePath: string): HistoryStore {
  function readAll(): HistoryMessage[] {
    if (!existsSync(filePath)) return [];
    return parseStoredMessages(readFileSync(filePath, "utf8"));
  }

  function writeAll(messages: HistoryMessage[]): void {
    writeFileAtomically(filePath, `${JSON.stringify(messages.map(toStored), null, 2)}\n`);
  }

  return {
    readAll,
    updateText(id, text) {
      const messages = readAll();
      const index = messages.findIndex((message) => message.id === id);
      if (index === -1) return null;
      messages[index] = { ...messages[index], text };
      writeAll(messages);
      return messages[index];
    },
    append(request) {
      const messages = readAll();
      const previous = messages[messages.length - 1];
      const message: HistoryMessage = {
        id: previous ? previous.id + 1 : 0,
        role: request.role,
        text: request.text,
        time: request.time,
      };
      if (request.hop !== undefined) message.hop = request.hop;
      if (request.deliveryId !== undefined) message.deliveryId = request.deliveryId;
      if (request.source !== undefined) message.source = request.source;
      if (request.hidden === true) message.hidden = true;
      if (request.toolCalls !== undefined) message.toolCalls = request.toolCalls;
      if (request.reasoning !== undefined) message.reasoning = request.reasoning;
      if (request.usage !== undefined) message.usage = request.usage;
      if (request.toolCallId !== undefined) message.toolCallId = request.toolCallId;
      if (request.toolName !== undefined) message.toolName = request.toolName;
      if (request.attachments !== undefined) message.attachments = request.attachments;
      if (request.serverSearches !== undefined) message.serverSearches = request.serverSearches;
      messages.push(message);
      writeAll(messages);
      return message;
    },
  };
}
