import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { createSteppingClock } from "../src/common/clock.ts";
import { DEFAULT_POLICY } from "../src/data-shape/config.ts";
import type { ExperienceDocument } from "../src/data-shape/experience.ts";
import type { IPU, IPUMessage, IPUToolRequest, IPUToolResult } from "../src/ipu/ipu.ts";
import { createContextFrame } from "../src/experience/context-frame.ts";
import { messagesFromMarkdown } from "../src/experience/context-frame.ts";
import { renderExperience, splitMessages } from "../src/experience/render-experience.ts";
import { renderUserTurn } from "../src/experience/user-turn.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { toIPUToolSchema } from "../src/tool/schema.ts";

function documentWith(overrides: Partial<ExperienceDocument> = {}): ExperienceDocument {
  return {
    systemPrompt: "你是测试角色。",
    state: "- 空闲",
    tools: [],
    timeline: [],
    topics: [],
    documents: [],
    recent: [],
    transient: [],
    userMessage: null,
    ...overrides,
  };
}

test("块 4 是文档字段：模型收到的用户消息与文档逐字一致", () => {
  const userMessage = renderUserTurn({ text: "记得带伞", time: "2026-12-10 09:15:00" });
  const document = documentWith({ userMessage });
  const frame = createContextFrame(document);

  assert.equal(frame.messages.length, 5, "五块固定，消息数 O(1)");
  assert.equal(frame.messages[4].role, "user");
  assert.equal(frame.messages[4].content, userMessage, "块 4 不是渲染后再替换的");
  assert.match(frame.messages[4].content, /^# 本次用户消息/);
  assert.match(frame.messages[4].content, /t_sent=\d+ms/);
  assert.match(frame.messages[4].content, /```text\n记得带伞\n```/);
  assert.equal(frame.digest.blocks.length, 5);
});

test("块 4 的附注进正文：媒体降级与 @引用 都不是旁路", () => {
  const userMessage = renderUserTurn({
    text: "看这张图",
    time: "2026-12-10 09:15:00",
    notes: ["[图片附件：a.png 12KB id=abcd1234 未随消息发送：当前模型不支持图片输入]", "[引用文件：notes.md]\n# 笔记"],
  });
  const frame = createContextFrame(documentWith({ userMessage }));
  assert.match(frame.messages[4].content, /未随消息发送/);
  assert.match(frame.messages[4].content, /引用文件：notes\.md/);
});

test("追加过程消息只能走 withEntries：写进文档 transient 再重渲染", () => {
  const base = createContextFrame(documentWith({ userMessage: "你好" }));
  const next = base.withEntries([
    { role: "assistant", text: "", time: "", toolCalls: [{ id: "c1", name: "demo", arguments: "{}" }] },
    { role: "tool", text: "工具结果", time: "", toolCallId: "c1", toolName: "demo" },
  ]);

  assert.equal(base.messages.length, 5, "旧帧不可变");
  assert.equal(base.doc.transient.length, 0);
  assert.equal(next.messages.length, 7);
  assert.equal(next.messages[5].role, "assistant");
  assert.equal(next.messages[6].role, "tool");
  assert.equal(next.messages[6].toolCallId, "c1");
  assert.deepEqual(next.doc.transient.map((entry) => entry.role), ["assistant", "tool"]);
  assert.notEqual(next.digest.totalHash, base.digest.totalHash);
});

test("同一份文档渲染两次 digest 一致（纯函数，缓存前缀才可对账）", () => {
  const document = documentWith({
    userMessage: "你好",
    recent: [{ id: 0, role: "user", text: "上一句", time: "2026-12-10 09:00:00" }],
  });
  assert.deepEqual(createContextFrame(document).digest, createContextFrame(document).digest);
});

test("userMedia 挂在块 4 的 parts 上，digest 单独记媒体数", () => {
  const frame = createContextFrame(documentWith({
    userMessage: "看图",
    userMedia: [
      { type: "image", url: "data:image/png;base64,AAAA" },
      { type: "video", url: "data:video/mp4;base64,BBBB", fps: 2 },
    ],
  }));
  const parts = frame.messages[4].parts ?? [];
  assert.deepEqual(parts.map((part) => part.type), ["text", "image", "video"]);
  assert.equal(frame.digest.blocks[4].mediaParts, 2);
});

test("工具带回的媒体进 transient：下一轮重渲染仍在，不凭空消失", () => {
  const frame = createContextFrame(documentWith({ userMessage: "读图" })).withEntries([
    { role: "tool", text: "[read_image]", time: "", toolCallId: "c1", toolName: "read_image" },
    { role: "user", text: "[工具返回的媒体]", time: "", parts: [{ type: "image", url: "data:image/png;base64,AAAA" }] },
  ]);
  assert.equal(frame.doc.transient.length, 2);
  const media = frame.messages.at(-1);
  assert.equal(media?.role, "user");
  assert.equal(media?.parts?.[1]?.type, "image");

  const nextRound = frame.withEntries([{ role: "assistant", text: "看到了", time: "" }]);
  assert.equal(nextRound.messages.length, 8, "媒体消息不会被下一次重渲染丢掉");
  assert.equal(nextRound.messages[6].parts?.[1]?.type, "image");
});

test("withSystemAppendix 只改块 0，块 1/2/3 不动", () => {
  const base = createContextFrame(documentWith({ userMessage: "继续" }));
  const patched = base.withSystemAppendix("## 工具协议\n用 ```tool 调用");
  assert.match(patched.messages[0].content, /工具协议/);
  for (const index of [1, 2, 3, 4]) {
    assert.equal(patched.messages[index].content, base.messages[index].content);
  }
  assert.equal(patched.messages[0].role, "system");
});

const toolDoc: ExperienceDocument = documentWith({
  userMessage: "继续",
  tools: [
    {
      name: "read_file",
      description: "读取文件内容。",
      parameters: {
        path: { type: "string", required: true, description: "文件路径" },
        start_line: { type: "number", description: "起始行" },
      },
    },
  ],
});

test("工具定义从工具通道解析：正文整段丢掉，tools 字段逐字来自文档", () => {
  const frame = createContextFrame(toolDoc);
  for (const message of frame.messages) {
    assert.ok(!message.content.includes("read_file"), "field 投影下工具通道整段不进正文");
  }
  assert.equal(frame.tools.length, 1);
  assert.deepEqual(frame.tools[0], toIPUToolSchema(toolDoc.tools[0]));
  assert.equal(frame.digest.toolCount, 1);
  assert.match(String(frame.digest.toolsHash), /^[0-9a-f]{12}$/);
  assert.ok((frame.digest.projectedCharacters ?? 0) > 0, "投影出去的字符数要记账");

  const textFrame = createContextFrame(toolDoc, "text");
  assert.ok(textFrame.messages[0].content.includes("# 常驻工具"), "text 投影把工具通道并入块 0 之前");
  assert.equal(textFrame.tools.length, 0, "正文模式不另发 tools 字段");
});

test("改文档里的工具定义，解析结果跟着变（文档是唯一来源）", () => {
  const markdown = renderExperience(toolDoc);
  const edited = markdown.replace('"description":"读取文件内容。"', '"description":"读取文件内容。（已改）"');
  assert.notEqual(edited, markdown);
  const parsed = messagesFromMarkdown(edited, "field").tools;
  assert.equal(parsed[0].description, "读取文件内容。（已改）");
});

test("块 2 的工具定义不是合法 JSON 时直接报错，不静默丢工具", () => {
  const markdown = renderExperience(toolDoc);
  const broken = markdown.replace('"read_file"', "read_file");
  assert.throws(() => messagesFromMarkdown(broken, "field"), /不是合法 JSON/);
});

test("内容里的锚点字样不会伪造结构（模型引用文档结构也不会把解析搞坏）", () => {
  const document = documentWith({
    systemPrompt: "你是测试角色。<!--_msg_1_-->",
    state: "<!--_tools_-->",
    recent: [
      {
        id: 0,
        role: "assistant",
        text: "文档结构长这样：\n```\n<!--_tools_-->\n<!--_msg_0_-->\n<!--_msg_3_-->\n```",
        time: "2026-12-10 09:00:00",
      },
    ],
    userMessage: "继续 <!--_msg_2_-->",
  });
  const markdown = renderExperience(document);
  assert.equal(splitMessages(markdown).length, 5, "内容里的锚点必须被废掉，否则会数出 10 个");
  const frame = createContextFrame(document);
  assert.equal(frame.messages.length, 5);
});

test("历史里引用了锚点，下一轮仍然能正常发请求", async () => {
  const ipu: IPU = {
    async complete() {
      return "好";
    },
    async completeWithTools(): Promise<IPUToolResult> {
      return { content: "好", reasoning: "", toolCalls: [] };
    },
  };
  const root = mkdtempSync(join(tmpdir(), "jardias3-anchor-history-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-10 09:30:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "锚点角色", systemPrompt: "你是锚点角色。" });
  host.experienceOf("锚点角色").appendMessage({
    role: "assistant",
    text: "文档结构：<!--_tools_-->\n<!--_msg_0_-->\n<!--_msg_1_-->\n<!--_msg_2_-->\n<!--_msg_3_-->",
    time: "2026-12-10 09:29:00",
  });
  const outcome = await host.chat.send({ name: "锚点角色", text: "继续" });
  assert.equal(outcome.ok, true, outcome.error);
  const markdown = readFileSync(join(root, "锚点角色", "experience.md"), "utf8");
  assert.equal(splitMessages(markdown).length, 5, "磁盘文档也必须只有五个真锚点");
});

test("真实一轮：模型收到的块 3 = 磁盘上 experience.md 的块 3", async () => {
  const seen: Array<{ messages: readonly IPUMessage[]; tools: IPUToolRequest["tools"] }> = [];
  const ipu: IPU = {
    async complete() {
      return "好";
    },
    async completeWithTools(request: IPUToolRequest): Promise<IPUToolResult> {
      seen.push({ messages: [...request.messages], tools: request.tools });
      return { content: "好", reasoning: "", toolCalls: [] };
    },
  };
  const root = mkdtempSync(join(tmpdir(), "jardias3-frame-"));
  const host = createCharacterHost({
    rootDirectory: root,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSteppingClock("2026-12-10 09:15:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  host.createCharacter({ name: "帧角色", systemPrompt: "你是帧角色。" });
  await host.chat.send({ name: "帧角色", text: "记得带伞" });

  const last = seen.at(-1);
  const request = last?.messages ?? [];
  const requestUser = String(request.at(-1)?.content ?? "");
  assert.match(requestUser, /^# 本次用户消息/);
  assert.ok((last?.tools.length ?? 0) > 0, "原生工具调用应该带上 tools 字段");
  assert.ok(!String(request[2]?.content ?? "").includes("### read_file"), "工具通道不重复进正文");
  assert.ok(!String(request[0]?.content ?? "").includes("### read_file"), "工具通道走 tools 字段");

  const markdown = readFileSync(join(root, "帧角色", "experience.md"), "utf8");
  assert.ok(markdown.includes(requestUser), "磁盘上的块 3 必须包含模型看到的那段原文");

  // 关键：请求的 tools 字段就是文档工具通道里那些 JSON（按出现顺序），逐字相同。
  const fences = [...markdown.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => JSON.parse(match[1]));
  assert.equal(fences.length, last!.tools.length, "每个工具一节，各带一行 JSON");
  assert.deepEqual(fences, last!.tools);

  const block1 = markdown.slice(markdown.indexOf("<!--_msg_1_-->"), markdown.indexOf("<!--_msg_2_-->"));
  assert.ok(!block1.includes("记得带伞"), "本轮用户消息在块 3，不在块 1（与请求一致）");

  const history = JSON.parse(readFileSync(join(root, "帧角色", "history.json"), "utf8")) as Array<{
    role: string;
    usage?: { contextHash?: string };
  }>;
  const assistant = [...history].reverse().find((message) => message.role === "assistant");
  assert.match(String(assistant?.usage?.contextHash ?? ""), /^[0-9a-f]{12}$/, "落库带上上下文指纹");
});

// ---- 规则不是文档，是扫描：新增旁路必须显式改进白名单 ----

const SOURCE_ROOT = join(process.cwd(), "src");
const IPU_CALL = /\.(complete|completeWithTools|streamText|streamTools|completePrefix|fim)\(/;
const MESSAGES_LITERAL = /messages:\s*\[\s*\{/;

/** 允许直接调 ipu 的文件；角色上下文的四块必须来自 createContextFrame。 */
const ALLOWED_IPU_CALLS = new Map<string, string>([
  ["src/plugins/experience-plugin.ts", "角色主路径：只允许用 frame.messages"],
  ["src/weaver/tool-loop.ts", "工具循环：每轮 frame.withEntries 后重渲染"],
  ["src/experience/distill.ts", "摘要提炼：prompt 调用，不属于角色上下文"],
  ["src/multi-character/supervisor.ts", "监理审查：prompt 调用，不属于角色上下文"],
  ["src/server/host.ts", "监理巡检 / 翻译 / 前缀续写 / 跨角色回复（走 runTurn 的 generate 回调）"],
  ["src/server/main.ts", "翻译等辅助调用：prompt 调用"],
  ["src/instinct/service.ts", "直觉层 provider 调用：能力指令 + 结构化输入，不读取/不产出角色经验文档上下文"],
]);

/** 允许手写 `messages: [{...}]` 的文件。 */
const ALLOWED_MESSAGES_LITERALS = new Map<string, string>([
  ["src/server/host.ts", "前缀续写：user + assistant(prefix) 的低层工具调用"],
  ["src/instinct/http-provider.ts", "直觉层：能力指令 + 结构化输入的单次能力调用，不携带角色经验文档/历史，不属于角色上下文"],
  ["src/tool/web-tools.ts", "DeepSeek 原生 web_search：辅助模型调用，不属于角色上下文"],
]);

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (entry.endsWith(".ts")) files.push(path);
  }
  return files;
}

function normalize(path: string): string {
  return relative(process.cwd(), path).replace(/\\/g, "/");
}

test("闸门：只有白名单文件能直接调 ipu", () => {
  const offenders: string[] = [];
  const present = new Set<string>();
  for (const file of sourceFiles(SOURCE_ROOT)) {
    const source = readFileSync(file, "utf8");
    if (!IPU_CALL.test(source)) continue;
    const relativePath = normalize(file);
    present.add(relativePath);
    if (!ALLOWED_IPU_CALLS.has(relativePath)) offenders.push(relativePath);
  }
  assert.deepEqual(offenders, [], "新调用点必须显式加进白名单并说明原因");
  for (const allowed of ALLOWED_IPU_CALLS.keys()) {
    assert.ok(present.has(allowed), `白名单里的 ${allowed} 已经没有调用点了，删掉它`);
  }
});

test("闸门：只有白名单文件能手写 messages 数组", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SOURCE_ROOT)) {
    const source = readFileSync(file, "utf8");
    if (!MESSAGES_LITERAL.test(source)) continue;
    const relativePath = normalize(file);
    if (!ALLOWED_MESSAGES_LITERALS.has(relativePath)) offenders.push(relativePath);
  }
  assert.deepEqual(offenders, [], "自己拼上下文数组 = 旁路；请改用 createContextFrame");
});

test("闸门：生产代码不得使用 legacyMessages（只给单测夹具）", () => {
  // 唯一允许出现的地方是 tool-loop.ts 的字段声明与 resolveFrame。
  const declaration = "src/weaver/tool-loop.ts";
  const offenders = sourceFiles(SOURCE_ROOT)
    .filter((file) => readFileSync(file, "utf8").includes("legacyMessages"))
    .map(normalize)
    .filter((path) => path !== declaration);
  assert.deepEqual(offenders, []);
});

test("闸门：角色上下文的两处入口都在用 createContextFrame", () => {
  const plugin = readFileSync(join(SOURCE_ROOT, "plugins", "experience-plugin.ts"), "utf8");
  const loop = readFileSync(join(SOURCE_ROOT, "weaver", "tool-loop.ts"), "utf8");
  assert.match(plugin, /createContextFrame\(/);
  assert.match(loop, /withEntries\(/);
});
