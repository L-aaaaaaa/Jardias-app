/**
 * 快捷键表：默认值、归一化、与偏好合并、冲突检测。
 *
 * 归一化只做"同一组合键的写法统一"（Ctrl/cmd/option 等别名、修饰键顺序、大小写），
 * 不做平台判断；`Mod` 表示"Ctrl 或 Cmd"，由前端按平台展开。
 */

export const DEFAULT_SHORTCUTS: Record<string, string> = {
  send: "Mod+Enter",
  close: "Escape",
  focusSearch: "Mod+K",
};

export interface ShortcutTable {
  shortcuts: Record<string, string>;
  /** 归一化失败的覆盖项（保留默认值）。 */
  invalid: Array<{ action: string; value: string }>;
  conflicts: Array<{ combo: string; actions: string[] }>;
}

const MODIFIER_ALIASES: Record<string, string> = {
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  opt: "Alt",
  shift: "Shift",
  meta: "Meta",
  cmd: "Meta",
  command: "Meta",
  mod: "Mod",
};

const KEY_ALIASES: Record<string, string> = {
  esc: "Escape",
  escape: "Escape",
  enter: "Enter",
  return: "Enter",
  space: "Space",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
};

const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Meta", "Mod"];

/** 返回归一化后的组合键；无法识别时返回 undefined。 */
export function normalizeShortcut(value: string): string | undefined {
  const parts = value
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return undefined;
  const rawKey = parts.pop() as string;
  const modifiers = new Set<string>();
  for (const part of parts) {
    const alias = MODIFIER_ALIASES[part.toLowerCase()];
    if (!alias) return undefined;
    modifiers.add(alias);
  }
  const key = KEY_ALIASES[rawKey.toLowerCase()] ?? (rawKey.length === 1 ? rawKey.toUpperCase() : rawKey[0].toUpperCase() + rawKey.slice(1));
  if (key.length === 0) return undefined;
  return [...MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)), key].join("+");
}

/**
 * 默认值 < 覆盖项；覆盖项非法就保留默认并记进 invalid。
 * 冲突按归一化后的组合键分组，返回所有重复项。
 */
export function resolveShortcuts(overrides?: Record<string, string>): ShortcutTable {
  const shortcuts: Record<string, string> = { ...DEFAULT_SHORTCUTS };
  const invalid: ShortcutTable["invalid"] = [];
  for (const [action, value] of Object.entries(overrides ?? {})) {
    const normalized = normalizeShortcut(value);
    if (!normalized) {
      invalid.push({ action, value });
      continue;
    }
    shortcuts[action] = normalized;
  }
  const groups = new Map<string, string[]>();
  for (const [action, combo] of Object.entries(shortcuts)) {
    const list = groups.get(combo) ?? [];
    list.push(action);
    groups.set(combo, list);
  }
  const conflicts = [...groups.entries()]
    .filter(([, actions]) => actions.length > 1)
    .map(([combo, actions]) => ({ combo, actions: [...actions].sort() }));
  return { shortcuts, invalid, conflicts };
}
