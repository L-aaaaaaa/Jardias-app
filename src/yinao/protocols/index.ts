/**
 * 协议注册表：模型档案里的 protocol 决定用哪个 wire 适配器。
 *
 * 以后接 Responses / Anthropic 时，只需要在这里注册，不改业务层。
 */

import type { IPU } from "../../ipu/ipu.ts";
import { createopenaiIPU, type openaiIPUOptions } from "./openai-chat.ts";
import { createAnthropicIPU } from "./anthropic.ts";
import { createopenaiResponsesIPU } from "./openai-responses.ts";

export type ProtocolName = "openai-chat" | "openai-responses" | "anthropic";

export function createProtocolIPU(protocol: string, options: openaiIPUOptions): IPU {
  switch (protocol) {
    case "openai-chat":
      return createopenaiIPU(options);
    case "openai-responses":
      return createopenaiResponsesIPU({
        baseUrl: options.baseUrl,
        apiKey: options.apiKey,
        model: options.model,
        ...(options.provider ? { provider: options.provider } : {}),
        ...(options.thinkingMode ? { thinkingMode: options.thinkingMode } : {}),
        ...(options.thinkingEnabled !== undefined ? { thinkingEnabled: options.thinkingEnabled } : {}),
        ...(options.thinkingCanDisable !== undefined ? { thinkingCanDisable: options.thinkingCanDisable } : {}),
        ...(options.serverTools ? { serverTools: options.serverTools } : {}),
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.timeoutMilliseconds !== undefined ? { timeoutMilliseconds: options.timeoutMilliseconds } : {}),
        ...(options.retryAttempts !== undefined ? { retryAttempts: options.retryAttempts } : {}),
      });
    case "anthropic":
      return createAnthropicIPU({
        baseUrl: options.baseUrl,
        apiKey: options.apiKey,
        model: options.model,
        ...(options.provider ? { provider: options.provider } : {}),
        ...(options.thinkingMode ? { thinkingMode: options.thinkingMode } : {}),
        ...(options.thinkingEnabled !== undefined ? { thinkingEnabled: options.thinkingEnabled } : {}),
        ...(options.thinkingCanDisable !== undefined ? { thinkingCanDisable: options.thinkingCanDisable } : {}),
        ...(options.serverTools ? { serverTools: options.serverTools } : {}),
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.timeoutMilliseconds !== undefined ? { timeoutMilliseconds: options.timeoutMilliseconds } : {}),
        ...(options.retryAttempts !== undefined ? { retryAttempts: options.retryAttempts } : {}),
      });
    default:
      throw new Error(`未知的协议: ${protocol}`);
  }
}
