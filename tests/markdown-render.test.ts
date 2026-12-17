/**
 * Markdown 渲染器单测：用最小伪 DOM 真跑 src/server/static/markdown.js。
 *
 * 覆盖 2026-12-12 渲染核查里确认的问题：嵌套列表层级、引用内块级、
 * 缩进围栏、表格对齐、粗斜体/删除线、图片与链接的协议白名单、任务列表、段内换行。
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const ROOT = process.cwd();
const MARKDOWN_PATH = join(ROOT, "src/server/static/markdown.js");
const STYLE_PATH = join(ROOT, "src/server/static/style.css");

function makeElement(tag: string): any {
  const element: any = {
    tag,
    id: "",
    className: "",
    src: "",
    href: "",
    title: "",
    type: "",
    checked: false,
    disabled: false,
    loading: "",
    target: "",
    rel: "",
    alt: "",
    attributes: {} as Record<string, string>,
    style: {},
    children: [] as any[],
    _text: "",
    append(...nodes: any[]) {
      element.children.push(...nodes);
    },
    appendChild(node: any) {
      element.children.push(node);
    },
    addEventListener() {},
    removeEventListener() {},
    setAttribute(name: string, value: string) {
      element.attributes[name] = String(value);
    },
    getAttribute(name: string) {
      return element.attributes[name] ?? null;
    },
  };
  Object.defineProperty(element, "textContent", {
    get() {
      return element.children.map((child: any) => child?.textContent ?? "").join("");
    },
    set(value: string) {
      element._text = String(value);
      element.children.length = 0;
    },
  });
  return element;
}

/** 只读地加载 markdown.js，返回完整 API。 */
function createMarkdownApi(): any {
  const document = {
    createElement: (tag: string) => makeElement(tag),
    createTextNode: (text: string) => ({ tag: "#text", textContent: String(text), children: [] as any[] }),
  };
  const sandbox: any = {
    document,
    window: { document },
    navigator: { clipboard: { writeText: async () => {} } },
    console,
    setTimeout: () => 0,
  };
  vm.createContext(sandbox);
  new vm.Script(readFileSync(MARKDOWN_PATH, "utf8"), { filename: MARKDOWN_PATH }).runInContext(sandbox);
  return sandbox.window.JardiasMarkdown;
}

function createRenderer(): (text: string) => any {
  return createMarkdownApi().render as (text: string) => any;
}

function findAll(node: any, predicate: (node: any) => boolean, out: any[] = []): any[] {
  if (!node || typeof node !== "object") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, out);
  return out;
}

const byTag = (root: any, tag: string) => findAll(root, (node) => node.tag === tag);
const byClass = (root: any, className: string) =>
  findAll(root, (node) => String(node.className ?? "").split(/\s+/).filter(Boolean).includes(className));

/**
 * 只看直接子级。
 *
 * 层级断言必须用它：递归查找会把孙子级同名标签一起数进来
 * （「第二项里的嵌套 ul」内部还有第三层 ul，递归会得到 2），
 * 于是「第二项到底有几层嵌套」就测不出来了。
 */
const directChildren = (node: any, tag: string): any[] =>
  (node?.children ?? []).filter((child: any) => child?.tag === tag);

function textOf(node: any): string {
  if (node === null || node === undefined) return "";
  if (typeof node === "string") return node;
  if (node.tag === "#text") return String(node.textContent ?? "");
  return `${node._text ?? ""}${(node.children ?? []).map(textOf).join("")}`;
}

