import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { test } from "node:test";
import { createBundleStore } from "../src/plugin-bundle/store.ts";
import { createPluginHost } from "../src/plugin-bundle/host.ts";
import { createMarket } from "../src/plugin-bundle/market.ts";

/** 写一个最小但合法的 DSH bundle：服务端注册一条精确路由，浏览器半边注册一个 slot。 */
function writeFixture(directory: string, name = "@local/fixture"): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "package.json"), `${JSON.stringify({
    name,
    version: "1.0.0",
    type: "module",
    exports: { ".": "./index.js", "./client": "./client.js" },
    dsh: { bundle: { patch: "./cordis.patch.yml" }, client: { platform: "web" } },
  }, null, 2)}\n`, "utf8");
  writeFileSync(join(directory, "cordis.patch.yml"), `- insert:\n    - id: fixture\n      name: '${name}'\n`, "utf8");
  writeFileSync(join(directory, "index.js"), [
    "export function apply(ctx) {",
    "  ctx.inject(['webServer'], (scope) => {",
    "    scope.webServer.register({",
    "      kind: 'exact',",
    "      path: '/fixture/ping',",
    "      handler(request, response) {",
    "        response.writeHead(200, { 'content-type': 'text/plain' });",
    "        response.end('pong');",
    "      },",
    "    });",
    "  });",
    "}",
    "",
  ].join("\n"), "utf8");
  writeFileSync(join(directory, "client.js"), "window.__ModuleLoader__.load({ id: 'fixture', factory() { return { apply() {} }; } });\n", "utf8");
}

test("插件包：本地安装、启停、清单与客户端入口", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias-bundle-"));
  const source = mkdtempSync(join(tmpdir(), "jardias-source-"));
  writeFixture(source);
  const store = createBundleStore({ rootDirectory: join(root, "dsh") });
  const installed = store.installLocal(source);
  assert.equal(installed.id, "@local/fixture");
  assert.equal(installed.version, "1.0.0");
  assert.ok(installed.clientEntry?.endsWith("client.js"));
  assert.equal(store.list().length, 1);

  store.setEnabled("@local/fixture", false);
  assert.equal(store.get("@local/fixture")?.enabled, false);
  store.setEnabled("@local/fixture", true);
  assert.equal(store.get("@local/fixture")?.enabled, true);

  assert.equal(store.remove("@local/fixture"), true);
  assert.equal(store.list().length, 0);
});

test("内置 bundle：首次启动只装一次，用户卸载后不再装回", () => {
  const root = mkdtempSync(join(tmpdir(), "jardias-seed-"));
  const source = mkdtempSync(join(tmpdir(), "jardias-source-"));
  writeFixture(source);
  const store = createBundleStore({ rootDirectory: join(root, "dsh") });

  const first = store.seedBuiltins([source]);
  assert.equal(first.length, 1, "第一次启动应装上内置 bundle");
  assert.equal(first[0]?.id, "@local/fixture");
  assert.equal(store.seedBuiltins([source]).length, 0, "第二次启动不重复安装");

  assert.equal(store.remove("@local/fixture"), true);
  assert.equal(store.seedBuiltins([source]).length, 0, "用户卸载后不能再装回来");
  assert.equal(store.list().length, 0);
});

test("插件运行层：Cordis 加载服务端半边并挂上 webServer 路由", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias-host-"));
  const source = mkdtempSync(join(tmpdir(), "jardias-source-"));
  writeFixture(source);
  const store = createBundleStore({ rootDirectory: join(root, "dsh") });
  store.installLocal(source);
  const host = await createPluginHost({ store });
  await host.reload();
  assert.equal(host.status().loaded, 1);
  assert.equal(host.status().routes, 1);
  assert.ok(host.clientFile("local-fixture", "client.js"));

  const server = createServer(async (request, response) => {
    if (!(await host.handle(request, response))) {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/fixture/ping`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "pong");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await host.stop();
});

test("内置 bundle：用量统计能装、能起、服务端探针有响应", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias-usage-bundle-"));
  const store = createBundleStore({ rootDirectory: join(root, "dsh") });
  const bundle = store.installLocal(join(process.cwd(), "plugins", "builtin-dsh", "usage"));
  assert.equal(bundle.id, "@local/jardias-usage");
  assert.ok(bundle.clientEntry?.endsWith("client.js"), "浏览器半边入口存在");
  assert.ok(bundle.serverEntry?.endsWith("index.js"), "服务端半边入口存在");

  const host = await createPluginHost({ store });
  await host.reload();
  assert.equal(host.status().loaded, 1, "服务端半边被 Cordis 加载");
  assert.deepEqual(host.status().errors, []);

  const server = createServer(async (request, response) => {
    if (!(await host.handle(request, response))) {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/jardias-usage/ping`);
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { ok?: boolean; plugin?: string };
  assert.equal(payload.ok, true);
  assert.equal(payload.plugin, "@local/jardias-usage");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await host.stop();
});

test("适配层 bundle：DJ市场 声明 adapter，且能被服务端半边加载", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias-dj-market-"));
  const store = createBundleStore({ rootDirectory: join(root, "dsh") });
  const source = join(process.cwd(), "plugins", "builtin-dsh", "dj-market");
  const bundle = store.installLocal(source);
  assert.equal(bundle.id, "@local/dj-market");
  assert.ok(bundle.clientEntry?.endsWith("client.js"));

  // 适配层必须声明 adapter，服务端才会把它排到市场插件前面。
  const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8")) as {
    dsh?: { client?: { adapter?: boolean } };
  };
  assert.equal(manifest.dsh?.client?.adapter, true, "DJ市场要声明 dsh.client.adapter");

  const host = await createPluginHost({ store });
  await host.reload();
  assert.equal(host.status().loaded, 1, "服务端半边被加载");
  assert.deepEqual(host.status().errors, []);

  const server = createServer(async (request, response) => {
    if (!(await host.handle(request, response))) {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const capabilities = await (
    await fetch(`http://127.0.0.1:${address.port}/dj-market/capabilities`)
  ).json() as { host?: string; services?: Record<string, string> };
  assert.equal(capabilities.host, "jardias");
  assert.equal(capabilities.services?.webServer, "real");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await host.stop();
});

test("插件市场：本地快照搜索优先，不依赖网络", async () => {
  const root = mkdtempSync(join(tmpdir(), "jardias-market-"));
  const snapshot = join(root, "snapshot.json");
  writeFileSync(snapshot, `${JSON.stringify({
    fetchedAt: Date.now(),
    plugins: [
      { name: "dsh-alive", npm: "dsh-alive", version: "0.1.2", description: "零 token 在线状态指示器" },
      { name: "other-plugin", npm: "other-plugin", version: "2.0.0", description: "另一个插件" },
    ],
  })}\n`, "utf8");
  const market = createMarket({
    cachePath: join(root, "cache.json"),
    snapshotPath: snapshot,
    fetchImpl: () => Promise.reject(new Error("测试不应该联网")),
  });
  const results = await market.search("在线", 10);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.npm, "dsh-alive");
  assert.equal((await market.find("dsh-alive"))?.version, "0.1.2");
  assert.equal((await market.find("nope")), null);
});
