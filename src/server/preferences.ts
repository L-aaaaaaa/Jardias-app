/**
 * 全局偏好：壳与插件共用的一份设置，落在 ui_state/preferences.json。
 *
 * 分层解析：内置默认 < 全局文件（后续再加角色级覆盖，不在这里猜）。
 * 写入用原子替换，避免半截文件让下次启动读到坏 JSON。
 */

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export type ThemePreference = "light" | "dark" | "system";
export type LanguagePreference = "zh" | "en" | "ja" | "zh-TW";
export type PermissionPreset = "read-only" | "workspace-write" | "danger";
export type ImageDetailPreference = "low" | "default" | "high";
export type VideoDetailPreference = "low" | "default" | "high";
export type CuaModePreference = "foreground" | "background";

export interface Preferences {
  theme: ThemePreference;
  language: LanguagePreference;
  /** 基础字号，12–24。 */
  fontSize: number;
  defaultProvider?: string;
  defaultIPU?: string;
  reasoningEffort?: string;
  permissionPreset?: PermissionPreset;
  imageDetail?: ImageDetailPreference;
  /** 图片长边像素上限（MiniMax max_long_side_pixel）；不填表示由供应商默认。 */
  imageMaxLongSidePixel?: number;
  videoDetail?: VideoDetailPreference;
  /** 视频抽帧率 0.2–5。 */
  videoFps?: number;
  /** 默认朗读音色。 */
  voiceId?: string;
  /** 朗读语速 0.5–2。 */
  voiceSpeed?: number;
  /** 朗读音量 0.1–10。 */
  voiceVolume?: number;
  /** 思考翻译（可选，默认关）。 */
  thinkingTranslation?: boolean;
  /** 是否把历史里的 reasoning 送进模型上下文（默认关；历史本身始终保留）。 */
  reasoningInContext?: boolean;
  /** 内置工具白名单（如 web_search）；不设置表示沿用配置。 */
  builtinTools?: string[];
  /**
   * 额外允许访问的绝对目录（白名单）。文件工具把它们和工作区同等对待；
   * 只是"能寻址"，写入仍要审批。最多 20 条。
   */
  allowedPaths?: string[];
  /** 快捷键：动作名 → 组合键，例如 send: "Ctrl+Enter"。 */
  shortcuts?: Record<string, string>;
  /** 电脑操作模式：前台可移动真实鼠标键盘；后台只用界面元素、不抢焦点。默认前台。 */
  cuaMode?: CuaModePreference;
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
  language: "zh",
  fontSize: 14,
  imageDetail: "high",
  reasoningInContext: false,
  cuaMode: "foreground",
};

export type PreferencesUpdate =
  | { ok: true; preferences: Preferences }
  | { ok: false; error: string };

export interface PreferencesStore {
  /** 有效偏好：默认 < 全局 < 角色。 */
  read(character?: string): Preferences;
  /** 三层明细，供设置页显示“哪些是本角色覆盖”。 */
  layers(character?: string): PreferencesLayers;
  update(patch: unknown, character?: string): PreferencesUpdate;
  /** 删除覆盖键（回到全局/默认），只对角色层有意义；全局层删除即回默认。 */
  clear(keys: string[], character?: string): PreferencesUpdate;
  path(character?: string): string;
}

export interface PreferencesLayers {
  defaults: Preferences;
  global: Preferences;
  character?: Preferences;
  effective: Preferences;
}

export interface PreferencesStoreOptions {
  /** 角色级覆盖目录（例如 ui_state/character-preferences）；不传就只能改全局。 */
  characterDirectory?: string;
}

