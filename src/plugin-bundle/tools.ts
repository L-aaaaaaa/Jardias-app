/**
 * 角色可调用的插件工具：查市场、装包、写骨架、启停、卸载。
 *
 * 安装与写盘都先走审批；市场搜索只读。
 */

import type { Clock } from "../common/clock.ts";
import type { ApprovalGateway } from "../tool/approval.ts";
import { approvalSubmittedText, runWithApproval } from "../tool/approval.ts";
import type { ToolContext, ToolDefinition, ToolResult } from "../tool/registry.ts";
import { scaffoldBundle } from "./scaffold.ts";
import type { PluginService } from "./service.ts";

export interface PluginToolOptions {
  service: PluginService;
  approval: ApprovalGateway;
  clock: Clock;
  workspaceDirectory: () => string;
}

const stringParam = (description: string) => ({ type: "string" as const, description });

function formatMarketLine(plugin: { npm: string; version?: string; description?: string; capabilities?: string[] }): string {
  const capabilities = plugin.capabilities && plugin.capabilities.length > 0 ? `[${plugin.capabilities.join(",")}]` : "";
  return `- ${plugin.npm}${plugin.version ? `@${plugin.version}` : ""} ${capabilities}${plugin.description ? `：${plugin.description}` : ""}`;
}

