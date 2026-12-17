import assert from "node:assert/strict";
import { test } from "node:test";
import { createWebTools } from "../src/tool/web-tools.ts";
import type { ToolContext } from "../src/tool/registry.ts";

test("web_fetch：HTML 用 turndown 转 Markdown，去掉脚本但保留表格", async () => {
  const html = [
    "<html><head><style>.x{color:red}</style></head><body>",
    "<h1>标题</h1><p>Hello <strong>world</strong></p>",
    "<script>alert('bad')</script>",
    "<table><thead><tr><th>A</th><th>B</th></tr></thead>",
    "<tbody><tr><td>1</td><td>2</td></tr></tbody></table>",
    "</body></html>",
  ].join("");
  const tools = createWebTools({
    fetchImpl: (async () => new Response(html, { status: 200 })) as typeof fetch,
  });
  const webFetch = tools.find((tool) => tool.name === "web_fetch");
  assert.ok(webFetch);
  const result = await webFetch.invoke({ characterName: "甲" } as ToolContext, { url: "https://example.com" });
  assert.equal(result.ok, true);
  assert.match(result.text, /# 标题/);
  assert.match(result.text, /\*\*world\*\*/);
  assert.doesNotMatch(result.text, /alert\('bad'\)/);
  assert.match(result.text, /\| A \| B \|/);
});
