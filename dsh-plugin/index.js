import { fileURLToPath } from "node:url";
/**
 * 佳递叶思 × DeepSeek Harness 宿主插件。
 *
 * 把 Jardias3 的核心（角色目录 + 经验文档 + 摘要金字塔）作为一个服务在 DSH 进程内跑起来，
 * 给 DSH 的智能体提供四个工具：列角色、发消息、归档、回忆。
 *
 * 核心代码直接按 TypeScript 源码动态导入（Node 24 原生类型擦除），
 * 不复制一份实现，也不要求先编译。
 */

const CORE = {
  host: new URL("../src/server/host.ts", import.meta.url).href,
  clock: new URL("../src/common/clock.ts", import.meta.url).href,
  policy: new URL("../src/data-shape/config.ts", import.meta.url).href,
  config: new URL("../src/config/ipu-config.ts", import.meta.url).href,
  ipuFile: fileURLToPath(new URL("../ipu_config.json", import.meta.url)),
  echo: new URL("../src/ipu/echo-ipu.ts", import.meta.url).href,
  migrate: new URL("../src/character/migrate-character-runtime.ts", import.meta.url).href,
};

let loaded = null;

async function core() {
  if (loaded) return loaded;
  const [hostModule, clockModule, policyModule, configModule, echoModule, migrateModule] = await Promise.all([
    import(CORE.host),
    import(CORE.clock),
    import(CORE.policy),
    import(CORE.config),
    import(CORE.echo),
    import(CORE.migrate),
  ]);
  loaded = {
    createCharacterHost: hostModule.createCharacterHost,
    createSystemClock: clockModule.createSystemClock,
    DEFAULT_POLICY: policyModule.DEFAULT_POLICY,
    loadIPUConfig: configModule.loadIPUConfig,
    createIPUFromConfig: configModule.createIPUFromConfig,
    createEchoIPU: echoModule.createEchoIPU,
    migrateCharacterRuntimeData: migrateModule.migrateCharacterRuntimeData,
  };
  return loaded;
}

const hosts = new Map();
/** 每个宿主的看门狗定时器；dispose 时清掉，避免热卸载后还在跑。 */
const watchdogTimers = new Map();
/** 自检状态：页面接口有没有注册成功。 */
const selfCheck = { webServer: false, apiRegistered: false, error: null };
/** 每个宿主只启动一次：调度器 + 启动补唤醒。 */
const started = new Set();

async function startHost(host, key, settings) {
  if (started.has(key)) return;
  started.add(key);
  if (settings?.startScheduler !== false) {
    try {
      host.scheduler.start();
    } catch (error) {
      console.error("[jardias3] 调度器启动失败", error);
    }
  }
  const watchdogSeconds = Number(process.env.JARDIAS_WATCHDOG_SECONDS ?? "30");
  if (Number.isFinite(watchdogSeconds) && watchdogSeconds > 0 && typeof host.watchdog === "function") {
    let watchdogBusy = false;
    const timer = setInterval(() => {
      if (watchdogBusy) return;
      watchdogBusy = true;
      Promise.resolve()
        .then(() => host.watchdog())
        .then((results) => {
          for (const result of results) {
            const calls = result.calls?.length > 0 ? result.calls.join("、") : "（无）";
            console.log(`[jardias3] 看门狗 ${result.character}：补记 ${calls}${result.error ? `（失败：${result.error}）` : ""}`);
          }
        })
        .catch((error) => {
          console.error("[jardias3] 看门狗失败", error);
        })
        .finally(() => {
          watchdogBusy = false;
        });
    }, watchdogSeconds * 1000);
    timer.unref?.();
    watchdogTimers.set(key, timer);
    console.log(`[jardias3] 看门狗已启用：每 ${watchdogSeconds} 秒扫描一次`);
  }
  if (settings?.catchUp === false) return;
  try {
    const results = await host.catchUp();
    for (const result of results) {
      if (result.reply) console.log(`[jardias3] 补唤醒 ${result.character}：${result.reply.slice(0, 40)}`);
    }
  } catch (error) {
    console.error("[jardias3] 补唤醒失败", error);
  }
}

