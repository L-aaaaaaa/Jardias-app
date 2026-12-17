/**
 * 角色类工具：列角色、建角色、跟另一个角色说话。
 *
 * `send_to_character` 是"自触发深度精炼"的支点：模型可以反复调用它跟另一个角色
 * 往返对话，直到自己认为达成共识再停下来向用户汇报。框架不判断"够没够"。
 */

import type { ToolDefinition } from "./registry.ts";

interface CharacterSpec {
  name: string;
  systemPrompt: string;
  title?: string;
  traits?: string;
  ipu?: string;
}

interface SendSpec {
  target: string;
  message: string;
}

type SendMode = "reply" | "loop";

type CreatedCharacter = ReturnType<CharacterToolDeps["createCharacter"]>;

export interface CharacterToolDeps {
  listCharacters(): Array<{ name: string; hasHistory: boolean }>;
  createCharacter(input: {
    name: string;
    systemPrompt: string;
    title?: string;
    traits?: string;
    provider?: string;
    ipu?: string;
  }): { name: string; created: boolean; title?: string; traits?: string; runtime: { provider: string; ipu: string } };
  sendToCharacter(input: { from: string; to: string; text: string; mode?: SendMode }): Promise<{ ok: boolean; reply?: string; ack?: string; error?: string }>;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function parseCharacterSpec(raw: unknown, label: string): { ok: true; spec: CharacterSpec } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: `${label} 必须是对象` };
  }
  const record = raw as Record<string, unknown>;
  const allowed = new Set(["name", "system_prompt", "title", "traits", "ipu"]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return { ok: false, error: `${label} 含有不认识字段 ${key}` };
  }
  for (const key of ["title", "traits", "ipu"]) {
    if (record[key] !== undefined && typeof record[key] !== "string") {
      return { ok: false, error: `${label}.${key} 必须是字符串` };
    }
  }
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (name.length === 0) return { ok: false, error: `${label} 缺少 name` };
  const systemPrompt = typeof record.system_prompt === "string" ? record.system_prompt.trim() : "";
  if (systemPrompt.length === 0) return { ok: false, error: `${label} 缺少 system_prompt` };
  const title = optionalText(record.title);
  const traits = optionalText(record.traits);
  const ipu = optionalText(record.ipu);
  return {
    ok: true,
    spec: {
      name,
      systemPrompt,
      ...(title ? { title } : {}),
      ...(traits ? { traits } : {}),
      ...(ipu ? { ipu } : {}),
    },
  };
}

function parseSendSpec(raw: unknown, label: string): { ok: true; spec: SendSpec } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: `${label} 必须是对象` };
  }
  const record = raw as Record<string, unknown>;
  const allowed = new Set(["target", "message"]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return { ok: false, error: `${label} 含有不认识字段 ${key}` };
  }
  const target = typeof record.target === "string" ? record.target.trim() : "";
  if (target.length === 0) return { ok: false, error: `${label} 缺少 target` };
  const message = typeof record.message === "string" ? record.message : "";
  if (message.trim().length === 0) return { ok: false, error: `${label} 缺少 message` };
  return { ok: true, spec: { target, message } };
}

function createdText(result: CreatedCharacter): string {
  if (!result.created) return `[OK] 角色「${result.name}」已存在，直接对话即可。`;
  return [
    `[OK] 角色 ${result.name} 已创建`,
    ...(result.title ? [`  头衔: ${result.title}`] : []),
    ...(result.traits ? [`  特质: ${result.traits}`] : []),
    `  引擎: ${result.runtime.provider}/${result.runtime.ipu}`,
  ].join("\n");
}

