import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterReader } from "../src/server/characters.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { createJobService } from "../src/server/job-service.ts";
import { startViewerServer } from "../src/server/server.ts";

function waitFor(check: () => boolean, timeoutMilliseconds = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMilliseconds;
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (check()) return resolve();
      if (Date.now() > deadline) return reject(new Error("等待超时"));
      setTimeout(tick, 10);
    };
    tick();
  });
}

test("后台任务：进程输出可增量读取，结束后状态为 succeeded", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-jobs-"));
  const service = createJobService(join(root, "jobs.json"));
  const job = service.startProcess({
    characterName: "甲",
    label: "打印",
    command: 'node -e "console.log(\'第一行\'); console.log(\'第二行\')"',
    cwd: root,
  });
  assert.equal(job.status, "running");
  await waitFor(() => service.get(job.id)?.status === "succeeded");
  const first = service.output(job.id, 0);
  assert.equal(first.ok, true);
  assert.deepEqual(first.lines, ["第一行", "第二行"]);
  assert.equal(first.next, 2);
  const second = service.output(job.id, first.next);
  assert.deepEqual(second.lines, []);
  assert.equal(service.get(job.id)?.status, "succeeded");
});

test("后台任务：可终止；重启时把 running 改成 interrupted", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-jobs-stop-"));
  const file = join(root, "jobs.json");
  const service = createJobService(file);
  const job = service.startProcess({
    characterName: "甲",
    label: "长任务",
    command: 'node -e "setTimeout(() => {}, 2000)"',
    cwd: root,
  });
  assert.equal(service.stop(job.id).ok, true);
  assert.equal(service.get(job.id)?.status, "stopped");

  // 模拟上次进程没来得及收尾：文件里还写着 running。
  const leftover = join(root, "leftover.json");
  writeFileSync(leftover, JSON.stringify([
    { id: "job-leftover", characterName: "甲", kind: "process", label: "遗留", status: "running", startedAt: "2026-12-08 09:00:00", output: [] },
  ]), "utf8");
  const restarted = createJobService(leftover);
  assert.equal(restarted.get("job-leftover")?.status, "interrupted");
});

test("后台任务：函数任务记录成功与失败，输出可读", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-jobs-fn-"));
  const service = createJobService(join(root, "jobs.json"));
  const ok = service.startFunction({
    characterName: "甲",
    label: "函数任务",
    run: async (append) => {
      append("进度 1");
      append("进度 2");
    },
  });
  await waitFor(() => service.get(ok.id)?.status === "succeeded");
  assert.deepEqual(service.output(ok.id, 0).lines, ["进度 1", "进度 2"]);

  const failed = service.startFunction({
    characterName: "甲",
    label: "失败任务",
    run: async () => {
      throw new Error("炸了");
    },
  });
  await waitFor(() => service.get(failed.id)?.status === "failed");
  assert.match(service.output(failed.id, 0).lines.join("\n"), /炸了/);
});

test("后台任务接口：列表 / 输出 / 终止", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-jobs-api-"));
  mkdirSync(join(root, "characters"), { recursive: true });
  const service = createJobService(join(root, "jobs.json"));
  const job = service.startFunction({
    characterName: "甲",
    label: "慢任务",
    run: (append) => new Promise<void>((resolve) => {
      append("开始");
      setTimeout(() => {
        append("结束");
        resolve();
      }, 100);
    }),
  });
  const reader = createCharacterReader(join(root, "characters"));
  const server = await startViewerServer({ reader, jobs: service, port: 0 });
  try {
    const listed = await (await fetch(`${server.url}/api/jobs?kind=process`)).json();
    assert.equal(listed.jobs.length, 1);
    assert.equal(listed.jobs[0].id, job.id);
    const output = await (await fetch(`${server.url}/api/jobs/${job.id}/output?from=0`)).json();
    assert.ok(output.lines.includes("开始") || output.status === "succeeded");
    const stopped = await fetch(`${server.url}/api/jobs/${job.id}/stop`, { method: "POST" });
    assert.equal(stopped.status, 200);
  } finally {
    await server.close();
  }
});

test("后台任务：interactive 启动后可以写 stdin，非交互式拒绝 send", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-jobs-send-"));
  const service = createJobService(join(root, "jobs.json"));
  const job = service.startProcess({
    characterName: "甲",
    label: "回声",
    command: 'node -e "process.stdin.on(\'data\', d => console.log(\'得到:\' + d.toString().trim()))"',
    cwd: root,
    interactive: true,
  });
  const sent = service.send(job.id, "你好");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => service.output(job.id, 0).lines.some((line) => line.includes("得到:你好")));
  assert.equal(service.stop(job.id).ok, true);

  const plain = service.startProcess({
    characterName: "甲",
    label: "普通",
    command: 'node -e "setTimeout(() => {}, 1500)"',
    cwd: root,
  });
  const rejected = service.send(plain.id, "x");
  assert.equal(rejected.ok, false);
  assert.match(rejected.error ?? "", /不是交互式|已经是/);
  service.stop(plain.id);
});

test("job 工具：start / list / output / stop 走同一个入口", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-job-tool-"));
  mkdirSync(join(root, "workspace"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-10 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
    delegatedApproval: true,
    jobs: createJobService(join(root, "ui", "jobs.json")),
  });
  host.createCharacter({ name: "甲", systemPrompt: "你是甲。" });

  const started = await host.tools.invoke("甲", "background_task", {
    action: "start",
    command: 'node -e "console.log(\'工具任务\')"',
  });
  assert.match(started.text, /已提交审批/, started.text);
  const pending = host.approvals.list("pending");
  assert.equal(pending.length, 1);
  const approved = await host.approvals.approve(pending[0]!.id, "测试");
  const jobId = /job-[a-z0-9]+-\d+/.exec(approved.result?.text ?? "")?.[0] ?? "";
  assert.ok(jobId.length > 0, approved.result?.text ?? "");

  const listed = await host.tools.invoke("甲", "background_task", { action: "list" });
  assert.match(listed.text, new RegExp(jobId));

  let output = "";
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const outcome = await host.tools.invoke("甲", "background_task", { action: "output", job_id: jobId });
    output = outcome.text;
    // Reading the last line does not imply the process has exited; wait for the
    // job's terminal status before asserting that stopping it reports an error.
    if (output.includes("工具任务") && output.includes("状态=succeeded")) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.match(output, /工具任务/);
  assert.match(output, /状态=succeeded/);

  const stopped = await host.tools.invoke("甲", "background_task", { action: "stop", job_id: jobId });
  assert.equal(stopped.ok, false, "任务已经结束，stop 应该报状态而不是成功");

  const badAction = await host.tools.invoke("甲", "background_task", { action: "nope" });
  assert.equal(badAction.ok, false);
  assert.match(badAction.text, /action 只能是 start \/ list \/ output \/ send \/ stop/);
  const missing = await host.tools.invoke("甲", "background_task", { action: "start" });
  assert.equal(missing.ok, false);
  assert.match(missing.text, /需要 command/);
});

test("后台任务：输出只保留最近 2000 行，next 与截断后的缓冲一致", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-jobs-cap-"));
  const service = createJobService(join(root, "jobs.json"));
  const job = service.startFunction({
    characterName: "甲",
    label: "输出上限",
    run: async () => {},
  });
  for (let index = 0; index < 2100; index += 1) service.append(job.id, `line-${index}`);
  const output = service.output(job.id, 0);
  assert.equal(output.lines.length, 2000);
  assert.equal(output.next, 2000);
  assert.equal(output.lines[0], "line-100");
});
