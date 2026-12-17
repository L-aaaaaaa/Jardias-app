import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createFakeInstinctProvider,
  createHttpInstinctProvider,
  createInstinctService,
  type InstinctLedgerEvent,
  type InstinctProvider,
  type InstinctProviderRequest,
  type InstinctService,
  type InstinctServiceOptions,
} from "../src/instinct/index.ts";

function serviceWith(provider: InstinctProvider, options: InstinctServiceOptions = {}): InstinctService {
  return createInstinctService({
    provider,
    environment: { JARDIAS_INSTINCT_ENABLED: "1" },
    ...options,
  });
}

function spyProvider(output: unknown = true): { provider: InstinctProvider; requests: InstinctProviderRequest[] } {
  const requests: InstinctProviderRequest[] = [];
  return {
    requests,
    provider: {
      provider: "spy",
      model: "spy",
      available: true,
      async complete(request) {
        requests.push(request);
        return { output };
      },
    },
  };
}

const stepInput = { step: "打开设置页", observation: "页面已经显示设置项" };

test("直觉层：address-gate 接受 {addressed} 并归一成布尔，台账事件字段完整", async () => {
  const events: InstinctLedgerEvent[] = [];
  const provider = createFakeInstinctProvider({
    outputs: { "address-gate": { addressed: true } },
    usage: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 20, reasoningTokens: 5 },
  });
  const service = serviceWith(provider, {
    clock: { now: () => "2026-12-17 10:00:00" },
    ledger: (event) => {
      events.push(event);
    },
  });
  const result = await service.call({
    capability: "address-gate",
    character: "甲",
    turnId: "turn-1",
    input: { text: "@甲 在吗", context: "群聊" },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value, true);
  assert.equal(result.capability, "address-gate");
  assert.equal(result.character, "甲");
  assert.equal(result.turnId, "turn-1");
  assert.equal(result.purpose, "instinct:address-gate");
  assert.equal(result.provider, "fake");
  assert.equal(result.model, "fake");
  assert.equal(result.sequence, 1);
  assert.equal(typeof result.latencyMs, "number");
  assert.ok(result.latencyMs >= 0);
  assert.deepEqual(result.usage, {
    inputTokens: 100,
    cachedInputTokens: 40,
    outputTokens: 20,
    reasoningTokens: 5,
  });

  assert.equal(events.length, 1);
  const event = events[0];
  assert.deepEqual(Object.keys(event).sort(), [
    "answerIcp",
    "at",
    "cachedInputIcp",
    "cachedInputTokens",
    "capability",
    "character",
    "id",
    "inputIcp",
    "inputTokens",
    "kind",
    "lane",
    "latencyMs",
    "model",
    "outputTokens",
    "provider",
    "purpose",
    "reasoningIcp",
    "reasoningTokens",
    "round",
    "totalIcp",
    "turnId",
  ].sort());
  assert.equal(event.id, "turn-1-instinct-1");
  assert.equal(event.character, "甲");
  assert.equal(event.turnId, "turn-1");
  assert.equal(event.at, "2026-12-17 10:00:00");
  assert.equal(event.kind, "instinct");
  assert.equal(event.lane, "instinct");
  assert.equal(event.capability, "address-gate");
  assert.equal(event.purpose, "instinct:address-gate");
  assert.equal(event.provider, "fake");
  assert.equal(event.model, "fake");
  assert.equal(event.inputTokens, 100);
  assert.equal(event.cachedInputTokens, 40);
  assert.equal(event.outputTokens, 20);
  assert.equal(event.reasoningTokens, 5);
  assert.equal(event.inputIcp, 100);
  assert.equal(event.cachedInputIcp, 40);
  assert.equal(event.reasoningIcp, 5);
  assert.equal(event.answerIcp, 15);
  assert.equal(event.totalIcp, 120);
  assert.equal(event.round, 1);
  assert.equal(typeof event.latencyMs, "number");
  assert.ok(event.latencyMs >= 0);
  assert.equal("costUsd" in event, false);
});

