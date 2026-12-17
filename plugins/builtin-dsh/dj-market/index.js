/**
 * DJ市场的服务端半边。
 *
 * 两件事：
 * 1. `GET /dj-market/ping` —— 确认服务端半边被宿主加载；
 * 2. `GET /dj-market/capabilities` —— 告诉界面这层适配补了什么、没补什么，
 *    市场插件跑不动时能直接看到原因，而不是去翻控制台。
 *
 * 路由都用 ctx.effect 管理，重载时会被注销（否则同名精确路由会冲突）。
 */

const PACKAGE = "@local/dj-market";

const CAPABILITIES = {
  host: "jardias",
  services: {
    webServer: "real",
    tools: "real",
    sessions: "adapter",
    storage: "missing",
    settings: "missing",
    agents: "missing",
    llm: "missing"
  },
  client: {
    slots: "partial",
    locale: "shim",
    themeTokens: "mapped",
    events: "bridged",
    remote: "missing"
  },
  notes: [
    "只提供 webServer / tools 两个真实服务；inject 其余服务的市场插件不会激活。",
    "客户端只映射了少量 slot，其它 slot 会收进「设置 → DSH 插件界面」。",
    "ctx.remote / typert 网关没有实现，用到远程调用的插件需要改写。"
  ]
};

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

export function apply(ctx) {
  const register = (route) => {
    try {
      ctx.effect(() => ctx.webServer.register(route));
    } catch (error) {
      ctx.logger?.warn?.(`${PACKAGE}：注册 ${route.path} 失败`, error);
    }
  };

  register({
    kind: "exact",
    path: "/dj-market/ping",
    auth: "anonymous",
    handler(_request, response) {
      sendJson(response, 200, { ok: true, plugin: PACKAGE });
    }
  });

  register({
    kind: "exact",
    path: "/dj-market/capabilities",
    auth: "anonymous",
    handler(_request, response) {
      sendJson(response, 200, CAPABILITIES);
    }
  });
}

export const inject = ["webServer"];
