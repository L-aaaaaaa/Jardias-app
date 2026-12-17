import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { seedExperienceDocument } from "../src/experience/seed.ts";

interface CapturedTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute(args: unknown): Promise<{ text?: string }>;
}

const CHARACTER = "插件测试角色";

function prepareRoot() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-plugin-"));
  const directory = join(root, CHARACTER);
  mkdirSync(directory, { recursive: true });
  seedExperienceDocument(directory, "你是插件测试角色。");
  writeFileSync(
    join(directory, "history.json"),
    JSON.stringify(
      [
        { id: 0, role: "user", text: "记住：代号是青鸟。", time: "2026-12-08 09:00:00" },
        { id: 1, role: "assistant", text: "记住了。", time: "2026-12-08 09:00:01" },
      ],
      null,
      2,
    ),
    "utf8",
  );
  return root;
}

function loadPlugin(root: string) {
  return import("../dsh-plugin/index.js").then(async (module) => {
    const captured: CapturedTool[] = [];
    const ctx = {
      tools: {
        register(tool: CapturedTool) {
          captured.push(tool);
          return () => undefined;
        },
      },
    };
    module.apply(ctx, { rootDirectory: root, workspaceDirectory: join(root, "workspace"), startScheduler: false, catchUp: false });
    return captured;
  });
}

test("DSH 插件：注册全部工具，参数结构可用于原生工具调用", async () => {
  const tools = await loadPlugin(prepareRoot());
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    [
      "jardias_approve",
      "jardias_archive_topic",
      "jardias_call_tool",
      "jardias_chat",
      "jardias_edit_message",
      "jardias_last_turn",
      "jardias_list_approvals",
      "jardias_list_characters",
      "jardias_list_tools",
      "jardias_recall_topic",
      "jardias_reject",
      "jardias_self_check",
      "jardias_summarize",
      "jardias_supervise",
      "jardias_usage",
    ],
  );
  for (const tool of tools) {
    assert.ok(tool.description.length > 10, `${tool.name} 需要描述`);
    assert.equal((tool.parameters as { type?: string }).type, "object");
  }
});

test("DSH 插件：列角色工具能读到角色与上下文规模", async () => {
  const tools = await loadPlugin(prepareRoot());
  const list = tools.find((tool) => tool.name === "jardias_list_characters")!;
  const result = (await list.execute({})) as { text?: string };
  assert.match(String(result.text), new RegExp(CHARACTER));
  assert.match(String(result.text), /原文 \d+/);
});

test("DSH 插件：回忆工具按区间取回原文", async () => {
  const tools = await loadPlugin(prepareRoot());
  const recall = tools.find((tool) => tool.name === "jardias_recall_topic")!;
  const result = (await recall.execute({ character: CHARACTER, time_ranges: [["2026-12-08 08:59:00", "2026-12-08 09:01:00"]] })) as { text?: string };
  assert.match(String(result.text), /青鸟/);
});





test("DSH 插件：审批闭环——列、批、打回都可用，批准后结果回到角色", async () => {
  const root = prepareRoot();
  const tools = await loadPlugin(root);
  const callTool = tools.find((tool) => tool.name === "jardias_call_tool")!;

  // 阻塞审批下，一次只让一个调用等；先批第一个，再提交第二个打回。
  const firstWrite = callTool.execute({
    character: CHARACTER,
    tool: "write_file",
    arguments: { path: "a.txt", content: "被批准的内容" },
  });
  await new Promise((resolve) => setTimeout(resolve, 50));

  const list = tools.find((tool) => tool.name === "jardias_list_approvals")!;
  const listed = await list.execute({ character: CHARACTER });
  const ids = [...String(listed.text).matchAll(/approval-\d+/g)].map((match) => match[0]);
  assert.equal(ids.length, 1);

  const approved = await tools.find((tool) => tool.name === "jardias_approve")!.execute({ id: ids[0] });
  assert.match(String(approved.text), /^\[OK\] 已批准/);
  await firstWrite;
  const { readFileSync, existsSync } = await import("node:fs");
  assert.equal(readFileSync(join(root, "workspace", "a.txt"), "utf8"), "被批准的内容");

  const secondWrite = callTool.execute({
    character: CHARACTER,
    tool: "write_file",
    arguments: { path: "b.txt", content: "被驳回的内容" },
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const secondListed = await list.execute({ character: CHARACTER });
  const secondId = [...String(secondListed.text).matchAll(/approval-\d+/g)].map((match) => match[0])[0];
  assert.ok(secondId, "第二个写入应产生待批项");
  const rejected = await tools.find((tool) => tool.name === "jardias_reject")!.execute({ id: secondId, reason: "内容不合适" });
  assert.match(String(rejected.text), /^\[OK\] 已打回/);
  await secondWrite;
  assert.equal(existsSync(join(root, "workspace", "b.txt")), false);

  const after = await list.execute({});
  assert.doesNotMatch(String(after.text), /approval-/);
});




