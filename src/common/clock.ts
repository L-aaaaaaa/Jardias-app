/**
 * 时钟：时间必须可注入，否则测试无法确定性断言。
 */

import { formatDatetime, toEpochSeconds } from "../data-shape/time.ts";

export interface Clock {
  /** 返回 YYYY-MM-DD HH:MM:SS。 */
  now(): string;
}

export function createSystemClock(): Clock {
  return {
    now() {
      return formatDatetime(new Date());
    },
  };
}

/** 每次调用前进固定秒数，用于逐轮推演。 */
export function createSteppingClock(startTime: string, stepSeconds = 1): Clock {
  let current = toEpochSeconds(startTime);
  return {
    now() {
      const text = formatDatetime(new Date(current * 1000));
      current += stepSeconds;
      return text;
    },
  };
}
