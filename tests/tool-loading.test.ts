import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { IPU, IPUToolRequest, IPUToolResult } from "../src/ipu/ipu.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { characterRuntimePathOf } from "../src/character/character-paths.ts";

/** 取 `<!--_msg_N_-->` 到下一块之间的内容。 */
function blockOf(markdown: string, index: number): string {
  const start = markdown.indexOf(`<!--_msg_${index}_-->`);
  const end = markdown.indexOf(`<!--_msg_${index + 1}_-->`);
  return start === -1 ? "" : markdown.slice(start, end === -1 ? markdown.length : end);
}

test("load_tools：目录在块 0，加载后的定义进块 2「临时工具」，tools 字段不变", async () => {
  const requests: IPUToolRequest[] = [];
  const ipu: IPU = {
    async complete() {
      return "好";
    },
    async completeWithTools(request: IPUToolRequest): Promise<IPUToolResult> {
      requests.push(request);
      return { content: "好", reasoning: "", toolCalls: [] };
    },
  };
  const root = mkdtempSync(join(tmpdir(), "jardias3-tail-tools-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-10 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "尾部工具角色", systemPrompt: "你是尾部工具角色。" });

  await host.chat.send({ name: "尾部工具角色", text: "你好" });
  const before = requests.at(-1)!;
  const beforeMarkdown = readFileSync(join(root, "尾部工具角色", "experience.md"), "utf8");

  // 目录：静态地列在块 0，且不区分加载状态
  const beforeSystem = blockOf(beforeMarkdown, 0);
  assert.match(beforeSystem, /## 临时工具/);
  assert.match(beforeSystem, /Git操作（\d+）/);
  assert.ok(beforeSystem.indexOf("## 临时工具") < beforeSystem.indexOf("## 运行环境"), "目录在运行环境前");
  assert.doesNotMatch(beforeSystem, /可加载|已加载/);

  assert.ok(!before.tools.some((tool) => tool.name === "git_status"), "未加载的工具不进 tools 字段");
  assert.match(blockOf(beforeMarkdown, 2), /（暂无）/, "没加载时临时工具块是占位");
  const toolsBefore = before.tools.length;
  const toolsHashBefore = before.tools.map((tool) => tool.name).join(",");

  const loaded = await host.tools.invoke("尾部工具角色", "load_tools", { categories: ["git"] });
  assert.equal(loaded.ok, true, loaded.text);
  assert.match(loaded.text, /直接输出文本工具调用/, "回执要明确下一轮怎么调");
  assert.match(loaded.text, /不要用 execute_command 等常驻工具代替/);

  await host.chat.send({ name: "尾部工具角色", text: "现在呢" });
  const after = requests.at(-1)!;
  assert.equal(after.tools.length, toolsBefore, "加载长尾工具不能改变 tools 字段（否则整段缓存失效）");
  assert.equal(after.tools.map((tool) => tool.name).join(","), toolsHashBefore);
  assert.ok(!after.tools.some((tool) => tool.name === "git_status"), "临时工具不进字段");

  const afterMarkdown = readFileSync(join(root, "尾部工具角色", "experience.md"), "utf8");
  const tempBlock = blockOf(afterMarkdown, 2);
  assert.match(tempBlock, /^# 临时工具/m, "临时工具单独一块");
  assert.match(tempBlock, /```tool/);
  assert.ok(tempBlock.includes('"name": "git_status"'), "定义进临时工具块");
  // 目录不随加载变化
  assert.equal(blockOf(afterMarkdown, 0), beforeSystem, "目录是静态的，加载后不变");

  // 落盘的调用记录里，两轮的 toolsHash 必须一致（缓存前缀没变）
  const hashes = readFileSync(characterRuntimePathOf(join(root, "尾部工具角色"), "calls.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as { contextDigest?: { toolsHash?: string } })
    .filter((event) => event.contextDigest?.toolsHash)
    .map((event) => event.contextDigest!.toolsHash);
  assert.equal(new Set(hashes).size, 1, "加载前后 toolsHash 不能变");
});
