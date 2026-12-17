import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { startViewerServer } from "../src/server/server.ts";

const CHARACTER = "20261208-SSE角色";

async function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-sse-"));
  const directory = join(root, CHARACTER);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "history.json"),
    JSON.stringify([
      { id: 0, role: "user", text: "A1", time: "2026-08-01 10:00:00" },
      { id: 1, role: "assistant", text: "a1", time: "2026-08-01 10:00:30" },
    ]),
    "utf8",
  );
  const ipu = createFakeIPU([
    '```tool\n{"name":"recall_topic","arguments":{"time_ranges":[["2026-08-01 10:00:00","2026-08-01 10:00:30"]]}}\n```',
    "我记得你说的是 A1。",
  ]);
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-08-03 11:41:12"),
    workspaceDirectory: join(root, "workspace"),
  });
  const server = await startViewerServer({
    reader: host.reader,
    chat: host.chat,
    tools: host.tools,
    approvals: host.approvals,
    review: host.review,
    port: 0,
  });
  return { root, server };
}

test("SSE：一轮对话的过程事件按顺序推出，最后以 turn/end 收尾", async () => {
  const fixture = await createFixture();
  try {
    const response = await fetch(
      `${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}/messages/stream`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "你记得 A1 吗" }),
      },
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const body = await response.text();
    const kinds = [...body.matchAll(/^event: (.+)$/gm)].map((match) => match[1].trim());
    assert.deepEqual(kinds, [
      "turn/start",
      "model/round",
      "step/start",
      "step/end",
      "tool/call",
      "tool/result",
      "model/round",
      "step/start",
      "step/end",
      "turn/metrics",
      "turn/usage",
      "turn/end",
    ]);
    assert.match(body, /"kind":"tool\/call"/);
    assert.match(body, /recall_topic/);
    assert.match(body, /我记得你说的是 A1。/);
    assert.match(body, /"kind":"turn\/usage"/);
  } finally {
    await fixture.server.close();
  }
});

test("SSE：空消息在开流之前就被拒绝，返回 400", async () => {
  const fixture = await createFixture();
  try {
    const response = await fetch(
      `${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}/messages/stream`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "  " }),
      },
    );
    assert.equal(response.status, 400);
    const payload = (await response.json()) as { error: string };
    assert.match(payload.error, /消息不能为空/);
  } finally {
    await fixture.server.close();
  }
});
