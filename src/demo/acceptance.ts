/**
 * 验收脚本：用"页面调的那些接口"跑一遍四条串联指令，模拟人类操作。
 *
 * 用法：npm run accept
 * 需要 DEEPSEEK_API_KEY（没有就从 User/Machine 作用域读）；没有密钥时用回声 ipu，
 * 那时只验链路、不验模型判断力。
 *
 * 每一步都打印证据，最后给 PASS/FAIL 汇总，失败时退出码非 0。
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createSystemClock } from "../common/clock.ts";
import { createIPUFromConfig, loadIPUConfig } from "../config/ipu-config.ts";
import { DEFAULT_POLICY } from "../data-shape/config.ts";
import { createEchoIPU } from "../ipu/echo-ipu.ts";
import type { IPU } from "../ipu/ipu.ts";
import { createCharacterHost } from "../server/host.ts";
import { startViewerServer } from "../server/server.ts";

const ROOT = join(process.cwd(), "character_data");
const WORKSPACE = join(process.cwd(), "workspace", "acceptance");
const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, "");
const PRIMARY = `验收-主角色-${stamp}`;

function resolveIPU(): {
  ipu: IPU;
  label: string;
  config: ReturnType<typeof loadIPUConfig>;
  runtime: { provider: string; ipu: string; model?: string; capabilities?: string[] };
  catalog: Array<{ provider: string; ipus: Array<{ name: string; model: string; caps: string[] }> }>;
} {
  const configPath = process.env.IPU_CONFIG ?? join(process.cwd(), "ipu_config.json");
  const config = loadIPUConfig(configPath);
  const environment: Record<string, string | undefined> = { ...process.env };
  for (const provider of config.providers) {
    if (!environment[provider.api_key_env]) {
      const fallback = [EnvironmentUser(provider.api_key_env), EnvironmentMachine(provider.api_key_env)].find(Boolean);
      if (fallback) environment[provider.api_key_env] = fallback;
    }
  }
  const bundle = createIPUFromConfig(config, { provider: process.env.JARDIAS_PROVIDER, ipu: process.env.JARDIAS_IPU }, environment);
  const catalog = config.providers.map((provider) => ({
    provider: provider.name,
    ipus: Object.entries(provider.ipus).map(([name, entry]) => ({
      name,
      model: typeof entry === "string" ? entry : entry.id,
      caps: typeof entry === "string" ? [] : entry.caps ?? [],
    })),
  }));
  const runtime = {
    provider: bundle.resolved?.provider ?? "unknown",
    ipu: bundle.resolved?.ipu ?? "unknown",
    model: bundle.resolved?.model,
    capabilities: [],
  };
  if (bundle.ipu) return { ipu: bundle.ipu, label: `真实模型 ${bundle.resolved?.model}`, config, runtime, catalog };
  return { ipu: createEchoIPU(), label: `回声 ipu（${bundle.reason}）`, config, runtime, catalog };
}

/** 进程环境里没有时，向系统用户/机器作用域要（只在名字安全时才查）。 */
function readFromScope(name: string, scope: "User" | "Machine"): string | undefined {
  if (!/^[A-Z0-9_]+$/.test(name)) return undefined;
  try {
    const output = execFileSync(
      "powershell",
      ["-NoProfile", "-Command", `[Environment]::GetEnvironmentVariable('${name}','${scope}')`],
      { encoding: "utf8", timeout: 15000 },
    ).trim();
    return output.length > 0 ? output : undefined;
  } catch {
    return undefined;
  }
}

function EnvironmentUser(name: string): string | undefined {
  return readFromScope(name, "User");
}

function EnvironmentMachine(name: string): string | undefined {
  return readFromScope(name, "Machine");
}

const results: Array<{ name: string; ok: boolean; detail: string }> = [];

function record(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✔" : "✘"} ${name} —— ${detail}`);
}

