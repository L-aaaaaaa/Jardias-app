/**
 * DSH 服务端插件的运行层。
 *
 * Cordis 做容器，宿主提供标准服务名额（webServer / tools）；
 * 插件的补丁行决定装哪些服务端半边。浏览器半边由 static/dsh-runtime.js 负责。
 */

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Context } from "@deepseek-ai/cordis";
import { mainEntryOf, readManifest, readPatchRows, resolveInsidePackage } from "./manifest.ts";
import type { BundleStore } from "./store.ts";
import type { DshToolDefinition, InstalledBundle, PatchRow, PluginError, PluginStatus } from "./types.ts";

export interface PluginRoute {
  kind?: "exact" | "prefix";
  path: string;
  handler?: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;
  resource?: (request: Request) => Promise<Response> | Response;
}

interface RouteTable {
  exact: Map<string, PluginRoute>;
  prefix: Map<string, PluginRoute>;
}

export interface PluginHost {
  reload(): Promise<void>;
  handle(request: IncomingMessage, response: ServerResponse): Promise<boolean>;
  list(): InstalledBundle[];
  clientFile(slug: string, relativePath: string): string | null;
  status(): PluginStatus;
  /** 接收服务端半边注册的工具（由宿主转成角色工具）。 */
  setToolSink(sink: ((definition: DshToolDefinition) => void) | null): void;
  stop(): Promise<void>;
}

export interface PluginHostOptions {
  store: BundleStore;
}

interface DisposableFiber {
  dispose(): Promise<void> | void;
}

function routeKind(route: PluginRoute): "exact" | "prefix" {
  return route.kind === "prefix" ? "prefix" : "exact";
}

function normalizePath(value: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("路由缺少 path");
  return value.startsWith("/") ? value.replace(/\/+$/, "") || "/" : `/${value}`;
}

async function readRequestBody(request: IncomingMessage): Promise<Buffer | undefined> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

function resolveDependencyEntry(packageDir: string, name: string): string | null {
  try {
    const require = createRequire(join(packageDir, "package.json"));
    return require.resolve(name);
  } catch {
    // ESM-only 包 require.resolve 会失败，走下面的 node_modules 手动解析。
  }
  const candidate = join(packageDir, "node_modules", ...name.split("/"));
  if (!existsSync(candidate)) return null;
  try {
    const manifest = readManifest(candidate);
    return mainEntryOf(candidate, manifest);
  } catch {
    return null;
  }
}

function entryForRow(bundle: InstalledBundle, row: PatchRow): string | null {
  const manifest = readManifest(bundle.packageDir);
  if (row.name === manifest.name) return mainEntryOf(bundle.packageDir, manifest);
  const fromBundle = resolveDependencyEntry(bundle.packageDir, row.name);
  if (fromBundle !== null) return fromBundle;
  try {
    const require = createRequire(join(process.cwd(), "package.json"));
    return require.resolve(row.name);
  } catch {
    return null;
  }
}

