/**
 * 斜杠命令：只做解析与目录，不执行。
 *
 * 执行分两层：`ui` 命令由前端处理（切面板、收起），`server` 命令由 API 处理。
 * 这样插件可以注册自己的命令，壳只负责匹配与分发。
 */

export interface CommandDefinition {
  /** 不带斜杠，例如 help。 */
  name: string;
  description: string;
  usage: string;
  scope: "ui" | "server";
}

export interface ParsedCommand {
  name: string;
  args: string[];
  /** 原始文本（含斜杠），用于回显。 */
  raw: string;
}

export const BUILTIN_COMMANDS: CommandDefinition[] = [
  { name: "help", description: "列出可用命令", usage: "/help", scope: "ui" },
  { name: "model", description: "切换模型或列出可用模型", usage: "/model [provider/ipu]", scope: "server" },
  { name: "export", description: "导出当前角色的历史", usage: "/export [markdown|json]", scope: "server" },
  { name: "clear", description: "清空输入框并收起面板", usage: "/clear", scope: "ui" },
  { name: "skill", description: "加载技能全文", usage: "/skill <name>", scope: "server" },
];

/** 只有以 `/` 开头且命令名非空才算命令；`/` 单独一个字符不算。 */
export function parseCommand(text: string): ParsedCommand | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return undefined;
  const body = trimmed.slice(1).trim();
  if (body.length === 0) return undefined;
  const [name, ...args] = body.split(/\s+/);
  if (!name) return undefined;
  if (!/^[a-z][a-z0-9-]*$/i.test(name)) return undefined;
  return { name: name.toLowerCase(), args, raw: trimmed };
}

export function findCommand(name: string, commands: CommandDefinition[] = BUILTIN_COMMANDS): CommandDefinition | undefined {
  return commands.find((command) => command.name === name);
}