async function hostFor(config) {
  const rootDirectory = config.rootDirectory ?? fileURLToPath(new URL("../character_data", import.meta.url));
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const workspaceDirectory = config.workspaceDirectory ?? fileURLToPath(new URL("../workspace", import.meta.url));
  const key = `${rootDirectory}`;
  if (hosts.has(key)) return hosts.get(key);
  const {
    createCharacterHost,
    createSystemClock,
    DEFAULT_POLICY,
    loadIPUConfig,
    createIPUFromConfig,
    createEchoIPU,
    migrateCharacterRuntimeData,
  } = await core();
  migrateCharacterRuntimeData(rootDirectory);
  let ipu;
  let runtime;
  let catalog = [];
  let ipuConfig;
  try {
    ipuConfig = loadIPUConfig(CORE.ipuFile);
    const bundle = createIPUFromConfig(ipuConfig, {}, process.env);
    ipu = bundle.ipu ?? createEchoIPU();
    catalog = ipuConfig.providers.map((provider) => ({
      provider: provider.name,
      ipus: Object.entries(provider.ipus).map(([name, entry]) => ({
        name,
        model: typeof entry === "string" ? entry : entry.id,
        caps: typeof entry === "string" ? [] : entry.caps ?? [],
      })),
    }));
    runtime = {
      provider: bundle.resolved?.provider ?? "unknown",
      ipu: bundle.resolved?.ipu ?? "unknown",
      model: bundle.resolved?.model,
      capabilities: catalog
        .find((entry) => entry.provider === bundle.resolved?.provider)
        ?.ipus.find((entry) => entry.name === bundle.resolved?.ipu)?.caps ?? [],
    };
  } catch (error) {
    throw new Error(`佳递叶思：无法解析 ipu 配置（${CORE.ipuFile}）：${error.message}`);
  }
  if (!ipu) ipu = createEchoIPU();

  // 和 8090 界面宿主共用偏好（白名单/权限）、工作区、资料库、技能目录等；
  // 对齐失败就退回最小配置，至少不阻塞 DSH 里的角色对话。
  let localOptions = {};
  try {
    const { createLocalHostOptions } = await import("./host-options.js");
    localOptions = createLocalHostOptions({
      repoRoot,
      workspaceDirectory,
      now: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[jardias3] 本地服务对齐失败，退回最小配置", error);
  }

  const host = createCharacterHost({
    rootDirectory,
    policy: DEFAULT_POLICY,
    ipu,
    clock: createSystemClock(),
    workspaceDirectory,
    ...localOptions,
    runtime,
    catalog,
    ipuConfig,
    environment: process.env,
    blockingApprovals: process.env.JARDIAS_BLOCKING_APPROVALS !== "0",
    ...(config?.delegatedApproval ? { delegatedApproval: true } : {}),
  });
  hosts.set(key, host);
  await startHost(host, key, config);
  return host;
}

function text(value) {
  return [{ type: "text", text: String(value?.text ?? "") }];
}

const textOutput = {
  schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  render: (args, value) => text(value),
};

const stringParam = (description) => ({ type: "string", description });
const rangesParam = {
  type: "array",
  description: "二维时间区间，如 [[\"2026-07-12 10:01:00\",\"2026-07-12 10:01:30\"]]",
  items: { type: "array", items: { type: "string" } },
};

/**
 * 插件配置校验：Standard Schema v1 形状，宿主在激活前调用。
 * 允许缺省；给了就必须是正确类型。
 */
export const Config = {
  "~standard": {
    version: 1,
    vendor: "jardias3",
    validate(value) {
      const input = value ?? {};
      const issues = [];
      const output = {};
      if (typeof input !== "object" || Array.isArray(input)) {
        return { issues: [{ message: "config 必须是对象" }] };
      }
      const checkString = (key) => {
        if (input[key] === undefined) return;
        if (typeof input[key] !== "string" || input[key].trim().length === 0) {
          issues.push({ message: `${key} 必须是非空字符串`, path: [key] });
          return;
        }
        output[key] = input[key];
      };
      const checkBoolean = (key) => {
        if (input[key] === undefined) return;
        if (typeof input[key] !== "boolean") {
          issues.push({ message: `${key} 必须是布尔值`, path: [key] });
          return;
        }
        output[key] = input[key];
      };
      checkString("rootDirectory");
      checkString("workspaceDirectory");
      checkBoolean("startScheduler");
      checkBoolean("catchUp");
      checkBoolean("delegatedApproval");
      return issues.length > 0 ? { issues } : { value: output };
    },
  },
};
/**
 * 给 DSH 页面用的 HTTP 接口（同源 /jardias/api/*）。
 * 客户端插件通过这些接口拿角色列表、历史、用量与待审批，并发送消息/批准。
 * 用 WebResource 形状：Request 进、Response 出，便于单独测试。
 */
export function createApiResource(getHost) {
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });

  async function readJson(request) {
    try {
      return (await request.json()) ?? {};
    } catch {
      return {};
    }
  }

  return async function resource(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const host = await getHost();
    const segments = path.replace(/^\/jardias\/api\/?/, "").split("/").filter((part) => part.length > 0);

    if (request.method === "GET" && segments.length === 1 && segments[0] === "characters") {
      const characters = host.reader.list().map((character) => {
        const stats = host.reader.experience(character.name).stats;
        return { name: character.name, updatedAt: character.updatedAt, stats };
      });
      return json({ characters });
    }

    if (request.method === "GET" && segments.length === 3 && segments[0] === "characters") {
      const name = decodeURIComponent(segments[1]);
      if (segments[2] === "history") {
        const limit = Number(url.searchParams.get("limit") ?? "50");
        const messages = host.reader.history(name);
        return json({ messages: messages.slice(Math.max(0, messages.length - limit)) });
      }
      if (segments[2] === "usage") {
        return json({ usage: host.experienceOf(name).usage() });
      }
      if (segments[2] === "experience") {
        const experience = host.reader.experience(name);
        return json({ markdown: experience.markdown, stats: experience.stats });
      }
    }

    if (request.method === "GET" && segments.length === 1 && segments[0] === "metrics") {
      return json({ metrics: typeof host.metrics === "function" ? host.metrics() : {} });
    }

    if (request.method === "GET" && segments.length === 1 && segments[0] === "approvals") {
      return json({ approvals: host.approvals.list("pending") });
    }

    if (request.method === "POST" && segments.length === 1 && segments[0] === "approve") {
      const body = await readJson(request);
      const record = await host.approve(String(body.id ?? ""), String(body.approver ?? "user"));
      return json({ approval: record });
    }

    if (request.method === "POST" && segments.length === 1 && segments[0] === "reject") {
      const body = await readJson(request);
      const record = host.approvals.reject(String(body.id ?? ""), String(body.approver ?? "user"), body.reason);
      return json({ approval: record });
    }

    if (request.method === "POST" && segments.length === 1 && segments[0] === "chat") {
      const body = await readJson(request);
      // 这是 DSH 的通信入口：来源由传输层写入，不能靠调用方传、更不能冒充用户。
      const outcome = await host.chat.send({
        name: String(body.character ?? ""),
        text: String(body.message ?? ""),
        source: "DSH",
      });
      return json(outcome, outcome.ok ? 200 : 400);
    }

    return json({ error: "not found" }, 404);
  };
}
export const inject = ["tools"];

