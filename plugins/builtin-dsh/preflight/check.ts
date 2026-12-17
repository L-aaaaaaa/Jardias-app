/**
 * preflight 纯函数核心：只做机械判定，不碰文件系统。
 *
 * 为什么把它和 CLI 拆开：写文件/改文件/上传这些动作的检查一旦掺进 FS 调用，
 * 就没法单测、也会把"读到什么"和"怎么判"糊在一起。这里只接收调用方已经读好的
 * 数据（文件正文、锚点文本、大小、真实路径、作用域），输出问题清单。
 *
 * 真实路径解析（realpath / 白名单 / 体积）由 CLI 适配层负责，用注入的 checkPath：
 * 纯函数只需要知道"这一步算不算已经在工作区/白名单里"。
 */

export type ActionKind = "create" | "patch" | "upload";

/** 已有目标文件的判定结果，由 CLI 适配层用 assertRealPathInside 填进来。 */
export interface PathVerdict {
  /** 是否越界。 */
  outside: boolean;
  /**
   * 目标是否不存在（patch / upload 找不到文件）。
   *
   * 与 outside 互斥：不存在 ≠ 越界。区分它们是因为处置方式完全不同 ——
   * 越界要改路径或申请白名单；不存在只要确认拼写 / 先建文件。
   * create 动作永远不会置这个字段：目标本来就不该存在。
   */
  missing?: boolean;
  /** 归一化后的真实路径（可 realpath 时是 realpath，否则是 resolve 结果）。 */
  canonicalPath: string;
  /** 命中的作用域：工作区 / 白名单 / 越界时为 null。 */
  scope: "workspace" | "allowed" | null;
  /** 为什么会判定越界（给人看的原因）。 */
  reason?: string;
  /** 文件字节数；create 动作或目录时为空。 */
  bytes?: number;
}

/** CLI 传给纯函数的"路径检查"回调：拿目标路径，返回判定。 */
export type CheckPath = (path: string, kind: ActionKind) => PathVerdict;

export interface PreflightAction {
  kind: ActionKind;
  /** create / patch 的工作区相对或绝对路径；upload 的待上传文件路径。 */
  path: string;
  /** patch 专用：用于定位替换位置的原文。 */
  oldText?: string;
  /** patch 专用：目标文件当前完整正文（由 CLI 读好后传进来）。 */
  fileText?: string;
  /** create 专用：目标是否已存在（已存在就该拒，避免误判成覆盖）。 */
  exists?: boolean;
}

export interface PreflightOptions {
  /** 单文件字节上限（upload / patch 时生效）。 */
  maxBytes?: number;
  /** 注入的路径检查；纯函数测试里给一个假的即可。 */
  checkPath?: CheckPath;
}

export interface PreflightIssue {
  /** 第几条动作（从 0 开始）。 */
  index: number;
  /** error 会阻止执行，warn 只是提醒。 */
  level: "error" | "warn";
  /** 机器可读的原因码。 */
  code:
    | "duplicate-target"
    | "anchor-missing"
    | "anchor-not-unique"
    | "anchor-empty"
    | "path-outside"
    | "path-missing"
    | "path-missing-verdict"
    | "size-overlimit"
    | "create-existing"
    | "extra-fields";
  message: string;
  /** 建议怎么做，给人和模型看。 */
  suggestion: string;
}

export interface PreflightReport {
  ok: boolean;
  issues: PreflightIssue[];
}

/** 归一化路径：统一分隔符、去掉尾部斜杠、Windows 大小写不敏感。 */
export function normalizePath(path: string): string {
  const trimmed = String(path ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (trimmed.length === 0) return "";
  // Windows 盘符大小写不统一（C:/ 与 c:/），其余路径大小写也不敏感。
  return /^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith("//") ? trimmed.toLowerCase() : trimmed;
}

/** 统计 needle 在 haystack 里出现次数（非重叠、按字面匹配）。 */
export function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return count;
    count += 1;
    from = at + needle.length;
  }
}

function formatMegaBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/**
 * 动作清单体检。
 *
 * 判定顺序刻意固定：先看路径（越界最严重），再看重复、锚点、体积。
 * 越界的动作不再往后判，避免"越界 + 锚点不唯一"这类噪音盖住主因。
 */
export function checkActions(
  actions: PreflightAction[],
  options: PreflightOptions = {},
): PreflightReport {
  const issues: PreflightIssue[] = [];
  const seen = new Map<string, number>();
  const maxBytes = options.maxBytes;

  actions.forEach((action, index) => {
    const rawPath = String(action.path ?? "").trim();
    if (rawPath.length === 0) {
      issues.push({
        index,
        level: "error",
        code: "path-missing-verdict",
        message: "路径为空",
        suggestion: "每个动作都要给出目标路径。",
      });
      return;
    }

    // ── 路径判定（由适配层注入给出；没给就无法确认边界，按错误处理）──
    let verdict: PathVerdict | null = null;
    if (options.checkPath) {
      try {
        verdict = options.checkPath(rawPath, action.kind);
      } catch (error) {
        verdict = {
          outside: true,
          canonicalPath: rawPath,
          scope: null,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    }

    const canonical = normalizePath(verdict?.canonicalPath || rawPath);

    // ── 越界优先，缺失其次 ──
    // 两者可能同时为 true（路径越界的目标通常也不存在），此时必须报更严重的越界：
    // 「不该碰这个位置」比「没找到文件」重要，否则越界会被降级成路径拼写问题。
    if (verdict?.outside) {
      issues.push({
        index,
        level: "error",
        code: "path-outside",
        message: `路径越界：${rawPath}${verdict.reason ? `（${verdict.reason}）` : ""}`,
        suggestion: "路径只能落在工作区或偏好白名单内；先用 assertRealPathInside 确认。",
      });
      return;
    }

    // ── 目标不存在：路径合法，只是没找到文件 ──
    // 处置方式与越界完全不同（确认拼写 / 先建文件 vs 改路径或申请白名单）。
    if (verdict?.missing) {
      issues.push({
        index,
        level: "error",
        code: "path-missing",
        message: `目标文件不存在：${rawPath}${verdict.reason ? `（${verdict.reason}）` : ""}`,
        suggestion:
          action.kind === "create"
            ? "改用 create 动作；patch / upload 只能作用于已存在的文件。"
            : "先确认路径拼写与目录层级；文件还没生成就先读一次目录确认。",
      });
      return;
    }

    // ── 重复目标：同一文件在一次动作里被写两次，后一次多半会覆盖前一次 ──
    const prior = seen.get(canonical);
    if (prior !== undefined) {
      issues.push({
        index,
        level: "error",
        code: "duplicate-target",
        message: `同一目标在这次动作里出现了两次（第 ${prior + 1} 条与第 ${index + 1} 条）`,
        suggestion: "合并成一次写入；重复写同一文件既浪费审批，也容易把前一次改动覆盖掉。",
      });
    } else {
      seen.set(canonical, index);
    }

    // ── create：目标已存在就是误判，应该走 patch ──
    if (action.kind === "create" && action.exists === true) {
      issues.push({
        index,
        level: "error",
        code: "create-existing",
        message: `create 的目标已存在：${rawPath}`,
        suggestion: "已有文件改用 patch（带唯一锚点），否则会静默覆盖别人的内容。",
      });
    }

    // ── patch：锚点必须非空且唯一 ──
    if (action.kind === "patch") {
      const oldText = typeof action.oldText === "string" ? action.oldText : "";
      if (oldText.length === 0) {
        issues.push({
          index,
          level: "error",
          code: "anchor-empty",
          message: "patch 的 old_text 为空",
          suggestion: "给出要替换的原文片段；空锚点等于整文件覆盖。",
        });
      } else if (typeof action.fileText === "string") {
        const hits = countOccurrences(action.fileText, oldText);
        if (hits === 0) {
          issues.push({
            index,
            level: "error",
            code: "anchor-missing",
            message: `old_text 在目标文件里一次都没出现：${rawPath}`,
            suggestion: "重新读一遍文件，用真实存在的片段作锚点。",
          });
        } else if (hits > 1) {
          issues.push({
            index,
            level: "error",
            code: "anchor-not-unique",
            message: `old_text 在目标文件里出现 ${hits} 次：${rawPath}`,
            suggestion: "带上更多上下文，让锚点在整个文件里唯一。",
          });
        }
      }
    }

    // ── 冗余字段：只有 patch 用 oldText，create / upload 带了就是写错了动作类型 ──
    // 只报 warn：不影响 ok 与退出码，因为动作本身能执行（多余字段被忽略）。
    // 位置在越界 / 缺失之后：那两种情况先行短路，读不到文件时谈"多给了一段锚点"没意义。
    if (action.kind !== "patch" && typeof action.oldText === "string" && action.oldText.length > 0) {
      issues.push({
        index,
        level: "warn",
        code: "extra-fields",
        message: `${action.kind} 动作带了 oldText，但只有 patch 会用到这个字段：${rawPath}`,
        suggestion:
          action.kind === "create"
            ? "create 是整文件新建，不带锚点；想改已有文件请改成 patch。"
            : "upload 只上传整文件，不带锚点；想按锚点改内容请改成 patch。",
      });
    }

    // ── 体积：upload 必判；patch 有大小也判（大文件改动风险高） ──
    if (typeof maxBytes === "number" && Number.isFinite(maxBytes)) {
      const bytes = verdict?.bytes;
      if (typeof bytes === "number" && bytes > maxBytes) {
        issues.push({
          index,
          level: "error",
          code: "size-overlimit",
          message: `体积超限：${rawPath} 是 ${formatMegaBytes(bytes)}，上限 ${formatMegaBytes(maxBytes)}`,
          suggestion: "换小文件，或先拆分成多份再上传。",
        });
      }
    }
  });

  return { ok: issues.every((issue) => issue.level !== "error"), issues };
}

/** `--json` 输出的形状：机器消费用的稳定结构，字段语义与文本报告一一对应。 */
export interface PreflightJsonReport {
  ok: boolean;
  actionCount: number;
  errorCount: number;
  warningCount: number;
  issues: PreflightIssue[];
}

/**
 * 把报告转成 `--json` 用的对象。
 *
 * 单独放在纯函数里而不是在 CLI 里现拼：字段口径（谁算 error、计数怎么来）
 * 要和 formatReport 完全一致，两处各写一遍迟早会漂。CLI 只负责 JSON.stringify。
 */
export function toJsonReport(report: PreflightReport, actionCount: number): PreflightJsonReport {
  const errorCount = report.issues.filter((issue) => issue.level === "error").length;
  return {
    ok: report.ok,
    actionCount,
    errorCount,
    warningCount: report.issues.length - errorCount,
    issues: report.issues.map((issue) => ({
      index: issue.index,
      level: issue.level,
      code: issue.code,
      message: issue.message,
      suggestion: issue.suggestion,
    })),
  };
}

/** 把报告渲染成 CLI 文本：一行一条，末尾给汇总。 */
export function formatReport(report: PreflightReport, actionCount: number): string {
  if (report.issues.length === 0) return `preflight: ${actionCount} 个动作全部通过`;
  const lines = report.issues.map((issue) => {
    const tag = issue.level === "error" ? "error" : "warn";
    return `${tag} [#${issue.index + 1}] ${issue.code}：${issue.message}\n      建议：${issue.suggestion}`;
  });
  const errors = report.issues.filter((issue) => issue.level === "error").length;
  lines.push(`preflight: ${actionCount} 个动作，${errors} 个 error / ${report.issues.length - errors} 个 warn`);
  return lines.join("\n");
}