const THEMES: ThemePreference[] = ["light", "dark", "system"];
const LANGUAGES: LanguagePreference[] = ["zh", "en", "ja", "zh-TW"];
const PERMISSIONS: PermissionPreset[] = ["read-only", "workspace-write", "danger"];
const IMAGE_DETAILS: ImageDetailPreference[] = ["low", "default", "high"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const KNOWN_KEYS = new Set([
  "theme",
  "language",
  "fontSize",
  "defaultProvider",
  "defaultIPU",
  "reasoningEffort",
  "permissionPreset",
  "imageDetail",
  "imageMaxLongSidePixel",
  "videoDetail",
  "videoFps",
  "voiceId",
  "voiceSpeed",
  "voiceVolume",
  "thinkingTranslation",
  "reasoningInContext",
  "builtinTools",
  "allowedPaths",
  "shortcuts",
  "cuaMode",
]);
const SAFE_CHARACTER_NAME = /^[\w\u4e00-\u9fa5.\- ]+$/;

function safeCharacterName(name: string | undefined): string | undefined {
  if (typeof name !== "string") return undefined;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed === "." || trimmed === "..") return undefined;
  if (!SAFE_CHARACTER_NAME.test(trimmed)) return undefined;
  return trimmed;
}

function isShortcutMap(value: unknown): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > 20) return false;
  return entries.every(
    ([key, item]) => key.length > 0 && key.length <= 40 && typeof item === "string" && item.length > 0 && item.length <= 40,
  );
}

