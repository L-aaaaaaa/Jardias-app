/**
 * Markdown 渲染入口：语法解析交给 DSH 同款 micromark/mdast，本文件只负责
 * mdast → DOM。脚注仍由轻量预处理抽出，其余 GFM/数学由扩展处理。
 */

import { fromMarkdown } from "mdast-util-from-markdown";
import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { math } from "micromark-extension-math";
import { mathFromMarkdown } from "mdast-util-math";
import katex from "katex";

const FOOTNOTE_MARK = "\uE000";
const PIPE_MARK = "\uE001";
const INLINE_TAGS = new Set([
  "u", "mark", "kbd", "sup", "sub", "b", "i", "s", "small",
  "del", "strong", "em", "span", "code",
]);

let footnoteDefs = new Map();
let footnoteNumbers = new Map();
let footnoteCounter = 0;

function textNode(text) {
  return document.createTextNode(String(text ?? ""));
}

function restorePipes(value) {
  return String(value ?? "").split(PIPE_MARK).join("|");
}

function safeUrl(raw) {
  const value = String(raw ?? "").trim();
  if (value.length === 0) return "";
  if (/^(https?:|mailto:|tel:|#|\/|\.\/|\.\.\/)/i.test(value)) return value;
  return "";
}

function linkNode(href, label, title) {
  const link = document.createElement("a");
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = label;
  if (title) link.title = title;
  return link;
}

function imageNode(src, alt, title) {
  const image = document.createElement("img");
  image.src = src;
  image.alt = alt;
  image.loading = "lazy";
  if (title) image.title = title;
  return image;
}

function codeBlock(language, code) {
  const box = document.createElement("div");
  box.className = "code-block";
  const head = document.createElement("div");
  head.className = "code-head";
  const lang = document.createElement("span");
  lang.textContent = language || "text";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "code-copy";
  copy.textContent = "复制";
  copy.addEventListener("click", () => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code);
      copy.textContent = "已复制";
      setTimeout(() => { copy.textContent = "复制"; }, 1200);
    }
  });
  head.append(lang, copy);
  const pre = document.createElement("pre");
  pre.textContent = code;
  box.append(head, pre);
  return box;
}

function footnoteNumber(label) {
  if (!footnoteDefs.has(label)) return null;
  if (!footnoteNumbers.has(label)) {
    footnoteCounter += 1;
    footnoteNumbers.set(label, footnoteCounter);
  }
  return footnoteNumbers.get(label);
}

function appendTextWithFootnotes(container, value) {
  const text = restorePipes(String(value ?? ""));
  if (!text.includes(FOOTNOTE_MARK)) {
    container.append(textNode(text));
    return;
  }
  const parts = text.split(FOOTNOTE_MARK);
  for (let index = 0; index < parts.length; index += 1) {
    if (index % 2 === 0) {
      if (parts[index]) container.append(textNode(parts[index]));
      continue;
    }
    const number = footnoteNumber(parts[index]);
    if (number === null) {
      container.append(textNode(parts[index]));
      continue;
    }
    const sup = document.createElement("sup");
    sup.className = "footnote-ref";
    const link = document.createElement("a");
    link.href = `#fn-${number}`;
    link.id = `fnref-${number}`;
    link.textContent = String(number);
    sup.append(link);
    container.append(sup);
  }
}

function appendHtml(container, raw, stack) {
  const value = String(raw ?? "").trim();
  if (/^<br\s*\/?>$/i.test(value)) {
    container.append(document.createElement("br"));
    return;
  }
  const open = /^<([a-z][\w-]*)(?:\s[^>]*)?>$/i.exec(value);
  const close = /^<\/([a-z][\w-]*)>$/i.exec(value);
  if (open && INLINE_TAGS.has(open[1].toLowerCase()) && !/\son\w+\s*=/i.test(value)) {
    const tag = open[1].toLowerCase();
    const node = document.createElement(tag);
    container.append(node);
    stack.push({ tag, element: node });
  } else if (close) {
    const tag = close[1].toLowerCase();
    for (let level = stack.length - 1; level > 0; level -= 1) {
      if (stack[level].tag === tag) {
        stack.length = level;
        break;
      }
    }
  } else {
    container.append(textNode(value));
  }
}