test("markdown：无序列表保留嵌套层级，不再全部平铺", () => {
  const render = createRenderer();
  const root = render("- 第一项\n- 第二项\n  - 嵌套项 2.1\n  - 嵌套项 2.2\n    - 三层嵌套\n- 第三项");
  const topList = byTag(root, "ul")[0];
  assert.ok(topList, "应有一个 ul");
  const topItems = directChildren(topList, "li");
  assert.equal(topItems.length, 3, "顶层应是三项，嵌套项不能平铺上来");
  const nested = directChildren(topItems[1], "ul");
  assert.equal(nested.length, 1, "第二项的直接子级应有一层嵌套 ul");
  const nestedItems = directChildren(nested[0], "li");
  assert.equal(nestedItems.length, 2, "嵌套层应是两项");
  assert.equal(directChildren(nestedItems[1], "ul").length, 1, "嵌套项 2.2 的直接子级应还有第三层");
  assert.equal(directChildren(topItems[0], "ul").length, 0, "第一项不该有子列表");
  assert.equal(directChildren(topItems[2], "ul").length, 0, "第三项不该有子列表");
  assert.match(textOf(root), /三层嵌套/);
});

test("markdown：有序列表子步骤不跨层累加编号", () => {
  const render = createRenderer();
  const root = render("1. 第一步\n2. 第二步\n   1. 子步骤 2.1\n   2. 子步骤 2.2\n3. 第三步");
  const topList = byTag(root, "ol")[0];
  const topItems = directChildren(topList, "li");
  assert.equal(topItems.length, 3, "顶层三个步骤，子步骤不能挤成第 3、4 项");
  const nested = directChildren(topItems[1], "ol");
  assert.equal(nested.length, 1, "第二步的直接子级应有一层嵌套 ol");
  assert.equal(directChildren(nested[0], "li").length, 2, "嵌套层应是两个子步骤");
  assert.equal(directChildren(topItems[2], "ol").length, 0, "第三步不该有子列表");
});

test("markdown：引用内部递归渲染代码块与表格", () => {
  const render = createRenderer();
  const root = render(
    [
      "> **引用里的代码块**",
      ">",
      "> ```ts",
      "> const a = 1;",
      "> ```",
      ">",
      "> | 引用内 | 表格 |",
      "> |---|---|",
      "> | a | b |",
    ].join("\n"),
  );
  const quote = byTag(root, "blockquote")[0];
  assert.ok(quote, "应有 blockquote");
  assert.equal(byClass(quote, "code-block").length, 1, "引用里的围栏应渲染成代码块");
  assert.equal(byTag(quote, "table").length, 1, "引用里的表格应渲染成 table");
  const text = textOf(quote);
  assert.match(text, /const a = 1;/);
  assert.doesNotMatch(text, /```/, "不应残留围栏字符");
  assert.doesNotMatch(text, /\|\s*---/, "不应残留表格分隔行");
});

test("markdown：引用里的列表保留项目符号", () => {
  const render = createRenderer();
  const root = render("> - 引用里的列表\n> - 第二行");
  const quote = byTag(root, "blockquote")[0];
  assert.ok(quote);
  assert.equal(byTag(quote, "li").length, 2);
});

test("markdown：列表项里缩进三格的围栏也能识别为代码块", () => {
  const render = createRenderer();
  const root = render("1. 有序列表里放代码：\n   ```bash\n   npm run typecheck\n   ```\n2. 下一步");
  const blocks = byClass(root, "code-block");
  assert.equal(blocks.length, 1, "缩进围栏应渲染成代码块，而不是普通段落");
  assert.match(textOf(blocks[0]), /npm run typecheck/);
  assert.doesNotMatch(textOf(root), /```bash/, "不应残留围栏字符");
});

test("markdown：表格分隔行决定列对齐", () => {
  const render = createRenderer();
  const root = render("| 左对齐 | 居中 | 右对齐 |\n|:---|:---:|---:|\n| A | B | 1234 |");
  const table = byTag(root, "table")[0];
  assert.ok(table, "应渲染成 table");
  const headers = byTag(table, "th");
  assert.equal(headers.length, 3);
  assert.ok(!String(headers[0].className).includes("align-"), "左对齐不需要 class");
  assert.equal(headers[1].className, "align-center");
  assert.equal(headers[2].className, "align-right");
  const cells = byTag(table, "td");
  assert.equal(cells[1].className, "align-center");
  assert.equal(cells[2].className, "align-right");
});