export function createCharacterTools(deps: CharacterToolDeps): ToolDefinition[] {
  const listCharacters: ToolDefinition = {
    concurrencySafe: true,
    name: "list_characters",
    description: "列出当前所有角色（名字 + 有没有历史）。",
    parameters: {},
    async invoke() {
      const characters = deps.listCharacters();
      if (characters.length === 0) return { ok: true, text: "还没有角色。" };
      return {
        ok: true,
        text: characters.map((character) => `${character.name}${character.hasHistory ? "（有历史）" : "（空）"}`).join("\n"),
      };
    },
  };

  const createCharacter: ToolDefinition = {
    name: "create_character",
    description: [
      "创建一个或多个新角色（独立人格、独立记忆）。名字要能当目录名。",
      "批量创建时传 characters: [{name, system_prompt, title?, traits?, ipu?}, ...]；与单个 name/system_prompt 参数二选一。",
    ].join("\n"),
    parameters: {
      name: { type: "string", description: "单个角色名，可用中文；与 characters 二选一" },
      system_prompt: { type: "string", description: "单个角色的身份设定；与 characters 二选一" },
      title: { type: "string", description: "单个角色的头衔（可选）" },
      traits: { type: "string", description: "单个角色的特质描述（可选）" },
      ipu: { type: "string", description: "单个角色的智能基元短名（可选，默认沿用当前）" },
      characters: {
        type: "array",
        description: '批量创建：对象数组，每项为 {name, system_prompt, title?, traits?, ipu?}，例如 [{"name":"甲","system_prompt":"你是甲"}]；与单个参数二选一',
      },
    },
    async invoke(_context, args) {
      const singleKeys = ["name", "system_prompt", "title", "traits", "ipu"] as const;
      const hasSingle = singleKeys.some((key) => args[key] !== undefined);
      const hasBatch = args.characters !== undefined;
      if (hasSingle && hasBatch) {
        return { ok: false, text: "characters 与单个角色参数只能二选一。" };
      }
      if (!hasSingle && !hasBatch) {
        return { ok: false, text: "需要 characters 数组，或 name + system_prompt 单个创建。" };
      }
      const singleRecord: Record<string, unknown> = {};
      for (const key of singleKeys) {
        if (args[key] !== undefined) singleRecord[key] = args[key];
      }
      const rawSpecs: unknown[] = hasBatch ? (args.characters as unknown[]) : [singleRecord];
      if (rawSpecs.length === 0) return { ok: false, text: "characters 不能为空。" };
      const parsed = rawSpecs.map((raw, index) =>
        parseCharacterSpec(raw, hasBatch ? `characters[${index}]` : "角色"),
      );
      const invalid = parsed.find((item) => !item.ok);
      if (invalid && !invalid.ok) {
        return { ok: false, text: `[ERR] 创建失败：${invalid.error}` };
      }
      const specs = parsed.flatMap((item) => (item.ok ? [item.spec] : []));
      const results: Array<{ ok: boolean; text: string }> = [];
      for (const spec of specs) {
        try {
          const result = deps.createCharacter(spec);
          results.push({ ok: true, text: createdText(result) });
        } catch (error) {
          results.push({
            ok: false,
            text: hasBatch
              ? `[ERR] 创建角色 ${spec.name} 失败：${error instanceof Error ? error.message : String(error)}`
              : `[ERR] 创建失败：${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
      return {
        ok: results.every((result) => result.ok),
        text: specs.length === 1 ? results[0]!.text : results.map((result, index) => `[${index + 1}/${specs.length}] ${result.text}`).join("\n"),
      };
    },
  };

  const sendToCharacter: ToolDefinition = {
    name: "send_to_character",
    description: [
      "给另一个角色发一条消息。对方用自己的记忆和身份处理。发送前先判断你要的是“对方回答”还是“对方行动”，并据此选择 mode。",
      "三种方式三选一：单个 target + message；同一内容群发用 targets 数组 + message；逐条不同内容用 messages（对象数组，每项 {target, message}）。批量发送按顺序逐条执行并统一返回。",
      "mode 选择规则：reply=接收方只用自然语言回复你一次，不调用工具、不进入独立循环；loop=接收方先显式回复你一次，再继续自己的独立工具循环，可以写文件、查资料、设定时策、执行任务并在之后主动发消息。",
      "需要对方实际做事时（例如设定定时任务、写文件、执行命令、调查、继续任务、稍后主动汇报）必须用 loop；只需要一句回答、意见、确认，或纯文本互动（如发言、投票、表态）时用 reply。不要在需要行动时用 reply 反复重发；如果对方因为 reply 说“不能调用工具”，应改用 loop。",
      "loop 下你拿到的是接收方的第一次回复，不是它整轮工作的最终结果；不要等它后续循环完成。",
      "示例：问方案意见、让对方发言/投票/确认 → reply；让对方创建定时任务、写文件、继续任务或稍后主动汇报 → loop。",
    ].join("\n"),
    parameters: {
      target: { type: "string", description: "单个目标角色名；与 targets/messages 三选一" },
      message: { type: "string", description: "消息内容；target 或 targets 时配合使用；与 messages 三选一" },
      targets: {
        type: "array",
        description: '同一内容群发：目标角色名数组，例如 ["甲","乙"]；需配合 message；与 target/messages 三选一',
      },
      messages: {
        type: "array",
        description: '逐条不同内容：对象数组，每项为 {target, message}，例如 [{"target":"甲","message":"你好"}]；与 target/targets 三选一',
      },
      mode: {
        type: "string",
        description: "接收方行为：reply=只用自然语言回复一次（无工具、无独立循环）；loop=先显式回复你，再继续独立工具循环。需要对方实际做事时用 loop。",
      },
    },
    async invoke(context, args) {
      const hasMessages = args.messages !== undefined;
      const hasTargets = args.targets !== undefined;
      const hasTarget = args.target !== undefined;
      const hasMessage = args.message !== undefined;
      const mode = args.mode === undefined ? undefined : String(args.mode);
      if (mode !== undefined && mode !== "reply" && mode !== "loop") {
        return { ok: false, text: "mode 只能是 reply 或 loop。" };
      }
      if (hasMessages && (hasTargets || hasTarget || hasMessage)) {
        return { ok: false, text: "messages 不能与 target/targets/message 混用。" };
      }
      if (hasTargets && hasTarget) {
        return { ok: false, text: "targets 与 target 只能二选一。" };
      }
      const hasBatch = hasMessages || hasTargets;
      if (!hasBatch && (!hasTarget || !hasMessage)) {
        return { ok: false, text: "需要 target + message、targets + message，或 messages 数组。" };
      }
      if (hasTargets && (!hasMessage || typeof args.message !== "string" || args.message.trim().length === 0)) {
        return { ok: false, text: "targets 群发需要非空的 message。" };
      }
      let rawSpecs: unknown[];
      let labelPrefix: string;
      if (hasMessages) {
        if (!Array.isArray(args.messages)) return { ok: false, text: "messages 必须是数组。" };
        rawSpecs = args.messages;
        labelPrefix = "messages";
      } else if (hasTargets) {
        if (!Array.isArray(args.targets)) return { ok: false, text: "targets 必须是数组。" };
        rawSpecs = args.targets.map((target) => ({ target, message: args.message }));
        labelPrefix = "targets";
      } else {
        rawSpecs = [{ target: args.target, message: args.message }];
        labelPrefix = "消息";
      }
      if (rawSpecs.length === 0) return { ok: false, text: `${labelPrefix} 不能为空。` };
      const parsed = rawSpecs.map((raw, index) =>
        parseSendSpec(raw, hasBatch ? `${labelPrefix}[${index}]` : "消息"),
      );
      const invalid = parsed.find((item) => !item.ok);
      if (invalid && !invalid.ok) return { ok: false, text: `[ERR] 发送失败：${invalid.error}` };
      const specs = parsed.flatMap((item) => (item.ok ? [item.spec] : []));
      if (!hasBatch && specs.length === 1) {
        const { target, message } = specs[0]!;
        const outcome = await deps.sendToCharacter({ from: context.characterName, to: target, text: message, ...(mode ? { mode: mode as SendMode } : {}) });
        if (!outcome.ok) return { ok: false, text: `发给 ${target} 失败：${outcome.error}` };
        if (outcome.ack) return { ok: true, text: outcome.ack };
        return {
          ok: true,
          text: `🔔 ${target} 无法看到你的普通回复——继续对话请调用 send_to_character\n\n[来自 ${target} 的回复]\n\n${outcome.reply ?? ""}`,
        };
      }
      const lines: string[] = [
        `🔔 已按顺序向 ${specs.length} 个角色发送消息。目标角色看不到你的普通回复；继续对话请调用 send_to_character。`,
      ];
      let allOk = true;
      for (const [index, spec] of specs.entries()) {
        const outcome = await deps.sendToCharacter({ from: context.characterName, to: spec.target, text: spec.message, ...(mode ? { mode: mode as SendMode } : {}) });
        if (!outcome.ok) {
          allOk = false;
          lines.push(`[${index + 1}/${specs.length}] ${spec.target}\n发给 ${spec.target} 失败：${outcome.error}`);
          continue;
        }
        if (outcome.ack) {
          lines.push(`[${index + 1}/${specs.length}] ${spec.target}\n${outcome.ack}`);
          continue;
        }
        lines.push(`[${index + 1}/${specs.length}] ${spec.target}\n[来自 ${spec.target} 的回复]\n\n${outcome.reply ?? ""}`);
      }
      return { ok: allOk, text: lines.join("\n\n") };
    },
  };

  return [listCharacters, createCharacter, sendToCharacter];
}
