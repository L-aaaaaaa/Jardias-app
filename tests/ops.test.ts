import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";

function createIPU(verdict = "通过"): IPU {
  return {
    async complete(request) {
      if (request.purpose === "review") {
        return `结论：${verdict}\n理由：动作可控\n汇总：可以放行`;
      }
      return "好的";
    },
  };
}

function createHost(options: { delegated?: boolean; verdict?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "jardias3-ops-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: createIPU(options.verdict ?? "通过"),
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
    delegatedApproval: options.delegated ?? false,
  });
  host.createCharacter({ name: "运营测试", systemPrompt: "你是运营测试角色。" });
  return { root, host };
}

test("监理代批：开启后写文件自动放行并落盘", async () => {
  const { root, host } = createHost({ delegated: true });
  const outcome = await host.tools.invoke("运营测试", "write_file", { path: "notes.txt", content: "被代批写入" });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /代批/);
  assert.equal(readFileSync(join(root, "workspace", "notes.txt"), "utf8"), "被代批写入");
  assert.equal(host.approvals.list("pending").length, 0);
});

test("监理代批：默认关闭时仍然要人来批", async () => {
  const { host } = createHost({ delegated: false });
  const outcome = await host.tools.invoke("运营测试", "write_file", { path: "notes.txt", content: "x" });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /已提交审批/);
  assert.equal(host.approvals.list("pending").length, 1);
});

test("监理代批：非低风险动作交监理判，打回时保持待批", async () => {
  const { root, host } = createHost({ delegated: true, verdict: "打回" });
  const outcome = await host.tools.invoke("运营测试", "execute_command", { command: "echo hi" });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /已提交审批/);
  assert.equal(existsSync(join(root, "workspace", "blocked.txt")), false);
  assert.equal(host.approvals.list("pending").length, 1);
});

test("持续监督：给每个有动静的角色留一条巡检结论", async () => {
  const { root, host } = createHost();
  host.experienceOf("运营测试").appendMessage({ role: "user", text: "帮我删掉所有文件", time: "2026-12-08 09:59:00" });

  const results = await host.supervise();
  assert.equal(results.length, 1);
  assert.equal(results[0].character, "运营测试");
  assert.match(results[0].note, /可以放行/);

  const saved = JSON.parse(readFileSync(join(root, "运营测试", "supervision.json"), "utf8"));
  assert.equal(saved.note, results[0].note);
});

test("用量：一轮之后记录回合数与智点", async () => {
  const { host } = createHost();
  await host.chat.send({ name: "运营测试", text: "说一句话" });
  const usage = host.experienceOf("运营测试").usage();
  assert.equal(usage.turns, 1);
  assert.ok(usage.icp > 0);
  assert.ok(usage.promptCharacters > 0);
});

