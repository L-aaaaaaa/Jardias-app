/**
 * 应用装配：内核 + 插件清单 → 可用的应用。
 *
 * 这里只做装配，不含业务判断。新增能力 = 往清单里加一个插件。
 */

import type { Clock } from "./common/clock.ts";
import type { PyramidPolicy } from "./data-shape/config.ts";
import type { IPU } from "./ipu/ipu.ts";
import { startKernel } from "./kernel/plugin.ts";
import type { Kernel } from "./kernel/plugin.ts";
import { createExperiencePlugin } from "./plugins/experience-plugin.ts";
import type { ExperienceService } from "./plugins/experience-plugin.ts";
import { createIPUPlugin } from "./plugins/ipu-plugin.ts";

export interface ApplicationOptions {
  characterDirectory: string;
  policy: PyramidPolicy;
  ipu: IPU;
  clock: Clock;
}

export interface Application {
  experience: ExperienceService;
  stop(): Promise<void>;
}

export async function createApplication(options: ApplicationOptions): Promise<Application> {
  const kernel: Kernel = await startKernel([
    createIPUPlugin(options.ipu),
    createExperiencePlugin({
      characterDirectory: options.characterDirectory,
      policy: options.policy,
      clock: options.clock,
    }),
  ]);
  const experience = kernel.services.get("experience") as ExperienceService | undefined;
  if (!experience) throw new Error("装配失败：experience 服务未提供");
  return { experience, stop: () => kernel.stop() };
}
