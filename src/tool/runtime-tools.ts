/**
 * 运行时工具：让角色自己换智能基元、调温度。
 *
 * 与身份不同，运行参数只是底座——换模型不改人格，下一次模型请求生效。
 */

import type { ToolDefinition } from "./registry.ts";

/** MiniMax M4 / M3.1-Flash 支持 low→xhigh→max 五档；DeepSeek 只认前四档，多传会被忽略。 */
export const REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export function createRuntimeTools(): ToolDefinition[] {
  const updateRuntime: ToolDefinition = {
    name: "update_runtime",
    description: [
      "更新你自己的运行时参数：换智能基元（provider / ipu）或调温度。",
      "",
      "**下一次模型请求即生效**（同一回合的下一轮就会用新配置）；本轮已经开始的生成不受影响。换智能基元不改你的身份——型号不是名字。",
      "工具会校验智能基元是否存在以及对应 API Key；**直接调用即可，不需要先用命令检查密钥环境变量**。",
      "",
      "**什么时候用**：用户要求换模型、换供应商、调温度；或你自己判断当前参数不适合任务时。",
      "**参数互斥**：`provider` 与 `ipu` 必须来自工具返回的可用清单，不能凭空写。",
    ].join("\n"),
    parameters: {
      provider: { type: "string", description: "供应商名，如 deepseek；不传则保持不变" },
      ipu: { type: "string", description: "智能基元短名，如 v4-pro；不传则保持不变" },
      temperature: { type: "number", description: "0~2 之间的采样温度；不传则保持不变" },
      top_p: { type: "number", description: "0~1 之间的核采样；不传则保持不变" },
      max_icp: { type: "number", description: "单轮允许的最大智点；不传则保持不变" },
      thinking_mode: { type: "string", description: "auto / always / never；不传则保持不变" },
      reasoning_effort: { type: "string", description: "low / medium / high / xhigh / max；不传则保持不变" },
      thinking_enabled: { type: "boolean", description: "是否开启思考；不传则保持不变" },
    },
    async invoke(context, args) {
      const runtime = context.runtime;
      if (!runtime) return { ok: false, text: "这个角色没有运行时能力（宿主没有加载供应商配置）。" };

      const patch: {
        provider?: string;
        ipu?: string;
        temperature?: number;
        topP?: number;
        maxIcp?: number;
        thinkingMode?: string;
        reasoningEffort?: string;
        thinkingEnabled?: boolean;
      } = {};
      if (typeof args.provider === "string" && args.provider.trim().length > 0) patch.provider = args.provider.trim();
      if (typeof args.ipu === "string" && args.ipu.trim().length > 0) patch.ipu = args.ipu.trim();
      if (args.temperature !== undefined) {
        const temperature = Number(args.temperature);
        if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
          return { ok: false, text: "temperature 必须是 0~2 之间的数字。" };
        }
        patch.temperature = temperature;
      }
      if (typeof args.top_p !== "undefined") {
        const topP = Number(args.top_p);
        if (!Number.isFinite(topP) || topP <= 0 || topP > 1) return { ok: false, text: "top_p 必须是 (0, 1] 之间的数字。" };
        patch.topP = topP;
      }
      if (typeof args.max_icp !== "undefined") {
        const maxIcp = Number(args.max_icp);
        if (!Number.isFinite(maxIcp) || maxIcp <= 0) return { ok: false, text: "max_icp 必须是正数。" };
        patch.maxIcp = Math.floor(maxIcp);
      }
      if (typeof args.thinking_mode === "string") {
        const mode = args.thinking_mode.trim();
        if (!["auto", "always", "never"].includes(mode)) return { ok: false, text: "thinking_mode 只能是 auto / always / never。" };
        patch.thinkingMode = mode;
      }
      if (typeof args.reasoning_effort === "string") {
        const effort = args.reasoning_effort.trim();
        if (!REASONING_EFFORTS.includes(effort as (typeof REASONING_EFFORTS)[number])) {
          return { ok: false, text: `reasoning_effort 只能是 ${REASONING_EFFORTS.join(" / ")}。` };
        }
        const supported = runtime.current().reasoningEfforts;
        if (Array.isArray(supported) && supported.length > 0 && !supported.includes(effort)) {
          return { ok: false, text: `这个模型只支持 ${supported.join(" / ")} 档思考深度。` };
        }
        patch.reasoningEffort = effort;
      }
      if (typeof args.thinking_enabled === "boolean") patch.thinkingEnabled = args.thinking_enabled;
      if (Object.keys(patch).length === 0) return { ok: false, text: "没有要改的参数：至少要给 provider、ipu、temperature 之一。" };

      const available = runtime.options();
      if (patch.ipu !== undefined || patch.provider !== undefined) {
        const current = runtime.current();
        const wantedProvider = patch.provider ?? current.provider;
        const wantedIPU = patch.ipu ?? current.ipu;
        const exists = available.some((item) => item.provider === wantedProvider && item.ipu === wantedIPU);
        if (!exists) {
          const list = available.map((item) => `${item.provider}/${item.ipu}`).join("、");
          return { ok: false, text: `没有这个智能基元：${wantedProvider}/${wantedIPU}。可用：${list}` };
        }
      }

      let next: { provider: string; ipu: string; model?: string; temperature?: number };
      try {
        next = runtime.update(patch);
      } catch (error) {
        return { ok: false, text: `更新失败：${error instanceof Error ? error.message : String(error)}` };
      }
      const changed = Object.keys(patch)
        .map((key) => {
          if (key === "ipu") return `IPU=${patch.ipu}`;
          if (key === "topP") return `top_p=${patch.topP}`;
          if (key === "maxIcp") return `max_icp=${patch.maxIcp}`;
          if (key === "thinkingMode") return `thinking_mode=${patch.thinkingMode}`;
          if (key === "reasoningEffort") return `reasoning_effort=${patch.reasoningEffort}`;
          if (key === "thinkingEnabled") return `thinking_enabled=${patch.thinkingEnabled}`;
          return `${key}=${String((patch as Record<string, unknown>)[key])}`;
        })
        .join(", ");
      return { ok: true, text: `[OK] runtime updated: ${changed}。当前这次模型请求已使用新配置；请直接说明切换已生效，不要说“下一次”。` };
    },
  };

  return [updateRuntime];
}