function mathNode(value, displayMode) {
  const box = document.createElement(displayMode ? "div" : "span");
  box.className = displayMode ? "math-block" : "math-inline";
  try {
    box.innerHTML = katex.renderToString(String(value ?? ""), {
      displayMode,
      throwOnError: false,
      strict: "ignore",
    });
  } catch {
    box.textContent = restorePipes(value);
  }
  return box;
}

function renderInline(nodes, container, stack = [{ element: container }]) {
  for (const node of nodes ?? []) {
    const top = stack[stack.length - 1].element;
    switch (node.type) {
      case "text":
        appendTextWithFootnotes(top, node.value);
        break;
      case "emphasis": {
        const element = document.createElement("em");
        top.append(element);
        renderInline(node.children, element);
        break;
      }
      case "strong": {
        const element = document.createElement("strong");
        top.append(element);
        renderInline(node.children, element);
        break;
      }
      case "delete": {
        const element = document.createElement("del");
        top.append(element);
        renderInline(node.children, element);
        break;
      }
      case "inlineCode": {
        const code = document.createElement("code");
        code.textContent = restorePipes(node.value);
        top.append(code);
        break;
      }
      case "link": {
        const href = safeUrl(restorePipes(node.url));
        if (!href) {
          appendTextWithFootnotes(top, node.children?.map((child) => child.value ?? "").join("") ?? "");
          break;
        }
        const link = linkNode(href, "", node.title);
        top.append(link);
        renderInline(node.children, link);
        break;
      }
      case "image": {
        const src = safeUrl(restorePipes(node.url));
        if (src) top.append(imageNode(src, node.alt ?? "", node.title));
        else appendTextWithFootnotes(top, `![${node.alt ?? ""}](${node.url ?? ""})`);
        break;
      }
      case "break":
        top.append(document.createElement("br"));
        break;
      case "html":
        appendHtml(top, node.value, stack);
        break;
      case "inlineMath":
        top.append(mathNode(node.value, false));
        break;
      default:
        if (Array.isArray(node.children)) renderInline(node.children, top, stack);
        break;
    }
  }
}

function renderList(node, container) {
  const list = document.createElement(node.ordered ? "ol" : "ul");
  if (node.ordered && typeof node.start === "number" && node.start !== 1) list.start = node.start;
  for (const item of node.children ?? []) {
    const li = document.createElement("li");
    if (node.children?.some((child) => child.checked !== null && child.checked !== undefined)) {
      li.className = "task-item";
      li.setAttribute("data-checked", item.checked === true ? "true" : "false");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.className = "task-checkbox";
      box.checked = item.checked === true;
      box.disabled = true;
      li.append(box);
    }
    renderBlocks(item.children ?? [], li);
    list.append(li);
  }
  container.append(list);
}

function renderTable(node, container) {
  const table = document.createElement("table");
  table.className = "markdown-table";
  const head = node.children?.[0];
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (let index = 0; index < (head?.children?.length ?? 0); index += 1) {
    const cell = document.createElement("th");
    const align = node.align?.[index];
    if (align && align !== "left") cell.className = `align-${align}`;
    renderInline(head.children[index].children, cell);
    headRow.append(cell);
  }
  thead.append(headRow);
  table.append(thead);
  const tbody = document.createElement("tbody");
  for (const row of (node.children ?? []).slice(1)) {
    const tr = document.createElement("tr");
    for (let index = 0; index < (row.children?.length ?? 0); index += 1) {
      const cell = document.createElement("td");
      const align = node.align?.[index];
      if (align && align !== "left") cell.className = `align-${align}`;
      renderInline(row.children[index].children, cell);
      tr.append(cell);
    }
    tbody.append(tr);
  }
  table.append(tbody);
  container.append(table);
}

