/**
 * MCP 客户端：stdio 与 HTTP 两种传输，JSON-RPC 2.0。
 *
 * 生命周期：首次请求自动 initialize；传输失败后下一次请求重连。
 * 这里不做工具缓存——发现与调用由上层决定。
 */

import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export interface McpTransport {
  send(payload: string): Promise<void> | void;
  onMessage(handler: (line: string) => void): void;
  close(): void;
}

export class StdioTransport implements McpTransport {
  private child: ChildProcessWithoutNullStreams;
  private handler: (line: string) => void = () => {};

  constructor(command: string, args: string[] = [], env?: NodeJS.ProcessEnv) {
    this.child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env: env ?? process.env }) as ChildProcessWithoutNullStreams;
    let buffer = "";
    this.child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim().length > 0) this.handler(line);
      }
    });
  }

  send(payload: string): void {
    this.child.stdin.write(`${payload}\n`);
  }

  onMessage(handler: (line: string) => void): void {
    this.handler = handler;
  }

  close(): void {
    try {
      this.child.kill();
    } catch {
      // 已经退出就不管。
    }
  }
}

export class HttpTransport implements McpTransport {
  private readonly url: string;
  private readonly token?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(url: string, token?: string, fetchImpl: typeof fetch = fetch) {
    this.url = url;
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  private handler: (line: string) => void = () => {};

  async send(payload: string): Promise<void> {
    const response = await this.fetchImpl(this.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      },
      body: payload,
    });
    if (!response.ok) throw new Error(`MCP HTTP ${response.status}`);
    const text = await response.text();
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream")) {
      this.handleSse(text);
      return;
    }
    // 普通 JSON 响应：保留完整对象，不要按行拆。
    if (text.trim().length > 0) this.handler(text.trim());
  }

  /** 解析 SSE：每个空行结束一个事件，data: 可跨多行。 */
  private handleSse(text: string): void {
    let data: string[] = [];
    const flush = (): void => {
      const payload = data.join("\n").trim();
      data = [];
      if (payload.length === 0) return;
      this.handler(payload);
    };
    for (const line of text.split(/\r?\n/)) {
      if (line.length === 0) {
        flush();
        continue;
      }
      if (line.startsWith(":")) continue;
      if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    flush();
  }

  onMessage(handler: (line: string) => void): void {
    this.handler = handler;
  }

  close(): void {}
}

export interface McpClientOptions {
  name: string;
  transport: McpTransport;
  timeoutMilliseconds?: number;
}

export interface McpClient {
  name: string;
  initialize(): Promise<void>;
  listTools(): Promise<McpTool[]>;
  callTool(toolName: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string; raw: unknown }>;
  close(): void;
}

export function createMcpClient(options: McpClientOptions): McpClient {
  const timeout = options.timeoutMilliseconds ?? 15_000;
  let counter = 0;
  let initialized = false;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  options.transport.onMessage((line) => {
    let parsed: JsonRpcResponse;
    try {
      parsed = JSON.parse(line) as JsonRpcResponse;
    } catch {
      return;
    }
    if (typeof parsed.id !== "number") return;
    const waiter = pending.get(parsed.id);
    if (!waiter) return;
    pending.delete(parsed.id);
    if (parsed.error) waiter.reject(new Error(parsed.error.message ?? "MCP 调用失败"));
    else waiter.resolve(parsed.result);
  });

  async function request(method: string, params: Record<string, unknown>): Promise<unknown> {
    counter += 1;
    const id = counter;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const promise = new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`MCP 请求超时（${method}）`));
      }, timeout).unref?.();
    });
    try {
      await options.transport.send(payload);
    } catch (error) {
      pending.delete(id);
      throw error;
    }
    return promise;
  }

  return {
    name: options.name,
    async initialize() {
      if (initialized) return;
      await request("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "jardias3", version: "0.1.0" },
      });
      initialized = true;
    },
    async listTools() {
      await this.initialize();
      const result = await request("tools/list", {});
      const record = typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
      const tools = Array.isArray(record.tools) ? record.tools : [];
      return tools
        .filter((tool): tool is Record<string, unknown> => typeof tool === "object" && tool !== null)
        .filter((tool) => typeof tool.name === "string")
        .map((tool) => ({
          name: String(tool.name),
          ...(typeof tool.description === "string" ? { description: tool.description } : {}),
          ...(typeof tool.inputSchema === "object" && tool.inputSchema !== null
            ? { inputSchema: tool.inputSchema as Record<string, unknown> }
            : {}),
        }));
    },
    async callTool(toolName, args) {
      await this.initialize();
      try {
        const result = await request("tools/call", { name: toolName, arguments: args });
        const record = typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
        const content = Array.isArray(record.content) ? record.content : [];
        const text = content
          .map((item) => (typeof item === "object" && item !== null && typeof (item as Record<string, unknown>).text === "string"
            ? String((item as Record<string, unknown>).text)
            : ""))
          .filter((item) => item.length > 0)
          .join("\n");
        return {
          ok: record.isError !== true,
          text: text.length > 0 ? text : JSON.stringify(result).slice(0, 4000),
          raw: result,
        };
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error), raw: {} };
      }
    },
    close() {
      initialized = false;
      options.transport.close();
      for (const waiter of pending.values()) waiter.reject(new Error("MCP 连接已关闭"));
      pending.clear();
    },
  };
}
