/**
 * DSH 会话桥：让本系统的角色主动往 DSH 的会话里发消息。
 *
 * 与 send_to_character 的区别：那条走进程内的角色互投，这条走 DSH 本地
 * `/jardias/bridge/wake` 唤醒桥（loopback + 共享 token 文件）。所有外部
 * 失败都变成人话（`[ERR] ...`），不抛异常给工具循环。
 */

import type { ToolDefinition } from "./registry.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:3080/jardias/bridge/wake";
const DEFAULT_BRIDGE_TOKEN_FILE = join(process.cwd(), "ui_state", "rsi", "bridge.token");

function localTimestamp(): string {
  const date = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
const DEFAULT_TIMEOUT_MILLISECONDS = 150_000;
/** 错误文本里带原始响应体的上限，够看出形状又不至于淹掉上下文。 */
const MAX_BODY_ECHO = 600;

export interface DshBridgeOptions {
  /** 测试注入点；默认全局 fetch。 */
  fetchImpl?: typeof fetch;
  /** 环境变量表，默认 process.env。 */
  environment?: NodeJS.ProcessEnv;
}

/** 从各种可能的形状里抠出 sessionId；取不到返回 undefined。 */
export function extractSessionId(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const node = payload as Record<string, unknown>;
  const candidates = [
    node["sessionId"],
    // 真机实测形状（DSH 3091 实例）：{"result":{"ok":true,"value":{"sessionId":"session-..."}}}
    ((node["result"] as Record<string, unknown> | undefined)?.["value"] as Record<string, unknown> | undefined)?.[
      "sessionId"
    ],
    (node["result"] as Record<string, unknown> | undefined)?.["sessionId"],
    (node["payload"] as Record<string, unknown> | undefined)?.["sessionId"],
    ((node["result"] as Record<string, unknown> | undefined)?.["args"] as Record<string, unknown> | undefined)?.[
      "sessionId"
    ],
    ((node["payload"] as Record<string, unknown> | undefined)?.["result"] as Record<string, unknown> | undefined)?.[
      "sessionId"
    ],
    ((node["payload"] as Record<string, unknown> | undefined)?.["args"] as Record<string, unknown> | undefined)?.[
      "sessionId"
    ],
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) return candidate.trim();
  }
  return undefined;
}

/** set-cookie 头里取第一段的 name=value。 */
export function extractCookie(response: Response): string | undefined {
  const raw = response.headers.getSetCookie
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""];
  const first = raw.find((value) => typeof value === "string" && value.trim().length > 0);
  if (!first) return undefined;
  const pair = first.split(";")[0]?.trim();
  return pair && pair.includes("=") ? pair : undefined;
}

export function createDshTools(options: DshBridgeOptions = {}): ToolDefinition[] {
  const fetchImpl = options.fetchImpl ?? fetch;
  const environment = options.environment ?? process.env;

  const sendToDsh: ToolDefinition = {
    name: "send_to_dsh",
    description: [
      "唤醒 DSH：把消息放进 DSH 会话并立即开始一轮（外部副作用）。",
      "",
      "- 走 DSH 本地桥 `/jardias/bridge/wake`，不依赖 DSH Web token。",
      "- 共享密钥从 `JARDIAS_BRIDGE_TOKEN_FILE` 读，默认 ui_state/rsi/bridge.token。",
      "- `source` 由调用角色的名字自动写入，不会冒充用户。",
    ].join("\n"),
    parameters: {
      message: { type: "string", required: true, description: "要发进 DSH 会话的文本" },
      session_id: { type: "string", description: "保留参数；本地桥每次新建会话时忽略" },
    },
    async invoke(context, args) {
      const message = String(args.message ?? "");
      if (message.trim().length === 0) return { ok: false, text: "[ERR] message 不能为空。" };
      const tokenFile = (environment.JARDIAS_BRIDGE_TOKEN_FILE ?? DEFAULT_BRIDGE_TOKEN_FILE).trim();
      if (!existsSync(tokenFile)) {
        return {
          ok: false,
          text: [
            "[ERR] 没有找到 DSH 本地桥密钥文件。",
            `  期望路径：${tokenFile}`,
            "  启动一次 DSH 的 jardias-bridge 插件会自动生成；或设置 JARDIAS_BRIDGE_TOKEN_FILE。",
          ].join("\n"),
        };
      }
      const token = readFileSync(tokenFile, "utf8").trim();
      const url = (environment.JARDIAS_BRIDGE_URL ?? DEFAULT_BRIDGE_URL).trim();
      try {
        const response = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-jardias-bridge-token": token },
          body: JSON.stringify({ text: message, source: context.characterName }),
          signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MILLISECONDS),
        });
        const raw = await response.text();
        let payload: any;
        try { payload = raw.length > 0 ? JSON.parse(raw) : {}; } catch { payload = {}; }
        if (!response.ok || payload.ok !== true) {
          return {
            ok: false,
            text: `[ERR] DSH 唤醒失败（HTTP ${response.status}）：${payload.error ?? raw.slice(0, MAX_BODY_ECHO)}`,
          };
        }
        const reply = String(payload.reply ?? "").trim();
        if (reply.length > 0) {
          // 不只是工具结果：把 DSH 的实际回复写进历史，UI 才能显示成右侧 DSH 气泡。
          context.experience.appendMessage({
            role: "user",
            text: reply,
            time: localTimestamp(),
            source: "DSH",
          });
        }
        return {
          ok: true,
          text: [
            `[OK] DSH 已回复（session ${payload.sessionId ?? "未返回 id"}，来源：${context.characterName}）`,
            "",
            reply.length > 0 ? reply : "（DSH 没有返回文本）",
          ].join("\n"),
        };
      } catch (error) {
        return {
          ok: false,
          text: `[ERR] 连不上 DSH 本地桥（${url}）：${error instanceof Error ? error.message : String(error)}`,
        };
      }
    },
  };

  return [sendToDsh];
}
