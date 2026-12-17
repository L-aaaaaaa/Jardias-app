/**
 * 投递：追加接收方历史 + 置 dirty，不跨角色重渲染。
 *
 * 契约：
 *   - 消息以 role=user 落进接收方历史，内容带 `[来自 X 的消息]` 前缀——
 *     形态像用户消息，但来源如实标注，不冒充用户；
 *   - 只追加、只置位、只记日志，不做业务判断；
 *   - hop 是投递元数据，超过预算拒绝投递并记日志，不静默丢弃。
 */

import type { Clock } from "../common/clock.ts";
import type { HistoryMessage } from "../data-shape/message.ts";
import type { Character } from "./character.ts";

export const MAX_HOP = 3;

export interface DeliveryRequest {
  from: Character;
  to: Character;
  text: string;
  hop?: number;
  clock: Clock;
}

export interface DeliveryOutcome {
  ok: boolean;
  message?: HistoryMessage;
  error?: string;
}

export function deliver(request: DeliveryRequest): DeliveryOutcome {
  const hop = (request.hop ?? 0) + 1;
  if (hop > MAX_HOP) {
    const reason = `往返预算耗尽：${request.from.name} → ${request.to.name}（hop ${hop} > ${MAX_HOP}），已拒绝投递`;
    console.log(`[delivery] ${reason}`);
    return { ok: false, error: reason };
  }
  const text = `[来自 ${request.from.name} 的消息]\n${request.text}`;
  const message = request.to.experience.appendMessage({
    role: "user",
    text,
    time: request.clock.now(),
    hop,
  });
  request.to.dirty = true;
  console.log(`[delivery] ${request.from.name} → ${request.to.name}（hop ${hop}，消息 #${message.id}）`);
  return { ok: true, message };
}
