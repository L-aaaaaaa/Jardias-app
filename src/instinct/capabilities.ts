/**
 * 内置能力注册表：每个能力都有严格的输入/输出校验器和给模型的 JSON Schema。
 *
 * 这些能力都是"单步、有界、只给建议"的判断；没有一个允许自由文本输出，
 * 也没有一个能审批或执行动作。
 */

import type {
  AddressGateInput,
  ClassifyUtteranceInput,
  InstinctCapabilityDefinition,
  InstinctCapabilityName,
  InstinctValidation,
  PointerGroundingInput,
  PointerGroundingOutput,
  StepDoneInput,
} from "./types.ts";

function ok<T>(value: T): InstinctValidation<T> {
  return { ok: true, value };
}

function invalid<T = never>(reason: string): InstinctValidation<T> {
  return { ok: false, reason };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function unexpectedKeys(record: Record<string, unknown>, allowed: readonly string[]): string | null {
  const extra = Object.keys(record).filter((key) => !allowed.includes(key));
  return extra.length > 0 ? extra.join(", ") : null;
}

interface CapabilitySpec<I, O> {
  name: InstinctCapabilityName;
  description: string;
  validateInput(input: unknown): InstinctValidation<I>;
  validateOutput(output: unknown, input: I): InstinctValidation<O>;
  outputSchema(input: I): Record<string, unknown>;
  instructions(context: { character: string; input: I }): string;
}

function defineCapability<I, O>(spec: CapabilitySpec<I, O>): InstinctCapabilityDefinition {
  return {
    name: spec.name,
    description: spec.description,
    validateInput: spec.validateInput,
    validateOutput: (output, input) => spec.validateOutput(output, input as I),
    outputSchema: (input) => spec.outputSchema(input as I),
    instructions: (context) => spec.instructions({ character: context.character, input: context.input as I }),
  };
}

function decisionInstructions(character: string, task: string): string {
  return [
    "你是佳递叶思直觉层的能力服务：只做一次有界判断，不做自由对话，不调用工具，不执行动作，也不审批动作。",
    "不要使用角色经验文档或历史，只根据本次输入判断。",
    `当前角色：${character}。`,
    task,
    "只输出一个符合给定 JSON Schema 的 JSON 值；不要 Markdown 代码块，不要任何解释或前后缀文字。",
  ].join("\n");
}

const addressGate = defineCapability<AddressGateInput, boolean>({
  name: "address-gate",
  description: "判断一段发言是否在称呼当前角色（群聊场景的回应门槛）。",
  validateInput(input) {
    if (!isRecord(input)) return invalid("address-gate 输入必须是对象");
    const extra = unexpectedKeys(input, ["text", "context"]);
    if (extra) return invalid(`address-gate 输入包含未知字段：${extra}`);
    if (!isNonEmptyString(input.text)) return invalid("address-gate.text 必须是非空字符串");
    if (input.context !== undefined && typeof input.context !== "string") {
      return invalid("address-gate.context 必须是字符串");
    }
    return ok({
      text: input.text,
      ...(input.context !== undefined ? { context: input.context } : {}),
    });
  },
  validateOutput(output) {
    if (typeof output === "boolean") return ok(output);
    if (!isRecord(output)) {
      return invalid("address-gate 输出必须是布尔值或 {addressed: boolean}");
    }
    const extra = unexpectedKeys(output, ["addressed"]);
    if (extra) return invalid(`address-gate 输出包含未知字段：${extra}`);
    if (typeof output.addressed !== "boolean") {
      return invalid("address-gate.addressed 必须是布尔值");
    }
    return ok(output.addressed);
  },
  outputSchema() {
    return {
      anyOf: [
        { type: "boolean" },
        {
          type: "object",
          properties: { addressed: { type: "boolean" } },
          required: ["addressed"],
          additionalProperties: false,
        },
      ],
    };
  },
  instructions({ character }) {
    return decisionInstructions(
      character,
      [
        "任务：判断输入 JSON 的 text 是否在称呼/指向当前角色，而不是在跟其他角色说话或自言自语。",
        "context 是可选字段，表示最近上下文。只返回 true/false 或 {addressed: boolean}。",
      ].join("\n"),
    );
  },
});

const stepDone = defineCapability<StepDoneInput, boolean>({
  name: "step-done",
  description: "根据观察判断一个步骤是否已经完成。",
  validateInput(input) {
    if (!isRecord(input)) return invalid("step-done 输入必须是对象");
    const extra = unexpectedKeys(input, ["step", "observation"]);
    if (extra) return invalid(`step-done 输入包含未知字段：${extra}`);
    if (!isNonEmptyString(input.step)) return invalid("step-done.step 必须是非空字符串");
    if (!isNonEmptyString(input.observation)) return invalid("step-done.observation 必须是非空字符串");
    return ok({ step: input.step, observation: input.observation });
  },
  validateOutput(output) {
    return typeof output === "boolean" ? ok(output) : invalid("step-done 输出必须是布尔值");
  },
  outputSchema() {
    return { type: "boolean" };
  },
  instructions({ character }) {
    return decisionInstructions(
      character,
      "任务：根据输入 JSON 的 observation 判断 step 是否已经完成，只返回 true 或 false。",
    );
  },
});

const pointerGrounding = defineCapability<PointerGroundingInput, PointerGroundingOutput>({
  name: "pointer-grounding",
  description: "在图像中定位目标描述的中心点；无宽高时用 0..1 归一化坐标，有宽高时用像素坐标。",
  validateInput(input) {
    if (!isRecord(input)) return invalid("pointer-grounding 输入必须是对象");
    const extra = unexpectedKeys(input, ["image", "target", "width", "height"]);
    if (extra) return invalid(`pointer-grounding 输入包含未知字段：${extra}`);
    if (!isNonEmptyString(input.image)) return invalid("pointer-grounding.image 必须是非空字符串");
    if (!isNonEmptyString(input.target)) return invalid("pointer-grounding.target 必须是非空字符串");
    const hasWidth = input.width !== undefined;
    const hasHeight = input.height !== undefined;
    if (hasWidth !== hasHeight) return invalid("pointer-grounding 的 width 与 height 必须同时提供");
    if (hasWidth) {
      if (!isFiniteNumber(input.width) || !Number.isInteger(input.width) || input.width <= 0) {
        return invalid("pointer-grounding.width 必须是正整数");
      }
      if (!isFiniteNumber(input.height) || !Number.isInteger(input.height) || input.height <= 0) {
        return invalid("pointer-grounding.height 必须是正整数");
      }
    }
    return ok({
      image: input.image,
      target: input.target,
      ...(hasWidth ? { width: input.width as number, height: input.height as number } : {}),
    });
  },
  validateOutput(output, input) {
    if (!isRecord(output)) return invalid("pointer-grounding 输出必须是 {x, y} 对象");
    const extra = unexpectedKeys(output, ["x", "y"]);
    if (extra) return invalid(`pointer-grounding 输出包含未知字段：${extra}`);
    if (!isFiniteNumber(output.x) || !isFiniteNumber(output.y)) {
      return invalid("pointer-grounding 的 x、y 必须是有限数字");
    }
    const maxX = input.width ?? 1;
    const maxY = input.height ?? 1;
    if (output.x < 0 || output.x > maxX || output.y < 0 || output.y > maxY) {
      return invalid(`pointer-grounding 坐标越界：允许范围为 x∈[0,${maxX}]、y∈[0,${maxY}]`);
    }
    return ok({ x: output.x, y: output.y });
  },
  outputSchema(input) {
    const maxX = input.width ?? 1;
    const maxY = input.height ?? 1;
    return {
      type: "object",
      properties: {
        x: { type: "number", minimum: 0, maximum: maxX },
        y: { type: "number", minimum: 0, maximum: maxY },
      },
      required: ["x", "y"],
      additionalProperties: false,
    };
  },
  instructions({ character }) {
    return decisionInstructions(
      character,
      [
        "任务：在输入 JSON 的 image 里定位 target 所指对象的中心点，返回 {x, y}。",
        "输入带了 width/height 时坐标是像素值；否则坐标是 0..1 归一化值。",
      ].join("\n"),
    );
  },
});

const classifyUtterance = defineCapability<ClassifyUtteranceInput, string>({
  name: "classify-utterance",
  description: "把一段发言分类到调用方给出的标签之一。",
  validateInput(input) {
    if (!isRecord(input)) return invalid("classify-utterance 输入必须是对象");
    const extra = unexpectedKeys(input, ["text", "labels"]);
    if (extra) return invalid(`classify-utterance 输入包含未知字段：${extra}`);
    if (!isNonEmptyString(input.text)) return invalid("classify-utterance.text 必须是非空字符串");
    if (!Array.isArray(input.labels) || input.labels.length === 0) {
      return invalid("classify-utterance.labels 必须是非空字符串数组");
    }
    const labels: string[] = [];
    for (const label of input.labels) {
      if (!isNonEmptyString(label)) return invalid("classify-utterance.labels 的每一项都必须是非空字符串");
      if (labels.includes(label)) return invalid(`classify-utterance.labels 包含重复标签：${label}`);
      labels.push(label);
    }
    return ok({ text: input.text, labels });
  },
  validateOutput(output, input) {
    if (typeof output !== "string") return invalid("classify-utterance 输出必须是字符串");
    if (!input.labels.includes(output)) {
      return invalid(`classify-utterance 输出必须是 labels 之一：${input.labels.join("、")}`);
    }
    return ok(output);
  },
  outputSchema(input) {
    return { type: "string", enum: [...input.labels] };
  },
  instructions({ character }) {
    return decisionInstructions(
      character,
      [
        "任务：把输入 JSON 的 text 分类到 labels 中的一个，只能原样返回一个标签字符串。",
        "labels 是调用方提供的可选标签。",
      ].join("\n"),
    );
  },
});

/** 初始注册的全部能力。新增能力应该同样提供严格校验器，而不是放宽已有能力。 */
export const BUILTIN_CAPABILITIES: readonly InstinctCapabilityDefinition[] = [
  addressGate,
  stepDone,
  pointerGrounding,
  classifyUtterance,
];

export function createCapabilityRegistry(
  definitions: readonly InstinctCapabilityDefinition[] = BUILTIN_CAPABILITIES,
): Map<string, InstinctCapabilityDefinition> {
  const registry = new Map<string, InstinctCapabilityDefinition>();
  for (const definition of definitions) registry.set(definition.name, definition);
  return registry;
}
