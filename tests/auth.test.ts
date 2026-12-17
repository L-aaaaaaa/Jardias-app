import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { startViewerServer } from "../src/server/server.ts";

async function createFixture(authToken?: string) {
  const root = mkdtempSync(join(tmpdir(), "jardias3-auth-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  const server = await startViewerServer({
    reader: host.reader,
    chat: host.chat,
    tools: host.tools,
    approvals: host.approvals,
    ...(authToken ? { authToken } : {}),
    port: 0,
  });
  return { server };
}

test("鉴权：没设 token 时保持免登录", async () => {
  const fixture = await createFixture();
  try {
    const response = await fetch(`${fixture.server.url}/api/characters`);
    assert.equal(response.status, 200);
  } finally {
    await fixture.server.close();
  }
});

test("鉴权：设了 token 后无 token 401，Bearer 与 cookie 都能通过", async () => {
  const fixture = await createFixture("secret-token");
  try {
    const denied = await fetch(`${fixture.server.url}/api/characters`);
    assert.equal(denied.status, 401);

    const bearer = await fetch(`${fixture.server.url}/api/characters`, {
      headers: { authorization: "Bearer secret-token" },
    });
    assert.equal(bearer.status, 200);

    const viaQuery = await fetch(`${fixture.server.url}/api/characters?token=secret-token`);
    assert.equal(viaQuery.status, 200);
    assert.match(viaQuery.headers.get("set-cookie") ?? "", /jardias_token=secret-token/);

    const wrong = await fetch(`${fixture.server.url}/api/characters`, {
      headers: { authorization: "Bearer nope" },
    });
    assert.equal(wrong.status, 401);

    const page = await fetch(`${fixture.server.url}/`);
    assert.equal(page.status, 200, "静态页保持可打开");
  } finally {
    await fixture.server.close();
  }
});
