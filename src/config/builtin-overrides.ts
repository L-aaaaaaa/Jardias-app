/**
 * 内置工具白名单：按偏好过滤配置里声明的 builtinTools。
 *
 * 只改内存配置（不写回 ipu_config.json）；ipu 实例是启动时创建的，所以改动重启后生效。
 */

import type { IPUConfigFile } from "./ipu-config.ts";

export function applyBuiltinToolOverride(config: IPUConfigFile, enabled: string[] | undefined): void {
  if (enabled === undefined) return;
  for (const provider of config.providers) {
    for (const entry of Object.values(provider.ipus)) {
      if (typeof entry === "string") continue;
      const declared = entry.capabilities?.builtinTools ?? [];
      entry.capabilities = {
        ...(entry.capabilities ?? {}),
        builtinTools: declared.filter((tool) => enabled.includes(tool)),
      };
    }
  }
}
