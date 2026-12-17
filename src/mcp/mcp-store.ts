/**
 * MCP 服务端配置与凭据。
 *
 * 配置只写"从哪个环境变量/凭据项取 token"，token 本身放 ui_state/credentials.json，
 * 不进 git，也不回显到日志。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomically } from "../common/atomic-write.ts";

export type McpTransportKind = "stdio" | "http";

export interface McpServerConfig {
  name: string;
  transport: McpTransportKind;
  command?: string;
  args?: string[];
  url?: string;
  /** 凭据键名：先查 credentials.json，再查环境变量。 */
  tokenKey?: string;
}

export interface McpServerStore {
  list(): McpServerConfig[];
  add(config: McpServerConfig): McpServerConfig[];
  remove(name: string): boolean;
  get(name: string): McpServerConfig | undefined;
  tokenFor(config: McpServerConfig): string | undefined;
  saveToken(key: string, token: string): void;
  path(): string;
}

function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function createMcpServerStore(configPath: string, credentialsPath: string, environment: NodeJS.ProcessEnv = process.env): McpServerStore {
  function readAll(): McpServerConfig[] {
    const raw = readJson<unknown>(configPath, []);
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is McpServerConfig => {
      if (typeof item !== "object" || item === null) return false;
      const record = item as Record<string, unknown>;
      return typeof record.name === "string" && (record.transport === "stdio" || record.transport === "http");
    });
  }

  function writeAll(servers: McpServerConfig[]): void {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileAtomically(configPath, `${JSON.stringify(servers, null, 2)}\n`);
  }

  return {
    list: readAll,
    add(config) {
      if (config.name.trim().length === 0) throw new Error("MCP 服务端必须有 name");
      if (config.transport === "stdio" && !config.command) throw new Error("stdio 传输必须给 command");
      if (config.transport === "http" && !config.url) throw new Error("http 传输必须给 url");
      const servers = readAll();
      const existing = servers.findIndex((server) => server.name === config.name);
      if (existing === -1) servers.push(config);
      else servers[existing] = config;
      writeAll(servers);
      return servers;
    },
    remove(name) {
      const servers = readAll();
      const next = servers.filter((server) => server.name !== name);
      if (next.length === servers.length) return false;
      writeAll(next);
      return true;
    },
    get(name) {
      return readAll().find((server) => server.name === name);
    },
    tokenFor(config) {
      const credentials = readJson<Record<string, string>>(credentialsPath, {});
      if (config.tokenKey) {
        const stored = credentials[config.tokenKey];
        if (typeof stored === "string" && stored.length > 0) return stored;
        const fromEnv = environment[config.tokenKey];
        if (typeof fromEnv === "string" && fromEnv.length > 0) return fromEnv;
      }
      return undefined;
    },
    saveToken(key, token) {
      if (key.trim().length === 0) throw new Error("凭据键名不能为空");
      const credentials = readJson<Record<string, string>>(credentialsPath, {});
      credentials[key] = token;
      mkdirSync(dirname(credentialsPath), { recursive: true });
      writeFileAtomically(credentialsPath, `${JSON.stringify(credentials, null, 2)}\n`);
    },
    path: () => configPath,
  };
}

export function defaultMcpConfigPath(uiStateDirectory: string): string {
  return join(uiStateDirectory, "mcp-servers.json");
}

export function defaultCredentialsPath(uiStateDirectory: string): string {
  return join(uiStateDirectory, "credentials.json");
}
