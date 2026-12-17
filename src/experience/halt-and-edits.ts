/**
 * 叫停与编辑日志：两块很小的持久状态。
 *
 * - 叫停：巡检判定有风险时把角色停下来，之后所有 turn 直接拒绝，直到人工恢复；
 * - 编辑日志：用户改上下文时记录"改前 / 改后 / 时间"，便于追溯（不做 diff 合并）。
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface HaltState {
  halted: boolean;
  reason: string;
  at: string;
}

export interface EditRecord {
  id: number;
  before: string;
  after: string;
  at: string;
}

const HALT_FILE = "halt.json";
const EDITS_FILE = "edits.json";

export function readHalt(characterDirectory: string): HaltState {
  const path = join(characterDirectory, HALT_FILE);
  if (!existsSync(path)) return { halted: false, reason: "", at: "" };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    return {
      halted: parsed.halted === true,
      reason: typeof parsed.reason === "string" ? parsed.reason : "",
      at: typeof parsed.at === "string" ? parsed.at : "",
    };
  } catch {
    return { halted: false, reason: "", at: "" };
  }
}

export function writeHalt(characterDirectory: string, state: HaltState): HaltState {
  writeFileAtomically(join(characterDirectory, HALT_FILE), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

export function readEdits(characterDirectory: string): EditRecord[] {
  const path = join(characterDirectory, EDITS_FILE);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as EditRecord[]) : [];
  } catch {
    return [];
  }
}

export function appendEdit(characterDirectory: string, record: EditRecord): EditRecord[] {
  const records = readEdits(characterDirectory);
  records.push(record);
  writeFileAtomically(join(characterDirectory, EDITS_FILE), `${JSON.stringify(records, null, 2)}\n`);
  return records;
}