test("markdown：粗斜体与删除线不再漏出星号波浪号", () => {
  const render = createRenderer();
  const root = render("***粗斜体*** 与 ~~删除线~~ 与 **粗体** 与 *斜体*");
  assert.equal(byTag(root, "strong").length, 2, "粗斜体 + 粗体各一个 strong");
  assert.equal(byTag(root, "em").length, 2, "粗斜体 + 斜体各一个 em");
  assert.equal(byTag(root, "del").length, 1);
  const text = textOf(root);
  assert.doesNotMatch(text, /\*\*\*/, "不应残留三星号");
  assert.doesNotMatch(text, /~~/, "不应残留双波浪号");
});

test("markdown：图片渲染成 img，并挡掉 javascript: 协议", () => {
  const render = createRenderer();
  const ok = render("![示例图片](https://example.com/a.png \"标题\")");
  const images = byTag(ok, "img");
  assert.equal(images.length, 1);
  assert.equal(images[0].src, "https://example.com/a.png");
  assert.equal(images[0].alt, "示例图片");
  assert.equal(images[0].title, "标题");
  assert.equal(images[0].loading, "lazy");

  const bad = render("![图](javascript:alert(1))");
  assert.equal(byTag(bad, "img").length, 0, "危险协议不应生成 img");
  assert.match(textOf(bad), /!\[图\]/, "原样保留文本");
});

test("markdown：链接、自动链接与协议白名单", () => {
  const render = createRenderer();
  const root = render("[例子](https://example.com \"这是 title\") 与 <https://example.com>");
  const links = byTag(root, "a");
  assert.equal(links.length, 2);
  assert.equal(links[0].href, "https://example.com");
  assert.equal(links[0].target, "_blank");
  assert.equal(links[0].rel, "noopener noreferrer");
  assert.equal(links[0].title, "这是 title");
  assert.match(textOf(links[1]), /https:\/\/example\.com/);

  const unsafe = render("[点我](javascript:alert(1)) 与 [原始](data:text/html,x)");
  assert.equal(byTag(unsafe, "a").length, 0, "危险协议不应生成 a");
});

test("markdown：任务列表渲染成 checkbox", () => {
  const render = createRenderer();
  const root = render("- [x] 已完成的事\n- [ ] 未完成的事");
  const boxes = byTag(root, "input");
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0].type, "checkbox");
  assert.equal(boxes[0].checked, true);
  assert.equal(boxes[1].checked, false);
  assert.equal(boxes[0].disabled, true);
  const items = byTag(root, "li");
  assert.equal(items[0].className, "task-item");
  assert.equal(items[0].attributes["data-checked"], "true");
  assert.equal(items[1].attributes["data-checked"], "false");
});

test("markdown：行内 HTML 白名单放行，未知标签当文本", () => {
  const render = createRenderer();
  const root = render("E = mc<sup>2</sup> 与 <kbd>Ctrl</kbd> 与 <mark>高亮</mark> 与 <u>下划线</u>");
  for (const tag of ["sup", "kbd", "mark", "u"]) {
    assert.equal(byTag(root, tag).length, 1, `${tag} 应渲染成元素`);
  }
  const raw = render('<div style="padding:8px">原样</div>');
  // render() 返回的根容器本身就是 <div class="markdown">，这里要排除它，只看它造出来的子节点。
  const createdDivs = findAll(raw, (node: any) => node !== raw && node.tag === "div");
  assert.equal(createdDivs.length, 0, "div 不在白名单，不能创建元素");
  assert.match(textOf(raw), /<div style="padding:8px">原样<\/div>/);
  assert.equal(findAll(raw, (node: any) => node !== raw && node.tag === "p").length, 1, "整段应作为一个段落文本");
});

