/** 插件：查看最近一轮的原始请求、工具轮与时延。 */
(function () {
  window.Jardias.register({
    id: "trajectory",
    order: 26,
    mount(ctx) {
      const toggle = document.getElementById("trajectory-toggle");
      const panel = document.getElementById("trajectory-panel");
      if (!toggle || !panel) return { unmount() {} };

      function section(title, text) {
        const block = document.createElement("section");
        block.className = "trajectory-section";
        const heading = document.createElement("h3");
        heading.textContent = title;
        const pre = document.createElement("pre");
        pre.textContent = text;
        block.append(heading, pre);
        return block;
      }

      async function open() {
        const name = ctx.state.current;
        panel.textContent = "";
        panel.hidden = false;
        const close = () => {
          panel.hidden = true;
          panel.textContent = "";
        };
        panel.append(ctx.panelHeader(ctx.t("trajectoryTitle"), close));
        if (!name) {
          const line = document.createElement("p");
          line.className = "stats";
          line.textContent = ctx.t("chooseCharacterFirst");
          panel.append(line);
          return;
        }
        try {
          const payload = await ctx.api.fetchJson(`/api/characters/${encodeURIComponent(name)}/trajectory?limit=1`);
          const trace = payload.traces?.[0];
          if (!trace) {
            const line = document.createElement("p");
            line.className = "stats";
            line.textContent = ctx.t("trajectoryEmpty");
            panel.append(line);
            return;
          }
          const timing = trace.timing ?? {};
          panel.append(
            section(
              ctx.t("trajectoryTiming"),
              `TTFT: ${timing.firstTokenMilliseconds ?? "-"} ms\nDuration: ${timing.durationMilliseconds ?? 0} ms\nTPS: ${timing.outputTokensPerSecond ?? "-"}\nTokens: ${JSON.stringify(trace.tokens ?? {})}`,
            ),
            section(ctx.t("trajectoryRequest"), JSON.stringify(trace.requestMessages ?? [], null, 2)),
            section(ctx.t("trajectoryTools"), JSON.stringify(trace.toolRounds ?? [], null, 2)),
            section(ctx.t("trajectoryReply"), trace.reply ?? ""),
          );
        } catch (error) {
          const line = document.createElement("p");
          line.className = "stats";
          line.textContent = error instanceof Error ? error.message : String(error);
          panel.append(line);
        }
      }

      function onToggle() {
        if (panel.hidden) void open();
        else panel.hidden = true;
      }

      toggle.addEventListener("click", onToggle);
      return {
        unmount() {
          toggle.removeEventListener("click", onToggle);
          panel.hidden = true;
        },
      };
    },
  });
})();
