/**
 * 模型注册表：配置 → 结构化 ModelProfile。
 *
 * 只做数据解析与查找；不创建网络客户端，也不决定请求参数。
 */

import type { IPUConfigFile, IPUEntry, ProviderEntry } from "../config/ipu-config.ts";
import {
  capabilityLabels,
  normalizeCapabilities,
  supports,
  type CapabilityNeed,
  type ModelCapabilities,
  type ModelLimits,
  type ModelPricing,
  type ModelProfile,
  type ReasoningEffort,
} from "./capabilities.ts";

export interface RegistryModelEntry extends IPUEntry {
  capabilities?: Partial<ModelCapabilities>;
  limits?: ModelLimits;
  pricing?: ModelPricing;
  aliases?: string[];
  displayName?: string;
  reasoningEfforts?: ReasoningEffort[];
}

export interface RegistryProviderEntry extends Omit<ProviderEntry, "ipus"> {
  ipus: Record<string, RegistryModelEntry | string>;
}

export interface RegistryConfig extends Omit<IPUConfigFile, "providers"> {
  providers: RegistryProviderEntry[];
}

export interface ModelRegistry {
  readonly providers: readonly string[];
  profiles(): readonly ModelProfile[];
  list(provider?: string): readonly ModelProfile[];
  get(provider: string, name: string): ModelProfile | undefined;
  /** 按短名、模型 ID 或别名查找；有多个同名时返回第一个并保留 provider。 */
  find(name: string, provider?: string): ModelProfile | undefined;
  /** 找第一个满足全部能力需求的模型；没有则返回 undefined。 */
  select(needs: CapabilityNeed[], provider?: string): ModelProfile | undefined;
  labels(profile: ModelProfile): string[];
}

function modelIdOf(entry: RegistryModelEntry | string): string {
  return typeof entry === "string" ? entry : entry.id;
}

function capabilitiesOf(entry: RegistryModelEntry | string): ModelCapabilities {
  const raw = typeof entry === "string" ? undefined : entry.capabilities;
  const tags = typeof entry === "string" ? [] : entry.caps ?? [];
  return normalizeCapabilities(raw ?? tags);
}

function profileOf(
  provider: string,
  shortName: string,
  entry: RegistryModelEntry | string,
): ModelProfile {
  const model = modelIdOf(entry);
  const record: Partial<RegistryModelEntry> = typeof entry === "string" ? {} : entry;
  return {
    provider,
    name: shortName,
    model,
    aliases: record.aliases ?? [],
    displayName: record.displayName ?? shortName,
    capabilities: capabilitiesOf(entry),
    limits: record.limits ?? {},
    pricing: record.pricing ?? {},
    reasoningEfforts: record.reasoningEfforts ?? [],
    rawTags: record.caps ?? [],
  };
}

export function createModelRegistry(config: RegistryConfig | IPUConfigFile): ModelRegistry {
  const profiles: ModelProfile[] = [];
  for (const provider of config.providers) {
    for (const [shortName, entry] of Object.entries(provider.ipus)) {
      profiles.push(profileOf(provider.name, shortName, entry as RegistryModelEntry | string));
    }
  }
  const providerNames = [...new Set(profiles.map((profile) => profile.provider))];

  const matches = (profile: ModelProfile, name: string): boolean =>
    profile.name === name || profile.model === name || profile.aliases.includes(name);

  return {
    providers: providerNames,
    profiles: () => profiles,
    list(provider) {
      return provider === undefined ? profiles : profiles.filter((profile) => profile.provider === provider);
    },
    get(provider, name) {
      return profiles.find((profile) => profile.provider === provider && matches(profile, name));
    },
    find(name, provider) {
      return profiles.find(
        (profile) => (provider === undefined || profile.provider === provider) && matches(profile, name),
      );
    },
    select(needs, provider) {
      return profiles.find(
        (profile) =>
          (provider === undefined || profile.provider === provider) &&
          needs.every((need) => supports(profile, need)),
      );
    },
    labels: capabilityLabels,
  };
}

/** 配置缺失时给一个保守的 text-only 档案，绝不让未知模型“看起来支持视觉”。 */
export function legacyModelProfile(provider: string, name: string, model: string): ModelProfile {
  return {
    provider,
    name,
    model,
    aliases: [],
    displayName: name,
    capabilities: normalizeCapabilities(),
    limits: {},
    pricing: {},
    reasoningEfforts: [],
    rawTags: [],
  };
}
