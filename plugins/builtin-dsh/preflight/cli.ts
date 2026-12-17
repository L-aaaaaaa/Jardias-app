/**
 * preflight CLI：动作清单体检的"适配层"。
 *
 * 分工：
 * - check.ts（纯函数）只做判定，不碰文件系统；
 * - 这里负责所有 FS 工作：读文件正文、算体积、realpath 校验边界，然后把结果喂给 checkActions。
 *
 * 三种动作的边界判定不一样（这是新文件与已有文件的根本区别）：
 * - create：目标还不存在，realpath 目标必然 ENOENT（误报）。所以检查**父目录**真实路径在
 *   工作区/白名单内，并且目标此刻确实不存在；
 * - patch：检查**目标文件**本身（必须已存在、必须是文件、体积不超限）；
 * - upload：检查**目标文件**本身，额外 mustBeFile，交给外部前必须过 assertRealPathInside。
 *
 * 跑法：
 *   node plugins/builtin-dsh/preflight/cli.ts --actions actions.json
 *   node plugins/builtin-dsh/preflight/cli.ts --actions actions.json --workspace <dir> --allowed <dir> --max-mb 50
 *
 * 退出码：0 = 全部通过；1 = 有 error；2 = 用法错误 / 清单读不进来。
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { assertRealPathInside } from "../../../src/tool/path-guard.ts";
import { checkActions, formatReport, toJsonReport } from "./check.ts";
import type { ActionKind, PathVerdict, PreflightAction } from "./check.ts";

interface CliOptions {
  actionsPath: string;
  workspace: string;
  allowedPaths: string[];
  maxBytes: number;
  /** 只输出一个 JSON 对象，不混文本；退出码语义不变。 */
  json: boolean;
}

function usage(): never {
  console.error(
    [
      "用法：node plugins/builtin-dsh/preflight/cli.ts --actions <actions.json> [--workspace <dir>] [--allowed <dir>[,<dir>...]] [--max-mb <n>] [--json]",
      "",
      "  --actions   动作清单（JSON 数组，见 README）",
      "  --workspace 工作区根目录，默认当前目录",
      "  --allowed   额外白名单目录，逗号分隔",
      "  --max-mb    单文件体积上限（MB），默认 50",
      "  --json      stdout 只输出一个 JSON 对象（机器消费用）",
    ].join("\n"),
  );
  process.exit(2);
}

function parseArgs(argv: string[]): CliOptions {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      map.set(key, "true");
      continue;
    }
    map.set(key, value);
    i += 1;
  }
  const actionsPath = map.get("actions");
  if (!actionsPath || actionsPath === "true") usage();
  const maxMb = Number(map.get("max-mb") ?? 50);
  const allowed = (map.get("allowed") ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return {
    actionsPath,
    workspace: resolve(map.get("workspace") ?? process.cwd()),
    allowedPaths: allowed,
    maxBytes: (Number.isFinite(maxMb) && maxMb > 0 ? maxMb : 50) * 1024 * 1024,
    // 纯开关：出现即开，不取值（--json 后面跟路径也不会被吞掉）。
    json: map.has("json"),
  };
}

/** 读清单：容忍 { actions: [...] } 与裸数组两种写法。 */
function readActions(path: string): PreflightAction[] {
  const raw = readFileSync(path, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { actions?: unknown }).actions)
      ? (parsed as { actions: unknown[] }).actions
      : null;
  if (!list) throw new Error("清单必须是数组，或 { actions: [...] }");
  return list.map((entry, index) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const kind = String(item.kind ?? "");
    if (kind !== "create" && kind !== "patch" && kind !== "upload") {
      throw new Error(`第 ${index + 1} 条动作的 kind 只能是 create / patch / upload，收到 ${kind || "空"}`);
    }
    const path = String(item.path ?? "");
    if (path.trim().length === 0) throw new Error(`第 ${index + 1} 条动作缺少 path`);
    // create 的绝对路径不在这里 resolve：交给 checkPath 统一处理（否则两条写法会绕过重复检测）。
    return {
      kind: kind as ActionKind,
      path,
      ...(typeof item.oldText === "string" ? { oldText: item.oldText } : {}),
    };
  });
}

/**
 * 路径检查适配层：把 assertRealPathInside 的三种用法收敛到一处。
 *
 * 返回的 canonicalPath 用于重复检测：能 realpath 就用 realpath（同一文件的不同写法归一），
 * 不能（目标还不存在）就退到 resolve(父目录 realpath, 文件名)，父目录也是真实路径，
 * 这样 "新建 a/b.ts" 与 "新建 A/B.TS" 在 Windows 上会被认成同一个目标。
 */
