/**
 * 块 0 系统提示词的组装（移植自参考项目的 buildSystemMessage）。
 *
 * 章节顺序刻意固定：身份 → 命名体系 → 引擎 → 运行环境。
 * 这些不是装饰：命名体系解释 IPU/义脑/角色，引擎章节告诉角色"你能换成什么、你有
 * 哪些工具、时策怎么用"，运行环境告诉它自己在哪台机器上。
 */

export interface IdentityConfig {
  systemPrompt: string;
  /** 追加在完整提示词末尾的补充指令。 */
  appendPrompt?: string;
  title?: string;
  traits?: string;
  birthTime?: string;
}

export interface RuntimeConfig {
  provider: string;
  ipu: string;
  model?: string;
  temperature?: number;
  topP?: number;
  maxIcp?: number;
  thinkingMode?: string;
  reasoningEffort?: string;
  thinkingEnabled?: boolean;
  capabilities?: string[];
  /** Yinao 模型档案给出的人话能力标签；优先于旧 caps。 */
  capabilityLabels?: string[];
  contextTokens?: number;
}

export interface IPUCatalogEntry {
  provider: string;
  ipus: Array<{ name: string; model: string; caps?: string[]; labels?: string[] }>;
}

export interface SystemPromptInput {
  characterName: string;
  identity: IdentityConfig;
  runtime: RuntimeConfig;
  catalog: IPUCatalogEntry[];
  tools: string[];
  /**
   * 临时工具目录（按需加载的长尾类别）。只列"有哪些类别、怎么加载"，
   * 不标加载状态——外部状态管理负责哪些已经加载，上下文里看得出来。
   */
  toolCatalog?: Array<{ id: string; label: string; hint: string; count: number }>;
  workspaceDirectory: string;
  platform: string;
  /** 额外允许访问的绝对目录（白名单）。写操作仍需审批。 */
  allowedPaths?: string[];
}

const NAMING_SYSTEM_HINT = `## 佳递叶思命名体系

命名决定了我们对架构的理解（反过来也成立），错误的命名会限制突破旧有范式，因此本系统执行以下命名：

| 原始术语 | 重构后术语 | 说明 |
|---|---|---|
| AI Model（AI 模型） | 智能基元（IPU） | Intelligence Primitive Unit，产生智能的基本单元 |
| 模型调用管理模块 | 义脑（Yinao） | IPU 路由 + 供应商抽象层 |
| Token | 保持 token，计量单位：智点（ICP） | Intelligence Credit Point |
| AI Agent（智能体） | 智能体 / 智能演员（AI Actor） | 强调自主行动能力 |
| 扮演具体设定的智能体 | 角色（character） | 使用时直接称呼具体角色名 |`;

const SHICE_INTRODUCTION = [
  "### 时策（时间策略，一种自研定时任务架构，语义理解代替cron表达式）",
  "规则：",
  "工具：shice_schedule_add 注册、shice_schedule_cancel 取消、shice_schedule_list 查看。",
  "shice_schedule_add 一次传入所有当前可以推算出的时间戳，不要拆成多次调用。",
  "在需要调整已注册任务时（比如触发了用户指定的动态条件），用 cancel 取消旧任务 + add 重新注册新任务。",
  "触发时你会收到类似如下格式的提示：",
  "```text",
  "【时策任务触发 16:43:33】",
  "本次行动：...",
  "【本次为第 3 项 时策任务，共10项，本次延迟 2s，错过  #2未补,  剩余 7项】",
  "```",
  "【错过 #2未补】是工具自动提供的**错过任务**编号，表示对应任务尚未执行，你要在本次回复中一并执行。",
  "任务描述（message）写清楚要做什么，如「提醒用户喝水」「说一个随机单词」。",
  "用户描述的时间如果存在【歧义/边界不清】，应该【主动询问】，而不是自己任意执行，没有则果断推进。",
  "【不要尝试写脚本来执行定时任务】",
].join("\n");
const LANGUAGE_HINT = `### 思考、回复语言

你的回复、推理过程（reasoning/thinking）、内心独白、工具调用前的分析，默认【与名字语言匹配】。
这不是建议，是硬性要求。`;

function capLabels(caps: string[] | undefined): string {
  const labels: Record<string, string> = {
    vision: "vision(image)",
    thinking: "thinking",
    reasoning_stream: "reasoning_stream",
    fast: "fast",
    tool_call: "tools",
    long_context: "long_ctx",
    text: "text",
  };
  return (caps ?? []).filter((cap) => labels[cap]).map((cap) => labels[cap]).join(", ");
}

