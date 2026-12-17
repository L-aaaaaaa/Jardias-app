/**
 * Yinao 默认运行时：模型解析 + 实例缓存。
 *
 * 这是“脑”的进程内实现；协议、能力协商、熔断会在后续阶段继续接进来。
 * 当前阶段只做两件事：
 *   - 把配置解析成 ModelProfile；
 *   - 按选择创建/复用 ipu 实例，行为与旧 host.ipuFor 一致。
 */

import type { IPU } from "../ipu/ipu.ts";
import type { IPUConfigFile, ResolvedIPU, ResolvedIPUBundle } from "../config/ipu-config.ts";
import { createIPUFromConfig, resolveIPUSelection } from "../config/ipu-config.ts";
import { createModelRegistry, legacyModelProfile, type ModelRegistry } from "./registry.ts";
import { supports, type CapabilityNeed, type ModelProfile } from "./capabilities.ts";

export interface YinaoOverrides {
  temperature?: number;
  maxTokens?: number;
  thinkingEnabled?: boolean;
  reasoningEffort?: string;
}

export interface YinaoSelection {
  provider: string;
  ipu: string;
}

export interface YinaoResolution {
  ipu: IPU;
  profile: ModelProfile;
  resolved: ResolvedIPU | null;
  reason: string;
}

export interface YinaoOptions {
  config?: IPUConfigFile;
  environment: Record<string, string | undefined>;
  /** 配置缺失/无密钥时使用的回声或测试 ipu。 */
  fallback?: IPU;
  /** 测试注入点；默认 createIPUFromConfig。 */
  createIPU?: (
    config: IPUConfigFile,
    selection: YinaoSelection,
    environment: Record<string, string | undefined>,
    overrides?: YinaoOverrides,
  ) => ResolvedIPUBundle;
}

export interface Yinao {
  readonly registry: ModelRegistry;
  resolve(selection: YinaoSelection, overrides?: YinaoOverrides): YinaoResolution;
  /**
   * 能力协商：优先用指定模型；不满足时在同供应商/全目录里找第一个满足的。
   * 都满足不了就返回原模型，并给出 missing，由调用方决定降级或报错。
   */
  negotiate(
    selection: YinaoSelection,
    needs: CapabilityNeed[],
    overrides?: YinaoOverrides,
  ): YinaoNegotiation;
}

export interface YinaoNegotiation {
  resolution: YinaoResolution;
  fallbackUsed: boolean;
  missing: CapabilityNeed[];
  tried: string[];
}

function cacheKey(selection: YinaoSelection, overrides: YinaoOverrides | undefined): string {
  return [
    selection.provider,
    selection.ipu,
    overrides?.temperature ?? "",
    overrides?.maxTokens ?? "",
    overrides?.thinkingEnabled ?? "",
    overrides?.reasoningEffort ?? "",
  ].join("/");
}

export function createYinao(options: YinaoOptions): Yinao {
  const registry = createModelRegistry(options.config ?? { version: 1, providers: [] });
  const cache = new Map<string, YinaoResolution>();
  const createIPU = options.createIPU ?? createIPUFromConfig;

  return {
    registry,
    resolve(selection, overrides) {
      const key = cacheKey(selection, overrides);
      const cached = cache.get(key);
      if (cached) return cached;

      let resolved: ResolvedIPU | null = null;
      let ipu: IPU | null = null;
      let reason = "";
      if (options.config) {
        try {
          resolved = resolveIPUSelection(options.config, selection, options.environment);
        } catch {
          resolved = null;
        }
        if (resolved) {
          const bundle = createIPU(options.config, selection, options.environment, overrides);
          ipu = bundle.ipu;
          reason = bundle.reason;
        }
      }
      const profile =
        registry.get(selection.provider, selection.ipu) ??
        (resolved ? registry.find(resolved.model, resolved.provider) : undefined) ??
        legacyModelProfile(selection.provider, selection.ipu, resolved?.model ?? selection.ipu);
      const result: YinaoResolution = {
        ipu: ipu ?? options.fallback ?? (() => {
          throw new Error(`没有可用的 ipu：${reason || `${selection.provider}/${selection.ipu}`}`);
        })(),
        profile,
        resolved,
        reason: reason || (ipu ? "" : "使用回退 ipu"),
      };
      cache.set(key, result);
      return result;
    },
    negotiate(selection, needs, overrides) {
      const preferred = this.resolve(selection, overrides);
      if (needs.length === 0) {
        return { resolution: preferred, fallbackUsed: false, missing: [], tried: [selection.ipu] };
      }
      const missing = needs.filter((need) => !supports(preferred.profile, need));
      if (missing.length === 0) {
        return { resolution: preferred, fallbackUsed: false, missing: [], tried: [selection.ipu] };
      }
      const candidates = [
        ...registry.list(selection.provider).filter((profile) => profile.name !== selection.ipu),
        ...registry.profiles().filter((profile) => profile.provider !== selection.provider),
      ];
      const tried = [selection.ipu];
      for (const candidate of candidates) {
        if (tried.includes(candidate.name)) continue;
        tried.push(candidate.name);
        if (!needs.every((need) => supports(candidate, need))) continue;
        try {
          const resolution = this.resolve({ provider: candidate.provider, ipu: candidate.name }, overrides);
          return { resolution, fallbackUsed: true, missing: [], tried };
        } catch {
          // 这个候选没有可用 ipu，继续下一个。
        }
      }
      return { resolution: preferred, fallbackUsed: false, missing, tried };
    },
  };
}
