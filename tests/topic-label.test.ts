import assert from "node:assert/strict";
import { test } from "node:test";
import { validateTopicLabel } from "../src/experience/topic-label.ts";

test("合法标签：空白替换为下划线", () => {
  const result = validateTopicLabel("运动 话题");
  assert.deepEqual(result, { label: "运动_话题" });
});

test("非法标签逐条拒绝，且不改名后继续", () => {
  const cases: Array<[unknown, RegExp]> = [
    ["", /不能为空/],
    ["   ", /不能为空/],
    [42, /必须是字符串/],
    ["a/b", /不能包含这些字符/],
    ["a\\b", /不能包含这些字符/],
    ["a:b", /不能包含这些字符/],
    ["a*b", /不能包含这些字符/],
    ["a?b", /不能包含这些字符/],
    ['a"b', /不能包含这些字符/],
    ["a<b", /不能包含这些字符/],
    ["a>b", /不能包含这些字符/],
    ["a|b", /不能包含这些字符/],
    ["第一行\n第二行", /不能包含换行符/],
    [".隐藏", /不能以 . 开头或结尾/],
    ["结尾.", /不能以 . 开头或结尾/],
    ["a".repeat(65), /长度不能超过/],
  ];
  for (const [input, pattern] of cases) {
    const result = validateTopicLabel(input);
    assert.ok("error" in result, `应拒绝: ${String(input)}`);
    assert.match(result.error, pattern);
  }
});

test("长度为 64 的标签可以通过", () => {
  const result = validateTopicLabel("a".repeat(64));
  assert.deepEqual(result, { label: "a".repeat(64) });
});
