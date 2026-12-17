/**
 * 命令执行的策略层：环境变量白名单 + 明确的隔离状态。
 *
 * 真正的进程隔离（Windows 受限令牌 / Job Object）还没接；这里先保证
 * 「策略 + 明确降级」：该清的变量清掉，并且如实告诉调用方"未隔离"，
 * 不让上层以为已经安全。
 */

const SAFE_ENV_KEYS = [
  "PATH",
  "PATHEXT",
  "SystemRoot",
  "SystemDrive",
  "WINDIR",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMDATA",
  "COMSPEC",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
  "LANG",
  "LC_ALL",
  "TZ",
];

/** 白名单环境：不把 API Key、数据库密码之类的变量带进子进程。 */
export function sandboxEnvironment(source: NodeJS.ProcessEnv, preset: string): NodeJS.ProcessEnv {
  if (preset === "danger") return { ...source };
  const environment: NodeJS.ProcessEnv = {};
  for (const key of SAFE_ENV_KEYS) {
    if (source[key] !== undefined) environment[key] = source[key];
  }
  return environment;
}

export interface IsolationStatus {
  isolated: boolean;
  reason: string;
}

/**
 * 只读命令判定：用于"看一眼目录/文件/仓库状态"这类零副作用动作免审批。
 *
 * 规则刻意保守：
 * - 出现重定向、子命令、换行一律不算（`type nul > x` 就不是只读）；
 * - 允许 `&&` 串联和 `|` 管道，但每一段都必须是 `cd` 或白名单里的只读命令；
 *   写操作、`;`、`&`、反引号、变量展开仍然一律拒绝；
 * - `git diff --output=...` 这种带写文件的参数也不放行。
 */
const READ_ONLY_SEGMENT =
  /^(?:dir|ls|type|cat|Get-Content|Get-ChildItem|findstr|Select-String|find|sort|where|which|git (?:status|diff|log|show|rev-parse|blame|branch)|npm ls)\b/i;
const CD_SEGMENT = /^cd(?:\s+\/d)?\s+(?:"[^"]+"|\S+)$/i;
const SHELL_CONTROL = /[><&;`$\r\n]/;
const GIT_WRITE_FLAG = /(?:^|\s)(?:-o|--output)(?:=|\s|$)/;

export function isReadOnlyShellCommand(command: string): boolean {
  const trimmed = command.trim();
  if (trimmed.length === 0) return false;
  const segments = trimmed.split(/\s*(?:&&|\|)\s*/);
  if (segments.length === 0 || segments.length > 4) return false;
  return segments.every((segment) => {
    // 每一段都不能带重定向 / 再串联 / 换行；管道已被拆成独立段。
    if (SHELL_CONTROL.test(segment)) return false;
    if (CD_SEGMENT.test(segment)) return true;
    if (!READ_ONLY_SEGMENT.test(segment)) return false;
    // `git branch` 裸命令是列举，带 -d/-D/-m 就是改动；git diff --output 会写文件。
    if (/^git branch\b/i.test(segment) && !/^git branch(?:\s+(?:--list|-a|-r|-v|--show-current))*\s*$/i.test(segment)) {
      return false;
    }
    return !GIT_WRITE_FLAG.test(segment);
  });
}

/** 当前进程没有受限令牌/低完整性级别，如实报告。 */
export function isolationStatus(): IsolationStatus {
  return {
    isolated: false,
    reason: "未启用进程隔离（以当前用户权限执行；策略层只做路径与环境变量约束）",
  };
}