export async function createPluginHost(options: PluginHostOptions): Promise<PluginHost> {
  const store = options.store;
  let root: Context | null = null;
  let routes: RouteTable = { exact: new Map(), prefix: new Map() };
  let fibers: DisposableFiber[] = [];
  let errors: PluginError[] = [];
  let loaded = 0;
  let toolSink: ((definition: DshToolDefinition) => void) | null = null;
  let queue: Promise<void> = Promise.resolve();

  function webServerService() {
    return {
      register(route: PluginRoute) {
        const path = normalizePath(route.path);
        if (typeof route.handler !== "function" && typeof route.resource !== "function") {
          throw new Error(`路由 ${path} 既没有 handler 也没有 resource`);
        }
        const table = routeKind(route) === "exact" ? routes.exact : routes.prefix;
        if (table.has(path)) throw new Error(`路由重复注册：${path}`);
        table.set(path, route);
        return () => {
          table.delete(path);
        };
      },
      registerFallback() {
        throw new Error("插件运行层暂不支持 registerFallback");
      },
      registerUpgrade() {
        throw new Error("插件运行层暂不支持 WebSocket 路由");
      },
      getOrigin() {
        return "";
      },
    };
  }

  function toolsService() {
    return {
      register(definition: DshToolDefinition) {
        if (!definition || typeof definition.name !== "string" || definition.name.length === 0) {
          throw new Error("工具缺少 name");
        }
        toolSink?.(definition);
        return () => undefined;
      },
    };
  }

  async function start(): Promise<void> {
    routes = { exact: new Map(), prefix: new Map() };
    errors = [];
    loaded = 0;
    fibers = [];
    const context = new Context();
    root = context;
    context.provide("webServer", webServerService());
    context.provide("tools", toolsService());
    const stamp = Date.now();
    for (const bundle of store.list()) {
      if (!bundle.enabled) continue;
      try {
        const manifest = readManifest(bundle.packageDir);
        const rows = readPatchRows(bundle.packageDir, manifest);
        for (const row of rows) {
          const entry = entryForRow(bundle, row);
          if (entry === null) {
            errors.push({ plugin: bundle.id, message: `找不到补丁行 ${row.id} 对应的模块：${row.name}` });
            continue;
          }
          try {
            const url = `${pathToFileURL(entry).href}?jardias=${stamp}`;
            const module = (await import(url)) as { apply?: unknown };
            const fiber = await context.plugin(module as never, (row.config ?? {}) as never);
            fibers.push(fiber as DisposableFiber);
            loaded += 1;
          } catch (error) {
            errors.push({ plugin: bundle.id, message: `加载 ${row.name} 失败：${error instanceof Error ? error.message : String(error)}` });
          }
        }
      } catch (error) {
        errors.push({ plugin: bundle.id, message: `读取插件包失败：${error instanceof Error ? error.message : String(error)}` });
      }
    }
  }

  async function stop(): Promise<void> {
    const context = root;
    root = null;
    fibers = [];
    if (context !== null) {
      try {
        await context.fiber.dispose();
      } catch {
        // 已经卸载过就忽略。
      }
    }
  }

  async function restart(): Promise<void> {
    await stop();
    await start();
  }

  function match(pathname: string): PluginRoute | undefined {
    const exact = routes.exact.get(pathname);
    if (exact !== undefined) return exact;
    let best: PluginRoute | undefined;
    for (const [prefix, route] of routes.prefix) {
      if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) continue;
      if (best === undefined || prefix.length > best.path.length) best = route;
    }
    return best;
  }

  return {
    reload() {
      queue = queue.then(restart, restart);
      return queue;
    },
    async handle(request, response) {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
      const route = match(url.pathname);
      if (route === undefined) return false;
      if (typeof route.handler === "function") {
        await route.handler(request, response);
        return true;
      }
      if (typeof route.resource !== "function") return false;
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, { allow: "GET, HEAD" });
        response.end();
        return true;
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (Array.isArray(value)) for (const item of value) headers.append(name, item);
        else if (value !== undefined) headers.set(name, value);
      }
      const body = await readRequestBody(request);
      const webRequest = new Request(url, {
        method: request.method,
        headers,
        ...(body ? { body: new Uint8Array(body) } : {}),
      });
      const webResponse = await route.resource(webRequest);
      const responseHeaders: Record<string, string> = {};
      webResponse.headers.forEach((value, name) => {
        responseHeaders[name] = value;
      });
      response.writeHead(webResponse.status, responseHeaders);
      response.end(request.method === "HEAD" ? undefined : Buffer.from(await webResponse.arrayBuffer()));
      return true;
    },
    list() {
      return store.list();
    },
    clientFile(slug, relativePath) {
      const bundle = store.list().find((item) => item.slug === slug && item.enabled);
      if (!bundle || bundle.clientEntry === null) return null;
      if (relativePath.length === 0 || relativePath === "client.js") {
        return existsSync(bundle.clientEntry) ? bundle.clientEntry : null;
      }
      const target = resolveInsidePackage(bundle.packageDir, relativePath);
      return target !== null && existsSync(target) ? target : null;
    },
    status() {
      return { loaded, routes: routes.exact.size + routes.prefix.size, errors: [...errors] };
    },
    setToolSink(sink) {
      toolSink = sink;
    },
    stop,
  };
}