function validatePatch(patch: unknown): { ok: true; value: Partial<Preferences> } | { ok: false; error: string } {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
    return { ok: false, error: "偏好必须是一个对象" };
  }
  const record = patch as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!KNOWN_KEYS.has(key)) return { ok: false, error: `未知的偏好项: ${key}` };
  }
  const value: Partial<Preferences> = {};
  if (record.theme !== undefined) {
    if (!THEMES.includes(record.theme as ThemePreference)) return { ok: false, error: "theme 只能是 light / dark / system" };
    value.theme = record.theme as ThemePreference;
  }
  if (record.language !== undefined) {
    if (!LANGUAGES.includes(record.language as LanguagePreference)) {
      return { ok: false, error: "language 只能是 zh / en / ja / zh-TW" };
    }
    value.language = record.language as LanguagePreference;
  }
  if (record.fontSize !== undefined) {
    const size = Number(record.fontSize);
    if (!Number.isInteger(size) || size < 12 || size > 24) return { ok: false, error: "fontSize 必须是 12–24 的整数" };
    value.fontSize = size;
  }
  if (record.defaultProvider !== undefined) {
    if (typeof record.defaultProvider !== "string" || record.defaultProvider.trim().length === 0) {
      return { ok: false, error: "defaultProvider 必须是非空字符串" };
    }
    value.defaultProvider = record.defaultProvider.trim();
  }
  if (record.defaultIPU !== undefined) {
    if (typeof record.defaultIPU !== "string" || record.defaultIPU.trim().length === 0) {
      return { ok: false, error: "defaultIPU 必须是非空字符串" };
    }
    value.defaultIPU = record.defaultIPU.trim();
  }
  if (record.reasoningEffort !== undefined) {
    if (typeof record.reasoningEffort !== "string" || !EFFORTS.includes(record.reasoningEffort)) {
      return { ok: false, error: `reasoningEffort 只能是 ${EFFORTS.join(" / ")}` };
    }
    value.reasoningEffort = record.reasoningEffort;
  }
  if (record.permissionPreset !== undefined) {
    if (!PERMISSIONS.includes(record.permissionPreset as PermissionPreset)) {
      return { ok: false, error: `permissionPreset 只能是 ${PERMISSIONS.join(" / ")}` };
    }
    value.permissionPreset = record.permissionPreset as PermissionPreset;
  }
  if (record.imageDetail !== undefined) {
    if (!IMAGE_DETAILS.includes(record.imageDetail as ImageDetailPreference)) {
      return { ok: false, error: `imageDetail 只能是 ${IMAGE_DETAILS.join(" / ")}` };
    }
    value.imageDetail = record.imageDetail as ImageDetailPreference;
  }
  if (record.imageMaxLongSidePixel !== undefined) {
    const pixels = Number(record.imageMaxLongSidePixel);
    if (!Number.isInteger(pixels) || pixels < 256 || pixels > 8192) {
      return { ok: false, error: "imageMaxLongSidePixel 必须是 256–8192 的整数" };
    }
    value.imageMaxLongSidePixel = pixels;
  }
  if (record.videoDetail !== undefined) {
    if (!IMAGE_DETAILS.includes(record.videoDetail as VideoDetailPreference)) {
      return { ok: false, error: `videoDetail 只能是 ${IMAGE_DETAILS.join(" / ")}` };
    }
    value.videoDetail = record.videoDetail as VideoDetailPreference;
  }
  if (record.videoFps !== undefined) {
    const fps = Number(record.videoFps);
    if (!Number.isFinite(fps) || fps < 0.2 || fps > 5) return { ok: false, error: "videoFps 必须是 0.2–5 的数字" };
    value.videoFps = fps;
  }
  if (record.voiceId !== undefined) {
    if (typeof record.voiceId !== "string" || record.voiceId.trim().length === 0 || record.voiceId.length > 80) {
      return { ok: false, error: "voiceId 必须是非空字符串（最多 80 字符）" };
    }
    value.voiceId = record.voiceId.trim();
  }
  if (record.voiceSpeed !== undefined) {
    const speed = Number(record.voiceSpeed);
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) return { ok: false, error: "voiceSpeed 必须是 0.5–2 的数字" };
    value.voiceSpeed = speed;
  }
  if (record.voiceVolume !== undefined) {
    const volume = Number(record.voiceVolume);
    if (!Number.isFinite(volume) || volume < 0.1 || volume > 10) return { ok: false, error: "voiceVolume 必须是 0.1–10 的数字" };
    value.voiceVolume = volume;
  }
  if (record.thinkingTranslation !== undefined) {
    if (typeof record.thinkingTranslation !== "boolean") return { ok: false, error: "thinkingTranslation 必须是布尔值" };
    value.thinkingTranslation = record.thinkingTranslation;
  }
  if (record.reasoningInContext !== undefined) {
    if (typeof record.reasoningInContext !== "boolean") return { ok: false, error: "reasoningInContext 必须是布尔值" };
    value.reasoningInContext = record.reasoningInContext;
  }
  if (record.builtinTools !== undefined) {
    if (
      !Array.isArray(record.builtinTools) ||
      record.builtinTools.length > 10 ||
      !record.builtinTools.every((item) => typeof item === "string" && /^[a-z][a-z0-9_-]*$/.test(item))
    ) {
      return { ok: false, error: "builtinTools 必须是内置工具名的字符串数组（最多 10 项）" };
    }
    value.builtinTools = [...new Set(record.builtinTools as string[])];
  }
  if (record.allowedPaths !== undefined) {
    if (!Array.isArray(record.allowedPaths) || record.allowedPaths.length > 20) {
      return { ok: false, error: "allowedPaths 必须是字符串数组（最多 20 条）" };
    }
    const cleaned: string[] = [];
    for (const item of record.allowedPaths) {
      if (typeof item !== "string") return { ok: false, error: "allowedPaths 里只能放字符串" };
      const trimmed = item.trim();
      if (trimmed.length === 0) continue;
      if (trimmed.length > 400) return { ok: false, error: "allowedPaths 的单个路径不能超过 400 字符" };
      if (!isAbsolute(trimmed)) return { ok: false, error: `allowedPaths 只能是绝对路径：${trimmed}` };
      const normalized = resolve(trimmed);
      if (!cleaned.includes(normalized)) cleaned.push(normalized);
    }
    value.allowedPaths = cleaned;
  }
  if (record.shortcuts !== undefined) {
    if (!isShortcutMap(record.shortcuts)) {
      return { ok: false, error: "shortcuts 必须是 动作名 → 组合键 的字符串表（最多 20 项）" };
    }
    value.shortcuts = { ...record.shortcuts };
  }
  if (record.cuaMode !== undefined) {
    if (record.cuaMode !== "foreground" && record.cuaMode !== "background") {
      return { ok: false, error: "cuaMode 只能是 foreground / background" };
    }
    value.cuaMode = record.cuaMode;
  }
  return { ok: true, value };
}

