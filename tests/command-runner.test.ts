import assert from "node:assert/strict";
import { test } from "node:test";
import { runShellCommand } from "../src/tool/command.ts";
import { looksLikeToolSimulation } from "../src/tool/write-tools.ts";

function nodeSleep(milliseconds: number): string {
  return `"${process.execPath}" -e "setTimeout(()=>{},${milliseconds})"`;
}

test("异步命令不阻塞事件循环（execSync 会卡住停止按钮和后续消息）", async () => {
  let timerFiredAt = 0;
  const timer = setTimeout(() => {
    timerFiredAt = Date.now();
  }, 100);
  const outcome = await runShellCommand({
    command: nodeSleep(600),
    cwd: process.cwd(),
    timeoutMilliseconds: 10_000,
  });
  clearTimeout(timer);
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.ok(timerFiredAt > 0, "命令执行期间定时器必须能触发");
  assert.ok(timerFiredAt < Date.now() - 300, "定时器应在命令结束前触发");
});

test("中止信号能杀掉命令（停止生成要真的停）", async () => {
  const controller = new AbortController();
  const startedAt = Date.now();
  const pending = runShellCommand({
    command: nodeSleep(15_000),
    cwd: process.cwd(),
    timeoutMilliseconds: 60_000,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 100);
  const outcome = await pending;
  assert.equal(outcome.aborted, true);
  assert.ok(Date.now() - startedAt < 5_000, "中止后应立刻返回，而不是等命令跑完");
});

test("超时会杀掉命令并标记 timedOut", async () => {
  const startedAt = Date.now();
  const outcome = await runShellCommand({
    command: nodeSleep(10_000),
    cwd: process.cwd(),
    timeoutMilliseconds: 300,
  });
  assert.equal(outcome.timedOut, true);
  assert.ok(Date.now() - startedAt < 5_000);
});

test("输出上限生效：超过 maxBytes 的 stdout 被截断，不会打满内存", async () => {
  const outcome = await runShellCommand({
    command: `"${process.execPath}" -e "process.stdout.write('x'.repeat(200))"`,
    cwd: process.cwd(),
    timeoutMilliseconds: 10_000,
    maxBytes: 50,
  });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.equal(outcome.stdout.length, 50);
});

test("execute_command 不允许用 echo 一个工具 JSON 模拟临时工具", () => {
  assert.equal(looksLikeToolSimulation('echo {"name":"git_status","arguments":{}}'), true);
  assert.equal(looksLikeToolSimulation('echo "{\\"name\\":\\"git_status\\"}"'), true);
  assert.equal(looksLikeToolSimulation('echo hello'), false);
  assert.equal(looksLikeToolSimulation('git status --short'), false);
});