test("直觉层：同回合序号唯一递增，不同回合各自计数，预算可由环境变量覆盖", async () => {
  const events: InstinctLedgerEvent[] = [];
  const provider = createFakeInstinctProvider({ outputs: { "step-done": true } });
  const service = serviceWith(provider, {
    environment: {
      JARDIAS_INSTINCT_ENABLED: "1",
      JARDIAS_INSTINCT_MAX_CALLS_PER_TURN: "2",
    },
    ledger: (event) => {
      events.push(event);
    },
  });
  const call = (turnId: string) =>
    service.call({ capability: "step-done", character: "甲", turnId, input: stepInput });

  const results = await Promise.all([call("turn-1"), call("turn-1")]);
  assert.ok(results.every((result) => result.ok));
  assert.deepEqual(results.map((result) => result.sequence).sort((a, b) => a - b), [1, 2]);
  assert.equal(service.callsUsed("turn-1"), 2);
  assert.deepEqual(events.map((event) => event.round).sort((a, b) => a - b), [1, 2]);
  assert.equal(new Set(events.map((event) => event.id)).size, 2);

  const third = await call("turn-1");
  assert.equal(third.ok, false);
  if (!third.ok) {
    assert.equal(third.code, "budget_exhausted");
    assert.match(third.reason, /上限（2）/);
  }
  assert.equal(events.length, 2);

  const otherTurn = await call("turn-2");
  assert.equal(otherTurn.ok, true);
  if (otherTurn.ok) assert.equal(otherTurn.sequence, 1);
  assert.equal(events[2].turnId, "turn-2");
  assert.equal(events[2].round, 1);

  service.finishTurn("turn-1");
  assert.equal(service.callsUsed("turn-1"), 0);
});

test("直觉层：pointer-grounding 区分归一化与像素坐标，classify-utterance 只接受给定标签", async () => {
  const provider = createFakeInstinctProvider({
    outputs: {
      "pointer-grounding": { x: 0.25, y: 0.75 },
      "classify-utterance": "询问",
    },
  });
  const service = serviceWith(provider);

  const normalized = await service.call({
    capability: "pointer-grounding",
    character: "甲",
    turnId: "turn-p",
    input: { image: "data:image/png;base64,AAAA", target: "确认按钮" },
  });
  assert.equal(normalized.ok, true);
  if (normalized.ok) assert.deepEqual(normalized.value, { x: 0.25, y: 0.75 });

  const pixel = await service.call({
    capability: "pointer-grounding",
    character: "甲",
    turnId: "turn-p",
    input: { image: "img", target: "确认按钮", width: 200, height: 100 },
  });
  assert.equal(pixel.ok, true);
  if (pixel.ok) assert.deepEqual(pixel.value, { x: 0.25, y: 0.75 });

  const classified = await service.call({
    capability: "classify-utterance",
    character: "甲",
    turnId: "turn-p",
    input: { text: "在吗", labels: ["询问", "陈述"] },
  });
  assert.equal(classified.ok, true);
  if (classified.ok) assert.equal(classified.value, "询问");
});

test("直觉层：输出不符合能力 schema 直接失败，不猜、不改写、不返回 value", async () => {
  const provider = createFakeInstinctProvider({
    outputs: {
      "address-gate": { addressed: "yes" },
      "step-done": "done",
      "pointer-grounding": { x: 1.5, y: 0.5 },
      "classify-utterance": "其它",
    },
  });
  const events: InstinctLedgerEvent[] = [];
  const service = serviceWith(provider, {
    ledger: (event) => {
      events.push(event);
    },
  });

  const address = await service.call({
    capability: "address-gate",
    character: "甲",
    turnId: "turn-bad",
    input: { text: "在吗" },
  });
  assert.equal(address.ok, false);
  if (!address.ok) {
    assert.equal(address.code, "invalid_output");
    assert.match(address.reason, /addressed 必须是布尔值/);
    assert.equal("value" in address, false);
  }

  const step = await service.call({
    capability: "step-done",
    character: "甲",
    turnId: "turn-bad",
    input: stepInput,
  });
  assert.equal(step.ok, false);
  if (!step.ok) {
    assert.equal(step.code, "invalid_output");
    assert.match(step.reason, /step-done 输出必须是布尔值/);
  }

  const pointer = await service.call({
    capability: "pointer-grounding",
    character: "甲",
    turnId: "turn-bad",
    input: { image: "img", target: "按钮" },
  });
  assert.equal(pointer.ok, false);
  if (!pointer.ok) {
    assert.equal(pointer.code, "invalid_output");
    assert.match(pointer.reason, /坐标越界/);
  }

  const classify = await service.call({
    capability: "classify-utterance",
    character: "甲",
    turnId: "turn-bad",
    input: { text: "在吗", labels: ["询问", "陈述"] },
  });
  assert.equal(classify.ok, false);
  if (!classify.ok) {
    assert.equal(classify.code, "invalid_output");
    assert.match(classify.reason, /必须是 labels 之一/);
  }

  // 校验失败的模型调用仍然消耗了 token，台账必须留下记录。
  assert.equal(events.length, 4);
  assert.ok(events.every((event) => event.kind === "instinct" && event.lane === "instinct"));
  assert.deepEqual(events.map((event) => event.round), [1, 2, 3, 4]);
});

