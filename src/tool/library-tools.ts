/**
 * 外部资料库工具：角色只查询/读取，不把整本书塞进上下文。
 *
 * 读取只有一条路：`library_read(id)` 按 mime 自己分派——纯文本直接读、Office 走 Python 边车、
 * 其他二进制走可选文档解析服务（MinerU）。以前这三条路是三个工具，模型要先猜该用哪个。
 */

import type { ToolDefinition } from "./registry.ts";
import type { LibraryStore } from "../library/attachment-store.ts";
import type { DocumentParser } from "../library/document-parser.ts";
import { officeTextOf } from "../integrations/office-tools.ts";
import type { OfficeToolOptions } from "../integrations/office-tools.ts";

const TEXT_MIME = new Set(["text/plain", "text/markdown", "application/json", "text/csv"]);

export interface LibraryToolOptions {
  library: LibraryStore;
  parser?: DocumentParser;
  /** Office 转换所需的资料库与预览目录；不传就跳过 Office 分支。 */
  office?: OfficeToolOptions;
}

export function createLibraryTools(options: LibraryToolOptions): ToolDefinition[] {
  const search: ToolDefinition = {
    name: "library_search",
    description: "搜索外部资料库（用户上传的图片/文档）。返回 id、名称、类型、大小；不返回全文。",
    parameters: {
      query: { type: "string", required: false, description: "按名称/类型/id 搜索" },
      kind: { type: "string", required: false, description: "image 或 file" },
      limit: { type: "number", required: false, description: "最多返回条数，默认 20" },
    },
    async invoke(_context, args) {
      const items = options.library.list({
        ...(typeof args.query === "string" ? { query: args.query } : {}),
        ...(args.kind === "image" || args.kind === "file" ? { kind: args.kind } : {}),
        limit: typeof args.limit === "number" ? args.limit : 20,
      });
      if (items.length === 0) return { ok: true, text: "资料库里没有匹配项。" };
      return {
        ok: true,
        text: items
          .map((item) => `${item.id} | ${item.kind} | ${item.name ?? "(未命名)"} | ${item.mime} | ${item.bytes} 字节`)
          .join("\n"),
      };
    },
  };

  const read: ToolDefinition = {
    name: "library_read",
    description: [
      "按 id 读取资料库里的内容，自动按类型分派：纯文本直接读，Office（docx/xlsx/pptx）转成纯文本，其他二进制交给文档解析服务。",
      "都拿不到时返回元信息，并说明缺哪个服务。",
    ].join("\n"),
    parameters: {
      id: { type: "string", required: true, description: "library_search 返回的 id" },
      offset: { type: "number", required: false, description: "字符偏移，默认 0" },
      limit: { type: "number", required: false, description: "最多读取字符数，默认 8000" },
    },
    async invoke(_context, args) {
      const id = typeof args.id === "string" ? args.id : "";
      if (!/^[a-f0-9]{64}$/.test(id)) return { ok: false, text: "id 不合法" };
      const offset = Math.max(0, Number(args.offset ?? 0));
      const limit = Math.min(20000, Math.max(1, Number(args.limit ?? 8000)));
      const slice = (text: string): string => text.slice(offset, offset + limit);
      let file: ReturnType<LibraryStore["read"]>;
      try {
        file = options.library.read(id);
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) };
      }
      const header = `${file.name ?? id}（${file.mime}，${file.bytes.length} 字节）`;
      if (TEXT_MIME.has(file.mime)) {
        return { ok: true, text: `${header}\n\n${slice(file.bytes.toString("utf8"))}` };
      }
      if (options.office) {
        const converted = officeTextOf(options.office, id);
        if (converted !== null) {
          return { ok: true, text: `${header}\n\n${slice(converted) || "（文档没有可读文本）"}` };
        }
      }
      if (options.parser) {
        try {
          const parsed = await options.parser.parse({
            bytes: file.bytes,
            mime: file.mime,
            ...(file.name ? { name: file.name } : {}),
          });
          return { ok: true, text: `${header}\n解析器：${options.parser.name}\n\n${slice(parsed.text)}` };
        } catch (error) {
          return { ok: false, text: error instanceof Error ? error.message : String(error) };
        }
      }
      return {
        ok: true,
        text: [
          `二进制资料：${header}，没有可读文本。`,
          "Office 文档需要 Python 边车，其他格式需要配置文档解析服务（MINERU_API_URL）；",
          "这两者都没配置时，只能用 library_preview 看 Office 预览，或让用户描述内容。",
        ].join("\n"),
      };
    },
  };

  return [search, read];
}
