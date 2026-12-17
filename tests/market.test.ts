import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPluginManager } from "../src/plugin-manager/plugin-manager.ts";
import { createRemoteMarket } from "../src/plugin-manager/remote-market.ts";

const PLUGIN_CODE = "window.Jardias.register({ id: 'hello', order: 90, mount(ctx) { return { unmount() {} }; } });";

async function startServer(index: () => string) {
  const server = createServer((request, response) => {
    if (request.url === "/index.json") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(index());
      return;
    }
    if (request.url === "/plugin.js") {
      response.writeHead(200, { "content-type": "application/javascript" });
      response.end(PLUGIN_CODE);
      return;
    }
    response.writeHead(404);
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return {
    port: (server.address() as AddressInfo).port,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("远端市场：列表、sha256 校验、安装并启用", async () => {
  const digest = createHash("sha256").update(PLUGIN_CODE).digest("hex");
  let indexBody = JSON.stringify([
    { id: "hello", name: "Hello", version: "1.0.0", description: "示例", entryUrl: "PLACEHOLDER", sha256: digest },
  ]);
  const root = mkdtempSync(join(tmpdir(), "jardias3-market-"));
  const plugins = createPluginManager(join(root, "plugins"));
  let fake!: Awaited<ReturnType<typeof startServer>>;
  fake = await startServer(() => indexBody.replace("PLACEHOLDER", `http://127.0.0.1:${fake.port}/plugin.js`));
  const market = createRemoteMarket({ plugins, rootDirectory: join(root, "plugins") });
  try {
    const url = `http://127.0.0.1:${fake.port}/index.json`;
    const listed = await market.list(url);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, "hello");

    const installed = await market.install(url, "hello");
    assert.equal(installed.id, "hello");
    assert.equal(installed.enabled, true);
    assert.equal(readFileSync(join(root, "plugins", "installed", "hello", "index.js"), "utf8"), PLUGIN_CODE);
    assert.equal(existsSync(join(root, "plugins", "installed", "hello", "jardias-plugin.json")), true);
    assert.match(plugins.enabledScripts(), /plugin: hello/);

    indexBody = JSON.stringify([
      { id: "bad", name: "Bad", version: "1.0.0", entryUrl: `http://127.0.0.1:${fake.port}/plugin.js`, sha256: "0".repeat(64) },
    ]);
    await assert.rejects(market.install(url, "bad"), /sha256 校验失败/);
  } finally {
    await fake.stop();
  }
});
