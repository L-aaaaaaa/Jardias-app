/**
 * Office 读取/HTML 预览：Python 边车解析 docx/xlsx/pptx。
 *
 * 纯文本读取已经并进 library_read（按 mime 分派），这里只留"生成 HTML 预览"这一个动作。
 */

import { join } from "node:path";
import type { ToolDefinition } from "../tool/registry.ts";
import type { LibraryStore } from "../library/attachment-store.ts";
import { convertOfficeFile, officeKindOf } from "./office-convert.ts";

export interface OfficeToolOptions {
  library?: LibraryStore;
  previewDirectory: string;
}

function convert(options: OfficeToolOptions, id: string): { text: string; html: string; path: string } {
  if (!options.library) throw new Error("资料库未启用");
  const file = options.library.read(id);
  const kind = officeKindOf(file.mime);
  if (!kind) throw new Error(`不是可解析的 Office 文件：${file.mime}`);
  return convertOfficeFile({ path: file.path, kind, previewPath: join(options.previewDirectory, `${id}.html`) });
}

/** 把资料库里的 Office 文档转成纯文本；不是 Office 或没配资料库就返回 null。 */
export function officeTextOf(options: OfficeToolOptions, id: string): string | null {
  if (!options.library) return null;
  try {
    return convert(options, id).text;
  } catch {
    return null;
  }
}

export function createOfficeTools(options: OfficeToolOptions): ToolDefinition[] {
  const preview: ToolDefinition = {
    name: "library_preview",
    description: "把资料库中的 Office 文档转成 HTML 预览文件，返回本地路径（可用 delivery 登记为交付物）。",
    parameters: { id: { type: "string", required: true, description: "资料库 id" } },
    async invoke(_context, args) {
      const id = typeof args.id === "string" ? args.id : "";
      if (!/^[a-f0-9]{64}$/.test(id)) return { ok: false, text: "id 不合法" };
      try {
        const converted = convert(options, id);
        return { ok: true, text: `Office 预览已生成：${converted.path}` };
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };

  return [preview];
}
