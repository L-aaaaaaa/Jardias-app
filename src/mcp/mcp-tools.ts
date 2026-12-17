/**
 * MCP 工具：服务端登记、列工具、调用。
 *
 * 每次调用按配置建/复用客户端；连接失败不缓存坏状态，下一次会重连。
 * 管理动作合成一个 `mcp(action)`，调用单独留 `mcp_call`（参数形态完全不同）。
 */

import type { ToolDefinition } from "../tool/registry.ts";
import type { ToolContext } from "../tool/registry.ts";
import { createMcpClient } from "./mcp-client.ts";
import type { McpClient } from "./mcp-client.ts";
import { HttpTransport, StdioTransport } from "./mcp-client.ts";
import type { McpServerStore } from "./mcp-store.ts";

export interface McpToolOptions {
  store: McpServerStore;
  fetchImpl?: typeof fetch;
}

export function createMcpTools(options: McpToolOptions): ToolDefinition[] {
  const clients = new Map<string, McpClient>();

  function clientFor(name: string): { ok: true; client: McpClient } | { ok: false; error: string } {
    const cached = clients.get(name);
    if (cached) return { ok: true, client: cached };
    const config = options.store.get(name);
    if (!config) return { ok: false, error: `没有 MCP 服务端：${name}` };
    const token = options.store.tokenFor(config);
    const transport = config.transport === "stdio"
      ? new StdioTransport(config.command as string, config.args ?? [])
      : new HttpTransport(config.url as string, token, options.fetchImpl);
    const client = createMcpClient({ name, transport });
    clients.set(name, client);
    return { ok: true, client };
  }

  function drop(name: string): void {
    const client = clients.get(name);
    if (!client) return;
    client.close();
    clients.delete(name);
  }

  async function listServers(): Promise<string> {
    const servers = options.store.list();
    if (servers.length === 0) return "还没有 MCP 服务端。";
    const lines: string[] = [];
    for (const server of servers) {
      const built = clientFor(server.name);
      if (!built.ok) {
        lines.push(`${server.name} [${server.transport}] 连接失败：${built.error}`);
        drop(server.name);
        continue;
      }
      try {
        const tools = await built.client.listTools();
        lines.push(`${server.name} [${server.transport}] ${tools.length} 个工具：${tools.map((tool) => tool.name).join("、")}`);
      } catch (error) {
        drop(server.name);
        lines.push(`${server.name} [${server.transport}] 断开：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return lines.join("\n");
  }

  const manage: ToolDefinition = {
    name: "mcp",
    description: [
      "MCP 服务端管理，用 action 区分动作：",
      "- list：列出已登记的服务端与各自的工具；",
      "- tools：列出一个服务端提供的工具（server 必填）；",
      "- add：登记一个服务端（server + transport；stdio 要 command，http 要 url；凭据按 token_key 单独存，不写进配置）；",
      "- remove：删除一个服务端并断开连接（server 必填）。",
    ].join("\n"),
    parameters: {
      action: { type: "string", required: true, description: "list / tools / add / remove" },
      server: { type: "string", description: "tools / add / remove 用：服务端名" },
      transport: { type: "string", description: "add 用：stdio 或 http" },
      command: { type: "string", description: "add 用（stdio）：启动命令" },
      args: { type: "array", description: "add 用（stdio）：参数数组" },
      url: { type: "string", description: "add 用（http）：地址" },
      token_key: { type: "string", description: "add 用：凭据键名（可选）" },
    },
    async invoke(_context: ToolContext, args) {
      const action = String(args.action ?? "").trim();
      if (action === "list") {
        return { ok: true, text: await listServers() };
      }
      if (action === "tools") {
        const serverName = String(args.server ?? "");
        const built = clientFor(serverName);
        if (!built.ok) return { ok: false, text: built.error };
        try {
          const tools = await built.client.listTools();
          if (tools.length === 0) return { ok: true, text: "这个服务端没有工具。" };
          return { ok: true, text: tools.map((tool) => `${tool.name}：${tool.description ?? ""}`).join("\n") };
        } catch (error) {
          drop(serverName);
          return { ok: false, text: `连接失败：${error instanceof Error ? error.message : String(error)}` };
        }
      }
      if (action === "add") {
        const serverName = String(args.server ?? "").trim();
        if (serverName.length === 0) return { ok: false, text: "action=add 需要 server。" };
        const transport = args.transport === "http" ? "http" : args.transport === "stdio" ? "stdio" : undefined;
        if (!transport) return { ok: false, text: "transport 只能是 stdio / http" };
        try {
          drop(serverName);
          const servers = options.store.add({
            name: serverName,
            transport,
            ...(typeof args.command === "string" ? { command: args.command } : {}),
            ...(Array.isArray(args.args) ? { args: args.args.map((item) => String(item)) } : {}),
            ...(typeof args.url === "string" ? { url: args.url } : {}),
            ...(typeof args.token_key === "string" ? { tokenKey: args.token_key } : {}),
          });
          return { ok: true, text: `已登记 MCP 服务端，共 ${servers.length} 个。` };
        } catch (error) {
          return { ok: false, text: error instanceof Error ? error.message : String(error) };
        }
      }
      if (action === "remove") {
        const serverName = String(args.server ?? "");
        const removed = options.store.remove(serverName);
        drop(serverName);
        return removed ? { ok: true, text: "已删除。" } : { ok: false, text: "没有这个服务端。" };
      }
      return { ok: false, text: `action 只能是 list / tools / add / remove，收到 ${action || "空"}。` };
    },
  };

  const call: ToolDefinition = {
    name: "mcp_call",
    description: "调用 MCP 服务端的工具。arguments 是 JSON 对象字符串。",
    parameters: {
      server: { type: "string", required: true, description: "服务端名" },
      tool: { type: "string", required: true, description: "工具名" },
      arguments: { type: "string", description: "JSON 对象字符串，默认 {}" },
    },
    async invoke(_context, args) {
      const serverName = String(args.server ?? "");
      const built = clientFor(serverName);
      if (!built.ok) return { ok: false, text: built.error };
      let parsed: Record<string, unknown> = {};
      if (typeof args.arguments === "string" && args.arguments.trim().length > 0) {
        try {
          const value = JSON.parse(args.arguments) as unknown;
          if (typeof value !== "object" || value === null || Array.isArray(value)) {
            return { ok: false, text: "arguments 必须是 JSON 对象" };
          }
          parsed = value as Record<string, unknown>;
        } catch {
          return { ok: false, text: "arguments 不是合法 JSON" };
        }
      }
      try {
        const result = await built.client.callTool(String(args.tool ?? ""), parsed);
        return { ok: result.ok, text: result.text };
      } catch (error) {
        drop(serverName);
        return { ok: false, text: `MCP 调用失败：${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };

  return [manage, call];
}
