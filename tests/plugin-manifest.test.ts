import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/**
 * 插件包自检：不依赖安装动作，先把"装上去会不会被拒"的那些硬条件验掉。
 *
 * 验收依据：references/host-plugin.md（manifest、locale、icon、files）
 * 与 references/dsh-version.md（engines.dsh 用运行版本做下界）。
 */

const PACKAGE_DIRECTORY = join(process.cwd(), "dsh-plugin");
const manifestPath = join(PACKAGE_DIRECTORY, "package.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

test("清单：bundle 补丁、运行版本、导出与文件清单齐全", () => {
  assert.equal(manifest.type, "module");
  assert.equal(manifest.dsh?.bundle?.patch, "./cordis.patch.yml");
  assert.ok(manifest.engines?.dsh?.length > 0, "要声明支持的 DSH 版本");
  assert.match(manifest.engines.dsh, /^\^0\.2\./);
  // 运行的 DSH 是 0.2.3-alpha.3：^0.2.3-alpha.3 必须接受它自己（0.x 的 ^ 上界是 0.3.0）
  assert.equal(manifest.engines.dsh, "^0.2.3-alpha.3");
  const [major, minor, patch] = "0.2.3".split(".").map(Number);
  assert.ok(major === 0 && minor === 2 && patch === 3, "下界要与运行版本一致");
  assert.equal(manifest.exports["."], "./index.js");
  assert.ok(manifest.exports["./icon"], "要导出图标");
  assert.ok(manifest.exports["./locale/*.json"], "要导出本地化文件");
  for (const required of ["index.js", "cordis.patch.yml", "icon.svg", "docs", "locale/*.json"]) {
    assert.ok(manifest.files.includes(required), `files 里要包含 ${required}`);
  }
});

test("打包补丁：插入一行，指向本包", () => {
  const patch = readFileSync(join(PACKAGE_DIRECTORY, "cordis.patch.yml"), "utf8");
  assert.match(patch, /- insert:/);
  assert.match(patch, /id: jardias3/);
  assert.match(patch, /name: '@local\/jardias3'/);
  assert.match(patch, /rootDirectory:/);
});

test("本地化：中英文都有标题、描述与详情页", () => {
  for (const language of ["en", "zh"]) {
    const locale = JSON.parse(readFileSync(join(PACKAGE_DIRECTORY, "locale", `${language}.json`), "utf8"));
    assert.ok(locale.meta?.title?.length > 0, `${language} 缺 title`);
    assert.ok(locale.meta?.description?.length > 0, `${language} 缺 description`);
    assert.equal(locale.meta.detail, "docs/DETAIL.md");
  }
  assert.ok(existsSync(join(PACKAGE_DIRECTORY, "docs", "DETAIL.md")), "详情文档要存在");
});

test("图标：SVG 合法且不超过体积上限", () => {
  const iconPath = join(PACKAGE_DIRECTORY, "icon.svg");
  const stats = statSync(iconPath);
  assert.ok(stats.size > 0 && stats.size <= 256 * 1024, `图标 ${stats.size} 字节超出限制`);
  const content = readFileSync(iconPath, "utf8");
  assert.match(content.trimStart(), /^<svg/);
  assert.match(content, /<\/svg>\s*$/);
});

test("入口：导出 apply(ctx, config)，运行时文件都在", async () => {
  // @ts-expect-error 插件是纯 JS，没有类型声明
const module = await import("../dsh-plugin/index.js");
  assert.equal(typeof module.apply, "function");
  assert.equal(module.apply.length, 2);
  for (const file of ["index.js", "cordis.patch.yml", "icon.svg", "docs/DETAIL.md"]) {
    assert.ok(existsSync(join(PACKAGE_DIRECTORY, file)), `缺文件 ${file}`);
  }
});


test("配置：Standard Schema 校验与默认值", async () => {
  // @ts-expect-error 插件是纯 JS，没有类型声明
const module = await import("../dsh-plugin/index.js");
  const schema = module.Config["~standard"];
  assert.equal(schema.version, 1);

  const ok = schema.validate({ rootDirectory: "D:/data", startScheduler: false });
  assert.equal(ok.issues, undefined);
  assert.equal(ok.value.rootDirectory, "D:/data");
  assert.equal(ok.value.startScheduler, false);

  const bad = schema.validate({ rootDirectory: 42, startScheduler: "yes" });
  assert.equal(bad.issues.length, 2);
  assert.match(bad.issues[0].message, /rootDirectory/);

  const empty = schema.validate(undefined);
  assert.deepEqual(empty.value, {});
});


