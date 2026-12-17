/**
 * 测试运行器：`run_tests` 与它的输出解析。
 *
 * 单独成文件是因为它既不属于 git（原先误放在 git-tools.ts），也不属于文件写入：
 * 它执行的是仓库里的一次全量/局部 node --test，属于"验证"这一类。
 */

import { execFileSync } from "node:child_process";
import type { Clock } from "../common/clock.ts";
import type { ApprovalGateway } from "./approval.ts";
import { approvalSubmittedText, runWithApproval } from "./approval.ts";
import type { ToolContext, ToolDefinition, ToolResult } from "./registry.ts";
import { rootPath } from "./workspace.ts";
import type { RootDirectory } from "./workspace.ts";

const TEST_TIMEOUT_MILLISECONDS = 120_000;

/** 解析 `node --test` 的输出：通过数、失败数与失败用例名。 */
export function parseTestSummary(output: string): { pass: number; fail: number; failures: string[] } {
  const readCount = (patterns: RegExp[]): number => {
    for (const pattern of patterns) {
      const match = pattern.exec(output);
      if (match) return Number(match[1]);
    }
    return 0;
  };
  const pass = readCount([/^\s*ℹ pass (\d+)/m, /^\s*# pass (\d+)/m]);
  const fail = readCount([/^\s*ℹ fail (\d+)/m, /^\s*# fail (\d+)/m]);
  const failures = output
    .split(/\r?\n/)
    .filter((line) => /^\s*(✖|not ok)\s/.test(line))
    .map((line) => line.trim())
    .slice(0, 10);
  return { pass, fail, failures };
}

/** 子进程跑测试时的环境：去掉测试运行器专用变量。 */
export function testEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  delete environment.NODE_OPTIONS;
  return environment;
}

export interface TestToolOptions {
  rootDirectory: RootDirectory;
  /** 给了就要求审批；没给直接执行（测试或明确授权时）。 */
  approval?: ApprovalGateway;
  clock?: Clock;
}

export function createTestTools(options: TestToolOptions): ToolDefinition[] {
  async function gated(
    context: ToolContext,
    input: { summary: string; execute: () => Promise<ToolResult> },
  ): Promise<ToolResult> {
    if (!options.approval || !options.clock) return input.execute();
    const approvalInput = {
      characterName: context.characterName,
      toolName: "run_tests",
      summary: input.summary,
      execute: input.execute,
    };
    if (options.approval.blocking) {
      return runWithApproval(options.approval, approvalInput, options.clock.now());
    }
    const record = options.approval.submit(approvalInput, options.clock.now());
    const settled = await options.approval.delegate(record.id);
    if (settled.status === "approved") return settled.result ?? { ok: true, text: "已执行" };
    return { ok: true, text: approvalSubmittedText(record) };
  }

  const runTests: ToolDefinition = {
    name: "run_tests",
    description: "运行 `node --test`，返回通过数、失败数与失败的用例名（最多 10 条）。pattern 是相对仓库根的 glob。",
    parameters: {
      pattern: { type: "string", description: "测试文件 glob，默认 `tests/**/*.test.*`" },
    },
    async invoke(context, args) {
      const pattern = typeof args.pattern === "string" && args.pattern.length > 0 ? args.pattern : "tests/**/*.test.*";
      return gated(context, {
        summary: `运行测试：${pattern}`,
        execute: async () => {
          try {
            // 串行跑：并行时子进程测试会互相抢资源，出现过间歇性失败。
            const output = execFileSync(process.execPath, ["--test", "--test-concurrency=1", pattern], {
              cwd: rootPath(options.rootDirectory),
              encoding: "utf8",
              timeout: TEST_TIMEOUT_MILLISECONDS,
              maxBuffer: 16 * 1024 * 1024,
              stdio: ["ignore", "pipe", "pipe"],
              // 如果当前进程本身就是 `node --test` 的子进程，继承来的 NODE_TEST_CONTEXT
              // 会让新起的 node 进入"测试子进程"模式，什么都不打印。跑测试时必须去掉。
              env: testEnvironment(),
            });
            const summary = parseTestSummary(output);
            return {
              ok: summary.fail === 0,
              text:
                summary.fail === 0
                  ? `[OK] 测试通过 ${summary.pass} 项`
                  : `[ERR] 失败 ${summary.fail} 项，通过 ${summary.pass} 项\n${summary.failures.join("\n")}`,
            };
          } catch (error) {
            const failed = error as { stdout?: string; stderr?: string; killed?: boolean; message?: string };
            if (failed.killed) return { ok: false, text: "[ERR] 测试超时" };
            const combined = `${failed.stdout ?? ""}\n${failed.stderr ?? ""}`;
            const summary = parseTestSummary(combined);
            if (summary.fail > 0 || summary.pass > 0) {
              return {
                ok: summary.fail === 0,
                text:
                  summary.fail === 0
                    ? `[OK] 测试通过 ${summary.pass} 项`
                    : `[ERR] 失败 ${summary.fail} 项，通过 ${summary.pass} 项\n${summary.failures.join("\n")}`,
              };
            }
            return { ok: false, text: `[ERR] 测试没能运行：${failed.message ?? ""}` };
          }
        },
      });
    },
  };

  return [runTests];
}
