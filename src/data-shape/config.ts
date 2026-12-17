/**
 * 金字塔策略：每种金字塔的触发与压缩参数。
 * 策略表驱动，禁止在业务流程里硬编码阈值。
 */

export interface PyramidPolicy {
  /** 每多少轮对话触发一次 L1 归档。 */
  triggerRounds: number;
  /** 每层累积多少条触发一次升级。 */
  levelThreshold: number;
  /** 摘要字数上限 / 输入字数；规格要求 ≤ 1/3。 */
  compressionRatio: number;
  /** 金字塔最大层数；到顶后不再升级（顶层会线性累积，属已知缺口）。 */
  maxLevel: number;
}

export const DEFAULT_POLICY: PyramidPolicy = {
  triggerRounds: 20,
  levelThreshold: 20,
  compressionRatio: 0.33,
  maxLevel: 3,
};
