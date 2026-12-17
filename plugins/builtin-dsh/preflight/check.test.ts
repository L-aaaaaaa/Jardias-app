/**
 * preflight 纯函数测试。
 *
 * 这些用例刻意不碰真实文件系统里的"越界"语义：路径边界由注入的 checkPath 模拟，
 * 这样纯函数的判定（重复 / 锚点 / 体积 / create 已存在）才能被单独钉死。
 * realpath 那一层的真实验证在 workspace/browser-test/check-path-guard.mjs。
 *
 * 跑法：node --test plugins/builtin-dsh/preflight/check.test.ts
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkActions, countOccurrences, formatReport, normalizePath, toJsonReport } from "./check.ts";
import type { CheckPath, PathVerdict, PreflightAction } from "./check.ts";

/** 一个"全部合法"的 checkPath：路径都在工作区、没有体积信息。 */
function okPath(overrides: Record<string, PathVerdict> = {}): CheckPath {
  return (path) => overrides[normalizePath(path)] ?? {
    outside: false,
    canonicalPath: path,
    scope: "workspace",
  };
}

function codes(report: ReturnType<typeof checkActions>): string[] {
  return report.issues.map((issue) => issue.code);
}

test("全部合法：没有 error，ok=true", () => {
  const actions: PreflightAction[] = [
    { kind: "create", path: "toys/a/index.html" },
    { kind: "patch", path: "src/x.ts", oldText: "old", fileText: "a old b" },
  ];
  const report = checkActions(actions, { checkPath: okPath() });
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), []);
});

test("重复目标：同一文件两种写法只算一次，第二次报 duplicate-target", () => {
  const actions: PreflightAction[] = [
    { kind: "patch", path: "src/X.ts", oldText: "a", fileText: "a" },
    { kind: "patch", path: "src/x.ts", oldText: "a", fileText: "a" },
  ];
  // checkPath 把两条都归一成同一个真实路径，模拟 Windows 大小写不敏感
  const report = checkActions(actions, {
    checkPath: (path) => ({ outside: false, canonicalPath: "C:/repo/src/x.ts", scope: "workspace" }),
  });
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["duplicate-target"]);
  assert.match(report.issues[0]!.message, /第 1 条与第 2 条/);
});

test("create 目标已存在：报 create-existing", () => {
  const report = checkActions(
    [{ kind: "create", path: "src/exists.ts", exists: true }],
    { checkPath: okPath() },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["create-existing"]);
  assert.match(report.issues[0]!.suggestion, /patch/);
});

test("create 到不存在的父目录：父目录判定为合法时通过（父目录逐级回退）", () => {
  // 父目录不存在这件事由 CLI 的 checkPath 负责"回退到最近的已存在祖先"，
  // 纯函数这边只关心：给了合法判定就没有 create-existing / path-outside。
  const report = checkActions(
    [{ kind: "create", path: "deep/new/dir/index.html", exists: false }],
    { checkPath: okPath() },
  );
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), []);
});

test("patch 空 oldText：报 anchor-empty（不该当成整文件覆盖）", () => {
  const report = checkActions(
    [{ kind: "patch", path: "src/x.ts", oldText: "", fileText: "anything" }],
    { checkPath: okPath() },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["anchor-empty"]);
});

test("patch 锚点 0 次：报 anchor-missing", () => {
  const report = checkActions(
    [{ kind: "patch", path: "src/x.ts", oldText: "not-there", fileText: "hello world" }],
    { checkPath: okPath() },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["anchor-missing"]);
});

test("patch 锚点多次：报 anchor-not-unique，并带上出现次数", () => {
  const report = checkActions(
    [{ kind: "patch", path: "src/x.ts", oldText: "dup", fileText: "dup and dup and dup" }],
    { checkPath: okPath() },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["anchor-not-unique"]);
  assert.match(report.issues[0]!.message, /3 次/);
});

