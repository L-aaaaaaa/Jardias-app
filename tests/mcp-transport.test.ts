import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpTransport } from "../src/mcp/mcp-client.ts";

test("MCP HTTP：Streamable HTTP 的 SSE data 被解析成 JSON-RPC 消息", async () => {
  const sse = [
    "event: message",
    'data: {"jsonrpc":"2.0","id":1,"result":{"tools":[]}}',
    "",
    "event: message",
    'data: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}',
    "",
  ].join("\n");
  const transport = new HttpTransport(
    "https://example.com/mcp",
    undefined,
    (async () =>
      new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })) as typeof fetch,
  );
  const messages: string[] = [];
  transport.onMessage((line) => messages.push(line));
  await transport.send("{}");
  assert.deepEqual(messages, [
    '{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}',
    '{"jsonrpc":"2.0","id":2,"result":{"ok":true}}',
  ]);
});

test("MCP HTTP：普通 JSON 响应不再按行拆坏", async () => {
  const transport = new HttpTransport(
    "https://example.com/mcp",
    undefined,
    (async () =>
      new Response('{\n  "jsonrpc": "2.0",\n  "id": 1,\n  "result": {}\n}', {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch,
  );
  const messages: string[] = [];
  transport.onMessage((line) => messages.push(line));
  await transport.send("{}");
  assert.equal(messages.length, 1);
  assert.equal(JSON.parse(messages[0]).id, 1);
});