test("直觉层：pointer-grounding 像素模式越界与非法尺寸被拒绝", async () => {
  const provider = createFakeInstinctProvider({ outputs: { "pointer-grounding": { x: 250, y: 50 } } });
  const service = serviceWith(provider);

  const outOfRange = await service.call({
    capability: "pointer-grounding",
    character: "甲",
    turnId: "turn-px",
    input: { image: "img", target: "按钮", width: 200, height: 100 },
  });
  assert.equal(outOfRange.ok, false);
  if (!outOfRange.ok) {
    assert.equal(outOfRange.code, "invalid_output");
    assert.match(outOfRange.reason, /允许范围为 x∈\[0,200\]、y∈\[0,100\]/);
  }

  const badInput = await service.call({
    capability: "pointer-grounding",
    character: "甲",
    turnId: "turn-px",
    input: { image: "img", target: "按钮", width: 200 },
  });
  assert.equal(badInput.ok, false);
  if (!badInput.ok) {
    assert.equal(badInput.code, "invalid_request");
    assert.match(badInput.reason, /width 与 height 必须同时提供/);
  }
});

test("直觉层：未知能力、缺失归属与非法输入直接拒绝，不调用 provider", async () => {
  const spy = spyProvider(true);
  const service = serviceWith(spy.provider);

  const unknown = await service.call({
    capability: "chat",
    character: "甲",
    turnId: "turn-x",
    input: { text: "你好" },
  } as never);
  assert.equal(unknown.ok, false);
  if (!unknown.ok) {
    assert.equal(unknown.code, "unknown_capability");
    assert.match(unknown.reason, /未知的直觉能力：chat/);
  }

  const missingCharacter = await service.call({
    capability: "step-done",
    character: "   ",
    turnId: "turn-x",
    input: stepInput,
  });
  assert.equal(missingCharacter.ok, false);
  if (!missingCharacter.ok) {
    assert.equal(missingCharacter.code, "invalid_request");
    assert.match(missingCharacter.reason, /character/);
  }

  const missingTurn = await service.call({
    capability: "step-done",
    character: "甲",
    turnId: "",
    input: stepInput,
  });
  assert.equal(missingTurn.ok, false);
  if (!missingTurn.ok) {
    assert.equal(missingTurn.code, "invalid_request");
    assert.match(missingTurn.reason, /turnId/);
  }

  const badInput = await service.call({
    capability: "step-done",
    character: "甲",
    turnId: "turn-x",
    input: { step: "只有步骤" },
  } as never);
  assert.equal(badInput.ok, false);
  if (!badInput.ok) {
    assert.equal(badInput.code, "invalid_request");
    assert.match(badInput.reason, /observation/);
  }

  assert.equal(spy.requests.length, 0);
});

