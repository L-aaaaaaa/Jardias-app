import assert from "node:assert/strict";
import { test } from "node:test";
import { validateConfig } from "../src/kernel/config-schema.ts";
import { startKernel } from "../src/kernel/plugin.ts";

test("按 dependsOn 拓扑排序装载，卸载时逆序拆 disposer", async () => {
  const loaded: string[] = [];
  const disposed: string[] = [];
  const kernel = await startKernel([
    {
      name: "gamma",
      dependsOn: ["beta"],
      apply(context) {
        loaded.push("gamma");
        context.onDispose(() => disposed.push("gamma"));
      },
    },
    {
      name: "alpha",
      apply(context) {
        loaded.push("alpha");
        context.onDispose(() => disposed.push("alpha-1"));
        context.onDispose(() => disposed.push("alpha-2"));
      },
    },
    {
      name: "beta",
      dependsOn: ["alpha"],
      apply(context) {
        loaded.push("beta");
        context.onDispose(() => disposed.push("beta"));
      },
    },
  ]);
  assert.deepEqual(loaded, ["alpha", "beta", "gamma"]);
  await kernel.stop();
  assert.deepEqual(disposed, ["gamma", "beta", "alpha-2", "alpha-1"]);
});

test("服务注册与依赖解析：require 拿不到就报错", async () => {
  const kernel = await startKernel([
    {
      name: "provider",
      apply(context) {
        context.provide("demo-service", { value: 42 });
      },
    },
    {
      name: "consumer",
      dependsOn: ["provider"],
      apply(context) {
        const service = context.require<{ value: number }>("demo-service");
        assert.equal(service.value, 42);
      },
    },
  ]);
  assert.equal(kernel.services.size, 1);
  await kernel.stop();
  assert.equal(kernel.services.size, 0);
});

test("依赖成环与依赖缺失都直接报错", async () => {
  await assert.rejects(
    startKernel([
      { name: "a", dependsOn: ["b"], apply() {} },
      { name: "b", dependsOn: ["a"], apply() {} },
    ]),
    /成环/,
  );
  await assert.rejects(startKernel([{ name: "a", dependsOn: ["missing"], apply() {} }]), /依赖不存在/);
});

test("配置强校验：多余字段直接拒绝，缺省值补齐", () => {
  const schema = {
    threshold: { type: "number" as const, default: 20 },
    label: { type: "string" as const, required: true },
  };
  assert.deepEqual(validateConfig(schema, { label: "x" }), { threshold: 20, label: "x" });
  assert.throws(() => validateConfig(schema, { label: "x", extra: true }), /多余字段: extra/);
  assert.throws(() => validateConfig(schema, {}), /缺少必填字段: label/);
  assert.throws(() => validateConfig(schema, { label: 1 }), /期望 string/);
});

test("插件装载失败时，已装载插件的 disposer 会被执行", async () => {
  const disposed: string[] = [];
  await assert.rejects(
    startKernel([
      {
        name: "first",
        apply(context) {
          context.onDispose(() => disposed.push("first"));
        },
      },
      {
        name: "second",
        apply() {
          throw new Error("装载失败");
        },
      },
    ]),
    /装载失败/,
  );
  assert.deepEqual(disposed, ["first"]);
});
