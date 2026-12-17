import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createDeliverableStore } from "../src/server/deliverable-store.ts";
import { startViewerServer } from "../src/server/server.ts";

async function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-present-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "report.md"), "# 报告\n内容", "utf8");
  const deliverables = createDeliverableStore(join(root, "ui_state", "deliverables.json"));
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 09:00:00"),
    workspaceDirectory: workspace,
    deliverables,
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });
  const server = await startViewerServer({
    reader: host.reader,
    workspacePath: () => workspace,
    deliverables,
    port: 0,
  });
  return { root, workspace, host, deliverables, server };
}

test("交付物：present 登记文件并推出事件，不存在的文件直接报错", async () => {
  const fixture = await createFixture();
  try {
    const events: Array<Record<string, unknown>> = [];
    const presented = await fixture.host.tools.invoke(
      "甲",
      "delivery",
      { path: "report.md", title: "报告", description: "本轮产出" },
      (event) => events.push(event as unknown as Record<string, unknown>),
    );
    assert.equal(presented.ok, true);
    assert.match(presented.text, /已登记交付物「报告」/);
    const listed = fixture.deliverables.list("甲");
    assert.equal(listed.length, 1);
    assert.equal(listed[0].kind, "document");
    assert.equal(listed[0].path, "report.md");
    const event = events.find((item) => item.kind === "deliverable");
    assert.ok(event);
    assert.equal(event?.title, "报告");

    const missing = await fixture.host.tools.invoke("甲", "delivery", { path: "nope.md" });
    assert.equal(missing.ok, false);
    assert.match(missing.text, /文件不存在/);
    assert.equal(fixture.deliverables.list("甲").length, 1);
  } finally {
    await fixture.server.close();
  }
});

test("交付物接口：列表与下载二进制内容", async () => {
  const fixture = await createFixture();
  try {
    const registered = await fixture.host.tools.invoke("甲", "delivery", { path: "report.md", title: "报告" });
    assert.equal(registered.ok, true);
    const id = fixture.deliverables.list("甲")[0].id;
    const listed = await (await fetch(`${fixture.server.url}/api/deliverables?character=${encodeURIComponent("甲")}`)).json();
    assert.equal(listed.deliverables.length, 1);
    const download = await fetch(`${fixture.server.url}/api/deliverables/${id}/download`);
    assert.equal(download.status, 200);
    assert.match(await download.text(), /# 报告/);
    assert.match(download.headers.get("content-disposition") ?? "", /attachment/);
  } finally {
    await fixture.server.close();
  }
});
