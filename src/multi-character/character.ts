/**
 * 角色：目录 + 经验文档服务 + 一个"有新东西待处理"的脏标记。
 *
 * 脏标记不是处理状态，是"视图落后于权威"的渲染提示；
 * 渲染由角色自己的串行区完成，因此不需要跨角色的写锁。
 */

import type { Clock } from "../common/clock.ts";
import type { PyramidPolicy } from "../data-shape/config.ts";
import type { IPU } from "../ipu/ipu.ts";
import type { ExperienceService } from "../plugins/experience-plugin.ts";
import { createExperienceService } from "../plugins/experience-plugin.ts";

export interface Character {
  name: string;
  directory: string;
  systemPrompt: string;
  experience: ExperienceService;
  /** 有新投递但视图尚未重渲染。 */
  dirty: boolean;
}

export interface CharacterOptions {
  name: string;
  directory: string;
  systemPrompt: string;
  policy: PyramidPolicy;
  ipu: IPU;
  clock: Clock;
  topicLevelThreshold?: number;
}

export function createCharacter(options: CharacterOptions): Character {
  const experience = createExperienceService({
    characterDirectory: options.directory,
    policy: options.policy,
    ipu: options.ipu,
    clock: options.clock,
    topicLevelThreshold: options.topicLevelThreshold,
  });
  return {
    name: options.name,
    directory: options.directory,
    systemPrompt: options.systemPrompt,
    experience,
    dirty: false,
  };
}
