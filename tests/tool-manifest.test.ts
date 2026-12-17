import assert from "node:assert/strict";
import { test } from "node:test";
import type { DocumentTool, ExperienceDocument } from "../src/data-shape/experience.ts";
import { assembleMessages } from "../src/experience/assemble-messages.ts";
import {
  renderExperience,
  renderToolChannel,
  splitDocument,
  splitMessages,
} from "../src/experience/render-experience.ts";
import { toIPUToolSchema } from "../src/tool/schema.ts";

const tools: DocumentTool[] = [
  {
    name: "read_file",
    description: "读取文件内容。\n支持行号范围与编码参数。\n\n**用在**：看源码。\n**不要用于**：二进制。",
    parameters: {
      path: { type: "string", required: true, description: "文件路径" },
      start_line: { type: "number", description: "起始行" },
      end_line: { type: "number" },
    },
  },
  {
    name: "ask_user",
    description: "问用户一个问题并等待回答。",
    parameters: { question: { type: "string", required: true, description: "要问的问题" } },
  },
];

const extraTools: DocumentTool[] = [{ name: "git_commit", description: "提交改动。", parameters: { message: { type: "string", required: true, description: "提交信息" } } }];

/** 取某个工具小节（`### 名字` 到下一个 `## ` 之前）。 */
function sectionOf(channel: string, name: string): string {
  const start = channel.indexOf(`\n### ${name}\n`);
  if (start === -1) return "";
  const next = channel.indexOf("\n## ", start + 1);
  return channel.slice(start, next === -1 ? channel.length : next);
}

function documentWith(overrides: Partial<ExperienceDocument> = {}): ExperienceDocument {
  return {
    systemPrompt: "你是测试角色。",
    state: "- 空闲",
    tools,
    timeline: [],
    topics: [],
    documents: [],
    recent: [],
    transient: [],
    userMessage: "继续",
    ...overrides,
  };
}

test("工具通道在文档最前面：一级标题「常驻工具」+ 二级功能域 + 三级工具", () => {
  const text = renderToolChannel(tools);
  assert.ok(text.startsWith("<!--_tools_-->"));
  assert.match(text, /^# 常驻工具$/m);
  assert.match(text, /^## 文件读写（涉及审批） · 1 个 · 读写改文件/m);
  assert.match(text, /^## 请示审批 · 1 个 · 问用户、申请提权、登记交付物/m);
  assert.match(text, /^### read_file$/m);
  assert.match(text, /^### ask_user$/m);
});

test("描述完整保留：多行、段落与标签行都进正文", () => {
  const text = renderToolChannel(tools);
  assert.ok(text.includes("支持行号范围与编码参数"), "多行描述不截断");
  assert.ok(text.includes("- **用在**：看源码。"), text);
  assert.ok(text.includes("- **不要用于**：二进制。"), text);
  assert.ok(!text.includes("…"), "不再用省略号截断");
});

test("参数表写清必填、类型与说明", () => {
  const section = sectionOf(renderToolChannel(tools), "read_file");
  assert.ok(section.includes("- `path`（**必填** · string）：文件路径"), section);
  assert.ok(section.includes("- `start_line`（可选 · number）：起始行"), section);
  assert.ok(section.includes("- `end_line`（可选 · number）"), section);
});

test("每个工具带一行紧凑 JSON，与请求 tools 字段逐字一致", () => {
  const text = renderToolChannel(tools);
  for (const tool of tools) {
    const section = sectionOf(text, tool.name);
    const fence = /```json\n([^\n]+)\n```/.exec(section);
    assert.ok(fence, `${tool.name} 的 JSON 必须是一行`);
    assert.deepEqual(JSON.parse(fence![1]), toIPUToolSchema(tool), `${tool.name} 的定义要与请求一致`);
  }
});

test("没登记功能域的工具落到「其他」，不会被漏掉", () => {
  const text = renderToolChannel([{ name: "git_status", description: "看状态。", parameters: {} }]);
  assert.match(text, /^## 其他 · 1 个/m);
  assert.match(text, /^### git_status$/m);
});

test("整份文档：常驻工具 + 五块消息，共六个部分", () => {
  const markdown = renderExperience(documentWith());
  assert.ok(markdown.indexOf("<!--_tools_-->") < markdown.indexOf("<!--_msg_0_-->"), "工具在消息之前");
  const { toolsText, messagesMarkdown } = splitDocument(markdown);
  assert.match(toolsText, /^# 常驻工具$/m);
  const blocks = splitMessages(messagesMarkdown);
  assert.equal(blocks.length, 5);
  assert.match(blocks[0]!, /^# 系统提示词/);
  assert.match(blocks[1]!, /^# 历史/);
  assert.match(blocks[2]!, /^# 临时工具/);
  assert.match(blocks[3]!, /^# 状态/);
  assert.match(blocks[4]!, /继续/);
  // 常驻工具的定义只在文首，不进任何消息
  for (const block of blocks) assert.ok(!block.includes('"name":"read_file"'), "常驻定义不进正文");
});

test("块 2「临时工具」：没加载时是占位，加载后是定义 + 文本调用格式", () => {
  const empty = splitMessages(splitDocument(renderExperience(documentWith())).messagesMarkdown);
  assert.match(empty[2]!, /（暂无）/);

  const loaded = splitMessages(
    splitDocument(renderExperience(documentWith({ extraTools }))).messagesMarkdown,
  );
  const block = loaded[2]!;
  assert.match(block, /```tool/);
  assert.match(block, /"name": "git_commit"/);
  assert.match(block, /临时|定义|调用/i);
  // 该块用 user 消息发出去
  const messages = assembleMessages(renderExperience(documentWith({ extraTools })));
  assert.equal(messages[2]!.role, "user");
  assert.match(messages[2]!.content, /git_commit/);
});

test("系统提示词里不再有工具清单；临时工具目录在块 0", () => {
  const markdown = renderExperience(documentWith({ systemPrompt: "你是测试角色。\n\n## 临时工具\n\n- Git操作（8）：…" }));
  const blocks = splitMessages(splitDocument(markdown).messagesMarkdown);
  assert.match(blocks[0]!, /## 临时工具/);
  assert.ok(!blocks[0]!.includes("## 工具清单"), "旧的工具清单不再出现");
});