function renderBlocks(nodes, container) {
  for (const node of nodes ?? []) {
    switch (node.type) {
      case "heading": {
        const tag = `h${Math.min(6, Math.max(1, node.depth ?? 1))}`;
        const heading = document.createElement(tag);
        renderInline(node.children, heading);
        container.append(heading);
        break;
      }
      case "paragraph": {
        const paragraph = document.createElement("p");
        renderInline(node.children, paragraph);
        container.append(paragraph);
        break;
      }
      case "blockquote": {
        const quote = document.createElement("blockquote");
        renderBlocks(node.children, quote);
        container.append(quote);
        break;
      }
      case "list":
        renderList(node, container);
        break;
      case "table":
        renderTable(node, container);
        break;
      case "code":
        container.append(codeBlock(String(node.lang ?? "").split(/\s+/)[0], restorePipes(String(node.value ?? ""))));
        break;
      case "thematicBreak":
        container.append(document.createElement("hr"));
        break;
      case "html": {
        if (/^<br\s*\/?>$/i.test(String(node.value ?? "").trim())) {
          container.append(document.createElement("br"));
        } else {
          const paragraph = document.createElement("p");
          paragraph.textContent = node.value;
          container.append(paragraph);
        }
        break;
      }
      case "math":
        container.append(mathNode(node.value, true));
        break;
      case "definition":
      case "footnoteDefinition":
        break;
      default:
        if (Array.isArray(node.children)) renderBlocks(node.children, container);
        break;
    }
  }
}

function appendFootnotes(container) {
  if (footnoteNumbers.size === 0) return;
  const entries = [...footnoteNumbers.entries()].sort((left, right) => left[1] - right[1]);
  const separator = document.createElement("hr");
  separator.className = "footnotes-sep";
  container.append(separator);
  const section = document.createElement("section");
  section.className = "footnotes";
  const list = document.createElement("ol");
  for (const [label, number] of entries) {
    const item = document.createElement("li");
    item.id = `fn-${number}`;
    item.append(textNode(footnoteDefs.get(label) ?? ""));
    const back = document.createElement("a");
    back.className = "footnote-backref";
    back.href = `#fnref-${number}`;
    back.textContent = "↩";
    item.append(back);
    list.append(item);
  }
  section.append(list);
  container.append(section);
}

function replaceFootnotesOutsideCode(line) {
  let result = "";
  let index = 0;
  while (index < line.length) {
    if (line[index] === "`") {
      let count = 0;
      while (index + count < line.length && line[index + count] === "`") count += 1;
      let end = index + count;
      while (end < line.length) {
        if (line[end] === "`") {
          let close = 0;
          while (end + close < line.length && line[end + close] === "`") close += 1;
          if (close === count) {
            end += close;
            break;
          }
          end += close;
          continue;
        }
        end += 1;
      }
      result += line.slice(index, end);
      index = end;
      continue;
    }
    if (line[index] === "\\" && index + 1 < line.length) {
      result += line.slice(index, index + 2);
      index += 2;
      continue;
    }
    const match = /^\[\^([^\]\s]+)\]/.exec(line.slice(index));
    if (match) {
      result += footnoteDefs.has(match[1])
        ? `${FOOTNOTE_MARK}${match[1]}${FOOTNOTE_MARK}`
        : match[0];
      index += match[0].length;
      continue;
    }
    result += line[index];
    index += 1;
  }
  return result;
}

