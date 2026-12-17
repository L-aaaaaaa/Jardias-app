/**
 * 工具约定：能力三件套里的"调用者"入口。
 *
 * 每个工具声明名字、说明、参数表；参数强校验（多余字段直接拒绝），
 * 调用结果统一是"给模型看的一段人话"，不是异常堆栈。
 */

export interface ParameterSchema {
  type: "string" | "number" | "boolean" | "array";
  required?: boolean;
  description?: string;
}

export interface RuntimeView {
  provider: string;
  ipu: string;
  model?: string;
  temperature?: number;
  topP?: number;
  maxIcp?: number;
  thinkingMode?: string;
  reasoningEffort?: string;
  thinkingEnabled?: boolean;
  /** 当前模型支持的思考档位；没有就不做模型级限制。 */
  reasoningEfforts?: string[];
  capabilities?: string[];
}

export interface RuntimePatch {
  provider?: string;
  ipu?: string;
  temperature?: number;
  topP?: number;
  maxIcp?: number;
  thinkingMode?: string;
  reasoningEffort?: string;
  thinkingEnabled?: boolean;
}

export interface RuntimeCapability {
  /** 当前可切换的智能基元组合。 */
  options(): Array<{ provider: string; ipu: string; model: string }>;
  /** 当前生效的运行时参数。 */
  current(): RuntimeView;
  /** 写入覆盖；返回写入后的参数。 */
  update(patch: RuntimePatch): RuntimeView;
}

export interface ToolContext {
  characterName: string;
  /** 审批说明；由 tool-service 从 `_why` 提取，不是工具业务参数。 */
  why?: string;
  /** 当前工具调用 id；审批卡用它把审批挂回具体 tool call。 */
  callId?: string;
  experience: import("../plugins/experience-plugin.ts").ExperienceService;
  runtime?: RuntimeCapability;
  /** 本轮中止信号：长命令、外部调用要据此停手。 */
  signal?: AbortSignal;
  /** 工具往本轮事件流里推自定义事件（提问卡等）；没有就只返回值。 */
  emit?: (event: import("../weaver/tool-loop.ts").ToolLoopEvent) => void;
}

export interface ToolResult {
  ok: boolean;
  text: string;
  /** 需要给模型看的图片等内容（read_image 用）；工具循环会作为下一条 user 片段注入。 */
  parts?: import("../ipu/ipu.ts").IPUMessagePart[];
}

export interface ToolDefinition {
  /** 只读且无副作用：同一轮里可以并行执行。 */
  concurrencySafe?: boolean;
  name: string;
  description: string;
  parameters: Record<string, ParameterSchema>;
  invoke(context: ToolContext, args: Record<string, unknown>): Promise<ToolResult>;
}

export interface ToolSummary {
  /** 只读且无副作用：同一轮里可以并行执行。 */
  concurrencySafe?: boolean;
  name: string;
  description: string;
  parameters: Record<string, ParameterSchema>;
}

export interface ToolRegistry {
  list(): ToolSummary[];
  invoke(name: string, context: ToolContext, args: Record<string, unknown>): Promise<ToolResult>;
  /** 动态登记（MCP 等）；同名工具覆盖旧的。 */
  register(definitions: ToolDefinition[]): void;
}

function valueMatchesType(value: unknown, type: ParameterSchema["type"]): boolean {
  if (type === "array") return Array.isArray(value);
  return typeof value === type;
}

export function validateToolArguments(
  schema: Record<string, ParameterSchema>,
  args: Record<string, unknown>,
): { ok: true } | { ok: false; error: string } {
  for (const key of Object.keys(args)) {
    if (!(key in schema)) return { ok: false, error: `多余的参数: ${key}` };
  }
  for (const [key, field] of Object.entries(schema)) {
    const present = key in args;
    if (!present) {
      if (field.required) return { ok: false, error: `缺少必填参数: ${key}` };
      continue;
    }
    if (!valueMatchesType(args[key], field.type)) {
      return { ok: false, error: `参数 ${key} 期望 ${field.type}，实际 ${Array.isArray(args[key]) ? "array" : typeof args[key]}` };
    }
  }
  return { ok: true };
}

export function createToolRegistry(definitions: ToolDefinition[]): ToolRegistry {
  const byName = new Map<string, ToolDefinition>();
  for (const definition of definitions) {
    if (byName.has(definition.name)) throw new Error(`工具名重复: ${definition.name}`);
    byName.set(definition.name, definition);
  }
  return {
    list() {
      return definitions.map((definition) => ({
        name: definition.name,
        description: definition.description,
        parameters: definition.parameters,
      }));
    },
    async invoke(name, context, args) {
      const definition = byName.get(name);
      if (!definition) return { ok: false, text: `没有工具 ${name}。可用工具: ${definitions.map((item) => item.name).join("、")}` };
      const validated = validateToolArguments(definition.parameters, args);
      if (!validated.ok) return { ok: false, text: `参数不合法：${validated.error}` };
      try {
        return await definition.invoke(context, args);
      } catch (error) {
        return { ok: false, text: `工具执行失败：${error instanceof Error ? error.message : String(error)}` };
      }
    },
    register(added) {
      for (const definition of added) {
        byName.set(definition.name, definition);
        const index = definitions.findIndex((item) => item.name === definition.name);
        if (index === -1) definitions.push(definition);
        else definitions[index] = definition;
      }
    },
  };
}
