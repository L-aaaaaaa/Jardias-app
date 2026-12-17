/**
 * 生成一个最小可用的 DSH bundle 骨架。
 *
 * 角色用它起步，再改 client.js / index.js；同一个目录既能装进佳递叶思，
 * 也能用 DSH 的 install_bundle 装上。
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export interface ScaffoldInput {
  name: string;
  title: string;
  description: string;
  workspaceDirectory: string;
}

export interface ScaffoldResult {
  directory: string;
  relativeDirectory: string;
  files: string[];
}

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect x="6" y="6" width="52" height="52" rx="14" fill="#247bbf"/>
  <path d="M20 38l10-14 8 10 6-6v14H20z" fill="#fff" opacity="0.9"/>
</svg>
`;

function clientSource(name: string, title: string, description: string): string {
  return `window.__ModuleLoader__.load({
  id: ${JSON.stringify(name)},
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    function Panel() {
      return h(
        "div",
        {
          style: {
            display: "grid",
            gap: 6,
            padding: "10px 12px",
            border: "1px solid var(--dsw-alias-border-color, #d9dde3)",
            borderRadius: 8,
          },
        },
        h("strong", { style: { fontSize: 14 } }, ${JSON.stringify(title)}),
        h("p", { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, ${JSON.stringify(description)}),
      );
    }

    return {
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.inject("settings.section", () =>
          ctx.slots.register(
            { name: "settings.section", id: ${JSON.stringify(name)}, order: 55, label: () => ${JSON.stringify(title)} },
            Panel,
          ),
        );
      },
    };
  },
});
`;
}

export function scaffoldBundle(input: ScaffoldInput): ScaffoldResult {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(input.name)) throw new Error("插件名只能用小写字母、数字和连字符");
  const packageName = `@local/${input.name}`;
  const workspace = resolve(input.workspaceDirectory);
  const directory = resolve(workspace, "plugin-dev", input.name);
  if (directory !== workspace && !directory.startsWith(`${workspace}${sep}`)) throw new Error("插件目录越界");
  if (existsSync(directory)) throw new Error(`插件目录已存在：${directory}`);
  const files = new Map<string, string>();
  files.set("package.json", `${JSON.stringify({
    name: packageName,
    version: "0.1.0",
    private: true,
    type: "module",
    description: input.description,
    exports: {
      ".": "./index.js",
      "./client": "./client.js",
      "./locale/*.json": "./locale/*.json",
      "./icon": "./icon.svg",
    },
    files: ["index.js", "client.js", "cordis.patch.yml", "locale", "docs", "icon.svg", "README.md"],
    engines: { dsh: "^0.2.3-alpha.3" },
    dsh: {
      bundle: { patch: "./cordis.patch.yml" },
      client: {
        platform: "web",
        immediately: true,
        inject: ["@deepseek-ai/dsh-client-ui-settings"],
      },
    },
  }, null, 2)}\n`);
  files.set("cordis.patch.yml", `# ${input.title}\n- insert:\n    - id: ${input.name}\n      name: '${packageName}'\n`);
  files.set("index.js", `/** ${input.title}：服务端半边留空，界面全在 client.js。 */\nexport function apply() {}\n`);
  files.set("client.js", clientSource(packageName, input.title, input.description));
  files.set("locale/zh.json", `${JSON.stringify({ meta: { title: input.title, description: input.description, detail: "docs/DETAIL.md" } }, null, 2)}\n`);
  files.set("locale/en.json", `${JSON.stringify({ meta: { title: input.title, description: input.description, detail: "docs/DETAIL.md" } }, null, 2)}\n`);
  files.set("docs/DETAIL.md", `# ${input.title}\n\n${input.description}\n\n安装后在「设置」里出现一个分区。\n`);
  files.set("icon.svg", ICON);
  files.set("README.md", `# ${input.title}\n\n${input.description}\n\n这是一个 DSH bundle：\n\n- \`package.json\` 声明 \`dsh.bundle.patch\` 与 \`dsh.client\`；\n- \`index.js\` 是服务端半边；\n- \`client.js\` 是浏览器半边，注册 \`settings.section\`。\n`);
  for (const [relativePath, content] of files) {
    const target = join(directory, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  return {
    directory,
    relativeDirectory: resolve(directory).slice(workspace.length + 1).split(sep).join("/"),
    files: [...files.keys()],
  };
}
