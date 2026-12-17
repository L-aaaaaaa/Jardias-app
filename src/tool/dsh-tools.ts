/**
 * DSH 会话桥：让本系统的角色主动往 DSH 的会话里发消息。
 *
 * 与 send_to_character 的区别：那条走进程内的角色互投，这条走 HTTP，
 * 目标是另一套运行时（DSH）里的会话。协议是先 token 换 cookie，再 POST
 * `client-request` 到 /api/<method>；只用到 session/create 与 session/prompt。
 *
 * 三件事刻意收紧：
 * - token 只从环境变量读，源码里不留密钥；
 * - 所有外部失败都变成人话（`[ERR] ...`），不抛异常给工具循环；
 * - sessionId 用防御式解析——DSH 的返回体形状没有稳定契约，取不到就把
 *   原始响应体截断带进错误文本，方便下一次真机排查。
 */

import type { ToolDefinition } from "./registry.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_BASE_URL = "http://127.0.0.1:3080";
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
  /** 测试注入点：固定 rpcId/requestId，便于断言请求体。 */
  idFactory?: () => string;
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
  const nextId =
    options.idFactory ??
    (() => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

  /** Cookie 缓存：键是 url + token，token 换了不能复用旧 cookie。 */
  const cookieCache = new Map<string, string>();

  interface BridgeConfig {
    baseUrl: string;
    token: string;
  }

  function readConfig(): { ok: true; config: BridgeConfig } | { ok: false; text: string } {
    const baseUrl = (environment.JARDIAS_DSH_BRIDGE_URL ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
    const token = (environment.JARDIAS_DSH_BRIDGE_TOKEN ?? "").trim();
    if (token.length === 0) {
      return {
        ok: false,
        text: [
          "[ERR] 没有配置 DSH 桥的 token，无法发消息。",
          "  解决办法：设置环境变量 JARDIAS_DSH_BRIDGE_TOKEN（DSH 启动时打印的那个 token）。",
          "  可选：用 JARDIAS_DSH_BRIDGE_URL 指定地址，默认 http://127.0.0.1:3080。",
        ].join("\n"),
      };
    }
    return { ok: true, config: { baseUrl, token } };
  }

  /** token → Cookie；成功就缓存，失败给人话。 */
  async function resolveCookie(config: BridgeConfig): Promise<{ ok: true; cookie: string } | { ok: false; text: string }> {
    const key = `${config.baseUrl}\n${config.token}`;
    const cached = cookieCache.get(key);
    if (cached) return { ok: true, cookie: cached };
    const url = `${config.baseUrl}/?token=${encodeURIComponent(config.token)}`;
    try {
      const response = await fetchImpl(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MILLISECONDS),
      });
      const cookie = extractCookie(response);
      if (!cookie) {
        return {
          ok: false,
          text: [
            `[ERR] 用 token 换 Cookie 失败：HTTP ${response.status}，响应里没有 set-cookie。`,
            "  token 可能已失效（DSH 重启后 token 会变），或者地址指错了。",
          ].join("\n"),
        };
      }
      cookieCache.set(key, cookie);
      return { ok: true, cookie };
    } catch (error) {
      return {
        ok: false,
        text: `[ERR] 连不上 DSH（${config.baseUrl}）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /** 发一条 client-request，返回解析后的 body 与原始文本。 */
  async function callRpc(
    config: BridgeConfig,
    cookie: string,
    method: string,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; rpcId: string; body: unknown; text: string } | { ok: false; text: string; rpcId: string }> {
    const rpcId = nextId();
    try {
      const response = await fetchImpl(`${config.baseUrl}/api/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          type: "client-request",
          rpcId,
          method,
          payload: { args },
        }),
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MILLISECONDS),
      });
      const text = await response.text();
      if (!response.ok) {
        return {
          ok: false,
          rpcId,
          text: `[ERR] ${method} 返回 HTTP ${response.status}：${text.slice(0, MAX_BODY_ECHO)}`,
        };
      }
      let body: unknown;
      try {
        body = text.length > 0 ? JSON.parse(text) : {};
      } catch {
        return {
          ok: false,
          rpcId,
          text: `[ERR] ${method} 的响应不是 JSON：${text.slice(0, MAX_BODY_ECHO)}`,
        };
      }
      return { ok: true, rpcId, body, text };
    } catch (error) {
      return {
        ok: false,
        rpcId,
        text: `[ERR] 调用 ${method} 失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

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
