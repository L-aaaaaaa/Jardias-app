/**
 * ipu 插件：提供 `ipu` 服务。
 * 假实现用闭包注入预置响应；真实实现到接入模型时替换本插件即可，调用方不变。
 */

import type { IPU } from "../ipu/ipu.ts";
import type { PluginDefinition } from "../kernel/plugin.ts";

export function createIPUPlugin(ipu: IPU): PluginDefinition {
  return {
    name: "ipu",
    apply(context) {
      context.provide("ipu", ipu);
    },
  };
}
