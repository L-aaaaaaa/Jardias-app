/**
 * 提问卡：agent 在工具轮里向用户提问，回答作为工具结果回到 loop。
 *
 * 待回答项只在内存里：进程崩溃就作废（和审批同一决策）。
 * 超时按「未回答」返回，不假装用户答了默认值。
 */

export interface PendingQuestion {
  id: string;
  characterName: string;
  question: string;
  options?: string[];
  multiple?: boolean;
  createdAt: string;
}

export interface AskOutcome {
  id?: string;
  answered: boolean;
  answer?: string;
  timedOut?: boolean;
  cancelled?: boolean;
}

export interface AskInput {
  characterName: string;
  question: string;
  options?: string[];
  multiple?: boolean;
  /** 默认 120 秒；0 表示不超时。 */
  timeoutSeconds?: number;
  /** 问题登记后回调（宿主用它把卡片推给界面）。 */
  onPending?: (question: PendingQuestion) => void;
}

export interface QuestionService {
  ask(input: AskInput): Promise<AskOutcome>;
  answer(id: string, answer: string): { ok: boolean; error?: string };
  list(): PendingQuestion[];
  /** 回合被取消/出错时收尾，避免工具一直挂着。 */
  cancelFor(characterName: string, reason?: string): number;
}

interface Pending extends PendingQuestion {
  resolve: (outcome: AskOutcome) => void;
  timer?: NodeJS.Timeout;
}

const MAX_QUESTIONS = 20;

export function createQuestionService(options: { now?: () => string } = {}): QuestionService {
  const pending = new Map<string, Pending>();
  let counter = 0;

  function settle(id: string, outcome: AskOutcome): void {
    const item = pending.get(id);
    if (!item) return;
    if (item.timer) clearTimeout(item.timer);
    pending.delete(id);
    item.resolve({ ...outcome, id });
  }

  return {
    ask(input) {
      if (input.question.trim().length === 0) {
        return Promise.resolve({ answered: false, cancelled: true });
      }
      if (pending.size >= MAX_QUESTIONS) {
        return Promise.resolve({ answered: false, cancelled: true });
      }
      counter += 1;
      const id = `ask-${counter}`;
      const timeoutSeconds = input.timeoutSeconds ?? 120;
      return new Promise<AskOutcome>((resolve) => {
        const item: Pending = {
          id,
          characterName: input.characterName,
          question: input.question,
          ...(input.options && input.options.length > 0 ? { options: input.options } : {}),
          ...(input.multiple ? { multiple: true } : {}),
          createdAt: options.now?.() ?? new Date().toISOString(),
          resolve,
        };
        if (timeoutSeconds > 0) {
          item.timer = setTimeout(() => settle(id, { answered: false, timedOut: true }), timeoutSeconds * 1000);
          item.timer.unref?.();
        }
        pending.set(id, item);
        input.onPending?.({
          id,
          characterName: item.characterName,
          question: item.question,
          ...(item.options ? { options: item.options } : {}),
          ...(item.multiple ? { multiple: true } : {}),
          createdAt: item.createdAt,
        });
      });
    },
    answer(id, answer) {
      if (!pending.has(id)) return { ok: false, error: "这个问题已经失效或已回答" };
      if (answer.trim().length === 0) return { ok: false, error: "回答不能为空" };
      settle(id, { answered: true, answer: answer.trim() });
      return { ok: true };
    },
    list() {
      return [...pending.values()].map((item) => ({
        id: item.id,
        characterName: item.characterName,
        question: item.question,
        ...(item.options ? { options: item.options } : {}),
        ...(item.multiple ? { multiple: item.multiple } : {}),
        createdAt: item.createdAt,
      }));
    },
    cancelFor(characterName, reason) {
      let count = 0;
      for (const item of [...pending.values()]) {
        if (item.characterName !== characterName) continue;
        settle(item.id, { answered: false, cancelled: true });
        void reason;
        count += 1;
      }
      return count;
    },
  };
}
