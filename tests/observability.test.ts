import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classifyError, errorPayload } from "../src/common/errors.ts";
import { createLogger } from "../src/common/logger.ts";

test("错误分类：超时/网络/限流可重试，鉴权与配置不可重试", () => {
  assert.deepEqual(classifyError(new Error("ipu 请求超时（120000ms）")).code, "timeout");
  assert.equal(classifyError(new Error("ipu 请求超时（120000ms）")).retryable, true);
  assert.equal(classifyError(new Error("fetch failed")).code, "network");
  assert.equal(classifyError(new Error("ipu 调用失败（429）：too many")).code, "rate-limit");
  assert.equal(classifyError(new Error("ipu 调用失败（401）：bad key")).retryable, false);
  assert.equal(classifyError(new Error("没有找到环境变量 DEEPSEEK_API_KEY")).code, "auth");
  assert.equal(classifyError(new Error("角色不存在: X")).code, "not-found");
});

test("错误响应：带 code 与原文", () => {
  const payload = errorPayload(new Error("ipu 调用失败（500）：boom"));
  assert.equal(payload.code, "internal");
  assert.match(payload.error, /500/);
});

test("结构化日志：一行一个 JSON，字段齐全并可落盘", () => {
  const directory = mkdtempSync(join(tmpdir(), "jardias3-log-"));
  const filePath = join(directory, "jardias.log");
  const lines: string[] = [];
  const logger = createLogger({ filePath, consoleImpl: (line) => lines.push(line) });

  logger.info("turn.finished", { character: "测试员1", icp: 42 });
  logger.error("schedule.fire-failed", { character: "测试员1", error: "boom" });

  assert.equal(lines.length, 2);
  const first = JSON.parse(lines[0]);
  assert.equal(first.event, "turn.finished");
  assert.equal(first.level, "info");
  assert.equal(first.character, "测试员1");
  assert.equal(first.icp, 42);
  assert.match(first.time, /^\d{4}-\d{2}-\d{2}T/);

  const saved = readFileSync(filePath, "utf8").trim().split("\n");
  assert.equal(saved.length, 2);
  assert.equal(JSON.parse(saved[1]).level, "error");
});

test("宿主：回合结束与调度触发都写结构化日志", async () => {
  const { mkdtempSync: mk, readFileSync: rf } = await import("node:fs");
  const { tmpdir: tmp } = await import("node:os");
  const { join: j } = await import("node:path");
  const { createCharacterHost } = await import("../src/server/host.ts");
  const { createSteppingClock } = await import("../src/common/clock.ts");
  const { DEFAULT_POLICY } = await import("../src/data-shape/config.ts");
  const { createEchoIPU } = await import("../src/ipu/echo-ipu.ts");

  const root = mk(join(tmp(), "jardias3-hostlog-"));
  const logFile = j(root, "jardias.log");
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: j(root, "workspace"),
    logFilePath: logFile,
  });
  host.createCharacter({ name: "日志测试", systemPrompt: "你是日志测试角色。" });
  await host.chat.send({ name: "日志测试", text: "你好" });
  host.scheduler.add({ characterName: "日志测试", label: "提醒喝水", timestamps: ["2026-12-08 10:00:01"] });
  await host.scheduler.tick("2026-12-08 10:00:02");

  const events = rf(logFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .map((record) => record.event);
  assert.ok(events.includes("turn.finished"), `应有 turn.finished，实际 ${events.join(",")}`);
  assert.ok(events.includes("schedule.fired"));
});