test("patch 目标不存在：报 path-missing，且不出现 path-outside（两者互斥）", () => {
  const report = checkActions(
    [{ kind: "patch", path: "src/gone.ts", oldText: "x" }],
    {
      checkPath: () => ({
        outside: false,
        missing: true,
        canonicalPath: "C:/repo/src/gone.ts",
        scope: null,
        reason: "文件不存在：C:/repo/src/gone.ts",
      }),
    },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["path-missing"]);
  assert.doesNotMatch(codes(report).join(","), /path-outside/);
  assert.match(report.issues[0]!.message, /目标文件不存在/);
});

test("patch 已存在但越界：仍然报 path-outside，不报 path-missing（防回归）", () => {
  const report = checkActions(
    [{ kind: "patch", path: "../../etc/passwd", oldText: "root", fileText: "root:x" }],
    {
      checkPath: () => ({
        outside: true,
        canonicalPath: "C:/etc/passwd",
        scope: null,
        reason: "路径越界：不在工作区内",
      }),
    },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["path-outside"]);
  assert.doesNotMatch(codes(report).join(","), /path-missing/);
});

test("upload 目标不存在：报 path-missing", () => {
  const report = checkActions(
    [{ kind: "upload", path: "fixtures/none.bin" }],
    {
      checkPath: () => ({
        outside: false,
        missing: true,
        canonicalPath: "C:/repo/fixtures/none.bin",
        scope: null,
      }),
    },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["path-missing"]);
  assert.match(report.issues[0]!.suggestion, /路径拼写/);
});

test("path-missing 短路：命中后不再报 anchor-empty / duplicate-target / size-overlimit", () => {
  const missing = (path: string): PathVerdict => ({
    outside: false,
    missing: true,
    canonicalPath: path,
    scope: null,
  });
  const report = checkActions(
    [
      // 同一目标两条：第二条本该报 duplicate-target，但都 missing 时不判重复
      { kind: "patch", path: "src/gone.ts", oldText: "" },
      { kind: "patch", path: "src/gone.ts", oldText: "" },
      { kind: "upload", path: "src/gone.ts" },
    ],
    { maxBytes: 1, checkPath: (path) => missing(path) },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["path-missing", "path-missing", "path-missing"]);
});

test("create 永远不会被判 path-missing：目标不存在是正常情况", () => {
  const report = checkActions(
    [{ kind: "create", path: "deep/new/file.ts", exists: false }],
    {
      checkPath: () => ({ outside: false, canonicalPath: "C:/repo/deep/new/file.ts", scope: "workspace" }),
    },
  );
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), []);
});

test("不存在且越界：报 path-outside，不报 path-missing（越界优先于缺失）", () => {
  const report = checkActions(
    [{ kind: "patch", path: "../outside/secret.txt", oldText: "root" }],
    {
      checkPath: () => ({
        outside: true,
        missing: true,
        canonicalPath: "C:/repo/outside/secret.txt",
        scope: null,
        reason: "路径越界：C:\\repo\\outside\\secret.txt 不在工作区内（实际解析到 C:\\repo\\outside\\secret.txt）",
      }),
    },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["path-outside"]);
  assert.doesNotMatch(codes(report).join(","), /path-missing/);
});

test("不存在但在工作区内：报 path-missing，不报 path-outside", () => {
  const report = checkActions(
    [{ kind: "upload", path: "preflight-huge.bin" }],
    {
      checkPath: () => ({
        outside: false,
        missing: true,
        canonicalPath: "C:/repo/preflight-huge.bin",
        scope: null,
        reason: "文件不存在：C:\\repo\\preflight-huge.bin",
      }),
    },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["path-missing"]);
  assert.doesNotMatch(codes(report).join(","), /path-outside/);
});

test("patch 越界：checkPath 判 outside，纯函数报 path-outside 且不再看锚点", () => {
  const report = checkActions(
    [{ kind: "patch", path: "../../etc/passwd", oldText: "root", fileText: "root:x" }],
    {
      checkPath: () => ({ outside: true, canonicalPath: "", scope: null, reason: "路径越界：不在工作区内" }),
    },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["path-outside"]);
  assert.match(report.issues[0]!.message, /路径越界/);
});

