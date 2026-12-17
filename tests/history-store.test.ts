import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHistoryStore } from "../src/experience/history-store.ts";

function tempHistoryPath(): string {
  const directory = mkdtempSync(join(tmpdir(), "jardias3-history-"));
  return join(directory, "history.json");
}

test("history 只增：id 自增、追加后可读回", () => {
  const store = createHistoryStore(tempHistoryPath());
  assert.deepEqual(store.readAll(), []);
  const first = store.append({ role: "user", text: "第一句", time: "2026-08-01 10:00:00" });
  const second = store.append({ role: "assistant", text: "第二句", time: "2026-08-01 10:00:30" });
  assert.equal(first.id, 0);
  assert.equal(second.id, 1);
  const readBack = store.readAll();
  assert.equal(readBack.length, 2);
  assert.equal(readBack[1].text, "第二句");
});

test("history 存储只暴露追加、读取与单条正文改写，没有删除接口", () => {
  const store = createHistoryStore(tempHistoryPath());
  const keys = Object.keys(store);
  assert.deepEqual(keys.sort(), ["append", "readAll", "updateText"]);
  assert.equal((store as unknown as Record<string, unknown>).update, undefined);
  assert.equal((store as unknown as Record<string, unknown>).delete, undefined);
});

test("重复打开同一文件继续自增，不覆盖既有条目", () => {
  const filePath = tempHistoryPath();
  createHistoryStore(filePath).append({ role: "user", text: "旧", time: "2026-08-01 10:00:00" });
  const reopened = createHistoryStore(filePath);
  const appended = reopened.append({ role: "user", text: "新", time: "2026-08-01 10:01:00" });
  assert.equal(appended.id, 1);
  assert.equal(reopened.readAll().length, 2);
});
