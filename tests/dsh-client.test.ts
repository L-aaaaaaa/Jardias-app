import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

test("DSH 客户端半边：注册设置分区且 id 与包名一致", () => {
  const source = readFileSync(join(process.cwd(), "dsh-plugin/client.js"), "utf8");
  let loaded = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) {
          loaded = spec;
        },
      },
    },
  };
  vm.createContext(sandbox);
  new vm.Script(source, { filename: "dsh-plugin/client.js" }).runInContext(sandbox);
  assert.ok(loaded, "client.js 必须调用 __ModuleLoader__.load");
  assert.equal(loaded.id, "@local/jardias3");

  const React = {
    createElement: () => null,
    useState: () => [null, () => {}],
    useEffect: () => {},
  };
  const plugin = loaded.factory((name) => {
    if (name === "react") return React;
    throw new Error(`unexpected module: ${name}`);
  });
  assert.deepEqual([...plugin.inject], ["slots"]);

  let registration = null;
  let slotName = null;
  const ctx = {
    slots: {
      inject(name, factory) {
        slotName = name;
        factory();
      },
      register(options, component) {
        registration = { options, component };
        return () => {};
      },
    },
  };
  plugin.apply(ctx);
  assert.equal(slotName, "settings.section");
  assert.equal(registration.options.name, "settings.section");
  assert.equal(registration.options.id, "jardias3");
  assert.equal(registration.options.label(), "佳递叶思");
  assert.equal(typeof registration.component, "function");
});