test("patch 大文件：路径合法但体积超限，只报 size-overlimit（不是 path-outside）", () => {
  const limit = 50 * 1024 * 1024;
  const report = checkActions(
    [{ kind: "patch", path: "src/big.log", oldText: "x", fileText: "x" }],
    {
      maxBytes: limit,
      checkPath: () => ({
        outside: false,
        canonicalPath: "C:/repo/src/big.log",
        scope: "workspace",
        bytes: limit + 1,
      }),
    },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["size-overlimit"]);
  assert.match(report.issues[0]!.message, /上限 50\.0MB/);
});

test("upload 大文件：同样报 size-overlimit", () => {
  const limit = 1024 * 1024;
  const report = checkActions(
    [{ kind: "upload", path: "fixtures/huge.pdf" }],
    {
      maxBytes: limit,
      checkPath: () => ({
        outside: false,
        canonicalPath: "C:/repo/fixtures/huge.pdf",
        scope: "workspace",
        bytes: 8 * limit,
      }),
    },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["size-overlimit"]);
});

test("checkPath 抛错：当成越界处理，不静默通过", () => {
  const report = checkActions(
    [{ kind: "upload", path: "a.pdf" }],
    {
      checkPath: () => {
        throw new Error("工具执行失败：ENOENT");
      },
    },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["path-outside"]);
  assert.match(report.issues[0]!.message, /ENOENT/);
});

test("没给 checkPath：缺边界判定按错误处理", () => {
  // 这里只验证"没有 checkPath 时不产生 path-outside"这一点：
  // 纯函数本身不臆造边界，报告只反映它拿到的数据。
  const report = checkActions([{ kind: "upload", path: "a.pdf" }], {});
  assert.equal(report.ok, true);
});

test("countOccurrences：非重叠计数，空 needle 为 0", () => {
  assert.equal(countOccurrences("aaaa", "aa"), 2);
  assert.equal(countOccurrences("abcabc", "abc"), 2);
  assert.equal(countOccurrences("abc", ""), 0);
  assert.equal(countOccurrences("", "x"), 0);
});

test("normalizePath：反斜杠转正斜杠、去尾斜杠、Windows 盘符路径小写", () => {
  assert.equal(normalizePath("C:\\Repo\\File.TS"), "c:/repo/file.ts");
  assert.equal(normalizePath("src/File.ts"), "src/File.ts");
  assert.equal(normalizePath("src/dir/"), "src/dir");
  assert.equal(normalizePath("  "), "");
});

test("toJsonReport 无 error：ok=true，计数全 0，issues 为空数组", () => {
  const report = checkActions(
    [
      { kind: "create", path: "toys/a/index.html" },
      { kind: "patch", path: "src/x.ts", oldText: "old", fileText: "a old b" },
    ],
    { checkPath: okPath() },
  );
  const json = toJsonReport(report, 2);
  assert.equal(json.ok, true);
  assert.equal(json.actionCount, 2);
  assert.equal(json.errorCount, 0);
  assert.equal(json.warningCount, 0);
  assert.deepEqual(json.issues, []);
});

test("toJsonReport 有 error：ok=false，errorCount 与 issues 条数一致，每条字段齐全", () => {
  const report = checkActions(
    [
      { kind: "patch", path: "src/x.ts", oldText: "not-there", fileText: "hello" },
      { kind: "upload", path: "../outside/x.bin" },
    ],
    {
      checkPath: (path) =>
        normalizePath(path) === normalizePath("../outside/x.bin")
          ? { outside: true, canonicalPath: "", scope: null, reason: "路径越界" }
          : { outside: false, canonicalPath: path, scope: "workspace" },
    },
  );
  const json = toJsonReport(report, 2);
  assert.equal(json.ok, false);
  assert.equal(json.actionCount, 2);
  assert.equal(json.errorCount, 2);
  assert.equal(json.warningCount, 0);
  assert.equal(json.issues.length, 2);
  assert.deepEqual(json.issues.map((issue) => issue.code), ["anchor-missing", "path-outside"]);
  for (const issue of json.issues) {
    assert.equal(typeof issue.index, "number");
    assert.equal(issue.level, "error");
    assert.equal(typeof issue.code, "string");
    assert.equal(typeof issue.message, "string");
    assert.equal(typeof issue.suggestion, "string");
    assert.ok(issue.message.length > 0 && issue.suggestion.length > 0);
  }
});

