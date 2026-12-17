/**
 * 角色串行区：同一角色同时只跑一个 turn。
 *
 * 串行不是性能取舍，是正确性：一个 turn 会写历史、触发归档、重渲染经验文档，
 * 并发两个 turn 就是对同一份上下文并发编辑。
 *
 * 唤醒只有一种形态：`wake({ reason, userText? })`。
 * 用户输入带 userText，跨角色消息与时策触发不带——它们的输入已经先落进历史。
 */

import type { Clock } from "../common/clock.ts";
import type { Character } from "./character.ts";

export interface TurnRequest {
  character: Character;
  reason: string;
  userText?: string;
}

export interface TurnResponder {
  turn(request: TurnRequest): Promise<void>;
}

export interface WakeRequest {
  reason: string;
  userText?: string;
}

export interface CharacterRunner {
  /** 唤醒：排队并返回本次 turn 的完成信号。 */
  wake(request: WakeRequest): Promise<void>;
  /** 当前排队中的唤醒数。 */
  pending(): number;
}

export interface CharacterRunnerOptions {
  character: Character;
  responder: TurnResponder;
  clock: Clock;
}

export function createCharacterRunner(options: CharacterRunnerOptions): CharacterRunner {
  const { character, responder } = options;
  let tail: Promise<void> = Promise.resolve();
  let queued = 0;

  async function execute(request: WakeRequest): Promise<void> {
    const hasWork = character.dirty || request.userText !== undefined;
    if (!hasWork) return;
    const wasDirty = character.dirty;
    character.dirty = false;
    try {
      await responder.turn({ character, reason: request.reason, userText: request.userText });
    } catch (error) {
      character.dirty = wasDirty;
      throw error;
    }
  }

  return {
    wake(request) {
      queued += 1;
      const run = tail.then(
        () => execute(request),
        () => execute(request),
      );
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run.finally(() => {
        queued -= 1;
      });
    },
    pending() {
      return queued;
    },
  };
}
