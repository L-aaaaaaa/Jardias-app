/**
 * 峰谷时段纯函数的回归。
 * 运行：node --test plugins/builtin-dsh/usage/tools/usage-pricing.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import { hasPeakPricing, peakWindowOf, sanitizePricing } from "../usage-pricing.js";

const PRICING = {
  peak: {
    windows: [["09:00", "12:00"], ["14:00", "18:00"]],
    timeZone: "Asia/Shanghai",
    weekdaysOnly: true,
  },
  holidays: ["2026-10-01", "2026-12-25"],
};

/** 把北京时间（UTC+8）的墙上时间换成毫秒，便于构造边界用例。 */
function beijingMs(year, month, day, hour, minute = 0) {
  return Date.UTC(year, month - 1, day, hour - 8, minute);
}

test("工作日高峰窗口内为 peak，边界按左闭右开", () => {
  // 2026-12-14 是周一。
  assert.equal(peakWindowOf(beijingMs(2026, 12, 14, 9, 0), PRICING), "peak");
  assert.equal(peakWindowOf(beijingMs(2026, 12, 14, 11, 59), PRICING), "peak");
  assert.equal(peakWindowOf(beijingMs(2026, 12, 14, 12, 0), PRICING), "offPeak");
  assert.equal(peakWindowOf(beijingMs(2026, 12, 14, 13, 59), PRICING), "offPeak");
  assert.equal(peakWindowOf(beijingMs(2026, 12, 14, 14, 0), PRICING), "peak");
  assert.equal(peakWindowOf(beijingMs(2026, 12, 14, 17, 59), PRICING), "peak");
  assert.equal(peakWindowOf(beijingMs(2026, 12, 14, 18, 0), PRICING), "offPeak");
});

test("周末默认全天 offPeak；weekdaysOnly=false 时按窗口判段", () => {
  // 2026-12-19 是周六。
  assert.equal(peakWindowOf(beijingMs(2026, 12, 19, 10, 0), PRICING), "offPeak");
  const daily = { ...PRICING, peak: { ...PRICING.peak, weekdaysOnly: false } };
  assert.equal(peakWindowOf(beijingMs(2026, 12, 19, 10, 0), daily), "peak");
});

test("holidays 里的日期即使是工作日窗口内也算 offPeak", () => {
  // 2026-12-25 是周五，且列在 holidays 里。
  assert.equal(peakWindowOf(beijingMs(2026, 12, 25, 10, 0), PRICING), "offPeak");
});

test("sanitizePricing 只保留峰谷元数据，不泄露价目 / 汇率 / 备注", () => {
  const meta = sanitizePricing({
    currency: "CNY",
    usdPerCny: 0.139,
    note: "secret-ish",
    peak: {
      windows: [["09:00", "12:00"]],
      timeZone: "Asia/Shanghai",
      weekdaysOnly: true,
      note: "不该出现在路由里",
    },
    holidays: ["2026-10-01"],
    models: { "deepseek-flash": { peak: { input: 2 } } },
  });
  assert.deepEqual(meta, {
    peak: { windows: [["09:00", "12:00"]], timeZone: "Asia/Shanghai", weekdaysOnly: true },
    holidays: ["2026-10-01"],
  });
  assert.equal("models" in meta, false);
  assert.equal("usdPerCny" in meta, false);
});

test("sanitizePricing 缺字段时回退到默认北京时间窗口", () => {
  const meta = sanitizePricing({});
  assert.deepEqual(meta.peak.windows, [["09:00", "12:00"], ["14:00", "18:00"]]);
  assert.equal(meta.peak.timeZone, "Asia/Shanghai");
  assert.equal(meta.peak.weekdaysOnly, true);
  assert.deepEqual(meta.holidays, []);
});

test("hasPeakPricing：只有峰谷两档价不同才算峰谷计价；扁平价/缺一侧按固定价", () => {
  assert.equal(hasPeakPricing({
    peak: { input: 2, output: 8 },
    offPeak: { input: 1, output: 4 },
  }), true);
  assert.equal(hasPeakPricing({
    peak: { input: 2, output: 8 },
    offPeak: { input: 2, output: 8 },
  }), false);
  assert.equal(hasPeakPricing({ peak: { input: 2 }, offPeak: {} }), false);
  assert.equal(hasPeakPricing({ input: 2, output: 8 }), false);
  assert.equal(hasPeakPricing(null), false);
});
