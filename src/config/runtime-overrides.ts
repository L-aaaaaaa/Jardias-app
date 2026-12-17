/**
 * 每个角色的运行时覆盖：换智能基元、调温度。
 *
 * 落在角色目录的 runtime.json 里，和人物志分开——它是运行参数，不是身份。
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export interface RuntimeOverride {
  provider?: string;
  ipu?: string;
  temperature?: number;
  topP?: number;
  maxIcp?: number;
  thinkingMode?: string;
  reasoningEffort?: string;
  thinkingEnabled?: boolean;
}

const FILE_NAME = "runtime.json";

export function readRuntimeOverride(characterDirectory: string): RuntimeOverride {
  const path = join(characterDirectory, FILE_NAME);
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const override: RuntimeOverride = {};
    if (typeof parsed.provider === "string") override.provider = parsed.provider;
    if (typeof parsed.ipu === "string") override.ipu = parsed.ipu;
    if (typeof parsed.temperature === "number") override.temperature = parsed.temperature;
    if (typeof parsed.top_p === "number") override.topP = parsed.top_p;
    if (typeof parsed.max_icp === "number") override.maxIcp = parsed.max_icp;
    if (typeof parsed.thinking_mode === "string") override.thinkingMode = parsed.thinking_mode;
    if (typeof parsed.reasoning_effort === "string") override.reasoningEffort = parsed.reasoning_effort;
    if (typeof parsed.thinking_enabled === "boolean") override.thinkingEnabled = parsed.thinking_enabled;
    return override;
  } catch {
    return {};
  }
}

export function writeRuntimeOverride(characterDirectory: string, patch: RuntimeOverride): RuntimeOverride {
  const merged: RuntimeOverride = { ...readRuntimeOverride(characterDirectory), ...patch };
  for (const key of Object.keys(merged) as Array<keyof RuntimeOverride>) {
    if (merged[key] === undefined || merged[key] === null) delete merged[key];
  }
  const wire: Record<string, unknown> = {
    ...(merged.provider ? { provider: merged.provider } : {}),
    ...(merged.ipu ? { ipu: merged.ipu } : {}),
    ...(merged.temperature !== undefined ? { temperature: merged.temperature } : {}),
    ...(merged.topP !== undefined ? { top_p: merged.topP } : {}),
    ...(merged.maxIcp !== undefined ? { max_icp: merged.maxIcp } : {}),
    ...(merged.thinkingMode ? { thinking_mode: merged.thinkingMode } : {}),
    ...(merged.reasoningEffort ? { reasoning_effort: merged.reasoningEffort } : {}),
    ...(merged.thinkingEnabled !== undefined ? { thinking_enabled: merged.thinkingEnabled } : {}),
  };
  writeFileAtomically(join(characterDirectory, FILE_NAME), `${JSON.stringify(wire, null, 2)}\n`);
  return merged;
}

export function clearRuntimeOverride(characterDirectory: string, key: keyof RuntimeOverride): RuntimeOverride {
  return writeRuntimeOverride(characterDirectory, { [key]: undefined } as RuntimeOverride);
}


