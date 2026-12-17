/**
 * 进程内指标：只做计数，不引外部依赖。
 *
 * 目的不是监控平台，而是"出了问题能看数"：有多少轮、多少工具调用、
 * 审批提交/通过/打回各多少、失败几次、累计智点。
 */

export interface MetricsSnapshot {
  turns: number;
  toolCalls: number;
  toolErrors: number;
  approvalsSubmitted: number;
  approvalsApproved: number;
  approvalsRejected: number;
  scheduleFired: number;
  turnErrors: number;
  icp: number;
}

export interface Metrics {
  turnFinished(icp: number): void;
  turnFailed(): void;
  toolCalled(ok: boolean): void;
  approvalSubmitted(): void;
  approvalDecided(decision: "approved" | "rejected"): void;
  scheduleFired(): void;
  snapshot(): MetricsSnapshot;
}

export function createMetrics(): Metrics {
  const counters: MetricsSnapshot = {
    turns: 0,
    toolCalls: 0,
    toolErrors: 0,
    approvalsSubmitted: 0,
    approvalsApproved: 0,
    approvalsRejected: 0,
    scheduleFired: 0,
    turnErrors: 0,
    icp: 0,
  };

  return {
    turnFinished(icp) {
      counters.turns += 1;
      counters.icp += icp;
    },
    turnFailed() {
      counters.turnErrors += 1;
    },
    toolCalled(ok) {
      counters.toolCalls += 1;
      if (!ok) counters.toolErrors += 1;
    },
    approvalSubmitted() {
      counters.approvalsSubmitted += 1;
    },
    approvalDecided(decision) {
      if (decision === "approved") counters.approvalsApproved += 1;
      else counters.approvalsRejected += 1;
    },
    scheduleFired() {
      counters.scheduleFired += 1;
    },
    snapshot() {
      return { ...counters };
    },
  };
}
