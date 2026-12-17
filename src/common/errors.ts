/**
 * 错误分类：把"抛出来的一坨"归成可判定的类别。
 *
 * 分类的用处是让上层决定怎么办：配置错就地报、网络错可重试、工具错回灌给模型。
 */

export type ErrorCode =
  | "config"
  | "network"
  | "timeout"
  | "rate-limit"
  | "quota"
  | "auth"
  | "not-found"
  | "tool"
  | "approval"
  | "internal";

export interface ClassifiedError {
  code: ErrorCode;
  message: string;
  /** 网络/限流类可以重试。 */
  retryable: boolean;
}

export function classifyError(error: unknown): ClassifiedError {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "";
  const text = `${name} ${message}`;

  if (/TimeoutError|AbortError|超时|timeout/i.test(text)) return { code: "timeout", message, retryable: true };
  if (/ENOTFOUND|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|网络/.test(text)) {
    return { code: "network", message, retryable: true };
  }
  if (/\b429\b|\b1039\b|rate.?limit|限流/.test(text)) return { code: "rate-limit", message, retryable: true };
  if (/\b402\b|\b1008\b|insufficient_balance|余额不足|额度用尽|quota/i.test(text)) {
    return { code: "quota", message, retryable: false };
  }
  if (/\b401\b|\b403\b|unauthorized|api.?key|密钥/.test(text)) return { code: "auth", message, retryable: false };
  if (/api.?key|密钥|环境变量|unauthorized/i.test(text)) return { code: "auth", message, retryable: false };
  if (/角色不存在|没有这个|not found|ENOENT/.test(text)) return { code: "not-found", message, retryable: false };
  if (/审批|approval/.test(text)) return { code: "approval", message, retryable: false };
  if (/配置|config|IPU 配置|环境变量/.test(text)) return { code: "config", message, retryable: false };
  if (/工具|tool/.test(text)) return { code: "tool", message, retryable: false };
  return { code: "internal", message, retryable: false };
}

/** 给 HTTP 响应贴错误码，前端可以据此显示不同提示。 */
export function errorPayload(error: unknown): { error: string; code: ErrorCode } {
  const classified = classifyError(error);
  return { error: classified.message, code: classified.code };
}