test("直觉层：kill switch 默认关闭，环境变量优先于显式开关，关闭时不发请求", async () => {
  const spy = spyProvider(true);
  const events: InstinctLedgerEvent[] = [];
  const callInput = { capability: "step-done" as const, character: "甲", turnId: "turn-k", input: stepInput };

  const defaultOff = createInstinctService({
    provider: spy.provider,
    environment: {},
    ledger: (event) => {
      events.push(event);
    },
  });
  assert.equal(defaultOff.enabled, false);
  const disabled = await defaultOff.call(callInput);
  assert.equal(disabled.ok, false);
  if (!disabled.ok) {
    assert.equal(disabled.code, "disabled");
    assert.match(disabled.reason, /kill switch/);
  }
  assert.equal(spy.requests.length, 0);

  const envOffOverridesOption = createInstinctService({
    provider: spy.provider,
    environment: { JARDIAS_INSTINCT_ENABLED: "0" },
    enabled: true,
  });
  assert.equal(envOffOverridesOption.enabled, false);
  const offResult = await envOffOverridesOption.call(callInput);
  assert.equal(offResult.ok, false);
  assert.equal(spy.requests.length, 0);

  const envOnOverridesOption = createInstinctService({
    provider: spy.provider,
    environment: { JARDIAS_INSTINCT_ENABLED: "1" },
    enabled: false,
    ledger: (event) => {
      events.push(event);
    },
  });
  assert.equal(envOnOverridesOption.enabled, true);
  const enabled = await envOnOverridesOption.call(callInput);
  assert.equal(enabled.ok, true);
  assert.equal(spy.requests.length, 1);

  envOnOverridesOption.setEnabled(false);
  const toggledOff = await envOnOverridesOption.call(callInput);
  assert.equal(toggledOff.ok, false);
  assert.equal(spy.requests.length, 1);
  assert.equal(events.length, 1);
});

test("直觉层：没有 API Key 时返回明确的 provider_unavailable，不伪造决定也不发网络请求", async () => {
  let fetchCalls = 0;
  const fetchImpl = (async () => {
    fetchCalls += 1;
    throw new Error("不应联网");
  }) as typeof fetch;
  const service = createInstinctService({
    environment: { JARDIAS_INSTINCT_ENABLED: "1" },
    fetchImpl,
  });
  assert.equal(service.provider, "openrouter");
  assert.equal(service.model, "typesafe/jev-1.14");

  const result = await service.call({
    capability: "address-gate",
    character: "甲",
    turnId: "turn-key",
    input: { text: "在吗" },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, "provider_unavailable");
    assert.match(result.reason, /JARDIAS_INSTINCT_API_KEY/);
    assert.match(result.reason, /JEVMODEL_API_KEY/);
    assert.equal("value" in result, false);
  }
  assert.equal(fetchCalls, 0);

  const provider = createHttpInstinctProvider({ environment: {} });
  assert.equal(provider.available, false);
  assert.equal(provider.model, "typesafe/jev-1.14");
  assert.match(provider.unavailableReason ?? "", /JEVMODEL_API_KEY/);
});

