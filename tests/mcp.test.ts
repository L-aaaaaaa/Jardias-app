import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createMcpServerStore } from "../src/mcp/mcp-store.ts";

function createFakeMcpServer() {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk.toString("utf8");
    });
    request.on("end", () => {
      const envelope = JSON.parse(body || "{}") as { id?: number; method?: string; params?: Record<string, unknown> };
      const reply = (result: unknown): void => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: envelope.id, result }));
      };
      if (envelope.method === "initialize") {
        reply({ protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "fake", version: "1" } });
        return;
      }
      if (envelope.method === "tools/list") {
        reply({ tools: [{ name: "echo", description: "原样返回 text", inputSchema: { type: "object" } }] });
        return;
      }
      if (envelope.method === "tools/call") {
        const args = envelope.params?.arguments as { text?: string } | undefined;
        reply({ content: [{ type: "text", text: `echo:${args?.text ?? ""}` }] });
        return;
      }
      response.writeHead(400);
      response.end("{}");
    });
  });
  return {
    async start(port = 0): Promise<number> {
      await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", () => resolve()));
      return (server.address() as AddressInfo).port;
    },
    async stop(): Promise<void> {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("MCP：http 传输能列出工具、调用、断线后重连", async () => {
  const fake = createFakeMcpServer();
  const port = await fake.start();
  const root = mkdtempSync(join(tmpdir(), "jardias3-mcp-"));
  const store = createMcpServerStore(join(root, "ui_state", "mcp-servers.json"), join(root, "ui_state", "credentials.json"));
  store.add({ name: "fake", transport: "http", url: `http://127.0.0.1:${port}` });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-09 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
    mcpServers: store,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  try {
    const servers = await host.tools.invoke("甲", "mcp", { action: "list" });
    assert.match(servers.text, /fake \[http\] 1 个工具：echo/);

    const tools = await host.tools.invoke("甲", "mcp", { action: "tools", server: "fake" });
    assert.match(tools.text, /echo：原样返回 text/);

    const called = await host.tools.invoke("甲", "mcp_call", {
      server: "fake",
      tool: "echo",
      arguments: JSON.stringify({ text: "你好" }),
    });
    assert.equal(called.ok, true);
    assert.equal(called.text, "echo:你好");

    const registered = await host.reloadMcpTools();
    assert.deepEqual(registered, ["mcp_fake_echo"]);
    const dynamic = await host.tools.invoke("甲", "mcp_fake_echo", { arguments: JSON.stringify({ text: "动态" }) });
    assert.equal(dynamic.text, "echo:动态");

    await fake.stop();
    const disconnected = await host.tools.invoke("甲", "mcp_call", {
      server: "fake",
      tool: "echo",
      arguments: "{}",
    });
    assert.equal(disconnected.ok, false);

    const newPort = await fake.start(port);
    assert.equal(newPort, port);
    const reconnected = await host.tools.invoke("甲", "mcp_call", {
      server: "fake",
      tool: "echo",
      arguments: JSON.stringify({ text: "回来" }),
    });
    assert.equal(reconnected.ok, true);
    assert.equal(reconnected.text, "echo:回来");
  } finally {
    await fake.stop();
  }
});