export function createPluginTools(options: PluginToolOptions): ToolDefinition[] {
  const { service, approval, clock } = options;

  async function submit(
    context: ToolContext,
    toolName: string,
    summary: string,
    execute: () => Promise<ToolResult>,
  ): Promise<ToolResult> {
    const approvalInput = { characterName: context.characterName, toolName, summary, execute };
    if (approval.blocking) {
      return runWithApproval(approval, approvalInput, clock.now());
    }
    const record = approval.submit(approvalInput, clock.now());
    const settled = await approval.delegate(record.id);
    if (settled.status === "approved") return settled.result ?? { ok: true, text: "已执行" };
    if (settled.status === "rejected") return { ok: false, text: `审批被打回：${settled.rejectionReason ?? "没有理由"}` };
    return { ok: true, text: approvalSubmittedText(record, "批准后才会执行；当前还没有生效") };
  }

  return [
    {
      name: "plugin_market_search",
      concurrencySafe: true,
      description: "在 DSH 插件市场里按关键词找插件。返回 npm 包名、版本、能力标签；拿到包名后用 plugin_install 安装。",
      parameters: {
        query: stringParam("关键词；留空返回下载量最高的一批"),
        limit: { type: "number" as const, description: "最多返回几条，默认 10" },
      },
      async invoke(_context, args) {
        const query = typeof args.query === "string" ? args.query : "";
        const limit = typeof args.limit === "number" ? Math.min(Math.max(Math.trunc(args.limit), 1), 50) : 10;
        try {
          const results = await service.search(query, limit);
          if (results.length === 0) return { ok: true, text: `市场里没有找到「${query}」。` };
          return {
            ok: true,
            text: [`市场结果（${results.length} 条）：`, ...results.map(formatMarketLine)].join("\n"),
          };
        } catch (error) {
          return { ok: false, text: `市场检索失败：${error instanceof Error ? error.message : String(error)}` };
        }
      },
    },
    {
      name: "plugin_install",
      description:
        "把插件装进佳递叶思。source 可以是市场里的 npm 包名、npm 规格，或工作区里的插件目录（例如 plugin-dev/my-plugin）。安装会执行第三方代码，需要审批。",
      parameters: {
        source: stringParam("市场包名 / npm 规格 / 工作区插件目录"),
      },
      async invoke(context, args) {
        const source = String(args.source ?? "").trim();
        if (source.length === 0) return { ok: false, text: "缺少 source" };
        return submit(context, "plugin_install", `安装插件 ${source}`, async () => {
          try {
            const bundle = await service.install(source);
            return {
              ok: true,
              text: [
                `已安装 ${bundle.id}@${bundle.version}`,
                `位置：${bundle.packageDir}`,
                bundle.clientEntry ? "浏览器半边已就绪，刷新或等待页面自动加载。" : "这个包没有浏览器半边。",
              ].join("\n"),
            };
          } catch (error) {
            return { ok: false, text: `安装失败：${error instanceof Error ? error.message : String(error)}` };
          }
        });
      },
    },
    {
      name: "plugin_scaffold",
      description:
        "在工作区 plugin-dev/<name> 下生成一个合法的 DSH bundle 骨架（package.json、cordis.patch.yml、index.js、client.js、locale、icon、README）。之后用 patch_file 改 client.js，再 plugin_install 装进自己。",
      parameters: {
        name: stringParam("插件短名：小写字母、数字、连字符，例如 context-stats"),
        title: stringParam("设置里显示的中文标题"),
        description: stringParam("插件说明"),
      },
      async invoke(context, args) {
        const name = String(args.name ?? "").trim();
        const title = String(args.title ?? "").trim() || name;
        const description = String(args.description ?? "").trim();
        if (name.length === 0) return { ok: false, text: "缺少 name" };
        return submit(context, "plugin_scaffold", `生成插件骨架 plugin-dev/${name}`, async () => {
          try {
            const result = scaffoldBundle({
              name,
              title,
              description,
              workspaceDirectory: options.workspaceDirectory(),
            });
            return {
              ok: true,
              text: [
                `已生成 ${result.relativeDirectory}`,
                `文件：${result.files.join("、")}`,
                `下一步：改 ${result.relativeDirectory}/client.js，然后 plugin_install({ source: "${result.relativeDirectory}" })。`,
              ].join("\n"),
            };
          } catch (error) {
            return { ok: false, text: `生成失败：${error instanceof Error ? error.message : String(error)}` };
          }
        });
      },
    },
    {
      name: "plugin_list",
      concurrencySafe: true,
      description: "列出已安装的插件、版本、启停状态、来源，以及有没有浏览器半边。",
      parameters: {},
      async invoke() {
        const bundles = service.list();
        if (bundles.length === 0) return { ok: true, text: "还没有安装任何插件。" };
        return {
          ok: true,
          text: bundles
            .map((bundle) =>
              `- ${bundle.id}@${bundle.version} ${bundle.enabled ? "已启用" : "已停用"}${bundle.clientEntry ? "（有界面）" : ""}｜来源：${bundle.source}`,
            )
            .join("\n"),
        };
      },
    },
    {
      name: "plugin_enable",
      description: "启用或停用一个已安装的插件。改完会重新加载服务端半边。",
      parameters: {
        id: stringParam("插件包名，来自 plugin_list"),
        enabled: { type: "boolean" as const, description: "true 启用，false 停用" },
      },
      async invoke(context, args) {
        const id = String(args.id ?? "").trim();
        const enabled = args.enabled === true;
        if (id.length === 0) return { ok: false, text: "缺少 id" };
        return submit(context, "plugin_enable", `${enabled ? "启用" : "停用"}插件 ${id}`, async () => {
          try {
            const bundle = await service.setEnabled(id, enabled);
            return { ok: true, text: `${bundle.id} 已${enabled ? "启用" : "停用"}。` };
          } catch (error) {
            return { ok: false, text: `操作失败：${error instanceof Error ? error.message : String(error)}` };
          }
        });
      },
    },
    {
      name: "plugin_remove",
      description: "卸载一个插件，删除安装目录并重新加载运行层。",
      parameters: {
        id: stringParam("插件包名，来自 plugin_list"),
      },
      async invoke(context, args) {
        const id = String(args.id ?? "").trim();
        if (id.length === 0) return { ok: false, text: "缺少 id" };
        return submit(context, "plugin_remove", `卸载插件 ${id}`, async () => {
          try {
            const removed = await service.remove(id);
            return { ok: removed, text: removed ? `已卸载 ${id}。` : `没有找到 ${id}。` };
          } catch (error) {
            return { ok: false, text: `卸载失败：${error instanceof Error ? error.message : String(error)}` };
          }
        });
      },
    },
  ];
}
