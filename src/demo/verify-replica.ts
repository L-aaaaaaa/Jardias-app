/**
 * 复刻验收：读复刻角色的磁盘产物，逐条核对参考实现的关键形状。
 *
 * 用法：node src/demo/verify-replica.ts [角色名]
 * 产出：控制台表格 + doc/复刻验收.md
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const characterName = process.argv[2] ?? "复刻-佳递叶思";
const root = process.cwd();
const directory = join(root, "character_data", characterName);

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

const checks: Check[] = [];
function check(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
}

if (!existsSync(directory)) {
  console.error(`角色不存在：${directory}`);
  process.exit(1);
}

interface StoredMessage {
  role: string;
  content?: string;
  time: string;
}

const history = readJson<StoredMessage[]>(join(directory, "history.json")) ?? [];
const userInputs = history
  .filter((message) => message.role === "user")
  .map((message) => (message.content ?? "").replace(/\r?\n/g, " "))
  .filter((text) => !text.startsWith("[来自 ") && !text.startsWith("【时策任务触发"));

const expectedInputs = ["量子力学", "2次", "糖果名", "价值的本质", "分别归档", "归档状态下", "角色3", "回忆一下"];
const missing = expectedInputs.filter((keyword) => !userInputs.some((text) => text.includes(keyword)));
check("9 条输入落在同一角色", missing.length === 0, missing.length === 0 ? `${userInputs.length} 条用户输入` : `缺少关键词：${missing.join("、")}`);

const triggers = history.filter((message) => message.role === "system_trigger");
check("时策触发进同一份历史", triggers.length >= 1, `system_trigger ${triggers.length} 条`);
const triggerTexts = history.filter((message) => message.role === "user" && (message.content ?? "").includes("【时策任务触发"));
check("触发文本带进度字段", triggerTexts.some((message) => /第 \d+ 项 时策任务，共\d+项/.test(message.content ?? "")), `触发 ${triggerTexts.length} 次`);
check("错过补偿被触发过", triggerTexts.some((message) => /错过 #\d+未补/.test(message.content ?? "")), triggerTexts.find((message) => /错过 #\d+未补/.test(message.content ?? ""))?.content?.slice(0, 80) ?? "没有出现「错过 #k未补」");

const summariesDirectory = join(directory, "summaries", "L1");
const summaryFiles = existsSync(summariesDirectory) ? readdirSync(summariesDirectory).filter((file) => file.endsWith(".json")) : [];
const topics = summaryFiles.filter((file) => file.startsWith("T-"));
check("话题摘要落成 T-* 文件", topics.length >= 2, `T-* ${topics.length} 个 / 全部 ${summaryFiles.length} 个`);

const topicEntries = topics
  .map((file) => readJson<{ topic_label?: string; msg_indices?: number[] }>(join(summariesDirectory, file)))
  .filter((entry): entry is { topic_label?: string; msg_indices?: number[] } => entry !== null);
check(
  "话题摘要带标签与消息编号",
  topicEntries.length > 0 && topicEntries.every((entry) => typeof entry.topic_label === "string" && Array.isArray(entry.msg_indices)),
  topicEntries.map((entry) => `${entry.topic_label ?? "?"}[${entry.msg_indices?.join(",") ?? "-"}]`).join(" / "),
);

const markdown = existsSync(join(directory, "experience.md")) ? readFileSync(join(directory, "experience.md"), "utf8") : "";
check("块 1 带 range_msg_indices", markdown.includes("range_msg_indices"), markdown.includes("range_msg_indices") ? "已出现" : "未出现");
check("块 0 角色管理带头衔", /可用角色:[\s\S]*?: /.test(markdown), "见 experience.md「### 角色管理」");

const required = ["角色2", "角色3"].filter((name) => existsSync(join(root, "character_data", name, "config.json")));
const optional = ["科学家"].filter((name) => existsSync(join(root, "character_data", name, "config.json")));
check(
  "本轮新建的角色都有 config.json",
  required.length === 2,
  `必需：${required.join("、") || "无"}${optional.length > 0 ? `；另建：${optional.join("、")}` : ""}`,
);

const lines = checks.map((item) => `| ${item.ok ? "✅" : "❌"} | ${item.name} | ${item.detail} |`);
const report = [
  `# 复刻验收（${characterName}）`,
  "",
  `生成时间：${new Date().toLocaleString("zh-CN")}`,
  "",
  "| 结果 | 检查项 | 证据 |",
  "|---|---|---|",
  ...lines,
  "",
  checks.every((item) => item.ok) ? "结论：全部通过。" : "结论：有未通过项。",
  "",
].join("\n");

writeFileSync(join(root, "doc", "复刻验收.md"), report, "utf8");
console.log(report);
if (!checks.every((item) => item.ok)) process.exitCode = 1;

