/**
 * 归因规则表的最小回归。
 * 运行：node --test plugins/builtin-dsh/usage/tools/cache-attribution.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import { applyAttributionOverrides, attributeCacheMisses, firstDigestDiff } from "../cache-attribution.js";

let turn = 0;
function segments(systemLength, historyLength, extra = 1) {
  const list = [
    { role: "system", length: systemLength, hash: `s${systemLength}` },
    { role: "user", length: historyLength, hash: `h${historyLength}` },
  ];
  for (let index = 0; index < extra; index += 1) {
    list.push({ role: "assistant", length: 10, hash: `t${index}-${turn}` });
  }
  return list;
}

function call(at, input, cached, options = {}) {
  turn += 1;
  return {
    id: `c${turn}`,
    turnId: options.turnId ?? `turn-${turn}`,
    at,
    round: options.round ?? 1,
    inputTokens: input,
    cachedInputTokens: cached,
    requestDigest: options.digest ?? segments(4000, 100_000),
  };
}

function only(rows) {
  assert.equal(rows.low.length, 1);
  return rows.low[0];
}

test("第 0 段变化 → 系统提示词变更", () => {
  const result = attributeCacheMisses([
    call("2026-12-14 10:00:00", 100_000, 99_000),
    call("2026-12-14 10:01:00", 100_000, 1_000, { digest: segments(4100, 100_000) }),
  ]);
  const row = only(result);
  assert.equal(row.label, "system-prompt");
  assert.equal(row.red, false);
});

test("超过缓存过期时间且缓存 0 命中 → 缓存过期是唯一归因", () => {
  const result = attributeCacheMisses([
    call("2026-12-14 10:00:00", 100_000, 99_000),
    call("2026-12-14 12:00:00", 100_000, 0, { digest: segments(4100, 100_000) }),
  ]);
  const row = only(result);
  assert.equal(row.label, "cache-expired");
  assert.match(row.reason, /100% 重算/);
  assert.doesNotMatch(row.reason, /共同原因/);
});

test("超过过期阈值但仍有部分缓存命中 → 不算缓存过期", () => {
  const result = attributeCacheMisses([
    call("2026-12-14 10:00:00", 200_000, 199_000),
    call("2026-12-14 12:00:00", 210_000, 195_000, { digest: segments(4000, 205_000) }),
  ]);
  assert.equal(only(result).label, "history-append");
});

test("历史下降超过 5% → 归档", () => {
  const result = attributeCacheMisses([
    call("2026-12-14 10:00:00", 771_229, 760_000, { digest: segments(4000, 771_229) }),
    call("2026-12-14 10:01:00", 595_020, 12_800, { digest: segments(4000, 595_020) }),
  ]);
  const row = only(result);
  assert.equal(row.label, "archive");
  assert.match(row.reason, /22\.8%|归档/);
});

test("历史上升且上次输入仍命中 → 历史追加", () => {
  const result = attributeCacheMisses([
    call("2026-12-14 10:00:00", 200_000, 199_000),
    call("2026-12-14 10:01:00", 210_000, 195_000, { digest: segments(4000, 205_000) }),
  ]);
  assert.equal(only(result).label, "history-append");
});

test("只有尾部变化且上次输入仍命中 → 尾部追加", () => {
  const result = attributeCacheMisses([
    call("2026-12-14 10:00:00", 100_000, 99_000),
    call("2026-12-14 10:00:10", 120_000, 99_000, { round: 2, digest: segments(4000, 100_000, 3) }),
  ]);
  assert.equal(only(result).label, "tail-append");
});

test("历史只涨 0.1% 但缓存几乎全丢 → 红色未知（不静默）", () => {
  const result = attributeCacheMisses([
    call("2026-12-14 10:00:00", 200_000, 199_000),
    call("2026-12-14 10:01:00", 207_535, 8_704, { digest: segments(4000, 200_200) }),
  ]);
  const row = only(result);
  assert.equal(row.label, "unknown");
  assert.equal(row.red, true);
  assert.match(row.reason, /解释不了/);
});

test("相隔超过 1 小时且无段变化 → 缓存过期", () => {
  const same = segments(4000, 100_000);
  const result = attributeCacheMisses([
    call("2026-12-14 08:00:00", 100_000, 99_000, { digest: same }),
    call("2026-12-14 09:30:00", 100_000, 0, { digest: same }),
  ]);
  assert.equal(only(result).label, "cache-expired");
});

test("全文件第一次调用 → 正常冷启动，不标红", () => {
  const result = attributeCacheMisses([call("2026-12-14 10:00:00", 9_320, 0)]);
  const row = only(result);
  assert.equal(row.label, null);
  assert.equal(row.normal, true);
  assert.equal(row.red, false);
});

test("缺 digest 的回合首轮 → 正常；缺 digest 的同回合 r2 → 红色未知", () => {
  const first = call("2026-12-14 10:00:00", 100_000, 99_000);
  const noDigestTurn = call("2026-12-14 10:01:00", 100_000, 0, { digest: undefined });
  noDigestTurn.requestDigest = undefined;
  const noDigestTool = call("2026-12-14 10:01:10", 100_000, 0, { round: 2, turnId: noDigestTurn.turnId, digest: undefined });
  noDigestTool.requestDigest = undefined;
  const result = attributeCacheMisses([first, noDigestTurn, noDigestTool]);
  assert.equal(result.low.length, 2);
  assert.equal(result.low[0].normal, true);
  assert.equal(result.low[1].label, "unknown");
  assert.equal(result.low[1].red, true);
});

test("firstDigestDiff：尾部追加 / 中间变化 / 相同", () => {
  const a = segments(4000, 100_000, 1);
  const b = segments(4000, 100_000, 3);
  assert.equal(firstDigestDiff(a, b).index, 3);
  assert.equal(firstDigestDiff(a, b).kind, "tail");
  const c = segments(4000, 99_000, 1);
  assert.equal(firstDigestDiff(a, c).index, 1);
  assert.equal(firstDigestDiff(a, a), null);
});

test("直觉层调用混在中间：不参与相邻对比，也不产生归因行", () => {
  const same = segments(4000, 100_000);
  const roleBefore = call("2026-12-14 08:00:00", 100_000, 99_000, { digest: same });
  const instinct = {
    id: "turn-instinct-1",
    turnId: "turn-instinct",
    at: "2026-12-14 08:30:00",
    kind: "instinct",
    lane: "instinct",
    capability: "address-gate",
    inputTokens: 300,
    cachedInputTokens: 0,
  };
  const roleAfter = call("2026-12-14 09:30:00", 100_000, 0, { digest: same });
  const result = attributeCacheMisses([roleBefore, instinct, roleAfter]);
  assert.equal(result.total, 2);
  assert.equal(result.low.length, 1);
  assert.equal(result.low[0].id, roleAfter.id);
  assert.equal(result.low[0].label, "cache-expired");
});

test("归因标签配置与人工覆盖：previous 信息、文案与 summary 可重算", () => {
  const first = call("2026-12-14 10:00:00", 200_000, 199_000);
  const second = call("2026-12-14 10:01:00", 207_535, 8_704, { digest: segments(4000, 200_200) });
  const result = attributeCacheMisses([first, second], {
    labels: { unknown: { text: "【人工规则原因】", short: "人工规则原因", tone: "danger" } },
  });
  assert.equal(result.low[0].text, "【人工规则原因】");
  assert.equal(result.low[0].previousId, first.id);
  assert.equal(result.low[0].previousTurnId, first.turnId);
  assert.equal(result.low[0].previousRound, first.round);

  const applied = applyAttributionOverrides(result, {
    [second.id]: {
      label: "custom-model-switch",
      text: "【模型切换】",
      short: "模型切换",
      tone: "warn",
      reason: "复核发现：相邻两次调用的模型不同，缓存本就不共用。",
    },
  });
  assert.equal(applied.low[0].label, "custom-model-switch");
  assert.equal(applied.low[0].text, "【模型切换】");
  assert.equal(applied.low[0].red, false);
  assert.equal(applied.low[0].reason, "复核发现：相邻两次调用的模型不同，缓存本就不共用。");
  assert.equal(applied.summary.byLabel["custom-model-switch"], 1);
  assert.equal(applied.summary.unknown, 0);
});

test("工具定义 hash 变化 → tools-changed（优先于消息段差异）", () => {
  const first = { ...call("2026-12-14 10:00:00", 200_000, 199_000), provider: "deepseek", model: "deepseek-flash", contextDigest: { toolsHash: "tools-a" } };
  const second = { ...call("2026-12-14 10:01:00", 207_535, 8_704, { digest: segments(4000, 200_200) }), provider: "deepseek", model: "deepseek-flash", contextDigest: { toolsHash: "tools-b" } };
  const result = attributeCacheMisses([first, second]);
  const row = only(result);
  assert.equal(row.label, "tools-changed");
  assert.match(row.reason, /常驻工具（tools 字段）hash 不同/);
  assert.match(row.reason, /tools-a/);
});

test("模型/供应商切换 → model-changed", () => {
  const first = { ...call("2026-12-14 10:00:00", 200_000, 199_000), provider: "deepseek", model: "deepseek-flash", contextDigest: { toolsHash: "tools-a" } };
  const second = { ...call("2026-12-14 10:01:00", 207_535, 8_704, { digest: segments(4000, 200_200) }), provider: "minimax", model: "MiniMax-M4", contextDigest: { toolsHash: "tools-a" } };
  const result = attributeCacheMisses([first, second]);
  const row = only(result);
  assert.equal(row.label, "model-changed");
  assert.match(row.reason, /deepseek\/deepseek-flash/);
  assert.match(row.reason, /minimax\/MiniMax-M4/);
});

test("模型参数变化（如温度）→ model-changed，标签为【模型变化】", () => {
  const params = { temperature: 0.7, topP: 0.95, maxIcp: 8192, thinkingMode: "auto", reasoningEffort: "high", thinkingEnabled: false };
  const first = {
    ...call("2026-12-14 10:00:00", 200_000, 199_000),
    provider: "deepseek", model: "deepseek-flash", contextDigest: { toolsHash: "tools-a" },
    modelParams: params,
  };
  const second = {
    ...call("2026-12-14 10:01:00", 207_535, 8_704, { digest: segments(4000, 200_200) }),
    provider: "deepseek", model: "deepseek-flash", contextDigest: { toolsHash: "tools-a" },
    modelParams: { ...params, temperature: 1 },
  };
  const result = attributeCacheMisses([first, second]);
  const row = only(result);
  assert.equal(row.label, "model-changed");
  assert.equal(row.text, "【模型变化】");
  assert.match(row.reason, /temperature: 0\.7 → 1/);
});

test("同回合后几轮被记成切换后的模型时，按该回合第一次调用还原模型", () => {
  const first = {
    ...call("2026-12-14 10:00:00", 100_000, 99_000, { turnId: "turn-A", round: 1 }),
    provider: "deepseek", model: "deepseek-flash", contextDigest: { toolsHash: "tools-a" },
  };
  const second = {
    ...call("2026-12-14 10:00:10", 100_000, 99_500, { turnId: "turn-A", round: 2 }),
    provider: "minimax", model: "MiniMax-M4", contextDigest: { toolsHash: "tools-a" },
  };
  const third = {
    ...call("2026-12-14 10:01:00", 200_000, 1_000, { turnId: "turn-B", round: 1, digest: segments(4000, 200_000) }),
    provider: "minimax", model: "MiniMax-M4", contextDigest: { toolsHash: "tools-a" },
  };
  const result = attributeCacheMisses([first, second, third]);
  const row = only(result);
  assert.equal(row.label, "model-changed");
  assert.match(row.reason, /deepseek\/deepseek-flash/);
  assert.match(row.reason, /minimax\/MiniMax-M4/);
});

test("新记录按轮标记模型：同回合内切换模型也能归因", () => {
  const first = {
    ...call("2026-12-14 10:00:00", 100_000, 99_000, { turnId: "turn-C", round: 1 }),
    provider: "deepseek", model: "deepseek-flash", contextDigest: { toolsHash: "tools-a" }, modelPerRound: true,
  };
  const second = {
    ...call("2026-12-14 10:00:10", 200_000, 1_000, { turnId: "turn-C", round: 2, digest: segments(4000, 200_000) }),
    provider: "minimax", model: "MiniMax-M4", contextDigest: { toolsHash: "tools-a" }, modelPerRound: true,
  };
  const result = attributeCacheMisses([first, second]);
  const row = only(result);
  assert.equal(row.label, "model-changed");
  assert.match(row.reason, /deepseek\/deepseek-flash/);
  assert.match(row.reason, /minimax\/MiniMax-M4/);
});

test("未知归因可覆盖为【手动归因】并重算汇总", () => {
  const result = attributeCacheMisses([
    call("2026-12-14 10:00:00", 200_000, 199_000),
    call("2026-12-14 10:01:00", 207_535, 8_704, { digest: segments(4000, 200_200) }),
  ]);
  const row = only(result);
  assert.equal(row.label, "unknown");
  applyAttributionOverrides(result, {
    [row.id]: { label: "manual", text: "【手动归因】", short: "手动归因", tone: "warn", reason: "人工核对：切换了温度参数" },
  });
  assert.equal(row.label, "manual");
  assert.equal(row.text, "【手动归因】");
  assert.equal(row.red, false);
  assert.equal(result.summary.byLabel.manual, 1);
  assert.equal(result.summary.unknown, 0);
});
