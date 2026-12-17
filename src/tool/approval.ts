/**
 * 审批网关：危险动作先排队，批准后才执行。
 *
 * 默认拒绝——没有批准就永远不执行。批准人是一个字符串（用户名或监理角色名），
 * 谁来批是部署决定，不是代码结构问题。
 *
 * 待批准项只存在内存里：进程崩溃就作废，这比"恢复了一个不知道还该不该执行的半截动作"安全。
 */

import type { ToolResult } from "./registry.ts";
import type { ApprovalRuleStore } from "./approval-rules.ts";

export interface ApprovalSubmitInput {
  characterName: string;
  toolName: string;
  /** 触发审批的工具调用 id；DSH 用来把审批卡挂到已流出的 tool call 上。 */
  callId?: string;
  summary: string;
  /** 申请者的“为什么做”；给审批卡和审计用，不改变执行。 */
  reason?: string;
  execute: () => Promise<ToolResult>;
}

export interface ApprovalRecord {
  id: string;
  characterName: string;
  toolName: string;
  callId?: string;
  summary: string;
  reason?: string;
  createdAt: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  approver?: string;
  result?: ToolResult;
  rejectionReason?: string;
  /**
   * 本次 submit 命中了同一条待批动作（同角色 + 同工具 + 同摘要），已合并到既有审批项。
   * 只出现在 submit 的返回值上，不写进待批列表。
   */
  deduped?: boolean;
}

export interface ApprovalGateway {
  /** 是否启用阻塞式审批：工具调用原地等结果，而不是先返回 pending。 */
  readonly blocking: boolean;
  submit(input: ApprovalSubmitInput, createdAt: string): ApprovalRecord;
  /**
   * 提交并挂一个等待者：工具调用**原地等待**审批结果（DSH 式）。
   *
   * 返回的 record 可能是去重后的既有条目（`deduped: true`）——那种情况下
   * `wait` 是一个已 resolve 的即时 Promise，调用方应直接返回「已在等待审批」，
   * 不能再挂第二个等待者，否则批准后 execute 会跑两遍。
   */
  submitAndWait(input: ApprovalSubmitInput, createdAt: string): { record: ApprovalRecord; wait: Promise<ApprovalRecord> };
  /** 这条审批是否还有工具在等（批准/驳回之前问才有意义）。 */
  hasWaiter(id: string): boolean;
  list(status?: ApprovalRecord["status"]): ApprovalRecord[];
  get(id: string): ApprovalRecord | undefined;
  approve(id: string, approver: string): Promise<ApprovalRecord>;
  reject(id: string, approver: string, reason?: string): ApprovalRecord;
  /** 回合取消：以 cancelled 收尾，而不是伪装成用户驳回。 */
  cancel(id: string, approver: string, reason?: string): ApprovalRecord;
  /** 监理代批：交给评估函数决定批或打回；没有评估函数时原样返回。 */
  delegate(id: string): Promise<ApprovalRecord>;
  /** 一次性放行：下一次该角色 + 该工具提交的审批自动批准（提权用，不落规则）。 */
  grantBypass(characterName: string, toolName: string): void;
  /**
   * 回合被取消：该角色所有待批项按驳回收尾（reason 写明取消），
   * 等它的工具拿到 `ok:false` 而不是永久挂住。返回收尾条数。
   */
  cancelFor(characterName: string, reason?: string): number;
}

/**
 * 审批排队后回给模型的话术。
 *
 * 两句都是必须的：不许本轮再调同一个工具（否则一次动作会排成多条审批），
 * 以及说明批准后会自动继续（否则模型会等一个不会来的结果）。
 */
export function approvalSubmittedText(record: ApprovalRecord, tail = "批准后才会执行"): string {
  if (record.deduped) {
    return [
      `已在等待审批 ${record.id}：${record.summary}`,
      "这条动作刚才已经提交过，重复提交已合并；不要再调用同一个工具，请结束本轮回复，等用户批准后会自动继续。",
    ].join("\n");
  }
  return [
    `已提交审批 ${record.id}：${record.summary}`,
    `${tail}；本轮请结束回复，不要重复调用同一个工具，批准后会自动继续。`,
  ].join("\n");
}

