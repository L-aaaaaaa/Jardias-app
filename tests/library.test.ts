import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLibraryStore } from "../src/library/attachment-store.ts";
import { createLibraryTools } from "../src/tool/library-tools.ts";
import type { ToolContext } from "../src/tool/registry.ts";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=";

test("外部资料库：图片按哈希落盘，历史只拿到元信息", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-library-"));
  const store = createLibraryStore(root);
  const first = store.saveImage(PNG, "dot.png");
  const second = store.saveImage(PNG, "again.png");
  assert.equal(first.id, second.id);
  assert.equal(first.mime, "image/png");
  assert.ok(existsSync(first.path));
  assert.ok(existsSync(join(root, "metadata", `${first.id}.json`)));
  const loaded = store.readImage(first.id);
  assert.equal(loaded.mime, "image/png");
  assert.equal(loaded.bytes.length, first.bytes);
  assert.match(store.imageDataUrl(first.id), /^data:image\/png;base64,/);
  assert.throws(() => store.saveImage("not-a-data-url"), /data URL/);
});

test("外部资料库：通用文件落 documents，可按名称检索并读取", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-library-doc-"));
  const store = createLibraryStore(root);
  const dataUrl = `data:text/markdown;base64,${Buffer.from("# 笔记\n\n外部资料").toString("base64")}`;
  const saved = store.save(dataUrl, "笔记.md");
  assert.equal(saved.kind, "file");
  assert.equal(saved.mime, "text/markdown");
  const found = store.list({ query: "笔记" });
  assert.equal(found.length, 1);
  assert.equal(found[0].id, saved.id);
  assert.equal(store.list({ query: "不存在" }).length, 0);
  assert.equal(store.read(saved.id).bytes.toString("utf8"), "# 笔记\n\n外部资料");
});

test("外部资料库：视频落 videos，kind=video", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-library-video-"));
  const store = createLibraryStore(root);
  const saved = store.save("data:video/mp4;base64,AAAA", "clip.mp4");
  assert.equal(saved.kind, "video");
  assert.equal(saved.mime, "video/mp4");
  assert.equal(store.list({ kind: "video" }).length, 1);
  assert.equal(store.read(saved.id).bytes.length, 3);
});

test("library_read：文本直接读，其他二进制交给解析服务", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-library-read-"));
  const store = createLibraryStore(root);
  const text = store.save(`data:text/markdown;base64,${Buffer.from("# 正文\n第一段").toString("base64")}`, "笔记.md");
  const binary = store.save("data:application/pdf;base64,QUJD", "扫描件.pdf");
  const definitions = createLibraryTools({
    library: store,
    parser: {
      name: "假解析器",
      async parse() {
        return { mime: "text/markdown", text: "解析出来的正文" };
      },
    },
  });
  const read = definitions.find((tool) => tool.name === "library_read");
  assert.ok(read);
  const context = { characterName: "测试" } as ToolContext;

  const plain = await read.invoke(context, { id: text.id });
  assert.equal(plain.ok, true);
  assert.match(plain.text, /第一段/);
  assert.doesNotMatch(plain.text, /解析器/, "文本类不该走解析服务");

  const parsed = await read.invoke(context, { id: binary.id });
  assert.equal(parsed.ok, true);
  assert.match(parsed.text, /解析出来的正文/);
  assert.match(parsed.text, /假解析器/);

  const badId = await read.invoke(context, { id: "nope" });
  assert.equal(badId.ok, false);
});

test("library_read：拿不到可读文本时说明缺哪个服务", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-library-notext-"));
  const store = createLibraryStore(root);
  const binary = store.save("data:application/pdf;base64,QUJD", "扫描件.pdf");
  const definitions = createLibraryTools({ library: store });
  const read = definitions.find((tool) => tool.name === "library_read")!;
  const outcome = await read.invoke({ characterName: "测试" } as ToolContext, { id: binary.id });
  assert.equal(outcome.ok, true);
  assert.match(outcome.text, /没有可读文本/);
  assert.match(outcome.text, /MINERU_API_URL/);
});
