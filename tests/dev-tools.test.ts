import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { shouldRetryTool } from "../src/tool/tool-service.ts";

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-dev-"));
  const workspace = join(root, "workspace");
  mkdirSync(join(workspace, "src"), { recursive: true });
  writeFileSync(join(workspace, "src", "a.ts"), "const alphaFn = 1;\nconst b = 2;   \n", "utf8");
  writeFileSync(join(workspace, "src", "use.ts"), 'import { alphaFn } from "./a.ts";\nconsole.log(alphaFn);\n', "utf8");
  mkdirSync(join(root, "characters"), { recursive: true });
  const host = createCharacterHost({
    rootDirectory: join(root, "characters"),
    policy: DEFAULT_POLICY,
    ipu: createEchoIPU(),
    clock: createSteppingClock("2026-12-08 14:00:00"),
    workspaceDirectory: workspace,
    delegatedApproval: true,
  });
  host.createCharacter({ name: "开发角色", systemPrompt: "你是开发角色。" });
  return { root, workspace, host };
}

test("跨轮任务清单：新增、列出、更新状态并落盘", async () => {
  const { root, host } = createFixture();
  const added = await host.tools.invoke("开发角色", "goal", { action: "add", title: "实现加法", note: "先写测试" });
  assert.match(added.text, /task-1/);

  await host.tools.invoke("开发角色", "goal", { action: "add", title: "跑全量测试" });
  const listed = await host.tools.invoke("开发角色", "goal", { action: "list" });
  assert.match(listed.text, /task-1 \[todo\] 实现加法/);
  assert.match(listed.text, /task-2/);

  const updated = await host.tools.invoke("开发角色", "goal", { action: "update", id: "task-1", status: "done", note: "已通过" });
  assert.match(updated.text, /task-1 → done/);
  const after = await host.tools.invoke("开发角色", "goal", { action: "list" });
  assert.match(after.text, /task-1 \[done\] 实现加法 —— 已通过/);

  const saved = JSON.parse(readFileSync(join(root, "characters", "开发角色", "tasks.json"), "utf8"));
  assert.equal(saved.length, 2);
  assert.equal(saved[0].status, "done");

  const badAction = await host.tools.invoke("开发角色", "goal", { action: "nope" });
  assert.equal(badAction.ok, false);
  assert.match(badAction.text, /action 只能是 add \/ list \/ update/);
});

test("风格检查：发现行尾空白与缺末尾换行", async () => {
  const { workspace, host } = createFixture();
  writeFileSync(join(workspace, "src", "bad.ts"), "const x = 1; ", "utf8");
  const report = await host.tools.invoke("开发角色", "style_check", { paths: ["src"] });
  assert.equal(report.ok, false);
  assert.match(report.text, /行尾空白/);
  assert.match(report.text, /末尾缺少换行/);
});

test("失败重试策略：只读工具遇到网络/超时才重试", () => {
  assert.equal(shouldRetryTool("read_file", "ENOENT: 文件不存在"), false);
  assert.equal(shouldRetryTool("read_file", "fetch failed: ECONNRESET"), true);
  assert.equal(shouldRetryTool("write_file", "fetch failed: ECONNRESET"), false);
  assert.equal(shouldRetryTool("style_check", "工具失败：timeout"), true);
});

test("格式化：Tab、行尾空白与末尾换行一次修好", async () => {
  const { workspace, host } = createFixture();
  writeFileSync(join(workspace, "src", "fmt.ts"), "const x = 1;\t \n\tif (x) { }", "utf8");
  const formatted = await host.tools.invoke("开发角色", "format_file", { path: "src/fmt.ts" });
  assert.equal(formatted.ok, true, formatted.text);
  const text = readFileSync(join(workspace, "src", "fmt.ts"), "utf8");
  assert.equal(text, "const x = 1;\n  if (x) { }\n");
});

test("符号搜索：找引用与定义", async () => {
  const { host } = createFixture();
  const symbol = await host.tools.invoke("开发角色", "symbol_search", { name: "alphaFn" });
  assert.match(symbol.text, /\[定义\] src\/a\.ts/);
  assert.match(symbol.text, /\[引用\] src\/use\.ts/);
});


test("依赖图：列出依赖与被依赖模块", async () => {
  const { host } = createFixture();
  const graph = await host.tools.invoke("开发角色", "dependency_graph", { module: "src/a.ts" });
  assert.match(graph.text, /模块: src\/a\.ts/);
  assert.match(graph.text, /被依赖.*src\/use\.ts/);
  assert.doesNotMatch(graph.text, /测试提到/);
});

test("依赖图：include_tests=true 时再列测试文件", async () => {
  const { workspace, host } = createFixture();
  mkdirSync(join(workspace, "tests"), { recursive: true });
  writeFileSync(
    join(workspace, "tests", "a.test.ts"),
    'import { createThing } from "../src/a.ts";\n',
    "utf8",
  );
  const graph = await host.tools.invoke("开发角色", "dependency_graph", { module: "src/a.ts", include_tests: true });
  assert.match(graph.text, /测试提到 \(1\): tests\/a\.test\.ts/);
});