/**
 * 阻塞式审批的统一工具层入口：批准返回真正的 ToolResult，驳回/取消/超时返回 ok:false。
 * 只在 approval.blocking 为 true 时由工具调用。
 */
export async function runWithApproval(
  approval: ApprovalGateway,
  input: ApprovalSubmitInput,
  createdAt: string,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const { record, wait } = approval.submitAndWait(input, createdAt);
  // 去重命中：另一个调用已经在等，这里不能再挂第二个 waiter。
  if (record.deduped) return { ok: false, text: approvalSubmittedText(record) };
  const onAbort = (): void => {
    try {
      // 让 wait 结算，工具不会永久挂住；迟到批准会被网关丢弃。
      approval.cancel(record.id, "回合取消", "审批等待被中断");
    } catch {
      // 已结算时忽略。
    }
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const settled = await approval.delegate(record.id);
    if (settled.status === "approved") {
      return settled.result ?? { ok: false, text: `审批 ${settled.id} 已通过，但没有返回结果` };
    }
  if (settled.status === "rejected" || settled.status === "cancelled") {
    return {
      ok: false,
      text: `审批 ${settled.id} ${settled.status === "cancelled" ? "已取消" : "被驳回"}：${settled.rejectionReason ?? "未说明原因"}`,
      };
    }
    const done = await wait;
    if (done.status === "approved") {
      return done.result ?? { ok: false, text: `审批 ${done.id} 已通过，但没有返回结果` };
    }
    const reason = done.rejectionReason?.trim();
    return {
      ok: false,
      text: `审批 ${done.id} ${done.status === "cancelled" ? "已取消" : "被驳回"}：${reason && reason.length > 0 ? reason : "未说明原因"}`,
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export interface ApprovalGatewayOptions {
  /** 启用阻塞式审批；生产入口设为 true，未设置的旧部署保持 pending 语义。 */
  blocking?: boolean;
  /** 由监理判断这个动作能不能直接批；返回 approve=false 时保持待批。 */
  evaluate?: (record: ApprovalRecord) => Promise<{ approve: boolean; reason: string }>;
  /**
   * 等待原语的超时秒数：0 表示不限；不传时读 JARDIAS_APPROVAL_WAIT_SECONDS，仍无则 600。
   * 超时按驳回处理（写进 rejectionReason），审计照记，工具拿到 ok:false。
   */
  waitTimeoutSeconds?: number;
  /** 计数回调：提交、批准、打回各一次。 */
  onEvent?: (event: "submitted" | "approved" | "rejected") => void;
  /** Always allow 规则；命中就自动批准，不落新规则。 */
  rules?: ApprovalRuleStore;
  /**
   * 该角色当前是否有 open turn。给了就按 DSH 语义拒绝回合外审批；
   * 不传则保留旧行为（测试/嵌入方直接调用工具）。
   */
  isTurnOpen?: (characterName: string) => boolean;
  /** 审计：提交 / 批准 / 打回 / 结果各追加一条（由宿主写到文件）。 */
  audit?: (entry: ApprovalAuditEntry) => void;
}

export interface ApprovalAuditEntry {
  at: string;
  event: "submitted" | "approved" | "rejected" | "cancelled" | "result";
  id: string;
  characterName: string;
  toolName: string;
  callId?: string;
  summary: string;
  reason?: string;
  approver?: string;
  result?: { ok: boolean; text: string };
}

/** 默认等待 600 秒后按驳回处理；0 = 不限。 */
const DEFAULT_WAIT_TIMEOUT_SECONDS = 600;

/** 解析等待超时：显式选项 > 环境变量 > 默认 600。负值按 0（不限）处理。 */
function resolveWaitTimeoutSeconds(configured?: number): number {
  if (typeof configured === "number" && Number.isFinite(configured)) {
    return Math.max(0, configured);
  }
  const fromEnv = Number(process.env.JARDIAS_APPROVAL_WAIT_SECONDS);
  if (Number.isFinite(fromEnv) && String(process.env.JARDIAS_APPROVAL_WAIT_SECONDS ?? "").trim().length > 0) {
    return Math.max(0, fromEnv);
  }
  return DEFAULT_WAIT_TIMEOUT_SECONDS;
}

export function createApprovalGateway(options: ApprovalGatewayOptions = {}): ApprovalGateway {
  const records = new Map<string, ApprovalRecord>();
  const actions = new Map<string, () => Promise<ToolResult>>();
  const bypassTokens = new Map<string, number>();
  /** 正在等审批的调用：id → settle 函数。批准/驳回/取消/超时都会把它删掉。 */
  const waiters = new Map<string, (record: ApprovalRecord) => void>();
  /** 等待超时定时器：id → timer。settle 时一起 clear，避免泄漏。 */
  const waitTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const waitTimeoutSeconds = resolveWaitTimeoutSeconds(options.waitTimeoutSeconds);
  let counter = 0;

  function requireRecord(id: string): ApprovalRecord {
    const record = records.get(id);
    if (!record) throw new Error(`审批项不存在: ${id}`);
    return record;
  }

  /**
   * 唤醒等待者并移除。
   *
   * 每条审批只有一个等待者：第二次提交同一个动作会走 deduped 分支，不挂新 waiter。
   * 记录本身仍留在 records 里（界面要看已批/已驳），只是没人等了。
   *
   * 先清超时定时器再 resolve：否则超时分支可能在同一 tick 里再 reject 一次。
   */
  function settleWaiter(record: ApprovalRecord): void {
    const timer = waitTimers.get(record.id);
    if (timer) {
      clearTimeout(timer);
      waitTimers.delete(record.id);
    }
    const settle = waiters.get(record.id);
    if (!settle) return;
    waiters.delete(record.id);
    settle(record);
  }

  function audit(record: ApprovalRecord, event: ApprovalAuditEntry["event"]): void {
    options.audit?.({
      at: new Date().toISOString(),
      event,
      id: record.id,
      characterName: record.characterName,
      toolName: record.toolName,
      ...(record.callId ? { callId: record.callId } : {}),
      summary: record.summary,
      ...(record.reason ? { reason: record.reason } : {}),
      ...(record.approver ? { approver: record.approver } : {}),
      ...(record.result ? { result: { ok: record.result.ok, text: record.result.text.slice(0, 500) } } : {}),
    });
  }

  return {
    blocking: options.blocking === true,
    submit(input, createdAt) {
      if (options.isTurnOpen && !options.isTurnOpen(input.characterName)) {
        throw new Error(
          "approval 必须发生在 open turn 内：回合外提交审批会在重启后变成孤儿，直接拒绝。",
        );
      }
      // 同一动作重复提交（模型以为失败、重试了一次）合并到原审批项，
      // 否则会排两条审批、批准后执行两次。
      for (const record of records.values()) {
        if (
          record.status === "pending" &&
          record.characterName === input.characterName &&
          record.toolName === input.toolName &&
          record.summary === input.summary
        ) {
          return { ...record, deduped: true };
        }
      }
      counter += 1;
      const record: ApprovalRecord = {
        id: `approval-${counter}`,
        characterName: input.characterName,
        toolName: input.toolName,
        ...(input.callId ? { callId: input.callId } : {}),
        summary: input.summary,
        ...(input.reason ? { reason: input.reason } : {}),
        createdAt,
        status: "pending",
      };
      records.set(record.id, record);
      actions.set(record.id, input.execute);
      options.onEvent?.("submitted");
      audit(record, "submitted");
      return record;
    },
    submitAndWait(input, createdAt) {
      const record = this.submit(input, createdAt);
      // 去重命中：另一个调用方已经在等这条审批，这里不能再挂第二个 waiter，
      // 否则批准后 execute 跑两遍。返回一个已 resolve 的即时 Promise，由调用方
      // 直接回「已在等待审批」。
      if (record.deduped) {
        return { record, wait: Promise.resolve(record) };
      }
      const wait = new Promise<ApprovalRecord>((resolve) => {
        waiters.set(record.id, resolve);
        if (waitTimeoutSeconds <= 0) return;
        const timer = setTimeout(() => {
          // 超时按驳回处理：审计照记，等待者拿到 rejected + 原因。
          const current = records.get(record.id);
          if (!current || current.status !== "pending") return;
          try {
            this.reject(record.id, "审批超时", `等待 ${waitTimeoutSeconds} 秒无人处理，按驳回处理`);
          } catch {
            // 已经被别的路径收尾了：不重复报错。
          }
        }, waitTimeoutSeconds * 1000);
        timer.unref?.();
        // 登记定时器：settle 时才有得清，否则批准后空定时器一直挂着。
        waitTimers.set(record.id, timer);
      });
      return { record, wait };
    },
    hasWaiter(id) {
      return waiters.has(id);
    },
    cancelFor(characterName, reason) {
      let count = 0;
      for (const record of [...records.values()]) {
        if (record.status !== "pending" || record.characterName !== characterName) continue;
        try {
          this.cancel(record.id, "回合取消", reason ?? "回合被取消，审批作废");
          count += 1;
        } catch {
          // 已经收尾的条目跳过。
        }
      }
      return count;
    },
    list(status) {
      const all = [...records.values()];
      return status ? all.filter((record) => record.status === status) : all;
    },
    get(id) {
      return records.get(id);
    },
    async delegate(id) {
      const record = requireRecord(id);
      if (record.status !== "pending") return record;
      const bypassKey = `${record.characterName}|${record.toolName}`;
      const remaining = bypassTokens.get(bypassKey) ?? 0;
      if (remaining > 0) {
        if (remaining === 1) bypassTokens.delete(bypassKey);
        else bypassTokens.set(bypassKey, remaining - 1);
        return this.approve(id, "一次性提权");
      }
      const rule = options.rules?.match(record.toolName, record.summary, new Date().toISOString());
      if (rule) return this.approve(id, `规则自动批准：${rule.id}`);
      if (!options.evaluate) return record;
      const verdict = await options.evaluate(record);
      if (!verdict.approve) return record;
      return this.approve(id, `监理代批：${verdict.reason}`);
    },
    async approve(id, approver) {
      const record = requireRecord(id);
      if (record.status !== "pending") throw new Error(`审批项 ${id} 已经是 ${record.status}`);
      const execute = actions.get(id);
      if (!execute) throw new Error(`审批项 ${id} 没有可执行的动作`);
      record.status = "approved";
      options.onEvent?.("approved");
      record.approver = approver;
      try {
        record.result = await execute();
      } catch (error) {
        record.result = { ok: false, text: `执行失败：${error instanceof Error ? error.message : String(error)}` };
      }
      actions.delete(id);
      audit(record, "approved");
      audit(record, "result");
      // 执行完才唤醒：等待者拿到的 record 必须已经带着 result。
      settleWaiter(record);
      return record;
    },
    reject(id, approver, reason) {
      const record = requireRecord(id);
      if (record.status !== "pending") throw new Error(`审批项 ${id} 已经是 ${record.status}`);
      record.status = "rejected";
      options.onEvent?.("rejected");
      record.approver = approver;
      record.rejectionReason = reason;
      actions.delete(id);
      audit(record, "rejected");
      // 驳回/超时/取消都从这里收尾：唤醒等待者，工具拿到 ok:false 而不是永久挂住。
      settleWaiter(record);
      return record;
    },
    cancel(id, approver, reason) {
      const record = requireRecord(id);
      if (record.status !== "pending") throw new Error(`审批项 ${id} 已经是 ${record.status}`);
      record.status = "cancelled";
      options.onEvent?.("rejected");
      record.approver = approver;
      record.rejectionReason = reason;
      actions.delete(id);
      audit(record, "cancelled");
      settleWaiter(record);
      return record;
    },
    grantBypass(characterName, toolName) {
      const key = `${characterName}|${toolName}`;
      bypassTokens.set(key, (bypassTokens.get(key) ?? 0) + 1);
    },
  };
}
