/**
 * Always allow 规则：按「工具 + 路径前缀 + 有效期」落盘。
 *
 * 待批项仍然只在内存里（崩溃作废）；规则是用户明确写下的长期授权，
 * 所以单独存文件，可查看、可撤销、到期自动失效。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface ApprovalRule {
  id: string;
  toolName: string;
  /** 摘要里必须包含的路径前缀；空表示该工具任何调用都放行。 */
  pathPrefix?: string;
  createdAt: string;
  expiresAt: string;
}

export interface ApprovalRuleInput {
  toolName: string;
  pathPrefix?: string;
  /** 有效小时数；默认 24，0 表示不过期。 */
  hours?: number;
}

export interface ApprovalRuleStore {
  list(now?: string): ApprovalRule[];
  add(input: ApprovalRuleInput, now: string): ApprovalRule;
  revoke(id: string): boolean;
  /** 命中规则返回它；没有命中返回 undefined。 */
  match(toolName: string, summary: string, now: string): ApprovalRule | undefined;
  path(): string;
}

const MAX_RULES = 100;

export function createApprovalRuleStore(filePath: string): ApprovalRuleStore {
  let counter = 0;

  function readAll(): ApprovalRule[] {
    if (!existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is ApprovalRule => {
        if (typeof item !== "object" || item === null) return false;
        const record = item as Record<string, unknown>;
        return (
          typeof record.id === "string" &&
          typeof record.toolName === "string" &&
          typeof record.createdAt === "string" &&
          typeof record.expiresAt === "string" &&
          (record.pathPrefix === undefined || typeof record.pathPrefix === "string")
        );
      });
    } catch {
      return [];
    }
  }

  function writeAll(rules: ApprovalRule[]): void {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileAtomically(filePath, `${JSON.stringify(rules, null, 2)}\n`);
  }

  function isActive(rule: ApprovalRule, now: string): boolean {
    return rule.expiresAt === "" || rule.expiresAt > now;
  }

  return {
    list(now = new Date().toISOString()) {
      return readAll().filter((rule) => isActive(rule, now));
    },
    add(input, now) {
      if (typeof input.toolName !== "string" || input.toolName.trim().length === 0) {
        throw new Error("规则必须指定 toolName");
      }
      const hours = input.hours ?? 24;
      if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 365) throw new Error("有效期必须是 0–8760 小时");
      const prefix = input.pathPrefix?.trim();
      const rules = readAll();
      counter += 1;
      const rule: ApprovalRule = {
        id: `rule-${Date.now().toString(36)}-${counter}`,
        toolName: input.toolName.trim(),
        ...(prefix && prefix.length > 0 ? { pathPrefix: prefix } : {}),
        createdAt: now,
        expiresAt: hours === 0 ? "" : new Date(new Date(now).getTime() + hours * 3_600_000).toISOString(),
      };
      const next = [...rules, rule].slice(-MAX_RULES);
      writeAll(next);
      return rule;
    },
    revoke(id) {
      const rules = readAll();
      const next = rules.filter((rule) => rule.id !== id);
      if (next.length === rules.length) return false;
      writeAll(next);
      return true;
    },
    match(toolName, summary, now) {
      for (const rule of readAll()) {
        if (!isActive(rule, now)) continue;
        if (rule.toolName !== toolName) continue;
        if (rule.pathPrefix && !summary.includes(rule.pathPrefix)) continue;
        return rule;
      }
      return undefined;
    },
    path: () => filePath,
  };
}

export function defaultApprovalRulesPath(uiStateDirectory: string): string {
  return join(uiStateDirectory, "approval-rules.json");
}
