import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFileTools } from "../src/tool/file-tools.ts";
import type { ToolContext } from "../src/tool/registry.ts";

function createWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-files-"));
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "docs", "a.md"), "# A\n青鸟计划\n", "utf8");
  writeFileSync(join(root, "note-1.txt"), "青鸟在第二行\n", "utf8");
  const definitions = createFileTools({ rootDirectory: root });
  const run = async (name: string, args: Record<string, unknown>) => {
    const definition = definitions.find((item) => item.name === name);
    if (!definition) throw new Error(`没有工具 ${name}`);
    try {
      return await definition.invoke({ characterName: "测试" } as ToolContext, args);
    } catch (error) {
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
  };
  return { root, run };
}

test("目录树：按深度展开并受条目上限约束", async () => {
  const { run } = createWorkspace();
  const tree = await run("get_directory_tree", { path: ".", depth: 2 });
  assert.equal(tree.ok, true);
  assert.match(tree.text, /\[目录\] docs/);
  assert.match(tree.text, /a\.md/);

  const shallow = await run("get_directory_tree", { path: ".", depth: 0 });
  assert.doesNotMatch(shallow.text, /a\.md/);

  const capped = await run("get_directory_tree", { path: ".", max_entries: 1 });
  assert.match(capped.text, /已截断/);
});

test("路径搜索：glob 命中文件名", async () => {
  const { run } = createWorkspace();
  const matched = await run("search_in_path", { pattern: "*.md" });
  assert.equal(matched.ok, true);
  assert.match(matched.text, /docs\/a\.md/);
  assert.doesNotMatch(matched.text, /note-1\.txt/);
});

test("内容搜索：返回文件、行号与命中行", async () => {
  const { run } = createWorkspace();
  const hit = await run("search_in_content", { pattern: "青鸟" });
  assert.equal(hit.ok, true);
  assert.match(hit.text, /docs\/a\.md:2/);

  const bad = await run("search_in_content", { pattern: "(" });
  assert.equal(bad.ok, false);
});

test("越界路径被拒绝", async () => {
  const { run } = createWorkspace();
  const escaped = await run("read_file", { path: "../outside.txt" });
  assert.equal(escaped.ok, false);

  const escapedTree = await run("get_directory_tree", { path: "../" });
  assert.equal(escapedTree.ok, false);
});
