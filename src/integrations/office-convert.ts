import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

const MIME_KIND: Record<string, string> = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

export function officeKindOf(mime: string): string | undefined {
  return MIME_KIND[mime];
}

export function convertOfficeFile(input: {
  path: string;
  kind: string;
  previewPath: string;
}): { text: string; html: string; path: string } {
  const html = convertWithLibreOffice(input.path, input.previewPath);
  if (html) return { text: stripHtml(html), html, path: input.previewPath };
  return convertWithPython(input);
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function libreOfficeExecutable(): string | undefined {
  const candidates = [
    process.env.LIBREOFFICE_PATH,
    "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
    "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
  ].filter((value): value is string => Boolean(value));
  return candidates.find((path) => existsSync(path));
}

/** 有 LibreOffice 时优先用它转 HTML，并内联本地图片。 */
function convertWithLibreOffice(path: string, previewPath: string): string | undefined {
  const executable = libreOfficeExecutable();
  if (!executable) return undefined;
  const directory = mkdtempSync(join(tmpdir(), "jardias3-office-lo-"));
  try {
    const result = spawnSync(executable, ["--headless", "--convert-to", "html", "--outdir", directory, path], {
      encoding: "utf8",
      timeout: 120_000,
      windowsHide: true,
    });
    if (result.status !== 0) return undefined;
    const file = readdirSync(directory).find((name) => name.endsWith(".html"));
    if (!file) return undefined;
    let html = readFileSync(join(directory, file), "utf8");
    html = html.replace(/src="([^"]+)"/g, (match, source: string) => {
      if (/^(https?:|data:)/.test(source)) return match;
      const asset = join(directory, decodeURIComponent(source));
      if (!existsSync(asset)) return match;
      const extension = source.split(".").pop()?.toLowerCase() ?? "png";
      const type = extension === "jpg" || extension === "jpeg" ? "image/jpeg" : extension === "gif" ? "image/gif" : "image/png";
      return `src="data:${type};base64,${readFileSync(asset).toString("base64")}"`;
    });
    mkdirSync(dirname(previewPath), { recursive: true });
    writeFileAtomically(previewPath, html);
    return html;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function convertWithPython(input: { path: string; kind: string; previewPath: string }): { text: string; html: string; path: string } {
  const python = process.env.OFFICE_PYTHON ?? "D:\\B\\Python3.10\\python.exe";
  const script = join(process.cwd(), "scripts", "office_bridge.py");
  const result = spawnSync(python, [script], {
    input: `${JSON.stringify({ path: input.path, kind: input.kind })}\n`,
    encoding: "utf8",
    timeout: 120_000,
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error(result.stderr || "Office 解析器退出异常");
  const parsed = JSON.parse((result.stdout ?? "").trim().split(/\r?\n/).pop() ?? "{}") as {
    ok?: boolean;
    text?: string;
    html?: string;
    error?: string;
  };
  if (!parsed.ok) throw new Error(parsed.error ?? "Office 解析失败");
  mkdirSync(dirname(input.previewPath), { recursive: true });
  writeFileAtomically(input.previewPath, parsed.html ?? "");
  return { text: parsed.text ?? "", html: parsed.html ?? "", path: input.previewPath };
}
