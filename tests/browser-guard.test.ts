import assert from "node:assert/strict";
import { test } from "node:test";
import { isRestartClickTarget } from "../src/integrations/browser-tools.ts";

test("浏览器自检护栏：识别重启按钮 id 与中文文本", () => {
  assert.equal(isRestartClickTarget("restart-button", ""), true);
  assert.equal(isRestartClickTarget(undefined, " 重启 "), true);
  assert.equal(isRestartClickTarget("toolbar", "重启"), true);
  assert.equal(isRestartClickTarget("send", "发送"), false);
  assert.equal(isRestartClickTarget(undefined, ""), false);
});
