/**
 * 工具声明 → 请求 `tools` 字段的 JSON Schema。
 *
 * 单独成模块是为了打破循环依赖：经验文档渲染要写这份 schema，工具循环要发这份 schema，
 * 两边必须用同一个函数，才能保证"文档里的定义"和"发出去的 tools 字段"逐字一致。
 */

import type { IPUToolSchema } from "../ipu/ipu.ts";
import type { ParameterSchema } from "./registry.ts";

export interface ToolSchemaSource {
  name: string;
  description: string;
  parameters: Record<string, ParameterSchema>;
}

export function toIPUToolSchema(tool: ToolSchemaSource): IPUToolSchema {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, field] of Object.entries(tool.parameters)) {
    properties[key] = {
      type: field.type === "array" ? "array" : field.type,
      description: field.description ?? "",
      ...(field.type === "array" ? { items: {} } : {}),
    };
    if (field.required) required.push(key);
  }
  return {
    name: tool.name,
    description: tool.description,
    parameters: { type: "object", properties, required, additionalProperties: false },
  };
}

export function toIPUToolSchemas(tools: readonly ToolSchemaSource[]): IPUToolSchema[] {
  return tools.map(toIPUToolSchema);
}