function makeCheckPath(options: CliOptions) {
  const root = options.workspace;
  const allowed = options.allowedPaths;

  return (path: string, kind: ActionKind): PathVerdict => {
    const target = isAbsolute(path) ? resolve(path) : resolve(root, path);

    if (kind === "create") {
      // 目标不该存在；存在说明这次应该走 patch，而不是 create（覆盖别人的内容是最危险的一类）。
      if (existsSync(target)) {
        return { outside: false, canonicalPath: target, scope: null, reason: "目标已存在", bytes: undefined };
      }
      // 检查最近的已存在祖先目录（父目录可能也不存在）。
      let probe = dirname(target);
      while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
      try {
        const guarded = assertRealPathInside(root, probe, { allowedPaths: allowed });
        const fileName = target.slice(dirname(target).length).replace(/^[\\/]+/, "");
        return {
          outside: false,
          canonicalPath: join(guarded.realPath, fileName),
          scope: guarded.scope,
        };
      } catch (error) {
        return {
          outside: true,
          canonicalPath: target,
          scope: null,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    }

    // patch / upload：目标必须已存在，且真实路径在工作区或白名单内。
    try {
      const guarded = assertRealPathInside(root, target, {
        allowedPaths: allowed,
        mustBeFile: true,
        maxBytes: options.maxBytes,
      });
      return { outside: false, canonicalPath: guarded.realPath, scope: guarded.scope, bytes: guarded.bytes };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // "文件过大" 不是越界：路径合法，只是体积超限，留给 checkActions 报 size-overlimit。
      if (/^文件过大/.test(message)) {
        return { outside: false, canonicalPath: target, scope: null, bytes: statSize(target) };
      }
      // 先判越界，再判缺失 —— 顺序不能反。
      // assertRealPathInside 的消息里带「路径越界：... 实际解析到 <p>」这种解释，而越界路径
      // 本身通常也不存在（existsSync 为 false），先看 existsSync 会把"不存在且越界"误判成
      // path-missing。所以越界判定只看错误消息的越界特征，不看文件是否存在。
      const isOutside = /路径越界|不在工作区/.test(message);
      if (isOutside) {
        return { outside: true, canonicalPath: target, scope: null, reason: message };
      }
      // 到这里路径已合法（在工作区/白名单内），只是目标不存在 —— 这才是 path-missing。
      if (/ENOENT|不存在/.test(message) || !existsSync(target)) {
        return { outside: false, missing: true, canonicalPath: target, scope: null, reason: message };
      }
      // 其余异常保守当越界处理：不确定边界就不放行。
      return { outside: true, canonicalPath: target, scope: null, reason: message };
    }
  };
}

function statSize(path: string): number | undefined {
  try {
    const stats = statSync(path);
    return stats.isFile() ? stats.size : undefined;
  } catch {
    return undefined;
  }
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  let actions: PreflightAction[];
  try {
    actions = readActions(options.actionsPath);
  } catch (error) {
    console.error(`preflight: 读取清单失败：${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }

  const checkPath = makeCheckPath(options);

  // 补数据时先判路径：越界的 patch 一律不读正文（读一个工作区外的文件本身就是越界行为，
  // 哪怕只是想拿它做锚点匹配）。checkPath 对 create 已存在的目标会返回 outside=false，
  // 这时 exists 标记交给 checkActions 报 create-existing，不再伪造一条路径判定。
  const enriched = actions.map((action): PreflightAction => {
    if (action.kind === "create") {
      const target = isAbsolute(action.path) ? resolve(action.path) : resolve(options.workspace, action.path);
      return { ...action, exists: existsSync(target) };
    }
    if (action.kind === "patch") {
      const target = isAbsolute(action.path) ? resolve(action.path) : resolve(options.workspace, action.path);
      const verdict = checkPath(target, "patch");
      // 越界 / 不存在都不读正文：越界时读工作区外的文件本身就是越界行为；
      // 不存在时也没什么可读。两种情况都交给 checkActions 分别报 path-outside / path-missing。
      if (verdict.outside || verdict.missing) return action;
      try {
        return { ...action, fileText: readFileSync(target, "utf8") };
      } catch {
        return action;
      }
    }
    return action;
  });

  const report = checkActions(enriched, { maxBytes: options.maxBytes, checkPath });

  // --json：stdout 只有一个 JSON 对象，脚本可直接 JSON.parse，不用剥文本行。
  // 退出码语义与非 JSON 模式完全一致（0 通过 / 1 有 error / 2 用法或清单错误）。
  if (options.json) console.log(JSON.stringify(toJsonReport(report, actions.length), null, 2));
  else console.log(formatReport(report, actions.length));
  process.exit(report.ok ? 0 : 1);
}

main();
