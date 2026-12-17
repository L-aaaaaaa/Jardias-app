import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createMineruParser } from "../src/library/document-parser.ts";

test("MinerU 解析器：把文档 POST 到 file-parse 并读取 HTML 结果", async () => {
  let contentType = "";
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    contentType = String(request.headers["content-type"] ?? "");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<h1>外部资料</h1><p>解析结果</p>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const parser = createMineruParser({ baseUrl: `http://127.0.0.1:${port}` });
    const parsed = await parser.parse({
      bytes: Buffer.from("# 原始"),
      mime: "text/markdown",
      name: "note.md",
    });
    assert.match(parsed.text, /解析结果/);
    assert.equal(parsed.mime, "text/html");
    assert.match(contentType, /multipart\/form-data/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
