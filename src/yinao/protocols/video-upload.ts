/**
 * 视频素材解析：把本地/内联视频变成 MiniMax 能读的引用。
 *
 * 模型侧读不到 127.0.0.1；data URL 只适合小文件，超过 50MB 的必须走 Files API。
 * 生成素材在平台上 7 天过期，所以缓存必须带到期时间，过期就重传。
 */

import { createHash } from "node:crypto";

export interface VideoResolverOptions {
  /** 供应商 base URL（例如 https://api.minimax.cn/v1 或 .../anthropic）。 */
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  /** 平台素材有效期，默认 7 天。 */
  ttlMilliseconds?: number;
  /** 测试注入点。 */
  now?: () => number;
}

const DEFAULT_TTL_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_MARGIN_MILLISECONDS = 60 * 60 * 1000;

function extensionOf(mime: string): string {
  if (mime === "video/quicktime") return "mov";
  if (mime === "video/x-msvideo") return "avi";
  if (mime === "video/x-matroska") return "mkv";
  return "mp4";
}

function localHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}

/** 内联 data URL 或指向本机的 URL：模型读不到，必须换成 mm_file://。 */
export function needsUpload(url: string): boolean {
  if (url.startsWith("data:video/")) return true;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return localHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function createVideoResolver(options: VideoResolverOptions): (url: string) => Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const ttl = options.ttlMilliseconds ?? DEFAULT_TTL_MILLISECONDS;
  const refreshMargin = Math.min(REFRESH_MARGIN_MILLISECONDS, ttl / 10);
  const expiresAt = (): number => now() + ttl - refreshMargin;
  const cacheByUrl = new Map<string, { reference: string; expiresAt: number }>();
  const cacheByHash = new Map<string, { reference: string; expiresAt: number }>();

  async function readVideo(url: string): Promise<{ bytes: Buffer; mime: string } | undefined> {
    if (url.startsWith("data:video/")) {
      const match = /^data:(video\/[^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(url);
      if (!match) return undefined;
      return { bytes: Buffer.from(match[2].replace(/\s+/g, ""), "base64"), mime: match[1] };
    }
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) return undefined;
      const mime = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
      if (!mime.startsWith("video/")) return undefined;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length === 0 || bytes.length > 512 * 1024 * 1024) return undefined;
      return { bytes, mime };
    } catch {
      return undefined;
    }
  }

  async function upload(video: { bytes: Buffer; mime: string }): Promise<string | undefined> {
    const form = new FormData();
    form.append("purpose", "video_understanding");
    form.append("file", new Blob([new Uint8Array(video.bytes)], { type: video.mime }), `video.${extensionOf(video.mime)}`);
    try {
      const response = await fetchImpl(new URL("/v1/files/upload", options.baseUrl).toString(), {
        method: "POST",
        headers: { authorization: `Bearer ${options.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) return undefined;
      const payload = (await response.json()) as { file?: { file_id?: number | string } };
      if (payload.file?.file_id === undefined) return undefined;
      return `mm_file://${payload.file.file_id}`;
    } catch {
      return undefined;
    }
  }

  return async (url: string) => {
    if (url.startsWith("mm_file://") || !needsUpload(url)) return url;
    const cached = cacheByUrl.get(url);
    if (cached && cached.expiresAt > now()) return cached.reference;
    const video = await readVideo(url);
    if (!video) return url;
    const hash = createHash("sha256").update(video.bytes).digest("hex");
    const byHash = cacheByHash.get(hash);
    if (byHash && byHash.expiresAt > now()) {
      cacheByUrl.set(url, { reference: byHash.reference, expiresAt: byHash.expiresAt });
      return byHash.reference;
    }
    const reference = await upload(video);
    if (!reference) return url;
    cacheByHash.set(hash, { reference, expiresAt: expiresAt() });
    cacheByUrl.set(url, { reference, expiresAt: expiresAt() });
    return reference;
  };
}