test("直觉层：超时与外部取消返回原因并记台账，取消前不消耗预算", async () => {
  const provider = createFakeInstinctProvider({ delayMs: 500, outputs: { "step-done": true } });
  const timeoutEvents: InstinctLedgerEvent[] = [];
  const timeoutService = serviceWith(provider, {
    timeoutMs: 20,
    ledger: (event) => {
      timeoutEvents.push(event);
    },
  });
  const timedOut = await timeoutService.call({
    capability: "step-done",
    character: "甲",
    turnId: "turn-timeout",
    input: stepInput,
  });
  assert.equal(timedOut.ok, false);
  if (!timedOut.ok) {
    assert.equal(timedOut.code, "timeout");
    assert.match(timedOut.reason, /超时（20ms）/);
    assert.equal(typeof timedOut.latencyMs, "number");
  }
  assert.equal(timeoutEvents.length, 1);
  assert.equal(timeoutEvents[0].turnId, "turn-timeout");
  assert.equal(timeoutEvents[0].round, 1);
  assert.ok(timeoutEvents[0].latencyMs < 400);
  assert.equal(timeoutService.callsUsed("turn-timeout"), 1);

  const abortEvents: InstinctLedgerEvent[] = [];
  const abortService = serviceWith(provider, {
    timeoutMs: 5000,
    ledger: (event) => {
      abortEvents.push(event);
    },
  });
  const controller = new AbortController();
  const pending = abortService.call({
    capability: "step-done",
    character: "甲",
    turnId: "turn-abort",
    input: stepInput,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 10);
  const aborted = await pending;
  assert.equal(aborted.ok, false);
  if (!aborted.ok) {
    assert.equal(aborted.code, "aborted");
    assert.match(aborted.reason, /已取消/);
  }
  assert.equal(abortEvents.length, 1);
  assert.equal(abortEvents[0].turnId, "turn-abort");

  const preAbortedController = new AbortController();
  preAbortedController.abort();
  const preAborted = await abortService.call({
    capability: "step-done",
    character: "甲",
    turnId: "turn-pre",
    input: stepInput,
    signal: preAbortedController.signal,
  });
  assert.equal(preAborted.ok, false);
  if (!preAborted.ok) assert.equal(preAborted.code, "aborted");
  assert.equal(abortService.callsUsed("turn-pre"), 0);
  assert.equal(abortEvents.length, 1);
});

test("直觉层 HTTP 适配器：发 OpenAI 兼容 JSON-schema 请求，严格解析纯 JSON 与 usage", async () => {
  let content = '{"addressed":true}';
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({
      choices: [{ message: { content } }],
      usage: {
        prompt_tokens: 50,
        completion_tokens: 10,
        prompt_tokens_details: { cached_tokens: 20 },
        completion_tokens_details: { reasoning_tokens: 2 },
        cost: 0.0001,
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const provider = createHttpInstinctProvider({
    baseUrl: "http://instinct.test/v1",
    apiKey: "secret-key",
    model: "typesafe/jev-1.14",
    environment: {},
    fetchImpl,
  });
  const events: InstinctLedgerEvent[] = [];
  const service = serviceWith(provider, {
    environment: { JARDIAS_INSTINCT_ENABLED: "1" },
    ledger: (event) => {
      events.push(event);
    },
  });

  const result = await service.call({
    capability: "address-gate",
    character: "甲",
    turnId: "turn-http",
    input: { text: "@甲 在吗" },
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value, true);
    assert.deepEqual(result.usage, {
      inputTokens: 50,
      cachedInputTokens: 20,
      outputTokens: 10,
      reasoningTokens: 2,
    });
  }
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.equal(request.url, "http://instinct.test/v1/chat/completions");
  assert.equal(request.init.method, "POST");
  const headers = request.init.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer secret-key");
  assert.equal(headers["content-type"], "application/json");
  const body = JSON.parse(String(request.init.body)) as {
    model: string;
    stream: boolean;
    max_tokens: number;
    response_format: { type: string; json_schema: { name: string; strict: boolean; schema: unknown } };
    messages: Array<{ role: string; content: string }>;
  };
  assert.equal(body.model, "typesafe/jev-1.14");
  assert.equal(body.stream, false);
  assert.equal(body.response_format.type, "json_schema");
  assert.equal(body.response_format.json_schema.name, "instinct_address_gate");
  assert.equal(body.response_format.json_schema.strict, true);
  assert.deepEqual(body.response_format.json_schema.schema, {
    anyOf: [
      { type: "boolean" },
      {
        type: "object",
        properties: { addressed: { type: "boolean" } },
        required: ["addressed"],
        additionalProperties: false,
      },
    ],
  });
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[1].role, "user");
  assert.match(body.messages[0].content, /只做一次有界判断/);
  assert.deepEqual(JSON.parse(body.messages[1].content), { text: "@甲 在吗" });

  assert.equal(events.length, 1);
  const event = events[0];
  assert.equal(event.provider, "openrouter");
  assert.equal(event.model, "typesafe/jev-1.14");
  assert.equal(event.inputTokens, 50);
  assert.equal(event.cachedInputTokens, 20);
  assert.equal(event.outputTokens, 10);
  assert.equal(event.reasoningTokens, 2);
  assert.equal(event.inputIcp, 50);
  assert.equal(event.cachedInputIcp, 20);
  assert.equal(event.reasoningIcp, 2);
  assert.equal(event.answerIcp, 8);
  assert.equal(event.totalIcp, 60);
  assert.equal(event.costUsd, 0.0001);

  content = "```json\n{\"addressed\":true}\n```";
  const prose = await service.call({
    capability: "address-gate",
    character: "甲",
    turnId: "turn-http",
    input: { text: "在吗" },
  });
  assert.equal(prose.ok, false);
  if (!prose.ok) {
    assert.equal(prose.code, "invalid_output");
    assert.match(prose.reason, /纯 JSON/);
    assert.equal("value" in prose, false);
  }
  assert.equal(events.length, 2);
  assert.equal(events[1].round, 2);
});

test("直觉层 HTTP 适配器：环境变量覆盖默认地址、模型与密钥", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({ choices: [{ message: { content: "true" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const provider = createHttpInstinctProvider({
    environment: {
      JARDIAS_INSTINCT_BASE_URL: "http://override.test/api/v1/",
      JARDIAS_INSTINCT_MODEL: "custom/jev",
      JARDIAS_INSTINCT_API_KEY: "env-key",
    },
    fetchImpl,
  });
  assert.equal(provider.available, true);
  assert.equal(provider.model, "custom/jev");
  const service = serviceWith(provider);
  const result = await service.call({
    capability: "step-done",
    character: "甲",
    turnId: "turn-env",
    input: stepInput,
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "http://override.test/api/v1/chat/completions");
  const headers = requests[0].init.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer env-key");
  const body = JSON.parse(String(requests[0].init.body)) as { model: string };
  assert.equal(body.model, "custom/jev");
});

test("直觉层 HTTP 适配器：JEVMODEL_API_KEY 为默认密钥，JEVMODEL_* 别名可覆盖地址与模型", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({ choices: [{ message: { content: "true" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const provider = createHttpInstinctProvider({
    environment: {
      JEVMODEL_API_KEY: "jev-key",
      JEVMODEL_BASE_URL: "http://jev.test/v1",
      JEVMODEL_MODEL: "jev/custom-model",
    },
    fetchImpl,
  });
  assert.equal(provider.available, true);
  assert.equal(provider.model, "jev/custom-model");
  const service = serviceWith(provider);
  const result = await service.call({
    capability: "step-done",
    character: "甲",
    turnId: "turn-jev-env",
    input: stepInput,
  });
  assert.equal(result.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "http://jev.test/v1/chat/completions");
  const headers = requests[0].init.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer jev-key");
});

test("直觉层 HTTP 适配器：非 2xx 报错不回显密钥，服务返回 provider_error", async () => {
  const fetchImpl = (async () => new Response("upstream boom", { status: 500 })) as typeof fetch;
  const provider = createHttpInstinctProvider({
    baseUrl: "http://instinct.test/v1",
    apiKey: "very-secret-key",
    model: "typesafe/jev-1.14",
    environment: {},
    fetchImpl,
  });
  const service = serviceWith(provider);
  const result = await service.call({
    capability: "step-done",
    character: "甲",
    turnId: "turn-500",
    input: stepInput,
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, "provider_error");
    assert.match(result.reason, /直觉层调用失败（500）/);
    assert.doesNotMatch(result.reason, /very-secret-key/);
  }
});

test("直觉层：台账 sink 同步抛错或异步 reject 都不影响调用结果", async () => {
  const provider = createFakeInstinctProvider({ outputs: { "step-done": true } });
  const throwing = serviceWith(provider, {
    ledger: () => {
      throw new Error("disk full");
    },
  });
  const syncFailed = await throwing.call({
    capability: "step-done",
    character: "甲",
    turnId: "turn-sink",
    input: stepInput,
  });
  assert.equal(syncFailed.ok, true);

  const rejecting = serviceWith(provider, {
    ledger: async () => {
      throw new Error("async disk full");
    },
  });
  const asyncFailed = await rejecting.call({
    capability: "step-done",
    character: "甲",
    turnId: "turn-sink",
    input: stepInput,
  });
  assert.equal(asyncFailed.ok, true);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
});
