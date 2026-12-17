import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSystemPrompt } from "../src/character/system-prompt.ts";

function build(overrides: Partial<Parameters<typeof buildSystemPrompt>[0]> = {}): string {
  return buildSystemPrompt({
    characterName: "思源",
    identity: {
      systemPrompt: "你是思源。",
      title: "哲学思辨者",
      traits: "理性、深刻",
      birthTime: "2026-12-08 08:00:00",
    },
    runtime: { provider: "deepseek", ipu: "v4-pro", model: "deepseek-v4-pro", temperature: 1, topP: 0.95, maxIcp: 8192 },
    catalog: [{ provider: "deepseek", ipus: [{ name: "v4-pro", model: "deepseek-v4-pro", caps: ["text", "tools"] }] }],
    tools: ["read_file", "write_file", "shice_schedule_add"],
    workspaceDirectory: "E:/workspace",
    platform: "win32",
    ...overrides,
  });
}

test("块 0：章节顺序与命名体系", () => {
  const prompt = build();
  const order = ["## 身份", "## 佳递叶思命名体系", "## 引擎", "## 运行环境"];
  let last = -1;
  for (const heading of order) {
    const index = prompt.indexOf(heading);
    assert.ok(index > last, `章节 ${heading} 顺序不对`);
    last = index;
  }
  // 自定义提示词已包含名字时不再重复「你的名字叫 X」。
  assert.doesNotMatch(prompt, /你的名字叫 思源/);
  assert.match(prompt, /你是思源/);
  assert.match(prompt, /你的角色定位: 哲学思辨者/);
  assert.match(prompt, /你已于 2026-12-08 08:00:00 诞生/);
});

test("块 0：只保留角色协作特色描述，动态角色列表交给块 3", () => {
  const prompt = build();
  assert.match(prompt, /### 角色协作/);
  assert.match(prompt, /可用角色列表与各自模型见块 3/);
  assert.doesNotMatch(prompt, /可用角色:\n/);
  assert.match(prompt, /发消息前先判断你要的是“对方回答”还是“对方行动”/);
  assert.match(prompt, /附注要求你先调用 send_to_character 回复 X 时/);
});

test("块 0：易变运行参数不再进入系统提示词，改由块 3 提供", () => {
  const prompt = build({
    runtime: {
      provider: "deepseek",
      ipu: "v4-flash",
      model: "deepseek-v4-flash",
      capabilityLabels: ["文本", "视觉(image)", "工具调用"],
      contextTokens: 1_048_576,
    },
    catalog: [
      {
        provider: "deepseek",
        ipus: [{ name: "v4-flash", model: "deepseek-v4-flash", labels: ["文本", "视觉(image)"] }],
      },
    ],
  });
  assert.match(prompt, /运行参数见块 3「状态 \/ 运行时」/);
  assert.doesNotMatch(prompt, /能力: 文本, 视觉\(image\), 工具调用/);
  assert.doesNotMatch(prompt, /context=1048576/);
  assert.match(prompt, /v4-flash\(deepseek-v4-flash\) \[文本, 视觉\(image\)\]/);
});

test("块 0：临时工具目录 + 可以直接调用的说明", () => {
  const prompt = build({
    toolCatalog: [
      { id: "git", label: "Git操作", hint: "仓库状态、diff、分支", count: 8 },
      { id: "media", label: "音画能力", hint: "图片/视频生成、语音", count: 10 },
    ],
  });
  assert.match(prompt, /## 临时工具/);
  assert.match(prompt, /- Git操作（8）：仓库状态、diff、分支；load_tools\(\["git"\]\)/);
  assert.match(prompt, /- 音画能力（10）：/);
  assert.match(prompt, /「# 临时工具」/);
  assert.match(prompt, /不要用 execute_command 等常驻工具代替/);
  assert.ok(prompt.indexOf("## 临时工具") < prompt.indexOf("## 运行环境"), "目录在运行环境前");
  assert.ok(prompt.indexOf("## 引擎") < prompt.indexOf("## 临时工具"), "目录在引擎后");
  // 不标加载状态
  assert.doesNotMatch(prompt, /可加载|已加载/);
});

test("块 0：时策章节含触发格式示例与「错过未补」说明", () => {
  const prompt = build();
  assert.match(prompt, /### 时策/);
  assert.match(prompt, /【时策任务触发 16:43:33】/);
  assert.match(prompt, /本次为第 3 项 时策任务，共10项/);
  assert.match(prompt, /#2未补/);
  assert.match(prompt, /表示对应任务尚未执行/);
  assert.match(prompt, /不要尝试写脚本来执行定时任务/);
});

test("块 0：追加提示词放在完整提示词末尾，不覆盖原身份", () => {
  const prompt = build({
    identity: {
      systemPrompt: "你是思源。",
      appendPrompt: "回答时先给结论。",
    },
  });
  assert.match(prompt, /你是思源。/);
  assert.match(prompt, /## 追加提示词\n\n回答时先给结论。/);
  assert.ok(prompt.indexOf("## 追加提示词") > prompt.indexOf("## 运行环境"));
});
