/**
 * 角色间对话工具：投递 → 唤醒对方 → 取回对方的回复。
 *
 * 这是"跨角色对话工具"对外的一层语义（原始设计里回复通过工具结果返回），
 * 底下仍然是投递：追加历史 + 置 dirty + 唤醒。
 */

import type { Clock } from "../common/clock.ts";
import type { CharacterRegistry } from "./character-registry.ts";
import type { Character } from "./character.ts";
import { deliver } from "./delivery.ts";

export interface SendRequest {
  registry: CharacterRegistry;
  from: Character;
  to: Character;
  text: string;
  hop?: number;
  clock: Clock;
}

export interface SendOutcome {
  ok: boolean;
  reply?: string;
  error?: string;
}

export async function sendToCharacter(request: SendRequest): Promise<SendOutcome> {
  const delivery = deliver({
    from: request.from,
    to: request.to,
    text: request.text,
    hop: request.hop,
    clock: request.clock,
  });
  if (!delivery.ok || !delivery.message) return { ok: false, error: delivery.error };
  const deliveredId = delivery.message.id;
  await request.registry.runnerOf(request.to.name).wake({ reason: `消息来自 ${request.from.name}` });
  const history = request.to.experience.history();
  const reply = [...history].reverse().find((message) => message.role === "assistant" && message.id > deliveredId);
  if (!reply) return { ok: false, error: `${request.to.name} 没有产生回复` };
  return { ok: true, reply: reply.text };
}