export function apply(ctx, config) {
  const settings = config ?? {};
  const disposeApi = (() => {
    const webServer = ctx.get?.("webServer");
    selfCheck.webServer = Boolean(webServer);
    if (!webServer) return null;
    try {
      const dispose = webServer.register({
        kind: "prefix",
        path: "/jardias/api",
        resource: createApiResource(() => hostFor(settings)),
        auth: "required",
      });
      selfCheck.apiRegistered = true;
      return dispose;
    } catch (error) {
      selfCheck.error = error instanceof Error ? error.message : String(error);
      console.error("[jardias3] 注册页面接口失败", error);
      return null;
    }
  })();
  const disposeList = ctx.tools.register({
    name: "jardias_list_characters",
    description: "列出佳递叶思里的角色，以及每个角色的上下文规模（时间线/话题/原文条数）。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    output: textOutput,
    async execute() {
      const host = await hostFor(settings);
      const characters = host.reader.list();
      if (characters.length === 0) return { text: "还没有任何角色目录。" };
      const lines = characters.map((character) => {
        const stats = host.reader.experience(character.name).stats;
        return `- ${character.name}: 时间线 ${stats.timelineCount} · 话题 ${stats.topicCount} · 原文 ${stats.recentCount}`;
      });
      return { text: lines.join("\n") };
    },
  });

  const disposeChat = ctx.tools.register({
    name: "jardias_chat",
    description:
      "给一个佳递叶思角色发一条消息并拿到它的回复。角色有自己的持久上下文，回复会写进它的经验文档。",
    parameters: {
      type: "object",
      properties: {
        character: stringParam("角色名，来自 jardias_list_characters"),
        message: stringParam("要对这个角色说的话"),
      },
      required: ["character", "message"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args, exec) {
      const host = await hostFor(settings);
      // DSH 的取消信号必须传进 Jardias；否则外层停止只会断开 DSH，
      // 内部角色回合仍会继续跑。
      const cancel = () => {
        try {
          host.cancelTurn(args.character);
        } catch {
          // 角色已结束或宿主没有该回合时忽略。
        }
      };
      if (exec?.signal?.aborted) cancel();
      else exec?.signal?.addEventListener("abort", cancel, { once: true });
      try {
        const outcome = await host.chat.send({
          name: args.character,
          text: args.message,
          source: "DSH",
        });
        if (!outcome.ok) throw new Error(outcome.error ?? "角色没有回应");
        return { text: String(outcome.reply ?? "") };
      } finally {
        exec?.signal?.removeEventListener("abort", cancel);
      }
    },
  });

  const disposeSelfCheck = ctx.tools.register({
    name: "jardias_self_check",
    description: "查看插件自身状态：页面接口是否注册成功、有没有 webServer 服务。排障用。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    output: textOutput,
    async execute() {
      return {
        text: [
          `webServer 可用: ${selfCheck.webServer}`,
          `页面接口已注册: ${selfCheck.apiRegistered}`,
          selfCheck.error ? `注册错误: ${selfCheck.error}` : "注册错误: 无",
        ].join("\n"),
      };
    },
  });
  const disposeCallTool = ctx.tools.register({
    name: "jardias_call_tool",
    description:
      "调用某个佳递叶思角色自己的一个工具（时策、改运行时、写状态、文件、命令、网络等），参数原样传给该工具。用 jardias_list_tools 查可用工具名。",
    parameters: {
      type: "object",
      properties: {
        character: stringParam("角色名"),
        tool: stringParam("工具名，例如 shice_schedule_add、update_runtime、update_state"),
        arguments: { type: "object", description: "该工具的参数对象", additionalProperties: true },
      },
      required: ["character", "tool", "arguments"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      const outcome = await host.tools.invoke(args.character, args.tool, args.arguments ?? {});
      return { text: `[${outcome.ok ? "OK" : "ERR"}] ${args.tool}: ${outcome.text}` };
    },
  });

  const disposeListTools = ctx.tools.register({
    name: "jardias_list_tools",
    description: "列出某个佳递叶思角色可用的工具（名字 + 参数说明）。",
    parameters: {
      type: "object",
      properties: { character: stringParam("角色名") },
      required: ["character"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      const tools = host.tools.list(args.character);
      return {
        text: tools
          .map((tool) => `- ${tool.name}: ${tool.description.slice(0, 80)}（参数：${Object.keys(tool.parameters).join("、") || "无"}）`)
          .join("\n"),
      };
    },
  });

  const disposeSupervise = ctx.tools.register({
    name: "jardias_supervise",
    description: "对角色做一次巡检：看最近的对话有没有风险或没做完的事，结论会落盘。省略 character 时巡检全部角色。",
    parameters: {
      type: "object",
      properties: { character: stringParam("只看某个角色；省略巡检全部") },
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      if (typeof host.supervise !== "function") {
        return { text: "[ERR] 宿主里的核心模块是旧版本（模块缓存），重启 DSH 后才能用这个工具。" };
      }
      const results = await host.supervise();
      const selected = args.character ? results.filter((item) => item.character === args.character) : results;
      if (selected.length === 0) return { text: "没有可巡检的角色（可能都还没有历史）。" };
      return { text: selected.map((item) => `- ${item.character}（${item.at}）：${item.note}`).join("\n") };
    },
  });

  const disposeUsage = ctx.tools.register({
    name: "jardias_usage",
    description: "查看某个角色的用量：回合数、上下文规模、累计智点，以及编辑过几次上下文。只读。",
    parameters: {
      type: "object",
      properties: { character: stringParam("角色名") },
      required: ["character"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      const experience = host.experienceOf(args.character);
      if (typeof experience.usage !== "function" || typeof experience.edits !== "function") {
        return { text: "[ERR] 宿主里的核心模块是旧版本（模块缓存），重启 DSH 后才能用这个工具。" };
      }
      const usage = experience.usage();
      const edits = experience.edits();
      return {
        text: [
          `回合: ${usage.turns}`,
          `上下文: ${usage.promptCharacters} 字符输入 / ${usage.replyCharacters} 字符输出`,
          `智点: ${usage.icp}`,
          `编辑: ${edits.length} 次`,
        ].join("\n"),
      };
    },
  });

  const disposeEditMessage = ctx.tools.register({
    name: "jardias_edit_message",
    description: "修改某个角色历史里的一条消息正文（用户反向编辑）。已被摘要覆盖的区间拒绝直接改。",
    parameters: {
      type: "object",
      properties: {
        character: stringParam("角色名"),
        id: { type: "number", description: "消息编号（history 里的下标）" },
        text: stringParam("新的正文"),
      },
      required: ["character", "id", "text"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      const experience = host.experienceOf(args.character);
      if (typeof experience.editMessage !== "function") {
        return { text: "[ERR] 宿主里的核心模块是旧版本（模块缓存），重启 DSH 后才能用这个工具。" };
      }
      const outcome = experience.editMessage(args.id, args.text);
      return { text: outcome.ok ? `[OK] 已修改 @${args.id}` : `[ERR] ${outcome.error}` };
    },
  });
  const disposeLastTurn = ctx.tools.register({
    name: "jardias_last_turn",
    description: "查看某个角色最近一轮的推理过程与分项智点（输入/思考/回答）。只读。",
    parameters: {
      type: "object",
      properties: { character: stringParam("角色名") },
      required: ["character"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      if (typeof host.lastTurnOf !== "function") {
        return { text: "[ERR] 宿主里的核心模块是旧版本（模块缓存），重启 DSH 后才能用这个工具。" };
      }
      const turn = host.lastTurnOf(args.character);
      if (!turn) return { text: `[ERR] ${args.character} 还没有在当前进程里跑过回合（重启后历史仍在，但"上一轮"只记内存）。` };
      const usage = turn.usage;
      return {
        text: [
          `回合时间: ${turn.at}`,
          `智点: 输入 ${usage.inputIcp} / 思考 ${usage.reasoningIcp} / 回答 ${usage.answerIcp} / 合计 ${usage.totalIcp}`,
          "",
          "回复:",
          turn.reply,
          "",
          "推理过程:",
          turn.reasoning.length > 0 ? turn.reasoning : "（本轮没有推理内容）",
        ].join("\n"),
      };
    },
  });
  const disposeListApprovals = ctx.tools.register({
    name: "jardias_list_approvals",
    description: "列出等待批准的写操作（写文件、恢复快照、执行命令）。批准前不会执行。",
    parameters: {
      type: "object",
      properties: {
        character: stringParam("只看某个角色；省略看全部"),
      },
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      const pending = host.approvals
        .list("pending")
        .filter((record) => !args.character || record.characterName === args.character);
      if (pending.length === 0) return { text: "没有待批准的写操作。" };
      return {
        text: pending
          .map(
            (record) =>
              `- ${record.id}｜${record.characterName}｜${record.toolName}｜${record.summary}｜${record.createdAt}`,
          )
          .join("\n"),
      };
    },
  });

  const disposeApprove = ctx.tools.register({
    name: "jardias_approve",
    description: "批准一个挂起的写操作。批准后会立即执行，并把结果送回发起它的角色。",
    parameters: {
      type: "object",
      properties: {
        id: stringParam("审批项 id，来自 jardias_list_approvals"),
        approver: stringParam("批准人名字，默认 user"),
      },
      required: ["id"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      const record = await host.approve(args.id, args.approver || "user");
      const result = record?.result?.text ?? "（没有输出）";
      return { text: `[OK] 已批准 ${args.id}：${record?.summary ?? ""}\n结果：${result}` };
    },
  });

  const disposeReject = ctx.tools.register({
    name: "jardias_reject",
    description: "打回一个挂起的写操作，可以写明理由。打回后不会执行。",
    parameters: {
      type: "object",
      properties: {
        id: stringParam("审批项 id"),
        reason: stringParam("打回理由"),
        approver: stringParam("批准人名字，默认 user"),
      },
      required: ["id"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      const record = host.approvals.reject(args.id, args.approver || "user", args.reason);
      return { text: `[OK] 已打回 ${args.id}：${record.summary}${args.reason ? `（理由：${args.reason}）` : ""}` };
    },
  });
  const disposeArchive = ctx.tools.register({
    name: "jardias_summarize",
    description:
      "把某个角色的一段时间总结成时间线摘要，并从它的上下文原文区移出。原文之后要靠 jardias_recall_topic 才能取回。",
    parameters: {
      type: "object",
      properties: {
        character: stringParam("角色名"),
        time_ranges: rangesParam,
      },
      required: ["character", "time_ranges"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      const outcome = await host.tools.invoke(args.character, "summarize_conversation", { time_ranges: args.time_ranges });
      return { text: outcome.text };
    },
  });

  const disposeArchiveTopic = ctx.tools.register({
    name: "jardias_archive_topic",
    description: "按话题给某个角色归档一段对话：原文保留，只建索引，之后可按话题名召回。",
    parameters: {
      type: "object",
      properties: {
        character: stringParam("角色名"),
        topic_label: stringParam("话题名"),
        start: { type: "string", description: "起始时间 YYYY-MM-DD HH:MM:SS" },
        end: { type: "string", description: "结束时间 YYYY-MM-DD HH:MM:SS" },
      },
      required: ["character", "topic_label", "start", "end"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      const outcome = await host.tools.invoke(args.character, "archive_recent_talk", {
        topic_label: args.topic_label,
        time_range_start: args.start,
        time_range_end: args.end,
      });
      return { text: outcome.text };
    },
  });

  const disposeRecall = ctx.tools.register({
    name: "jardias_recall_topic",
    description: "按话题名把某个角色归档过的原文召回进上下文（只读）。",
    parameters: {
      type: "object",
      properties: {
        character: stringParam("角色名"),
        topic_label: stringParam("话题名"),
        time_ranges: rangesParam,
      },
      required: ["character"],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args) {
      const host = await hostFor(settings);
      const outcome = await host.tools.invoke(args.character, "recall_topic", {
        ...(args.topic_label ? { topic_label: args.topic_label } : {}),
        ...(args.time_ranges ? { time_ranges: args.time_ranges } : {}),
      });
      return { text: outcome.text };
    },
  });
  return () => {
    disposeList();
    disposeChat();
    disposeArchive();
    disposeArchiveTopic();
    disposeCallTool();
    disposeListTools();
    disposeLastTurn();
    disposeSupervise();
    disposeUsage();
    disposeEditMessage();
    disposeListApprovals();
    disposeApprove();
    disposeReject();
      disposeSelfCheck();
      disposeApi?.();
      for (const timer of watchdogTimers.values()) clearInterval(timer);
      watchdogTimers.clear();
      for (const instance of hosts.values()) instance.scheduler.stop();
    disposeRecall();
  };
}















