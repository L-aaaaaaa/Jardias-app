/**
 * MiniMax 套餐额度：按周窗口 + 5 小时窗口展示剩余百分比。
 *
 * 只读接口，免费；界面按百分比显示，不承诺"剩余多少 token"。
 */

import { createMinimaxClient } from "./client.ts";
import type { MinimaxClientOptions } from "./client.ts";

export interface QuotaWindow {
  remainingPercent: number;
  startTime?: number;
  endTime?: number;
}

export interface QuotaModel {
  modelName: string;
  weekly: QuotaWindow;
  interval: QuotaWindow;
}

export interface QuotaSnapshot {
  fetchedAt: string;
  models: QuotaModel[];
  raw?: unknown;
}

export interface QuotaApi {
  remains(signal?: AbortSignal): Promise<QuotaSnapshot>;
}

function windowOf(record: Record<string, unknown>, prefix: "interval_" | "weekly_"): QuotaWindow {
  const percent = Number(record[`current_${prefix}remaining_percent`] ?? NaN);
  const start = Number(record[prefix === "weekly_" ? "weekly_start_time" : "start_time"] ?? NaN);
  const end = Number(record[prefix === "weekly_" ? "weekly_end_time" : "end_time"] ?? NaN);
  return {
    remainingPercent: Number.isFinite(percent) ? percent : 0,
    ...(Number.isFinite(start) ? { startTime: start } : {}),
    ...(Number.isFinite(end) ? { endTime: end } : {}),
  };
}

export function parseQuota(raw: unknown): QuotaSnapshot {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const rows = Array.isArray(record.model_remains) ? record.model_remains : [];
  const models: QuotaModel[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const entry = row as Record<string, unknown>;
    models.push({
      modelName: String(entry.model_name ?? "general"),
      weekly: windowOf(entry, "weekly_"),
      interval: windowOf(entry, "interval_"),
    });
  }
  return { fetchedAt: new Date().toISOString(), models, raw };
}

export function createQuotaApi(options: MinimaxClientOptions = {}): QuotaApi {
  const client = createMinimaxClient(options);
  return {
    async remains(signal) {
      const raw = await client.request("/token_plan/remains", { ...(signal ? { signal } : {}) });
      return parseQuota(raw);
    },
  };
}
