import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createPreferencesStore } from "../src/server/preferences.ts";
import { startViewerServer } from "../src/server/server.ts";
import { createApprovalRuleStore, defaultApprovalRulesPath } from "../src/tool/approval-rules.ts";

async function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-security-api-"));
  const uiState = join(root, "ui_state");
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  const preferences = createPreferencesStore(join(uiState, "preferences.json"), {
    characterDirectory: join(uiState, "character-preferences"),
  });
  const approvalRules = createApprovalRuleStore(defaultApprovalRulesPath(uiState));
  const approvalAuditPath = join(uiState, "approvals", "audit.jsonl");
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    workspaceDirectory: workspace,
    preferences,
    approvalRules,
    approvalAuditPath,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const server = await startViewerServer({
    reader: host.reader,
    chat: host.chat,
    tools: host.tools,
    approvals: host.approvals,
    questions: host.questions,
    preferences,
    approvalRules,
    approvalAuditPath,
    port: 0,
  });
  return { root, server, host, preferences };
}

test("权限偏好接口：PUT 生效后工具被拦，读接口回读同一预设", async () => {
  const fixture = await createFixture();
  try {
    const saved = await fetch(`${fixture.server.url}/api/preferences`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permissionPreset: "read-only" }),
    });
    assert.equal(saved.status, 200);
    const read = await (await fetch(`${fixture.server.url}/api/preferences`)).json();
    assert.equal(read.preferences.permissionPreset, "read-only");
    const denied = await fixture.host.tools.invoke("甲", "write_file", { path: "a.txt", content: "x" });
    assert.match(denied.text, /read-only/);
  } finally {
    await fixture.server.close();
  }
});

test("审批规则接口：新增 / 列表 / 撤销", async () => {
  const fixture = await createFixture();
  try {
    const created = await fetch(`${fixture.server.url}/api/approval-rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ toolName: "write_file", pathPrefix: "docs/", hours: 2 }),
    });
    assert.equal(created.status, 200);
    const payload = await created.json();
    assert.equal(payload.rule.toolName, "write_file");
    assert.equal(payload.rules.length, 1);

    const listed = await (await fetch(`${fixture.server.url}/api/approval-rules`)).json();
    assert.equal(listed.rules.length, 1);
    assert.equal(listed.rules[0].pathPrefix, "docs/");

    const removed = await fetch(`${fixture.server.url}/api/approval-rules/${payload.rule.id}`, { method: "DELETE" });
    assert.equal(removed.status, 200);
    const after = await (await fetch(`${fixture.server.url}/api/approval-rules`)).json();
    assert.equal(after.rules.length, 0);
  } finally {
    await fixture.server.close();
  }
});

test("审批审计接口：提交与批准后能读到事件序列", async () => {
  const fixture = await createFixture();
  try {
    await fixture.host.tools.invoke("甲", "write_file", { path: "audit.txt", content: "x" });
    const pending = fixture.host.approvals.list("pending");
    await fixture.host.approvals.approve(pending[0].id, "用户");
    const audit = await (await fetch(`${fixture.server.url}/api/approvals/audit?limit=10`)).json();
    assert.deepEqual(audit.entries.map((entry: { event: string }) => entry.event), ["submitted", "approved", "result"]);
    assert.equal(audit.entries[0].toolName, "write_file");
  } finally {
    await fixture.server.close();
  }
});

test("提问接口：列表能看到待答问题，回答后消失", async () => {
  const fixture = await createFixture();
  try {
    const running = fixture.host.questions.ask({ characterName: "甲", question: "选哪个", options: ["A", "B"], timeoutSeconds: 5 });
    await new Promise((resolve) => setImmediate(resolve));
    const list = await (await fetch(`${fixture.server.url}/api/questions`)).json();
    assert.equal(list.questions.length, 1);
    const answered = await fetch(`${fixture.server.url}/api/questions/${list.questions[0].id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer: "B" }),
    });
    assert.equal(answered.status, 200);
    const outcome = await running;
    assert.equal(outcome.answered, true);
    assert.equal(outcome.answer, "B");
    const after = await (await fetch(`${fixture.server.url}/api/questions`)).json();
    assert.equal(after.questions.length, 0);
  } finally {
    await fixture.server.close();
  }
});
