/**
 * 测试用插件：只做一件事——证明 DJ市场 补的三样东西真的能用。
 *
 * 1. `require('@deepseek-ai/dsh-client-ui-primitives')` 不再抛错（模块表）；
 * 2. `ctx.inject(['sessions'], …)` 能等到服务出现（服务 + 注入）；
 * 3. `getComputedStyle` 能读到 `--dsw-alias-label-secondary`（主题变量）。
 */
window.__ModuleLoader__.load({
  id: "@local/compat-probe",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const primitives = require("@deepseek-ai/dsh-client-ui-primitives");

    function readToken() {
      try {
        return getComputedStyle(document.documentElement).getPropertyValue("--dsw-alias-label-secondary").trim();
      } catch {
        return "";
      }
    }

    function Probe() {
      const sessions = window.__DSH_COMPAT__ ? window.__DSH_COMPAT__.services.get("sessions") : undefined;
      const count = sessions && typeof sessions.list === "function" ? sessions.list().length : -1;
      return h(
        "span",
        { id: "compat-probe", "data-color": readToken(), "data-sessions": String(count) },
        h(primitives.Button, { className: "compat-probe-button" }, `DJ适配 服务=${count}`),
      );
    }

    return {
      inject: ["sessions"],
      apply(ctx) {
        ctx.slots.inject("conversation.composer.dock", () =>
          ctx.slots.register({ name: "conversation.composer.dock", id: "compat-probe", order: 5 }, Probe),
        );
      },
    };
  },
});
