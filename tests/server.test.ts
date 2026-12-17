import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApplication } from "../src/app.ts";
import { createSteppingClock } from "../src/common/clock.ts";
import type { PyramidPolicy } from "../src/data-shape/config.ts";
import { createEchoIPU } from "../src/ipu/echo-ipu.ts";
import { createFakeIPU } from "../src/ipu/fake-ipu.ts";
import { createCharacterReader, summarizeHistoryBlock } from "../src/server/characters.ts";
import { createCharacterHost } from "../src/server/host.ts";
import { startViewerServer } from "../src/server/server.ts";

const policy: PyramidPolicy = { triggerRounds: 2, levelThreshold: 2, compressionRatio: 0.33, maxLevel: 3 };
const CHARACTER = "20261208-测试角色";

/** fetch 规范里的 bad ports（undici 直接拒绝连接）；随机端口要避开它们。 */
const FORBIDDEN_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104,
  109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526,
  530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045,
  5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

async function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "jardias3-server-"));
  const directory = join(root, CHARACTER);
  const application = await createApplication({
    characterDirectory: directory,
    policy,
    ipu: createFakeIPU(["两轮测试全部正常。"]),
    clock: createSteppingClock("2026-12-08 09:00:00"),
  });
  await application.experience.runRound({ userText: "测试对话 1", assistantText: "连接正常，可以继续下一步。" });
  await application.experience.runRound({ userText: "测试对话 2", assistantText: "连接正常，可以继续下一步。" });
  application.experience.persist({ systemPrompt: "你是测试员", userMessage: "继续" });
  await application.stop();
  const echoIPU = createEchoIPU();
  const host = createCharacterHost({
    rootDirectory: root,
    policy,
    ipu: {
      async complete(request) {
        if (request.purpose === "review") return "结论：通过\n理由：有验证\n汇总：可以交付";
        return echoIPU.complete(request);
      },
    },
    clock: createSteppingClock("2026-12-08 10:00:00"),
    workspaceDirectory: join(root, "workspace"),
  });
  const serverOptions = {
    reader: host.reader,
    chat: host.chat,
    tools: host.tools,
    approvals: host.approvals,
    review: host.review,
    createCharacter: host.createCharacter,
    runtimeOf: host.runtimeOf,
    setRuntime: host.setRuntime,
    runtime: { ipu: { configured: false, reason: "测试用回声 ipu" } },
    port: 0,
  };
  // fetch 的 undici 会拒绝"bad ports"；随机端口偶尔会撞上（本机动态端口范围不在 49152+）。
  let server = await startViewerServer(serverOptions);
  for (let attempt = 0; attempt < 5 && FORBIDDEN_PORTS.has(server.port); attempt += 1) {
    await server.close();
    server = await startViewerServer(serverOptions);
  }
  if (FORBIDDEN_PORTS.has(server.port)) throw new Error(`连续拿到不可用端口：${server.port}`);
  return { root, server };
}

