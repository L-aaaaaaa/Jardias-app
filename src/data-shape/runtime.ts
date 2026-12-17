/** 运行时参数的公共形状；用于配置、状态块和工具层，避免各写一份。 */

export interface RuntimeSelection {
  provider?: string;
  ipu?: string;
}

export interface RuntimeTunables {
  temperature?: number;
  topP?: number;
  maxIcp?: number;
  thinkingMode?: string;
  reasoningEffort?: string;
  thinkingEnabled?: boolean;
}

/** 可写入角色 runtime.json 的覆盖项。 */
export interface RuntimeOverride extends RuntimeSelection, RuntimeTunables {}
