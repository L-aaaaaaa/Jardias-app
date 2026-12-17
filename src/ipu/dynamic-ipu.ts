/** 让 IPU 的每次调用都解析当前模型：update_runtime 在同一回合的下一轮即生效。 */

import type { IPU } from "./ipu.ts";

export function createDynamicIPU(resolve: () => IPU | undefined, fallback: IPU): IPU {
  return new Proxy(fallback, {
    get(_target, property) {
      const current = resolve() ?? fallback;
      const value = Reflect.get(current, property, current);
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
}