/** 保护表格里的行内代码/链接目标竖线：GFM 表格会先按 | 切列。 */
function protectPipes(line) {
  let result = "";
  let index = 0;
  while (index < line.length) {
    if (line[index] === "`") {
      let count = 0;
      while (index + count < line.length && line[index + count] === "`") count += 1;
      result += line.slice(index, index + count);
      index += count;
      while (index < line.length) {
        if (line[index] === "`") {
          let close = 0;
          while (index + close < line.length && line[index + close] === "`") close += 1;
          if (close === count) {
            result += line.slice(index, index + close);
            index += close;
            break;
          }
          result += line.slice(index, index + close);
          index += close;
          continue;
        }
        result += line[index] === "|" ? PIPE_MARK : line[index];
        index += 1;
      }
      continue;
    }
    if (line[index] === "]" && line[index + 1] === "(") {
      result += "](";
      index += 2;
      let depth = 1;
      while (index < line.length && depth > 0) {
        const char = line[index];
        if (char === "\\" && index + 1 < line.length) {
          result += line.slice(index, index + 2);
          index += 2;
          continue;
        }
        if (char === "(") depth += 1;
        if (char === ")") depth -= 1;
        result += char === "|" ? PIPE_MARK : char;
        index += 1;
      }
      continue;
    }
    result += line[index];
    index += 1;
  }
  return result;
}

/** markdown-it 的 breaks:true 等价物：段落内换行变成 <br>。 */
function applySoftBreaks(node, inParagraph = false) {
  if (!node || typeof node !== "object") return;
  const paragraph = inParagraph || node.type === "paragraph";
  if (paragraph && node.type === "text" && String(node.value ?? "").includes("\n")) {
    const parts = String(node.value).split("\n");
    const children = [];
    for (let index = 0; index < parts.length; index += 1) {
      if (index > 0) children.push({ type: "break" });
      if (parts[index].length > 0) children.push({ type: "text", value: parts[index] });
    }
    node.type = "softBreakGroup";
    node.children = children;
    delete node.value;
    return;
  }
  for (const child of node.children ?? []) applySoftBreaks(child, paragraph);
}

/** 抽出脚注定义，并只在定义存在时替换正文引用；围栏代码块完全不动。 */
function preprocess(raw) {
  const lines = String(raw ?? "").replace(/\r\n?/g, "\n").split("\n");
  const kinds = new Array(lines.length).fill("text");
  const defs = new Map();
  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (fence) {
      kinds[index] = "fence";
      if (new RegExp("^ {0,3}" + fence.charAt(0) + "{" + fence.length + ",}\\s*$").test(line)) fence = null;
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1];
      kinds[index] = "fence";
      continue;
    }
    const def = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/.exec(line);
    if (def) {
      kinds[index] = "def";
      if (!defs.has(def[1])) defs.set(def[1], def[2]);
    }
  }
  footnoteDefs = defs;
  const text = lines.map((line, index) => {
    if (kinds[index] === "def") return "";
    if (kinds[index] === "fence") return line;
    return protectPipes(replaceFootnotesOutsideCode(line));
  }).join("\n");
  return text;
}

function render(text) {
  const container = document.createElement("div");
  container.className = "markdown";
  footnoteNumbers = new Map();
  footnoteCounter = 0;
  const source = preprocess(text);
  const tree = fromMarkdown(source, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });
  applySoftBreaks(tree);
  renderBlocks(tree.children, container);
  appendFootnotes(container);
  return container;
}

function nodeSignature(node) {
  if (node?.outerHTML) return node.outerHTML;
  return `${node?.tag ?? ""}|${node?.className ?? ""}|${node?.textContent ?? ""}`;
}

function createStreamingRenderer() {
  let previousChildren = [];
  let previousText = null;
  return function renderStreaming(text) {
    const source = String(text ?? "");
    if (source === previousText) {
      const stable = document.createElement("div");
      stable.className = "markdown";
      stable.append(...previousChildren);
      return stable;
    }
    const fresh = render(source);
    const nextChildren = [...fresh.children];
    const merged = [];
    for (let index = 0; index < nextChildren.length; index += 1) {
      const old = previousChildren[index];
      const next = nextChildren[index];
      if (old && nodeSignature(old) === nodeSignature(next)) {
        merged.push(old);
      } else {
        merged.push(...nextChildren.slice(index));
        break;
      }
    }
    fresh.textContent = "";
    fresh.append(...merged);
    previousChildren = merged;
    previousText = source;
    return fresh;
  };
}

window.JardiasMarkdown = { render, createStreamingRenderer };
