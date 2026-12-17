/**
 * Yinao 的进程内插件封装。
 *
 * 内核只认 "yinao" 这个服务名；换实现时替换本插件即可，host 不感知。
 */

import type { PluginDefinition } from "../kernel/plugin.ts";
import { createYinao, type Yinao, type YinaoOptions } from "./runtime.ts";

export const YINAO_SERVICE = "yinao";

export interface YinaoPluginOptions extends YinaoOptions {
  /** 可选：把创建好的实例注入，便于测试或多实例装配。 */
  instance?: Yinao;
}

export function yinaoPlugin(options: YinaoPluginOptions): PluginDefinition {
  return {
    name: "yinao",
    apply(context) {
      const runtime = options.instance ?? createYinao(options);
      context.provide(YINAO_SERVICE, runtime);
      context.onDispose(() => {
        // 当前默认运行时没有网络连接池；保留生命周期钩子，后续适配器接管。
      });
    },
  };
}