function merge(base: Preferences, patch: Partial<Preferences>): Preferences {
  const merged: Preferences = { ...base, ...patch };
  if (patch.shortcuts !== undefined) merged.shortcuts = { ...patch.shortcuts };
  if (patch.allowedPaths !== undefined) merged.allowedPaths = [...patch.allowedPaths];
  return merged;
}

export function createPreferencesStore(filePath: string, options: PreferencesStoreOptions = {}): PreferencesStore {
  function readStored(target: string): Partial<Preferences> {
    let stored: Partial<Preferences> = {};
    if (existsSync(target)) {
      try {
        const parsed = JSON.parse(readFileSync(target, "utf8")) as unknown;
        const checked = validatePatch(parsed);
        if (checked.ok) stored = checked.value;
      } catch {
        // 文件坏了就用默认值，不让服务起不来。
      }
    }
    return stored;
  }

  function readAt(target: string): Preferences {
    return merge(DEFAULT_PREFERENCES, readStored(target));
  }

  function characterPath(character: string): string {
    return join(options.characterDirectory as string, `${character}.json`);
  }

  function resolveCharacter(character: string | undefined):
    | { ok: true; name?: string }
    | { ok: false; error: string } {
    if (character === undefined) return { ok: true };
    const name = safeCharacterName(character);
    if (!name) return { ok: false, error: "角色名不合法" };
    if (!options.characterDirectory) return { ok: false, error: "角色级偏好未启用" };
    return { ok: true, name };
  }

  function layers(character?: string): PreferencesLayers {
    const globalPreferences = readAt(filePath);
    const resolved = resolveCharacter(character);
    if (!resolved.ok || !resolved.name) {
      return { defaults: DEFAULT_PREFERENCES, global: globalPreferences, effective: globalPreferences };
    }
    const characterPreferences = merge(globalPreferences, readStored(characterPath(resolved.name)));
    return {
      defaults: DEFAULT_PREFERENCES,
      global: globalPreferences,
      character: characterPreferences,
      effective: characterPreferences,
    };
  }

  return {
    read: (character) => layers(character).effective,
    layers,
    update(patch, character) {
      const checked = validatePatch(patch);
      if (!checked.ok) return { ok: false, error: checked.error };
      const resolved = resolveCharacter(character);
      if (!resolved.ok) return { ok: false, error: resolved.error };
      const target = resolved.name ? characterPath(resolved.name) : filePath;
      // 只写覆盖项：默认值不落盘，否则以后改全局不会影响到角色。
      const nextLayer = { ...readStored(target), ...checked.value };
      writeFileAtomically(target, `${JSON.stringify(nextLayer, null, 2)}\n`);
      const effective = resolved.name ? merge(readAt(filePath), nextLayer) : merge(DEFAULT_PREFERENCES, nextLayer);
      return { ok: true, preferences: effective };
    },
    clear(keys, character) {
      if (!Array.isArray(keys) || keys.length === 0) return { ok: false, error: "没有要清除的偏好项" };
      for (const key of keys) {
        if (!KNOWN_KEYS.has(key)) return { ok: false, error: `未知的偏好项: ${key}` };
      }
      const resolved = resolveCharacter(character);
      if (!resolved.ok) return { ok: false, error: resolved.error };
      const target = resolved.name ? characterPath(resolved.name) : filePath;
      const stored = { ...readStored(target) } as Record<string, unknown>;
      for (const key of keys) delete stored[key];
      writeFileAtomically(target, `${JSON.stringify(stored, null, 2)}\n`);
      const effective = resolved.name
        ? merge(readAt(filePath), stored as Partial<Preferences>)
        : merge(DEFAULT_PREFERENCES, stored as Partial<Preferences>);
      return { ok: true, preferences: effective };
    },
    path: (character) => {
      const resolved = resolveCharacter(character);
      return resolved.ok && resolved.name ? characterPath(resolved.name) : filePath;
    },
  };
}