test("toJsonReport：JSON.stringify 后能 parse 回来，结构与字段不丢", () => {
  const report = checkActions(
    [{ kind: "patch", path: "src/x.ts", oldText: "", fileText: "anything" }],
    { checkPath: okPath() },
  );
  const text = JSON.stringify(toJsonReport(report, 1), null, 2);
  const parsed = JSON.parse(text) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed).sort(), [
    "actionCount",
    "errorCount",
    "issues",
    "ok",
    "warningCount",
  ]);
  assert.equal(parsed.actionCount, 1);
  assert.equal(parsed.ok, false);
  const issues = parsed.issues as Array<Record<string, unknown>>;
  assert.equal(issues.length, 1);
  assert.equal(issues[0]!.code, "anchor-empty");
  assert.equal(issues[0]!.index, 0);
});

test("create 带 oldText：报一条 extra-fields warn，不改 ok（仍 true）", () => {
  const report = checkActions(
    [{ kind: "create", path: "deep/new/dir/notes.md", oldText: "旧片段", exists: false }],
    { checkPath: okPath() },
  );
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["extra-fields"]);
  assert.equal(report.issues[0]!.level, "warn");
  assert.match(report.issues[0]!.message, /create 动作带了 oldText/);
  assert.match(report.issues[0]!.suggestion, /改成 patch/);
});

test("upload 带 oldText：报一条 extra-fields warn，ok 不受影响", () => {
  const report = checkActions(
    [{ kind: "upload", path: "fixtures/a.bin", oldText: "x" }],
    { checkPath: okPath() },
  );
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["extra-fields"]);
  assert.equal(report.issues[0]!.level, "warn");
  assert.match(report.issues[0]!.suggestion, /改成 patch/);
});

test("patch 带 oldText：不报 extra-fields（oldText 本来就是 patch 的字段）", () => {
  const report = checkActions(
    [{ kind: "patch", path: "src/x.ts", oldText: "old", fileText: "a old b" }],
    { checkPath: okPath() },
  );
  assert.equal(report.ok, true);
  assert.doesNotMatch(codes(report).join(","), /extra-fields/);
});

test("只有 warn 的清单：ok 仍为 true，汇总显示 0 个 error / N 个 warn", () => {
  const report = checkActions(
    [
      { kind: "create", path: "a/new.md", oldText: "旧", exists: false },
      { kind: "upload", path: "b.bin", oldText: "旧" },
    ],
    { checkPath: okPath() },
  );
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["extra-fields", "extra-fields"]);
  const text = formatReport(report, 2);
  assert.match(text, /warn \[#1\] extra-fields/);
  assert.match(text, /2 个动作，0 个 error \/ 2 个 warn/);
  const json = toJsonReport(report, 2);
  assert.equal(json.ok, true);
  assert.equal(json.errorCount, 0);
  assert.equal(json.warningCount, 2);
});

test("extra-fields 在 path-missing 之后：缺失动作带 oldText 只报 path-missing", () => {
  const report = checkActions(
    [{ kind: "upload", path: "gone.bin", oldText: "x" }],
    {
      checkPath: () => ({
        outside: false,
        missing: true,
        canonicalPath: "C:/repo/gone.bin",
        scope: null,
      }),
    },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["path-missing"]);
});

test("formatReport：通过时一行汇报，失败时逐条带建议", () => {
  const pass = formatReport({ ok: true, issues: [] }, 3);
  assert.match(pass, /3 个动作全部通过/);

  const failed = formatReport(
    {
      ok: false,
      issues: [
        {
          index: 0,
          level: "error",
          code: "duplicate-target",
          message: "重复",
          suggestion: "合并",
        },
      ],
    },
    2,
  );
  assert.match(failed, /error \[#1\] duplicate-target/);
  assert.match(failed, /建议：合并/);
  assert.match(failed, /2 个动作，1 个 error/);
});