test("markdown：标题分级与段内换行", () => {
  const render = createRenderer();
  const root = render("# 一级\n### 三级\n###### 六级\n\n第一行\n第二行");
  assert.equal(byTag(root, "h1").length, 1);
  assert.equal(byTag(root, "h3").length, 1);
  assert.equal(byTag(root, "h6").length, 1);
  assert.equal(byTag(root, "br").length, 1, "同一段的换行应合成一个 br");
  const paragraphs = byTag(root, "p");
  assert.equal(paragraphs.length, 1, "两行不应拆成两段");
  assert.match(textOf(paragraphs[0]), /第一行.*第二行/);
});

test("markdown：原有能力不回退（行内代码、围栏代码块、分隔线、脚本文本）", () => {
  const render = createRenderer();
  const root = render("行内：`const x = 1;`\n\n```js\nconst a = 1;\n```\n\n***\n\n`<b>不解析</b>`");
  assert.equal(byTag(root, "code").length >= 1, true);
  const blocks = byClass(root, "code-block");
  assert.equal(blocks.length, 1);
  assert.match(textOf(blocks[0]), /const a = 1;/);
  assert.equal(byTag(root, "hr").length, 1);
  // 行内代码里的 HTML 不能被当成标签。
  const inlineCodes = byTag(root, "code").filter((node: any) => textOf(node).includes("<b>"));
  assert.equal(inlineCodes.length, 1);
  assert.equal(byTag(root, "b").length, 0);
});

test("markdown-it：Setext 标题、缩进代码块、无首尾竖线表格", () => {
  const render = createRenderer();
  const setext = render("标题\n====\n\n副标题\n----");
  assert.equal(byTag(setext, "h1").length, 1);
  assert.equal(byTag(setext, "h2").length, 1);

  const blocks = render("段落\n\n    indented code\n    第二行");
  assert.equal(byClass(blocks, "code-block").length, 1);
  assert.match(textOf(byClass(blocks, "code-block")[0]), /indented code/);

  const table = render("a | b\n--- | ---\nc | d");
  assert.equal(byTag(table, "table").length, 1);
  assert.deepEqual(byTag(table, "th").map((node) => textOf(node)), ["a", "b"]);
});

test("markdown-it：有序列表起始编号、下划线斜体、跨行斜体", () => {
  const render = createRenderer();
  const ordered = render("3. 三\n4. 四");
  const list = byTag(ordered, "ol")[0];
  assert.equal(list.start, 3);
  assert.equal(byTag(ordered, "li").length, 2);

  const italic = render("_下划线斜体_ 和 *跨行\n斜体*");
  assert.equal(byTag(italic, "em").length, 2);
  assert.match(textOf(italic), /下划线斜体/);
  assert.match(textOf(italic), /跨行斜体/);
});

test("markdown-it：表格里转义的竖线不再拆错列", () => {
  const render = createRenderer();
  const root = render("| a \\| b | c |\n|---|---|\n| 1 \\| 2 | 3 |");
  const headers = byTag(root, "th");
  assert.equal(headers.length, 2);
  assert.equal(textOf(headers[0]), "a | b");
  assert.equal(textOf(headers[1]), "c");
});

test("markdown-it：链接 URL 内的成对括号完整保留", () => {
  const render = createRenderer();
  const root = render("[wiki](https://en.wikipedia.org/wiki/Foo_(bar))");
  const link = byTag(root, "a")[0];
  assert.ok(link);
  assert.equal(link.href, "https://en.wikipedia.org/wiki/Foo_(bar)");
});

