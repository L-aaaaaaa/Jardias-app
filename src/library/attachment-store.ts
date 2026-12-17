/**
 * 外部资料库：图片/文件按内容哈希保存，历史只引用 id。
 *
 * 角色数据只保存人格与记忆；这里保存用户提供的资料。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MessageAttachment } from "../data-shape/message.ts";

const MAX_BYTES = 64 * 1024 * 1024;
const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/x-msvideo": "avi",
  "video/quicktime": "mov",
  "video/x-matroska": "mkv",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/flac": "flac",
  "audio/ogg": "ogg",
  "audio/aac": "aac",
  "audio/opus": "opus",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "application/json": "json",
  "text/csv": "csv",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

export type AttachmentKind = "image" | "video" | "file";

export interface LibraryAttachment extends MessageAttachment {
  path: string;
  kind: AttachmentKind;
  createdAt: string;
}

export interface LibraryListQuery {
  query?: string;
  kind?: AttachmentKind;
  limit?: number;
}

export interface LibraryStore {
  save(dataUrl: string, name?: string): LibraryAttachment;
  saveImage(dataUrl: string, name?: string): LibraryAttachment;
  read(id: string): { mime: string; bytes: Buffer; name?: string; path: string };
  readImage(id: string): { mime: string; bytes: Buffer };
  imageDataUrl(id: string): string;
  list(query?: LibraryListQuery): LibraryAttachment[];
}

function parseDataUrl(dataUrl: string): { mime: string; bytes: Buffer } {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) throw new Error("附件必须是 base64 data URL");
  const mime = match[1];
  if (!EXTENSIONS[mime]) throw new Error(`不支持的附件类型: ${mime}`);
  const bytes = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  if (bytes.length === 0) throw new Error("附件内容为空");
  if (bytes.length > MAX_BYTES) throw new Error("附件超过 64MB 限制");
  return { mime, bytes };
}

function monthKey(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function createLibraryStore(rootDirectory: string): LibraryStore {
  const metadataDirectory = join(rootDirectory, "metadata");
  mkdirSync(metadataDirectory, { recursive: true });

  function metadataPath(id: string): string {
    return join(metadataDirectory, `${id}.json`);
  }

  function readMetadata(id: string): LibraryAttachment | null {
    if (!/^[a-f0-9]{64}$/.test(id)) return null;
    const path = metadataPath(id);
    if (!existsSync(path)) return null;
    try {
      return JSON.parse(readFileSync(path, "utf8")) as LibraryAttachment;
    } catch {
      return null;
    }
  }

  function save(dataUrl: string, name?: string): LibraryAttachment {
    const { mime, bytes } = parseDataUrl(dataUrl);
    const id = createHash("sha256").update(bytes).digest("hex");
    const kind: AttachmentKind = mime.startsWith("image/")
      ? "image"
      : mime.startsWith("video/")
        ? "video"
        : "file";
    const directory = join(
      rootDirectory,
      kind === "image" ? "images" : kind === "video" ? "videos" : "documents",
      monthKey(),
    );
    const path = join(directory, `${id}.${EXTENSIONS[mime]}`);
    mkdirSync(directory, { recursive: true });
    if (!existsSync(path)) writeFileSync(path, bytes);
    const existing = readMetadata(id);
    const attachment: LibraryAttachment = existing ?? {
      id,
      mime,
      bytes: bytes.length,
      ...(name ? { name } : {}),
      path,
      kind,
      createdAt: new Date().toISOString(),
    };
    if (!existsSync(metadataPath(id))) {
      writeFileSync(metadataPath(id), `${JSON.stringify(attachment, null, 2)}\n`, "utf8");
    }
    return attachment;
  }

  function read(id: string): { mime: string; bytes: Buffer; name?: string; path: string } {
    const metadata = readMetadata(id);
    if (!metadata || !existsSync(metadata.path)) throw new Error("附件不存在");
    return {
      mime: metadata.mime,
      bytes: readFileSync(metadata.path),
      path: metadata.path,
      ...(metadata.name ? { name: metadata.name } : {}),
    };
  }

  return {
    save,
    saveImage: save,
    read,
    readImage(id) {
      const file = read(id);
      if (!file.mime.startsWith("image/")) throw new Error("附件不是图片");
      return { mime: file.mime, bytes: file.bytes };
    },
    imageDataUrl(id) {
      const file = read(id);
      if (!file.mime.startsWith("image/")) throw new Error("附件不是图片");
      return `data:${file.mime};base64,${file.bytes.toString("base64")}`;
    },
    list(query) {
      const limit = Math.min(Math.max(query?.limit ?? 50, 1), 200);
      const needle = query?.query?.trim().toLowerCase() ?? "";
      const entries: LibraryAttachment[] = [];
      for (const file of readdirSync(metadataDirectory)) {
        if (!file.endsWith(".json")) continue;
        const metadata = readMetadata(file.slice(0, -5));
        if (!metadata) continue;
        if (query?.kind && metadata.kind !== query.kind) continue;
        if (needle) {
          const haystack = `${metadata.name ?? ""} ${metadata.mime} ${metadata.id}`.toLowerCase();
          if (!haystack.includes(needle)) continue;
        }
        entries.push(metadata);
      }
      return entries
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .slice(0, limit);
    },
  };
}
