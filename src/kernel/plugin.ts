/**
 * 插件内核：按声明式依赖拓扑排序装载，所有副作用登记 disposer，卸载时逆序拆除。
 *
 * 这是"插件化的形状"，不是 DSH 的运行时：
 *   - 只做最低限度的装配与卸载；
 *   - 不承载业务判断，不驱动任何角色。
 */

import type { EventBus } from "./event-bus.ts";
import { createEventBus } from "./event-bus.ts";

export interface PluginContext {
  readonly events: EventBus;
  /** 已校验的插件配置。 */
  readonly config: Record<string, unknown>;
  provide(serviceName: string, service: unknown): void;
  require<T>(serviceName: string): T;
  onDispose(disposer: () => void): void;
}

export interface PluginDefinition {
  name: string;
  /** 声明本插件依赖哪些插件（按名字），内核负责排序。 */
  dependsOn?: string[];
  config?: Record<string, unknown>;
  validate?: (config: Record<string, unknown>) => Record<string, unknown>;
  apply(context: PluginContext): void | Promise<void>;
}

export interface Kernel {
  readonly services: ReadonlyMap<string, unknown>;
  stop(): Promise<void>;
}

function orderByDependencies(definitions: PluginDefinition[]): PluginDefinition[] {
  const byName = new Map<string, PluginDefinition>();
  for (const definition of definitions) {
    if (byName.has(definition.name)) throw new Error(`插件名重复: ${definition.name}`);
    byName.set(definition.name, definition);
  }
  const ordered: PluginDefinition[] = [];
  const state = new Map<string, "visiting" | "done">();
  function visit(name: string): void {
    const definition = byName.get(name);
    if (!definition) throw new Error(`插件依赖不存在: ${name}`);
    const current = state.get(name);
    if (current === "done") return;
    if (current === "visiting") throw new Error(`插件依赖成环: ${name}`);
    state.set(name, "visiting");
    for (const dependency of definition.dependsOn ?? []) visit(dependency);
    state.set(name, "done");
    ordered.push(definition);
  }
  for (const definition of definitions) visit(definition.name);
  return ordered;
}

export async function startKernel(definitions: PluginDefinition[]): Promise<Kernel> {
  const ordered = orderByDependencies(definitions);
  const services = new Map<string, unknown>();
  const events = createEventBus();
  const disposersByPlugin: Array<{ plugin: string; disposers: Array<() => void> }> = [];
  try {
    for (const definition of ordered) {
      const rawConfig = definition.config ?? {};
      const config = definition.validate ? definition.validate(rawConfig) : rawConfig;
      const disposers: Array<() => void> = [];
      const context: PluginContext = {
        events,
        config,
        provide(serviceName, service) {
          services.set(serviceName, service);
        },
        require<T>(serviceName: string): T {
          if (!services.has(serviceName)) throw new Error(`插件 ${definition.name} 依赖的服务未提供: ${serviceName}`);
          return services.get(serviceName) as T;
        },
        onDispose(disposer) {
          disposers.push(disposer);
        },
      };
      await definition.apply(context);
      disposersByPlugin.push({ plugin: definition.name, disposers });
    }
  } catch (error) {
    for (const entry of disposersByPlugin.reverse()) disposeEntry(entry);
    throw error;
  }
  let stopped = false;
  return {
    services,
    async stop() {
      if (stopped) return;
      stopped = true;
      for (const entry of disposersByPlugin.reverse()) disposeEntry(entry);
      services.clear();
    },
  };
}

function disposeEntry(entry: { plugin: string; disposers: Array<() => void> }): void {
  for (const disposer of entry.disposers.reverse()) {
    try {
      disposer();
    } catch (error) {
      console.error(`[kernel] 插件 ${entry.plugin} 卸载失败`, error);
    }
  }
}
