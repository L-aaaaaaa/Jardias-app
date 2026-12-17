/**
 * 连接器（先做飞书）：最小动作是把一段文本发到群机器人 webhook。
 *
 * webhook 地址放 ui_state/connectors.json，不进 git；没配置时明确报未启用。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";
import type { ToolDefinition } from "../tool/registry.ts";

export interface ConnectorConfig {
  feishuWebhook?: string;
}

export interface FeishuConnector {
  sendText(text: string, fetchImpl?: typeof fetch): Promise<{ ok: boolean; text: string }>;
  configured(): boolean;
}

export function createFeishuConnector(filePath: string, environment: NodeJS.ProcessEnv = process.env): FeishuConnector {
  function webhook(): string | undefined {
    if (environment.FEISHU_WEBHOOK_URL) return environment.FEISHU_WEBHOOK_URL;
    if (!existsSync(filePath)) return undefined;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as ConnectorConfig;
      return typeof parsed.feishuWebhook === "string" && parsed.feishuWebhook.length > 0 ? parsed.feishuWebhook : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    configured: () => webhook() !== undefined,
    async sendText(text, fetchImpl = fetch) {
      const url = webhook();
      if (!url) return { ok: false, text: "飞书连接器未配置：设置 FEISHU_WEBHOOK_URL 或 ui_state/connectors.json 的 feishuWebhook" };
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        return { ok: false, text: "飞书 webhook 不是合法 URL" };
      }
      if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
        return { ok: false, text: "飞书 webhook 只支持 http/https" };
      }
      if (text.trim().length === 0) return { ok: false, text: "文本不能为空" };
      try {
        const response = await fetchImpl(parsedUrl.toString(), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ msg_type: "text", content: { text } }),
          signal: AbortSignal.timeout(15_000),
        });
        const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        const code = Number(body.code ?? body.StatusCode ?? 0);
        if (!response.ok || code !== 0) {
          return { ok: false, text: `飞书发送失败（HTTP ${response.status}，code=${code}）：${String(body.msg ?? body.StatusMessage ?? "")}` };
        }
        return { ok: true, text: "已发送到飞书群。" };
      } catch (error) {
        return { ok: false, text: `飞书发送失败：${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
}

export function createFeishuTools(connector: FeishuConnector): ToolDefinition[] {
  return [
    {
      name: "feishu_notify",
      description: "把一段文本发到飞书群机器人（需配置 webhook）。",
      parameters: { text: { type: "string", required: true, description: "要发送的文本" } },
      async invoke(_context, args) {
        const text = String(args.text ?? "").trim();
        if (text.length === 0) return { ok: false, text: "缺少 text" };
        return connector.sendText(text);
      },
    },
  ];
}

export function defaultConnectorsPath(uiStateDirectory: string): string {
  return join(uiStateDirectory, "connectors.json");
}
