/**
 * DSH 插件包（bundle）的公共类型。
 *
 * 这里只描述"包"和"安装记录"，不掺佳递叶思的角色语义；
 * 宿主怎么提供核心服务由 host.ts 负责。
 */

export interface DshClientSection {
  platform?: string;
  immediately?: boolean;
  inject?: string[];
  external?: string[];
  /** 适配层：声明后宿主会把它排在其他插件前面加载。 */
  adapter?: boolean;
}

export interface DshBundleSection {
  patch?: string;
}

export interface DshManifest {
  name: string;
  version: string;
  description?: string;
  type?: string;
  main?: string;
  exports?: Record<string, unknown>;
  files?: string[];
  engines?: { dsh?: string; node?: string };
  dsh?: {
    bundle?: DshBundleSection;
    client?: DshClientSection;
    compatibility?: unknown;
  };
}

export interface PatchRow {
  id: string;
  name: string;
  config?: unknown;
}

export interface InstalledBundle {
  /** 插件包名，例如 dsh-alive 或 @local/demo。 */
  id: string;
  /** 目录安全的短名，用于 URL 与目录。 */
  slug: string;
  version: string;
  description?: string;
  /** 包根目录（含 package.json）。 */
  packageDir: string;
  /** 安装槽目录（packageDir 的父级或更上层），卸载时整目录删除。 */
  directory: string;
  enabled: boolean;
  source: string;
  installedAt: string;
  /** 浏览器半边入口的绝对路径；没有客户端半边时为 null。 */
  clientEntry: string | null;
  /** 服务端半边的入口绝对路径；没有时回退到包根。 */
  serverEntry: string | null;
}

export interface MarketPlugin {
  name: string;
  npm: string;
  version?: string;
  description?: string;
  category?: string;
  capabilities?: string[];
  install?: string;
  page?: string;
  stars?: number;
  downloads?: number;
}

export interface PluginError {
  plugin: string;
  message: string;
}

export interface PluginStatus {
  loaded: number;
  routes: number;
  errors: PluginError[];
}

/** DSH 服务端插件注册的工具形状（只取我们转发需要的字段）。 */
export interface DshToolDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, { type?: string; description?: string; required?: boolean }>;
  execute?: (args: Record<string, unknown>) => unknown;
}
