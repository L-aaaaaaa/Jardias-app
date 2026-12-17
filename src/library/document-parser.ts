/**
 * 文档解析器接口。核心不依赖具体实现；MinerU 只是可选后端。
 */

export interface DocumentParseInput {
  bytes: Buffer;
  mime: string;
  name?: string;
}

export interface ParsedDocument {
  text: string;
  mime: string;
}

export interface DocumentParser {
  readonly name: string;
  parse(input: DocumentParseInput, signal?: AbortSignal): Promise<ParsedDocument>;
}

export interface MineruParserOptions {
  /** file-parse 服务地址，例如 http://127.0.0.1:8003 */
  baseUrl: string;
  apiKey?: string;
  timeoutMilliseconds?: number;
}

export interface MineruCliParserOptions {
  /** mineru-kit 可执行文件。 */
  command: string;
  /** 临时输入/输出目录。 */
  outputDirectory: string;
  tier?: "flash" | "basic" | "standard" | "advanced";
}

/**
 * 本地 MinerU CLI 后端：调用 `mineru-kit parse`，读取生成的 Markdown。
 * 不依赖 HTTP 服务，适合单机。
 */
export function createMineruCliParser(options: MineruCliParserOptions): DocumentParser {
  return {
    name: "mineru-cli",
    async parse(input) {
      const { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { basename, extname, join } = await import("node:path");
      const { spawnSync } = await import("node:child_process");
      const extension = extname(input.name ?? "") || ".bin";
      const workspace = mkdtempSync(join(tmpdir(), "jardias3-mineru-"));
      const source = join(workspace, `${basename(input.name ?? "document", extname(input.name ?? ""))}${extension}`);
      writeFileSync(source, input.bytes);
      mkdirSync(options.outputDirectory, { recursive: true });
      const output = join(workspace, "out");
      const result = spawnSync(
        options.command,
        ["parse", source, "-o", output, "--format", "markdown", "--tier", options.tier ?? "flash"],
        { encoding: "utf8", timeout: 600_000, windowsHide: true },
      );
      if (result.status !== 0) {
        rmSync(workspace, { recursive: true, force: true });
        throw new Error(`MinerU CLI 失败：${(result.stderr ?? "").slice(-500) || result.error?.message || "未知错误"}`);
      }
      function findMarkdown(directory: string): string | undefined {
        for (const name of readdirSync(directory)) {
          const path = join(directory, name);
          if (statSync(path).isDirectory()) {
            const nested = findMarkdown(path);
            if (nested) return nested;
          } else if (name.endsWith(".md")) {
            return path;
          }
        }
        return undefined;
      }
      const markdown = findMarkdown(output);
      if (!markdown) {
        rmSync(workspace, { recursive: true, force: true });
        throw new Error("MinerU 未生成 Markdown");
      }
      const text = readFileSync(markdown, "utf8");
      rmSync(workspace, { recursive: true, force: true });
      return { text, mime: "text/markdown" };
    },
  };
}

/**
 * MinerU 4.x 的同步 file-parse 包装：请求 HTML 输出，直接拿到可读正文。
 * 只用 Node 内置 fetch/FormData/Blob，不引入依赖。
 */
export function createMineruParser(options: MineruParserOptions): DocumentParser {
  const endpoint = `${options.baseUrl.replace(/\/+$/, "")}/v1/file_parse`;
  const timeout = options.timeoutMilliseconds ?? 600_000;
  return {
    name: "mineru",
    async parse(input, signal) {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(input.bytes)], { type: input.mime }), input.name ?? "document");
      form.append("output_formats", "html");
      form.append("wait_timeout", "300");
      const response = await fetch(endpoint, {
        method: "POST",
        headers: options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {},
        body: form,
        signal: signal ? AbortSignal.any([AbortSignal.timeout(timeout), signal]) : AbortSignal.timeout(timeout),
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        throw new Error(`MinerU 解析失败（${response.status}）：${detail}`);
      }
      const mime = response.headers.get("content-type") ?? "text/html";
      if (!mime.includes("text/html")) {
        throw new Error(`MinerU 返回了未支持的格式：${mime}（请配置 output_formats=html）`);
      }
      return { text: await response.text(), mime: "text/html" };
    },
  };
}