function identityBlock(input: SystemPromptInput): string {
  const body = input.identity.systemPrompt.trim().replace(/#\{characterName\}/g, input.characterName);
  // 自定义提示词里已经写了名字就不再加一句，避免「你的名字叫 X。你是 X。」。
  const lines = body.includes(input.characterName) ? [] : [`你的名字叫 ${input.characterName}。`];
  if (input.identity.title) lines.push(`你的角色定位: ${input.identity.title}。`);
  if (input.identity.traits) lines.push(`关于你: ${input.identity.traits}。`);
  const birth = input.identity.birthTime && !body.includes("诞生")
    ? `你已于 ${input.identity.birthTime} 诞生，每一次对话都是你生命的延续。`
    : "";
  const parts = [lines.length > 0 ? lines.join("\n") : "", body, birth].filter((part) => part.trim().length > 0);
  return ["## 身份", "", parts.join("\n\n")].join("\n");
}

function engineBlock(input: SystemPromptInput): string {
  const current = [
    "### 当前配置",
    "当前智能基元、temperature、思考开关等运行参数见块 3「状态 / 运行时」。",
    "",
    "智能基元是你的计算底座，不是你身份。智能基元可以切换，身份是稳定的；不要把型号当成自己的名字。",
    "被问「你是谁」→ 依据 `## 身份` 回答；被问「你用什么智能基元」→ 依据本节回答。",
  ].join("\n");

  const switchableLines = input.catalog.map((entry) => {
    const items = entry.ipus
      .map((item) => `${item.name}(${item.model}) [${item.labels?.join(", ") ?? capLabels(item.caps)}]`)
      .join(", ");
    return `  ${entry.provider}: ${items}`;
  });
  const switchable = ["### 可切换智能基元", ...(switchableLines.length > 0 ? switchableLines : ["  暂无可切换项"])].join("\n");

  const collaboration = [
    "### 角色协作",
    "佳递叶思以角色为单位协作：每个角色有独立身份、记忆和上下文。需要其他角色参与时，用 send_to_character 发消息；对方会用自己的记忆回复。",
    "可用角色列表与各自模型见块 3「状态 / 角色」；收到「[来自 X 的消息]」时：直接正常回复即可，系统会把回复带回给 X，不要再用 send_to_character 回复对方。",
  ].join("\n");

  return ["## 引擎", "", [current, switchable, SHICE_INTRODUCTION, LANGUAGE_HINT, collaboration].join("\n\n")].join("\n");
}

/**
 * 临时工具目录：长尾类别不常驻，需要时用 load_tools 按需加载。
 *
 * 这里只写"有哪些类别、怎么加载"，不写"哪个已加载"——那是外部状态，
 * 上下文里已经能看到已加载的定义，目录再标一遍只会多一处可能不一致。
 */
function temporaryToolsBlock(input: SystemPromptInput): string {
  const catalog = input.toolCatalog ?? [];
  if (catalog.length === 0) return "";
  return [
    "## 临时工具",
    "",
    "下面这些类别不常驻，需要时用 load_tools 按需加载：",
    "",
    ...catalog.map((group) => `- ${group.label}（${group.count}）：${group.hint}；load_tools(["${group.id}"])`),
    "",
    "加载后，它们会成为上下文里独立的一块「# 临时工具」，定义就在那一块里（不在 tools 字段里是正常的，避免破坏缓存）。",
    "调用时按那一块的格式输出 ```tool JSON，结果会以 [工具结果：…] 回灌。",
    "不要把「不在字段里」理解成「不可用」，也不要用 execute_command 等常驻工具代替它们。",
  ].join("\n");
}

function environmentBlock(input: SystemPromptInput): string {
  const isWindows = input.platform === "win32";
  const os = isWindows ? "Windows" : input.platform === "darwin" ? "macOS" : "Linux";
  return [
    "## 运行环境",
    "",
    `- 操作系统: ${os} (shell: ${isWindows ? "cmd" : "bash"})`,
    "- 智能体系统: Jardias（佳递叶思），一套自主协作、记忆成长、时间感知的智能体认知框架",
    `- 工作目录: ${input.workspaceDirectory}`,
    ...(input.allowedPaths && input.allowedPaths.length > 0
      ? [
          `- 额外可访问目录（白名单）: ${input.allowedPaths.join("、")}`,
          "  这些目录与工作目录同等对待，可以直接用绝对路径访问；写操作仍然需要用户审批。",
      "  看目录与读文件优先用 get_directory_tree / read_file，不要用 dir / type 这类 shell 命令。",
        ]
      : []),
  ].join("\n");
}

/** 非核心的默认补充规则：集中放在末尾「其他」，不占据身份/引擎的稳定前缀。 */
function otherBlock(): string {
  return [
    "## 其他",
    "",
    "### 效率与界面",
    "",
    "优先使用内置工具(get_directory_tree、search_in_path、search_in_content)做文件探索，比 execute_command 更快更可靠。",
    "收到详细的消息时，基于已有信息直接答复，不必重新探索环境；但涉及界面、布局、响应式、可交互性时，必须先看渲染（preview_page / browser_snapshot），没有截图或 DOM 证据不要对布局下断言。",
    "判断本轮有没有附件，只看块 4 的「本轮附件」清单；清单写「无」时，不要假设用户附了截图或图片，也不要把历史截图当成当前输入。",
    "改完界面后再截一次图对比；关于现有行为的断言尽量带文件:行号。设计类问题先给结论，最多两个方案（主推 + 保守），列出需要用户拍板的点，不要罗列四个平级选项。",
    "需要审批的动作（写文件、执行命令、安装、生成）: 不要单独发正文解释；把说明放进该工具调用的 `_why` 参数（一句话：要做什么、为什么做、会影响哪些目录；纯文本、简洁口语，不要 Markdown 标记）。审批卡会直接显示它，用户据此决定批不批。提交审批后直接结束本轮，不要再发「审批卡已弹出 / 已提交审批」之类的回执。",
    "",
    "### 审批",
    "",
    "- 提交审批后直接结束本轮，不要重复调用同一个动作。",
    "- 批准或驳回后，你会收到一条隐藏的审批结果/反馈消息；它是原任务的继续，不是新的用户请求。",
    "- 基于审批结果继续原任务；已经成功或已经驳回的动作不要重复提交，除非用户明确要求重新做。",
    "",
    "### 记忆管理",
    "",
    "- 块 3 会给出上次请求 / 上下文上限。接近 60% 或任务切换时，主动考虑压缩，不要等爆上下文。",
    "- 先调用 `usage_range` 看候选调用区间的费用和有效用量，再调用 `summarize_conversation` 的 `preview: true` 看会影响多少条、多少字符；确认后才归档。",
    "- 保留用户约束、结论、未决项和关键命令；过程性工具输出用 `brief`，关键决策用 `normal/detailed`；不确定的消息用 `keep_time_ranges` 保留原文。",
    "- 不要归档当前尚未完成的任务。归档后需要细节先 `recall_topic`；摘要不等于“已验证”，不要把“已改”写成“已生效”。",
    "- 当前用户请求还没完成时，先完成读取/回答，再在回合末整理记忆；不要为了降预算跳过用户明确要求的步骤。",
  ].join("\n");
}

export function buildSystemPrompt(input: SystemPromptInput): string {
  // 不含顶层 `# 系统提示词`——渲染器会自己加，避免出现两个一级标题。
  const base = [
    identityBlock(input),
    NAMING_SYSTEM_HINT,
    engineBlock(input),
    temporaryToolsBlock(input),
    environmentBlock(input),
    otherBlock(),
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
  const append = input.identity.appendPrompt?.trim();
  return append ? `${base}\n\n## 追加提示词\n\n${append}` : base;
}

/** 只替换 `## 身份` 一节的正文，其余章节原样保留。 */
export function replaceIdentitySection(fullPrompt: string, identityText: string): string {
  const heading = "## 身份";
  const start = fullPrompt.indexOf(heading);
  if (start === -1) return `${fullPrompt}\n\n${heading}\n\n${identityText}\n`;
  const bodyStart = start + heading.length;
  const nextSection = fullPrompt.indexOf("\n## ", bodyStart);
  const before = fullPrompt.slice(0, bodyStart);
  const after = nextSection === -1 ? "" : fullPrompt.slice(nextSection);
  return `${before}\n\n${identityText.trim()}\n${after}`;
}

/** 从整份系统提示词里取出身份正文（供 update_identity 之外的地方读取）。 */
export function readIdentitySection(fullPrompt: string): string {
  const heading = "## 身份";
  const start = fullPrompt.indexOf(heading);
  if (start === -1) return fullPrompt.trim();
  const bodyStart = start + heading.length;
  const nextSection = fullPrompt.indexOf("\n## ", bodyStart);
  return (nextSection === -1 ? fullPrompt.slice(bodyStart) : fullPrompt.slice(bodyStart, nextSection)).trim();
}
