"""Office 文档读取/HTML 预览边车：输入 JSON，输出 JSON。

支持 docx / xlsx / pptx；不依赖 LibreOffice。
"""

import html
import json
import sys

sys.stdout.reconfigure(encoding="utf-8")


def read_docx(path):
    from docx import Document

    document = Document(path)
    parts = []
    for block in document.element.body:
        tag = block.tag.rsplit("}", 1)[-1]
        if tag == "p":
            from docx.text.paragraph import Paragraph

            text = Paragraph(block, document).text.strip()
            if text:
                parts.append(text)
        elif tag == "tbl":
            from docx.table import Table

            table = Table(block, document)
            rows = []
            for row in table.rows:
                rows.append(" | ".join(cell.text.strip() for cell in row.cells))
            if rows:
                parts.append("\n".join(rows))
    return "\n\n".join(parts)


def read_xlsx(path):
    from openpyxl import load_workbook

    workbook = load_workbook(path, read_only=True, data_only=True)
    sections = []
    for sheet in workbook.worksheets:
        rows = []
        for row in sheet.iter_rows(values_only=True):
            cells = ["" if value is None else str(value) for value in row]
            if any(cells):
                rows.append(" | ".join(cells))
        sections.append(f"# {sheet.title}\n" + "\n".join(rows))
    return "\n\n".join(sections)


def read_pptx(path):
    from pptx import Presentation

    presentation = Presentation(path)
    sections = []
    for index, slide in enumerate(presentation.slides, 1):
        texts = []
        for shape in slide.shapes:
            if hasattr(shape, "text") and shape.text.strip():
                texts.append(shape.text.strip())
        sections.append(f"# Slide {index}\n" + "\n".join(texts))
    return "\n\n".join(sections)


READERS = {
    "docx": read_docx,
    "xlsx": read_xlsx,
    "pptx": read_pptx,
}


def convert(request):
    path = request["path"]
    kind = request["kind"]
    reader = READERS.get(kind)
    if reader is None:
        return {"ok": False, "error": f"不支持的 Office 类型: {kind}"}
    text = reader(path)
    escaped = html.escape(text)
    html_text = (
        "<!doctype html><meta charset='utf-8'>"
        "<style>body{font-family:system-ui,sans-serif;max-width:900px;margin:32px auto;padding:0 20px;line-height:1.7;white-space:pre-wrap}</style>"
        f"<pre>{escaped}</pre>"
    )
    return {"ok": True, "text": text, "html": html_text, "name": path.rsplit("\\", 1)[-1]}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
            result = convert(request)
        except Exception as error:
            result = {"ok": False, "error": str(error)}
        print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
