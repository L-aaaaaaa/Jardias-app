import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { startViewerServer } from "../src/server/server.ts";

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-metrics-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
    delegatedApproval: true,
  });
  host.createCharacter({ name: "指标测试", systemPrompt: "你是指标测试角色。" });
  return { root, host };
}

test("指标：回合、工具调用、审批、调度都有计数", async () => {
  const { host } = createFixture();

  await host.chat.send({ name: "指标测试", text: "你好" });
  await host.tools.invoke("指标测试", "write_file", { path: "a.txt", content: "x" });
  host.scheduler.add({ characterName: "指标测试", label: "提醒喝水", timestamps: ["2026-12-08 10:00:01"] });
  await host.scheduler.tick("2026-12-08 10:00:02");

  const metrics = host.metrics();
  assert.ok(metrics.turns >= 1, `turns=${metrics.turns}`);
  assert.ok(metrics.icp > 0, `icp=${metrics.icp}`);
  assert.ok(metrics.toolCalls >= 1, `toolCalls=${metrics.toolCalls}`);
  assert.equal(metrics.approvalsSubmitted, 1);
  assert.equal(metrics.approvalsApproved, 1);
  assert.equal(metrics.scheduleFired, 1);
  assert.equal(metrics.turnErrors, 0);
});

test("指标接口：HTTP 可读", async () => {
  const { root, host } = createFixture();
  await host.chat.send({ name: "指标测试", text: "你好" });
  const server = await startViewerServer({
    reader: host.reader,
    chat: host.chat,
    tools: host.tools,
    approvals: host.approvals,
    review: host.review,
    runtime: { ipu: { configured: false } },
    metrics: () => host.metrics() as unknown as Record<string, number>,
    port: 0,
  });
  try {
    const response = await fetch(`${server.url}/api/metrics`);
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { metrics: Record<string, number> };
    assert.ok(payload.metrics.turns >= 1);
  } finally {
    await server.close();
  }
});

test("打包清单：npm pack 会带上运行时文件", async () => {
  const { execSync } = await import("node:child_process");
  const output = execSync("npm pack --dry-run --json", {
    cwd: join(process.cwd(), "dsh-plugin"),
    encoding: "utf8",
    timeout: 60_000,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const payload = JSON.parse(output) as Array<{ files: Array<{ path: string }> }>;
  const files = payload[0].files.map((item) => item.path.replace(/\\/g, "/"));
  for (const required of ["index.js", "cordis.patch.yml", "icon.svg", "docs/DETAIL.md"]) {
    assert.ok(files.includes(required), `打包缺少 ${required}`);
  }
  assert.ok(files.some((file) => file.startsWith("locale/")), "打包缺少 locale");
  assert.ok(files.includes("client.js"), "DSH 客户端半边应随包发布");
});


