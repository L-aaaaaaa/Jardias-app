/**
 * 网络工具：web_fetch 与 web_search。
 *
 * 两个都是只读工具，但要防住三件事：只允许 http(s)、限制返回体大小、
 * 不把密钥写进结果。搜索需要一个供应商（目前支持 Brave 的 Web Search API），
 * 没配置就明确报错，不假装搜到了。
 */

import type { ToolDefinition } from "./registry.ts";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

const MAX_BODY_BYTES = 500_000;
const DEFAULT_TIMEOUT_MILLISECONDS = 20_000;

export interface WebToolOptions {
  /** 测试注入点；默认全局 fetch。 */
  fetchImpl?: typeof fetch;
  /** 环境变量表，默认 process.env。 */
  environment?: NodeJS.ProcessEnv;
}

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
});
turndown.remove(["script", "style", "noscript", "iframe", "svg", "canvas"]);
turndown.use(gfm);

/** HTML→Markdown 用 DSH 同款 turndown，不再手写去标签。 */
function htmlToMarkdown(html: string): string {
  return turndown.turndown(html).trim();
}

export function createWebTools(options: WebToolOptions = {}): ToolDefinition[] {
  const fetchImpl = options.fetchImpl ?? fetch;
  const environment = options.environment ?? process.env;

  const webFetch: ToolDefinition = {
    name: "web_fetch",
    description: [
      "抓取一个网页并返回可读文本（HTML 会去掉标签）。",
      "",
      "- 只接受 http/https；",
      `- 返回体最多 ${Math.round(MAX_BODY_BYTES / 1000)}KB，超出会截断；`,
      "- 超时 20 秒。",
    ].join("\n"),
    concurrencySafe: true,
    parameters: {
      url: { type: "string", required: true, description: "要抓取的网址" },
    },
    async invoke(_context, args) {
      const raw = String(args.url ?? "").trim();
      let parsed: URL;
      try {
        parsed = new URL(raw);
      } catch {
        return { ok: false, text: `[ERR] 不是合法网址：${raw}` };
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, text: "[ERR] 只支持 http/https。" };
      }
      try {
        const response = await fetchImpl(parsed.toString(), {
          headers: { "user-agent": "Jardias3/0.1 (+web_fetch)" },
          signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MILLISECONDS),
        });
        if (!response.ok) return { ok: false, text: `[ERR] 抓取失败：HTTP ${response.status}` };
        const rawText = (await response.text()).slice(0, MAX_BODY_BYTES);
        const text = /<\/?[a-z][\s\S]*>/i.test(rawText) ? htmlToMarkdown(rawText) : rawText;
        return {
          ok: true,
          text: [`[OK] ${parsed.toString()}`, `  长度: ${text.length} 字符`, "", text.slice(0, 20_000)].join("\n"),
        };
      } catch (error) {
        return { ok: false, text: `[ERR] 抓取失败：${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };

  const webSearch: ToolDefinition = {
    name: "web_search",
    description: [
      "用搜索引擎查资料，返回标题、链接与摘要。",
      "",
      "优先用 `BRAVE_API_KEY`；没有则回退 DeepSeek Anthropic 兼容搜索（需要 `DEEPSEEK_API_KEY`）。",
    ].join("\n"),
    concurrencySafe: true,
    parameters: {
      query: { type: "string", required: true, description: "搜索关键词" },
      count: { type: "number", description: "返回条数，默认 5，最多 10" },
    },
    async invoke(_context, args) {
      const query = String(args.query ?? "").trim();
      if (query.length === 0) return { ok: false, text: "[ERR] query 不能为空。" };
      const count = Math.min(10, Math.max(1, Number(args.count ?? 5)));
      const braveKey = environment.BRAVE_API_KEY;
      if (!braveKey && environment.DEEPSEEK_API_KEY) {
        return deepSeekSearch(query, count, environment);
      }
      if (!braveKey) {
        return {
          ok: false,
          text: "[ERR] 没有配置搜索供应商：设置 BRAVE_API_KEY 或 DEEPSEEK_API_KEY 之后再用 web_search。",
        };
      }
      const apiKey = braveKey;
      const endpoint = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
      try {
        const response = await fetchImpl(endpoint, {
          headers: { accept: "application/json", "x-subscription-token": apiKey },
          signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MILLISECONDS),
        });
        if (!response.ok) return { ok: false, text: `[ERR] 搜索失败：HTTP ${response.status}` };
        const payload = (await response.json()) as {
          web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
        };
        const results = payload.web?.results ?? [];
        if (results.length === 0) return { ok: true, text: `[OK] 没有找到「${query}」的结果。` };
        return {
          ok: true,
          text: [
            `[OK] 找到 ${results.length} 条「${query}」的结果`,
            ...results.map((item, index) => `${index + 1}. ${item.title ?? "(无标题)"}\n   ${item.url ?? ""}\n   ${(item.description ?? "").slice(0, 200)}`),
          ].join("\n"),
        };
      } catch (error) {
        return { ok: false, text: `[ERR] 搜索失败：${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };

  return [webFetch, webSearch];
}

/**
 * DeepSeek 官方搜索走 Anthropic 兼容 Messages API 的原生 `web_search_20250305`
 * 服务端工具；它不在 OpenAI Chat 端点里，所以不能靠改 model 参数得到。
 */
async function deepSeekSearch(
  query: string,
  count: number,
  environment: NodeJS.ProcessEnv,
): Promise<{ ok: boolean; text: string }> {
  const base = (environment.DEEPSEEK_SEARCH_BASE_URL ?? "https://api.deepseek.com/anthropic/v1").replace(/\/+$/, "");
  const apiKey = environment.DEEPSEEK_API_KEY as string;
  try {
    const response = await fetch(`${base}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        authorization: `Bearer ${apiKey}`,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: environment.DEEPSEEK_SEARCH_MODEL ?? "deepseek-v4-flash",
        max_tokens: 4096,
        messages: [{ role: "user", content: [{ type: "text", text: `Search the web for: ${query}` }] }],
        tools: [{ type: "web_search_20250305", name: "web_search", max_uses: Math.min(5, count) }],
        thinking: { type: "disabled" },
      }),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MILLISECONDS),
    });
    const raw = await response.text();
    if (!response.ok) {
      return { ok: false, text: `[ERR] DeepSeek 搜索失败：HTTP ${response.status} ${raw.slice(0, 300)}` };
    }
    let payload: any;
    try { payload = JSON.parse(raw); } catch { return { ok: false, text: "[ERR] DeepSeek 搜索返回非 JSON。" }; }
    const sources: Array<{ title: string; url: string; snippet: string }> = [];
    const seen = new Set<string>();
    for (const block of payload.content ?? []) {
      if (block?.type !== "web_search_tool_result") continue;
      for (const item of block.content ?? []) {
        if (item?.type !== "web_search_result" || !item.url || seen.has(item.url)) continue;
        seen.add(item.url);
        sources.push({
          title: String(item.title ?? item.url),
          url: String(item.url),
          snippet: String(item.snippet ?? "").slice(0, 300),
        });
      }
    }
    if (sources.length === 0) {
      return { ok: false, text: "[ERR] DeepSeek 没有返回 web_search_tool_result；请求可能没有触发原生搜索。" };
    }
    return {
      ok: true,
      text: [
        `[OK] 找到 ${Math.min(sources.length, count)} 条「${query}」的结果（DeepSeek 原生搜索）`,
        ...sources.slice(0, count).map((item, index) => `${index + 1}. ${item.title}\n   ${item.url}\n   ${item.snippet}`),
      ].join("\n"),
    };
  } catch (error) {
    return { ok: false, text: `[ERR] DeepSeek 搜索失败：${error instanceof Error ? error.message : String(error)}` };
  }
}