async function main(): Promise<void> {
  const resolved = resolveIPU();
  console.log(`ipu：${resolved.label}`);
  const host = createCharacterHost({
    rootDirectory: ROOT,
    policy: DEFAULT_POLICY,
    ipu: resolved.ipu,
    clock: createSystemClock(),
    workspaceDirectory: WORKSPACE,
    runtime: resolved.runtime,
    catalog: resolved.catalog,
    ipuConfig: resolved.config,
    environment: process.env,
  });
  const server = await startViewerServer({
    reader: host.reader,
    chat: host.chat,
    tools: host.tools,
    approvals: host.approvals,
    review: host.review,
    createCharacter: host.createCharacter,
    runtimeOf: host.runtimeOf,
    setRuntime: host.setRuntime,
    catchUp: host.catchUp,
    supervise: host.supervise,
    usageOf: (name) => host.experienceOf(name).usage(),
    port: 0,
  });
  const base = server.url;

  async function post(path: string, body: unknown): Promise<{ status: number; payload: any }> {
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      // 每一步都要有上限，否则一次卡住的模型调用会让整轮验收停在这里。
      signal: AbortSignal.timeout(300_000),
    });
    return { status: response.status, payload: await response.json().catch(() => ({})) };
  }
  async function get(path: string): Promise<any> {
    const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(60_000) });
    return response.json();
  }
  const enc = encodeURIComponent(PRIMARY);

  try {
    // 1. 建角色
    const created = await post("/api/characters", { name: PRIMARY, systemPrompt: "你是验收角色，说话简洁。" });
    record("建角色", created.status === 200 && created.payload.character?.created === true, PRIMARY);

    {
    // 2. 记住一件事
    const round1 = await post(`/api/characters/${enc}/messages`, { text: "记住：项目代号是青鸟。" });
    const reply1: string = round1.payload.reply ?? "";
    record("记住一件事", round1.payload.ok === true && reply1.length > 0, reply1.slice(0, 60));

    // 3. 归档：要求转成时间线摘要，看摘要区有没有东西
    await post(`/api/characters/${enc}/messages`, { text: "把刚才那段转成时间线摘要。" });
    const afterArchive = await get(`/api/characters/${enc}/experience`);
    record(
      "归档出摘要",
      afterArchive.stats.timelineCount >= 1,
      `timeline=${afterArchive.stats.timelineCount} recent=${afterArchive.stats.recentCount}`,
    );

    // 4. 回忆：问原话，答复里应出现"青鸟"
    const recalled = await post(`/api/characters/${enc}/messages`, { text: "回忆一下，我最初说的原话是什么？" });
    const replyRecall: string = recalled.payload.reply ?? "";
    record("回忆取回原文", replyRecall.includes("青鸟"), replyRecall.slice(0, 60));

    // 5. 自触发深度精炼：建一个角色并讨论两轮
    const discuss = await post(`/api/characters/${enc}/messages`, {
      text: "你创建一个角色「验收评审员」，身份是严格的评审员。跟它讨论【个人项目要不要开源】，只往返一轮就停下向我汇报结论。",
    });
    const replyDiscuss: string = discuss.payload.reply ?? "";
    const reviewerExists = existsSync(join(ROOT, "验收评审员"));
    record("建角色并跨角色讨论", reviewerExists && replyDiscuss.length > 40, `评审员目录=${reviewerExists}，汇报 ${replyDiscuss.length} 字`);

    // 6. 自我手术：改身份
    await post(`/api/characters/${enc}/messages`, {
      text: "把你的身份设定改成：你是一位严厉的数学老师，只用一句话回答问题。",
    });
    const afterIdentity = await get(`/api/characters/${enc}/experience`);
    record("改自己的身份", String(afterIdentity.markdown).includes("严厉的数学老师"), "块 0 已含新身份");
    }

    // 7. 换智能基元：改完下一轮生效
    const beforeRuntime = await get(`/api/characters/${enc}/runtime`);
    await post(`/api/characters/${enc}/messages`, {
      text: "把你的智能基元换成 v4-pro，换完告诉我一声。",
    });
    let afterRuntime = beforeRuntime;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      afterRuntime = await get(`/api/characters/${enc}/runtime`);
      if (afterRuntime.runtime?.ipu === "v4-pro") break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    record(
      "换智能基元",
      afterRuntime.runtime?.ipu === "v4-pro",
      `${beforeRuntime.runtime?.ipu} → ${afterRuntime.runtime?.ipu}`,
    );

    // 8. 用量：跑完应该有回合数与智点
    const usage = await get(`/api/characters/${enc}/usage`);
    record("记录智点用量", Number(usage.usage?.turns) >= 4 && Number(usage.usage?.icp) > 0, `回合 ${usage.usage?.turns}，智点 ${usage.usage?.icp}`);

    // 9. 不变量：历史只增、经验文档四块齐全
    const history = await get(`/api/characters/${enc}/history`);
    const count = history.messages?.length ?? 0;
    const minimum = 8;
    record("历史有完整对话", count >= minimum, `${count} 条`);
    const fresh = await get(`/api/characters/${enc}/experience`);
    record(
      "经验文档四块齐全",
      ["# 系统提示词", "# 状态", "# 历史", "## 近期对话原文"].every((part) => String(fresh.markdown).includes(part)),
      "四块都在",
    );
  } finally {
    await server.close();
  }

  const failed = results.filter((item) => !item.ok);
  console.log(`\n汇总：${results.length - failed.length}/${results.length} 通过`);
  if (failed.length > 0) {
    console.log("未通过：", failed.map((item) => item.name).join("、"));
    process.exitCode = 1;
  }
}

await main();













