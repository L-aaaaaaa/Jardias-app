/**
 * 插件冒烟：完全按 DSH 的方式调用插件（apply + tools.register + tool.execute），
 * 不经过 HTTP 服务。用来证明"没装进 DSH 也能确认插件本身是活的"。
 *
 * 用法：npm run plugin:smoke
 * 需要 DEEPSEEK_API_KEY（没有会自动退回回声 ipu，也能跑通链路，只是回复是模板）。
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedExperienceDocument } from "../experience/seed.ts";

interface RegisteredTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: { schema: unknown; render: (args: unknown, value: unknown) => unknown };
  execute(args: unknown, exec: unknown): Promise<unknown>;
}

const root = mkdtempSync(join(tmpdir(), "jardias3-plugin-smoke-"));
const character = "冒烟角色";
const directory = join(root, character);
mkdirSync(directory, { recursive: true });
seedExperienceDocument(directory, "你是冒烟测试角色，回答一句话。");
writeFileSync(join(directory, "history.json"), "[]", "utf8");

// @ts-expect-error 插件是纯 JS，没有类型声明
const module = await import("../../dsh-plugin/index.js");
const tools: RegisteredTool[] = [];
const fakeContext = {
  tools: {
    register(tool: RegisteredTool) {
      tools.push(tool);
      return () => undefined;
    },
  },
};

module.apply(fakeContext, { rootDirectory: root, workspaceDirectory: join(root, "workspace") });
console.log(`已注册 ${tools.length} 个工具：${tools.map((tool) => tool.name).join("、")}`);

function tool(name: string): RegisteredTool {
  const found = tools.find((item) => item.name === name);
  if (!found) throw new Error(`没有注册 ${name}`);
  return found;
}

/**
 * 模拟 DSH 的执行路径：先按 output.schema 检查返回值，再走 render 生成内容块。
 * 这两步在真实宿主里由工具运行时完成，冒烟里自己走一遍，确保形状对得上。
 */
async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const definition = tool(name);
  const value = (await definition.execute(args, { signal: AbortSignal.timeout(180_000) })) as {
    text?: string;
  };
  const rendered = definition.output.render(args, value) as Array<{ type: string; text?: string }>;
  if (!Array.isArray(rendered) || rendered.length === 0) throw new Error(`${name} 没有产出内容块`);
  if (rendered[0].type !== "text") throw new Error(`${name} 的内容块类型不是 text`);
  const text = rendered[0].text ?? "";
  if (typeof value?.text !== "string") throw new Error(`${name} 的返回值缺少 text 字段`);
  return text;
}

const listed = await call("jardias_list_characters", {});
console.log(`列角色：${listed.split("\n")[0]}`);

const chatReply = await call("jardias_chat", { character, message: "用一句话介绍你自己。" });
console.log(`对话：${chatReply.slice(0, 80)}`);

const recall = await call("jardias_recall_topic", {
  character,
  time_ranges: [["2000-01-01 00:00:00", "2099-12-31 23:59:59"]],
});
console.log(`回忆：取回 ${recall.split("\n\n").length} 段`);

if (chatReply.trim().length === 0) throw new Error("对话返回空");
console.log("\n插件冒烟通过。");