test("查看器：能列出角色并读到经验文档与历史", async () => {
  const fixture = await createFixture();
  try {
    const characters = await (await fetch(`${fixture.server.url}/api/characters`)).json();
    assert.equal(characters.characters.length, 1);
    assert.equal(characters.characters[0].name, CHARACTER);
    assert.equal(characters.characters[0].hasExperience, true);
    assert.equal(characters.characters[0].hasHistory, true);

    const experience = await (await fetch(`${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}/experience`)).json();
    assert.match(experience.markdown, /## 摘要/);
    assert.equal(experience.stats.timelineCount, 1);
    assert.equal(experience.stats.recentCount, 0);
    assert.equal(experience.stats.topicCount, 0);

    const history = await (await fetch(`${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}/history`)).json();
    assert.equal(history.messages.length, 4);
    assert.equal(history.messages[0].role, "user");
  } finally {
    await fixture.server.close();
  }
});

test("DSH 兼容：/jardias/api 别名到 8090 的 /api", async () => {
  const { server } = await createFixture();
  try {
    const response = await fetch(`${server.url}/jardias/api/characters`);
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { characters: Array<{ name: string }> };
    assert.ok(payload.characters.some((character) => character.name === CHARACTER));
  } finally {
    await server.close();
  }
});

test("查看器：接口返回的经验文档与磁盘文件逐字一致", async () => {
  const fixture = await createFixture();
  try {
    const reader = createCharacterReader(fixture.root);
    const fromDisk = reader.experience(CHARACTER).markdown;
    const response = await fetch(`${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}/experience`);
    const payload = await response.json();
    assert.equal(payload.markdown, fromDisk);
  } finally {
    await fixture.server.close();
  }
});

test("查看器：未知角色与路径穿越都被拒绝，静态页可访问", async () => {
  const fixture = await createFixture();
  try {
    const missing = await fetch(`${fixture.server.url}/api/characters/不存在/experience`);
    assert.equal(missing.status, 404);
    const traversal = await fetch(`${fixture.server.url}/api/characters/${encodeURIComponent("../secret")}/experience`);
    assert.equal(traversal.status, 404);
    const page = await fetch(`${fixture.server.url}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /佳递叶思/);
    const unknown = await fetch(`${fixture.server.url}/api/nope`);
    assert.equal(unknown.status, 404);
  } finally {
    await fixture.server.close();
  }
});

test("统计块 1：摘要条数与原文条数", () => {
  const markdown = [
    "<!--_msg_1_-->",
    "# 历史",
    "## 摘要",
    "```json",
    '[{"id":"L1-20261208-090000","level":2,"summary_time":"a","source_time":[["a","b"]],"summary":"x"},{"id":"L1-20261208-090001","level":1,"summary_time":"b","source_time":[["c","d"]],"summary":"y"},{"id":"T-20261208-090002","level":1,"summary_time":"c","source_time":[["e","f"]],"summary":"z","topic_label":"话题"}]',
    "```",
    "## 近期对话原文",
    "### [2026-12-08 09:00:00] user",
    "你好",
    "<!--_msg_3_-->",
  ].join("\n");
  const stats = summarizeHistoryBlock(markdown);
  assert.deepEqual(stats, { timelineCount: 2, topicCount: 1, documentCount: 0, recentCount: 1 });
});

test("对话窗：POST 一条消息会跑一轮，历史与经验文档一起更新", async () => {
  const fixture = await createFixture();
  try {
    const path = `${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}`;
    const before = await (await fetch(`${path}/history`)).json();
    const response = await fetch(`${path}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "你好，我是用户" }),
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.ok, true);
    assert.match(payload.reply, /收到/);
    const after = await (await fetch(`${path}/history`)).json();
    assert.equal(after.messages.length, before.messages.length + 2);
    assert.equal(after.messages.at(-2).text, "你好，我是用户");
    assert.equal(after.messages.at(-2).role, "user");
    assert.equal(after.messages.at(-1).role, "assistant");
    const experience = await (await fetch(`${path}/experience`)).json();
    assert.match(experience.markdown, /你好，我是用户/);
    // 视图 = 上一次请求：用户消息在块 3（模型看到的样子），块 1 只剩助手回复。
    assert.match(experience.markdown, /# 本次用户消息[\s\S]*你好，我是用户/);
    assert.equal(experience.stats.recentCount, 1);
  } finally {
    await fixture.server.close();
  }
});

test("对话窗：空消息返回 400，GET messages 返回 405", async () => {
  const fixture = await createFixture();
  try {
    const path = `${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}/messages`;
    const empty = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "   " }),
    });
    assert.equal(empty.status, 400);
    const wrongMethod = await fetch(path);
    assert.equal(wrongMethod.status, 405);
    const badBody = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
    assert.equal(badBody.status, 400);
  } finally {
    await fixture.server.close();
  }
});

test("工具：可列出工具，按区间归档成功后重复归档被拒", async () => {
  const fixture = await createFixture();
  try {
    const base = `${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}`;
    const tools = await (await fetch(`${base}/tools`)).json();
    const toolNames = tools.tools.map((tool: { name: string }) => tool.name);
    for (const expected of [
      "summarize_conversation",
      "recall_topic",
      "get_directory_tree",
      "read_file",
      "write_file",
      "execute_command",
      "report_work",
      "list_characters",
      "create_character",
      "send_to_character",
      "shice_schedule_add",
      "shice_schedule_list",
      "shice_schedule_cancel",
    ]) {
      assert.ok(toolNames.includes(expected), `缺少工具 ${expected}`);
    }

    const sent = await fetch(`${base}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "工具测试消息" }),
    });
    assert.equal(sent.status, 200);

    const history = await (await fetch(`${base}/history`)).json();
    const tail = history.messages.slice(-2);
    const range = [[tail[0].time, tail[1].time]];

    const archived = await fetch(`${base}/tools/summarize_conversation`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ time_ranges: range }),
    });
    assert.equal(archived.status, 200);
    const archivedPayload = await archived.json();
    assert.match(archivedPayload.text, /已总结/);

    const afterArchive = await (await fetch(`${base}/experience`)).json();
    // 归档后 L1 攒够 2 条触发 L2，块 2 只剩一条 L2
    assert.equal(afterArchive.stats.timelineCount, 1);
    assert.equal(afterArchive.stats.recentCount, 0);

    const repeated = await fetch(`${base}/tools/summarize_conversation`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ time_ranges: range }),
    });
    assert.equal(repeated.status, 400);
    assert.match((await repeated.json()).text, /已被摘要覆盖/);

    const recalled = await fetch(`${base}/tools/recall_topic`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ time_ranges: range }),
    });
    const recalledPayload = await recalled.json();
    assert.equal(recalledPayload.ok, true);
    assert.match(recalledPayload.text, /工具测试消息/);
  } finally {
    await fixture.server.close();
  }
});

