import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDshTools, extractCookie, extractSessionId } from "../src/tool/dsh-tools.ts";
import type { ToolDefinition } from "../src/tool/registry.ts";

const BRIDGE_URL = "http://127.0.0.1:3080/jardias/bridge/wake";
const TOKEN = "bridge-test-token";

function tokenFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "jardias-dsh-bridge-"));
  const path = join(dir, "bridge.token");
  writeFileSync(path, `${TOKEN}\n`, "utf8");
  return path;
}

interface Recorded {
  url: string;
  method: string;
  token: string | undefined;
  body: unknown;
}

function fakeFetch(handler?: (call: Recorded) => Response): { fetchImpl: typeof fetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl = (async (input: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const call = {
      url: String(input),
      method: init.method ?? "GET",
      token: headers["x-jardias-bridge-token"],
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return handler ? handler(call) : new Response(
      JSON.stringify({ ok: true, sessionId: "session-woken" }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function toolWith(fetchImpl: typeof fetch, environment: Record<string, string> = {}) {
  const definitions = createDshTools({ fetchImpl, environment });
  const tool = definitions.find((definition) => definition.name === "send_to_dsh");
  assert.ok(tool, "必须提供 send_to_dsh");
  return tool as ToolDefinition;
}

async function run(tool: ToolDefinition, args: Record<string, unknown>) {
  return tool.invoke({ characterName: "测试员1" } as never, args);
}

test("本地桥：缺 token 文件时给人话错误，不发请求", async () => {
  const { fetchImpl, calls } = fakeFetch();
  const outcome = await run(toolWith(fetchImpl, { JARDIAS_BRIDGE_TOKEN_FILE: "Z:\\missing\\bridge.token" }), { message: "你好" });
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /密钥文件/);
  assert.equal(calls.length, 0);
});

test("本地桥：POST 带 token、来源角色和消息体", async () => {
  const { fetchImpl, calls } = fakeFetch();
  const outcome = await run(toolWith(fetchImpl, {
    JARDIAS_BRIDGE_TOKEN_FILE: tokenFile(),
    JARDIAS_BRIDGE_URL: BRIDGE_URL,
  }), { message: "唤醒测试" });
  assert.equal(outcome.ok, true, outcome.text);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, BRIDGE_URL);
  assert.equal(calls[0]!.method, "POST");
  assert.equal(calls[0]!.token, TOKEN);
  assert.deepEqual(calls[0]!.body, { text: "唤醒测试", source: "测试员1" });
  assert.match(outcome.text, /session-woken/);
});

test("本地桥：HTTP 失败时带状态和错误体", async () => {
  const { fetchImpl } = fakeFetch(() => new Response(
    JSON.stringify({ ok: false, error: "bridge token 无效" }),
    { status: 401, headers: { "content-type": "application/json" } },
  ));
  const outcome = await run(toolWith(fetchImpl, {
    JARDIAS_BRIDGE_TOKEN_FILE: tokenFile(),
    JARDIAS_BRIDGE_URL: BRIDGE_URL,
  }), { message: "你好" });
  assert.equal(outcome.ok, false);
  assert.match(outcome.text, /HTTP 401/);
  assert.match(outcome.text, /bridge token 无效/);
});

test("message 为空直接拒绝", async () => {
  const { fetchImpl, calls } = fakeFetch();
  const outcome = await run(toolWith(fetchImpl, { JARDIAS_BRIDGE_TOKEN_FILE: tokenFile() }), { message: "   " });
  assert.equal(outcome.ok, false);
  assert.equal(calls.length, 0);
});

test("JARDIAS_BRIDGE_URL 覆盖默认地址", async () => {
  const custom = "http://127.0.0.1:9999/jardias/bridge/wake";
  const { fetchImpl, calls } = fakeFetch();
  const outcome = await run(toolWith(fetchImpl, {
    JARDIAS_BRIDGE_TOKEN_FILE: tokenFile(),
    JARDIAS_BRIDGE_URL: custom,
  }), { message: "你好" });
  assert.equal(outcome.ok, true, outcome.text);
  assert.equal(calls[0]!.url, custom);
});

test("extractSessionId / extractCookie 兼容旧响应形状", () => {
  assert.equal(extractSessionId({ sessionId: "a" }), "a");
  assert.equal(extractSessionId({ result: { value: { sessionId: "b" } } }), "b");
  assert.equal(extractSessionId({ payload: { sessionId: "c" } }), "c");
  assert.equal(extractSessionId(null), undefined);
  const headers = new Headers();
  headers.append("set-cookie", "a=v1.x; Path=/");
  assert.equal(extractCookie(new Response("", { status: 303, headers })), "a=v1.x");
});
