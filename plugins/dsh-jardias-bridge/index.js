/**
 * DSH ↔ 佳递叶思 本地唤醒桥。
 *
 * 只做传输：把佳递叶思角色发来的文本放进 DSH Session 的 prompt，从而唤醒 DSH。
 * 不走 DSH Web 的 token/cookie，也不使用文件轮询。
 */

import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const inject = ["webServer", "sessionController"];

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        reject(new Error("请求体过大"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function isLoopback(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function readOrCreateToken(path) {
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  mkdirSync(dirname(path), { recursive: true });
  const token = randomBytes(32).toString("base64url");
  writeFileSync(path, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  return token;
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(body);
}

export function apply(ctx, config = {}) {
  const tokenFile = config.tokenFile
    ?? join(process.env.JARDIAS_ROOT ?? process.cwd(), "ui_state", "rsi", "bridge.token");
  const cwd = config.cwd ?? process.env.JARDIAS_ROOT ?? process.cwd();
  const token = readOrCreateToken(tokenFile);

  ctx.effect(() => {
    const webServer = ctx.get("webServer");
    if (!webServer) return () => {};
    return webServer.register({
      kind: "exact",
      path: "/jardias/bridge/wake",
      auth: "anonymous",
      handler: async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { ok: false, error: "只接受 POST" });
          return;
        }
        if (!isLoopback(request.socket?.remoteAddress ?? "")) {
          sendJson(response, 403, { ok: false, error: "只允许 loopback" });
          return;
        }
        if (request.headers["x-jardias-bridge-token"] !== token) {
          sendJson(response, 401, { ok: false, error: "bridge token 无效" });
          return;
        }
        let body;
        try {
          body = JSON.parse(await readBody(request));
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
          return;
        }
        const text = typeof body?.text === "string" ? body.text.trim() : "";
        const source = typeof body?.source === "string" && body.source.trim().length > 0
          ? body.source.trim().slice(0, 40)
          : "佳递叶思";
        if (text.length === 0) {
          sendJson(response, 400, { ok: false, error: "text 不能为空" });
          return;
        }
        const controller = ctx.get("sessionController");
        if (!controller) {
          sendJson(response, 503, { ok: false, error: "DSH sessionController 未就绪" });
          return;
        }
        try {
          const created = await controller.create({ cwd });
          const sessionId = created?.sessionId;
          if (!sessionId) {
            sendJson(response, 502, { ok: false, error: "DSH 没返回 sessionId" });
            return;
          }
          await controller.prompt({
            requestId: randomUUID(),
            sessionId,
            mode: "queue",
            content: [{ type: "text", text: `[来自 ${source} · 外部，不是用户]\n${text}` }],
          }, AbortSignal.timeout(60_000));
          // 等 DSH 真正完成这一轮，把回复带回给调用方；否则只是“投递”，不是通信。
          const waited = await controller.wait(
            { sessionId, timeoutMs: 120_000 },
            AbortSignal.timeout(130_000),
          );
          const records = Array.isArray(waited?.output?.records) ? waited.output.records : [];
          const reply = records
            .map((record) => record?.event)
            .filter((event) => event?.type === "assistant/message")
            .map((event) => (event.data?.message?.content ?? [])
              .filter((part) => part?.type === "text")
              .map((part) => part.text ?? "")
              .join(""))
            .filter((part) => part.trim().length > 0)
            .at(-1) ?? "";
          sendJson(response, 200, { ok: true, sessionId, reply });
        } catch (error) {
          sendJson(response, 502, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    });
  });
}