test("工具：未知工具与多余参数都返回人话错误", async () => {
  const fixture = await createFixture();
  try {
    const base = `${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}/tools`;
    const unknown = await fetch(`${base}/not_a_tool`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(unknown.status, 400);
    assert.match((await unknown.json()).text, /没有工具/);

    const extra = await fetch(`${base}/summarize_conversation`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ time_ranges: [["2026-12-08 09:00:00", "2026-12-08 09:00:01"]], bad: 1 }),
    });
    assert.equal(extra.status, 400);
    assert.match((await extra.json()).text, /多余的参数/);
  } finally {
    await fixture.server.close();
  }
});


test("审批：写文件先排队，批准后落盘，走 HTTP 全程可验", async () => {
  const fixture = await createFixture();
  try {
    const base = `${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}/tools`;
    const written = await fetch(`${base}/write_file`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "hello.txt", content: "你好，工作区" }),
    });
    assert.equal(written.status, 200);
    const writtenPayload = await written.json();
    assert.match(writtenPayload.text, /已提交审批/);

    const pending = await (await fetch(`${fixture.server.url}/api/approvals`)).json();
    assert.equal(pending.approvals.length, 1);
    assert.equal(pending.approvals[0].status, "pending");
    const id = pending.approvals[0].id as string;

    const approved = await fetch(`${fixture.server.url}/api/approvals/${id}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approver: "user" }),
    });
    assert.equal(approved.status, 200);
    const approvedPayload = await approved.json();
    assert.equal(approvedPayload.approval.status, "approved");
    assert.equal(approvedPayload.approval.result.ok, true);

    const filePath = join(fixture.root, "workspace", "hello.txt");
    assert.equal(readFileSync(filePath, "utf8"), "你好，工作区");
  } finally {
    await fixture.server.close();
  }
});

test("审批：拒绝的写入不落盘", async () => {
  const fixture = await createFixture();
  try {
    const base = `${fixture.server.url}/api/characters/${encodeURIComponent(CHARACTER)}/tools`;
    await fetch(`${base}/write_file`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "rejected.txt", content: "不该出现" }),
    });
    const pending = await (await fetch(`${fixture.server.url}/api/approvals`)).json();
    const id = pending.approvals[0].id as string;
    const rejected = await fetch(`${fixture.server.url}/api/approvals/${id}/reject`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approver: "监理", reason: "演示拒绝" }),
    });
    assert.equal(rejected.status, 200);
    assert.equal(existsSync(join(fixture.root, "workspace", "rejected.txt")), false);
  } finally {
    await fixture.server.close();
  }
});



test("监理：审查接口返回结构化结论", async () => {
  const fixture = await createFixture();
  try {
    const response = await fetch(`${fixture.server.url}/api/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "改错别字", changes: "README.md", verification: "看了一遍" }),
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.verdict.verdict, "通过");
    assert.deepEqual(payload.verdict.reasons, ["有验证"]);
    assert.equal(payload.verdict.summary, "可以交付");

    const missing = await fetch(`${fixture.server.url}/api/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ changes: "README.md" }),
    });
    assert.equal(missing.status, 400);
  } finally {
    await fixture.server.close();
  }
});


test("运行时接口：PUT 改参数，GET 立刻能读到", async () => {
  const fixture = await createFixture();
  try {
    const target = encodeURIComponent(CHARACTER);
    const updated = await fetch(`${fixture.server.url}/api/characters/${target}/runtime`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ temperature: 1.1 }),
    });
    assert.equal(updated.status, 200);
    const read = await fetch(`${fixture.server.url}/api/characters/${target}/runtime`);
    assert.equal(read.status, 200);
    const payload = await read.json();
    assert.equal(payload.runtime.temperature, 1.1);
  } finally {
    await fixture.server.close();
  }
});

