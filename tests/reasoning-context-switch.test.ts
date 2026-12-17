import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { renderRecentMessage } from "../src/experience/render-experience.ts";
import { createPreferencesStore } from "../src/server/preferences.ts";

test("思考上下文开关：关闭时只渲染正文，打开时把 reasoning 放进块 1", () => {
  const message = {
    role: "assistant" as const,
    text: "最终回答",
    reasoning: "先看工具结果",
    time: "2026-12-13 11:30:00",
  };
  assert.doesNotMatch(renderRecentMessage(message, false), /先看工具结果/);
  const included = renderRecentMessage(message, true);
  assert.match(included, /\[reasoning\]/);
  assert.match(included, /先看工具结果/);
  assert.match(included, /最终回答/);
});

test("偏好：reasoningInContext 可保存，非布尔值拒绝", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias3-reasoning-pref-"));
  const store = createPreferencesStore(join(root, "preferences.json"));
  const saved = store.update({ reasoningInContext: true });
  assert.equal(saved.ok, true);
  if (saved.ok) assert.equal(saved.preferences.reasoningInContext, true);
  const bad = store.update({ reasoningInContext: "yes" });
  assert.equal(bad.ok, false);
});