test("样式：标题分级、链接色、任务列表、表格对齐规则已落地", () => {
  const css = readFileSync(STYLE_PATH, "utf8");
  assert.match(css, /\.markdown h6 \{/);
  assert.match(css, /\.markdown h1 \{[\s\S]*?font-size: 21px;/);
  assert.match(css, /\.markdown a \{/);
  assert.match(css, /\.markdown img \{/);
  assert.match(css, /\.markdown li\.task-item \{/);
  assert.match(css, /\.markdown-table th\.align-center,/);
  assert.match(css, /\.markdown-table td\.align-right \{/);
  assert.match(css, /:root\[data-theme="dark"\] \.markdown a \{/);
  assert.match(css, /\.markdown \.task-checkbox \{[\s\S]*?order: -1;/);
  assert.match(css, /\.markdown \.footnotes \{/);
});

test("markdown：脚注渲染成上标编号 + 文末注释区", () => {
  const render = createRenderer();
  const root = render(
    "这句话带一个脚注引用[^1]，还有另一个[^note]。\n\n[^1]: 这是第一个脚注的内容。\n[^note]: 这是命名脚注的内容。",
  );
  const refs = byClass(root, "footnote-ref");
  assert.equal(refs.length, 2, "两个脚注引用都应有上标");
  assert.equal(textOf(refs[0]), "1");
  assert.equal(textOf(refs[1]), "2");
  const section = byClass(root, "footnotes")[0];
  assert.ok(section, "文末应有脚注区");
  const items = byTag(section, "li");
  assert.equal(items.length, 2);
  assert.equal(items[0].id, "fn-1");
  assert.match(textOf(items[0]), /这是第一个脚注的内容。/);
  assert.match(textOf(items[1]), /这是命名脚注的内容。/);
  const text = textOf(root);
  assert.doesNotMatch(text, /\[\^1\]/, "正文不应残留脚注字面量");
  assert.equal(
    byTag(root, "a").filter((node: any) => /^%[0-9A-F]{2}/i.test(String(node.href ?? ""))).length,
    0,
    "不应再出现编码中文的假链接",
  );
});

test("markdown：未定义的脚注引用保持字面量，不产生链接", () => {
  const render = createRenderer();
  const root = render("没有定义的[^missing]。");
  assert.equal(byTag(root, "a").length, 0);
  assert.match(textOf(root), /\[\^missing\]/);
  assert.equal(byClass(root, "footnotes").length, 0, "没有引用到就不该有脚注区");
});

test("markdown：表格单元格里行内代码含竖线不再把表切散", () => {
  const render = createRenderer();
  const root = render("| `a|b` | c |\n|---|---|\n| x | y |");
  const table = byTag(root, "table")[0];
  assert.ok(table, "应仍然是表格，而不是段落");
  const headers = byTag(table, "th");
  assert.equal(headers.length, 2, "应是两列，不是三列");
  assert.equal(textOf(headers[0]), "a|b", "代码里的竖线要还原");
  assert.equal(textOf(headers[1]), "c");
});

test("markdown：表格单元格里链接地址含竖线不再把表切散", () => {
  const render = createRenderer();
  const root = render("| [x](https://e.com/a|b) | y |\n|---|---|\n| 1 | 2 |");
  const table = byTag(root, "table")[0];
  assert.ok(table);
  assert.equal(byTag(table, "th").length, 2);
  const link = byTag(table, "a")[0];
  assert.match(String(link.href), /e\.com\/a(%7C|\|)b/);
});

test("markdown：行内 <br> 渲染成真换行", () => {
  const render = createRenderer();
  const root = render("前文<br>后文");
  assert.equal(byTag(root, "br").length, 1);
  assert.doesNotMatch(textOf(root), /<br>/);
});

test("markdown：流式渲染复用稳定块节点，只替换尾部", () => {
  const api = createMarkdownApi();
  const stream = api.createStreamingRenderer();
  const first = stream("## 标题\n\n第一段\n\n```js\nconst a = 1;\n```");
  const heading = first.children[0];
  const paragraph = first.children[1];
  const code = first.children[2];
  const second = stream("## 标题\n\n第一段\n\n```js\nconst a = 1;\n```\n\n尾巴");
  assert.equal(second.children[0], heading, "标题节点应复用");
  assert.equal(second.children[1], paragraph, "已完成段落应复用");
  assert.equal(second.children[2], code, "代码块节点应复用，不能每帧重挂");
  assert.equal(second.children.length, 4, "只追加尾部新块");
});
