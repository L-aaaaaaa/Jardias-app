/**
 * 角色类工具：列角色、建角色、跟另一个角色说话。
 *
 * `send_to_character` 是"自触发深度精炼"的支点：模型可以反复调用它跟另一个角色
 * 往返对话，直到自己认为达成共识再停下来向用户汇报。框架不判断"够没够"。
 */

import type { ToolDefinition } from "./registry.ts";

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
  sendToCharacter(input: { from: string; to: string; text: string }): Promise<{ ok: boolean; reply?: string; error?: string }>;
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
    description: "创建一个新角色（独立人格、独立记忆）。名字要能当目录名。",
    parameters: {
      name: { type: "string", required: true, description: "角色名，可用中文" },
      system_prompt: { type: "string", required: true, description: "这个角色的身份设定" },
      title: { type: "string", description: "头衔（可选）" },
      traits: { type: "string", description: "特质描述（可选）" },
      ipu: { type: "string", description: "智能基元短名（可选，默认沿用当前）" },
    },
    async invoke(_context, args) {
      try {
        const result = deps.createCharacter({
          name: String(args.name),
          systemPrompt: String(args.system_prompt),
          ...(typeof args.title === "string" && args.title.trim().length > 0 ? { title: args.title.trim() } : {}),
          ...(typeof args.traits === "string" && args.traits.trim().length > 0 ? { traits: args.traits.trim() } : {}),
          ...(typeof args.ipu === "string" && args.ipu.trim().length > 0 ? { ipu: args.ipu.trim() } : {}),
        });
        if (!result.created) {
          return { ok: true, text: `[OK] 角色「${result.name}」已存在，直接对话即可。` };
        }
        return {
          ok: true,
          text: [
            `[OK] 角色 ${result.name} 已创建`,
            ...(result.title ? [`  头衔: ${result.title}`] : []),
            ...(result.traits ? [`  特质: ${result.traits}`] : []),
            `  引擎: ${result.runtime.provider}/${result.runtime.ipu}`,
          ].join("\n"),
        };
      } catch (error) {
        return { ok: false, text: `[ERR] 创建失败：${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };

  const sendToCharacter: ToolDefinition = {
    name: "send_to_character",
    description:
      "给另一个角色发一条消息，并拿到它这一轮的回复。对方用自己的记忆和身份回答。可以反复调用直到你判断达成共识。",
    parameters: {
      target: { type: "string", required: true, description: "目标角色名" },
      message: { type: "string", required: true, description: "要发给对方的内容" },
    },
    async invoke(context, args) {
      const target = String(args.target);
      const outcome = await deps.sendToCharacter({ from: context.characterName, to: target, text: String(args.message) });
      if (!outcome.ok) return { ok: false, text: `发给 ${target} 失败：${outcome.error}` };
      return {
        ok: true,
        text: `🔔 ${target} 无法看到你的普通回复——继续对话请调用 send_to_character\n\n[来自 ${target} 的回复]\n\n${outcome.reply ?? ""}`,
      };
    },
  };

  return [listCharacters, createCharacter, sendToCharacter];
}


