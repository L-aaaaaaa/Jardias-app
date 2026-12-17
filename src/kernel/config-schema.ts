/**
 * 配置强校验：多余字段直接拒绝，不静默走默认。
 */

export type FieldType = "string" | "number" | "boolean";

export interface FieldSchema {
  type: FieldType;
  required?: boolean;
  default?: unknown;
  description?: string;
}

export type ConfigSchema = Record<string, FieldSchema>;

export function validateConfig(schema: ConfigSchema, input: Record<string, unknown>): Record<string, unknown> {
  const errors: string[] = [];
  for (const key of Object.keys(input)) {
    if (!(key in schema)) errors.push(`多余字段: ${key}`);
  }
  const output: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema)) {
    if (!(key in input)) {
      if ("default" in field) {
        output[key] = field.default;
        continue;
      }
      if (field.required) errors.push(`缺少必填字段: ${key}`);
      continue;
    }
    const value = input[key];
    if (typeof value !== field.type) {
      errors.push(`字段 ${key} 期望 ${field.type}，实际 ${typeof value}`);
      continue;
    }
    output[key] = value;
  }
  if (errors.length > 0) throw new Error(`配置校验失败:\n- ${errors.join("\n- ")}`);
  return output;
}
