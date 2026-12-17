/**
 * 上下文审计脚本：读磁盘上的 experience.md 与 calls.jsonl，回答三个问题——
 *   1. 文档和上次真实请求是不是同一份（有没有旁路/漂移）？
 *   2. 两次请求之间哪一块变了？
 *   3. 缓存命中是否与"前缀块"一致？
 *
 * 用法：
 *   npm run context:audit                # 所有角色
 *   npm run context:audit 测试员1 测试员2  # 指定角色
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { readCallEvents } from "../experience/call-store.ts";
import { attributeCache, compareDocumentToRequest, digestFromMarkdown, parseDocumentStats } from "../experience/context-audit.ts";
import type { ContextDigest } from "../experience/context-frame.ts";

const root = process.env.JARDIAS_CHARACTER_ROOT ?? join(process.cwd(), "character_data");

function characterNames(): string[] {
  const requested = process.argv.slice(2).map((name) => name.trim()).filter((name) => name.length > 0);
  if (requested.length > 0) return requested;
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((entry) => statSync(join(root, entry)).isDirectory())
    .sort();
}

function pad(value: string | number, width: number): string {
  const text = String(value);
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

function printDigest(digest: ContextDigest, indent: string): void {
  for (const block of digest.blocks) {
    console.log(
      `${indent}${pad(block.index, 2)} ${pad(block.role, 9)} ${pad(block.characters.toLocaleString("zh-CN"), 9)} 字  ${block.hash}` +
        (block.mediaParts > 0 ? `  （媒体 ${block.mediaParts}）` : ""),
    );
  }
}

for (const name of characterNames()) {
  const directory = join(root, name);
  const documentPath = join(directory, "experience.md");
  console.log(`\n角色：${name}`);
  if (!existsSync(documentPath)) {
    console.log("  跳过：没有 experience.md");
    continue;
  }

  const markdown = readFileSync(documentPath, "utf8");
  let documentDigest: ContextDigest;
  try {
    documentDigest = digestFromMarkdown(markdown);
  } catch (error) {
    console.log(`  经验文档结构异常：${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  console.log(
    `  正文：${documentDigest.blocks.length} 块 · ${documentDigest.characters.toLocaleString("zh-CN")} 字 · ${documentDigest.totalHash}` +
      (documentDigest.toolCount ? `  （工具 ${documentDigest.toolCount} 个，定义投影为 tools 字段）` : ""),
  );
  printDigest(documentDigest, "    ");

  // 精简预算：哪一块、哪条消息最占地方。
  try {
    const stats = parseDocumentStats(markdown);
    const recentTop = [...stats.recent.messages].sort((left, right) => right.characters - left.characters).slice(0, 3);
    const kinds = new Map<string, number>();
    for (const entry of stats.summaries.entries) kinds.set(entry.kind, (kinds.get(entry.kind) ?? 0) + 1);
    console.log(
      `  精简预算：最近原文 ${stats.recent.count} 条 · ${stats.recent.characters.toLocaleString("zh-CN")} 字；` +
        `摘要 ${stats.summaries.count} 条 · ${stats.summaries.characters.toLocaleString("zh-CN")} 字` +
        (kinds.size > 0 ? `（${[...kinds].map(([kind, count]) => `${kind} ${count}`).join(" / ")}）` : ""),
    );
    for (const message of recentTop) {
      console.log(`    最大原文：[${message.time}] ${message.role} ${message.characters.toLocaleString("zh-CN")} 字`);
    }
    const largestBlock = [...stats.blocks].sort((left, right) => right.characters - left.characters)[0];
    if (largestBlock) {
      console.log(
        `    最占块：块 ${largestBlock.index}（${Math.round(largestBlock.share * 1000) / 10}% · ${largestBlock.characters.toLocaleString("zh-CN")} 字）`,
      );
    }
    if (stats.projectedCharacters > 0) {
      console.log(
        `    工具定义 ${stats.projectedCharacters.toLocaleString("zh-CN")} 字已投影为 tools 字段；` +
          `文档全文 ${stats.documentCharacters.toLocaleString("zh-CN")} 字，正文 ${stats.totalCharacters.toLocaleString("zh-CN")} 字`,
      );
    }
  } catch {
    // 结构异常已经在上面报过，预算能算多少算多少。
  }

  const calls = readCallEvents(directory, 500).filter((event) => event.contextDigest);
  const last = calls.at(-1);
  if (!last) {
    console.log("  上次请求：没有带指纹的记录（旧版本 calls.jsonl 没有 contextDigest）");
    continue;
  }

  console.log(`  上次请求：${last.at} · ${last.contextDigest!.blocks.length} 块 · ${last.contextDigest!.characters.toLocaleString("zh-CN")} 字 · ${last.contextDigest!.totalHash}`);
  const comparison = compareDocumentToRequest(documentDigest, last.contextDigest!);
  console.log(`    文档 ↔ 请求：${comparison.explanation}`);

  const recent = calls.slice(-6);
  if (recent.length < 2) {
    console.log("  缓存归因：只有一次带指纹的请求，还算不出前缀变化");
    continue;
  }
  console.log("  缓存归因：");
  for (let index = 1; index < recent.length; index += 1) {
    const previous = recent[index - 1];
    const current = recent[index];
    const attribution = attributeCache(previous.contextDigest, current.contextDigest!);
    const cached = current.cachedInputTokens.toLocaleString("zh-CN");
    const total = current.inputTokens.toLocaleString("zh-CN");
    console.log(
      `    ${previous.at.slice(11, 19)} → ${current.at.slice(11, 19)}  ${attribution.note}；` +
        `供应商回报命中 ${cached}/${total}`,
    );
  }
}
