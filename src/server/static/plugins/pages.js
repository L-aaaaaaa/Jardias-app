/** 插件：指标页与时策任务页。 */
(function () {
  window.Jardias.register({
    id: "pages",
    order: 60,
    mount(ctx) {
      const panel = document.getElementById("page-panel");
      const metricsButton = document.getElementById("metrics-toggle");
      const scheduleButton = document.getElementById("schedule-toggle");
      const jobsButton = document.getElementById("jobs-toggle");
      const tasksButton = document.getElementById("tasks-toggle");
      let openKind = null;

      function close() {
        panel.hidden = true;
        panel.textContent = "";
        openKind = null;
      }

      function heading(text) {
        const node = document.createElement("h3");
        node.textContent = text;
        return node;
      }

      /** 顶栏额度：周剩余百分比；低于 20% 高亮。 */
      function quotaUrl() {
        const name = ctx.state.current;
        return name ? `/api/quota?character=${encodeURIComponent(name)}` : "/api/quota";
      }

      async function loadQuotaBadge() {
        const badge = document.getElementById("quota-badge");
        if (!badge) return;
        try {
          const payload = await ctx.api.fetchJson(quotaUrl());
          const models = payload.quota?.models ?? [];
          if (models.length === 0) {
            badge.hidden = true;
            return;
          }
          const weekly = Math.min(...models.map((model) => model.weekly?.remainingPercent ?? 100));
          const interval = Math.min(...models.map((model) => model.interval?.remainingPercent ?? 100));
          badge.hidden = false;
          badge.textContent = `周 ${weekly}% · 5h ${interval}%`;
          badge.classList?.toggle?.("low", weekly <= 20 || interval <= 5);
          badge.title = models
            .map((model) => `${model.modelName}: 周 ${model.weekly?.remainingPercent}% / 5h ${model.interval?.remainingPercent}%`)
            .join("\n");
        } catch {
          badge.hidden = true;
        }
      }

      function plainUser(message) {
        const text = String(message.text ?? "");
        return message.role === "user" && !/^【时策任务触发/.test(text.trim()) && !/^\[来自\s+.+?\s+的消息\]/.test(text);
      }

      function summarizeMetrics(messages) {
        const summary = {
          turns: 0,
          modelCalls: 0,
          toolCalls: 0,
          toolErrors: 0,
          reasoningCount: 0,
          reasoningChars: 0,
          inputIcp: 0,
          reasoningIcp: 0,
          answerIcp: 0,
          totalIcp: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          reasoningTokens: 0,
        };
        for (const message of messages) {
          const text = String(message.text ?? "");
          if (plainUser(message)) summary.turns += 1;
          if (message.role === "tool" && /^\[(ERR|Error)\]/.test(text.trim())) summary.toolErrors += 1;
          if (message.role !== "assistant") continue;
          summary.modelCalls += 1;
          summary.toolCalls += Array.isArray(message.toolCalls) ? message.toolCalls.length : 0;
          if (typeof message.reasoning === "string" && message.reasoning.trim().length > 0) {
            summary.reasoningCount += 1;
            summary.reasoningChars += message.reasoning.trim().length;
          }
        }
        let lastUsage = null;
        for (const message of messages) {
          if (plainUser(message)) {
            if (lastUsage) {
              summary.inputIcp += lastUsage.inputIcp ?? 0;
              summary.reasoningIcp += lastUsage.reasoningIcp ?? 0;
              summary.answerIcp += lastUsage.answerIcp ?? 0;
              summary.totalIcp += lastUsage.totalIcp ?? 0;
              summary.inputTokens += lastUsage.inputTokens ?? 0;
              summary.outputTokens += lastUsage.outputTokens ?? 0;
              summary.cachedInputTokens += lastUsage.cachedInputTokens ?? 0;
              summary.reasoningTokens += lastUsage.reasoningTokens ?? 0;
            }
            lastUsage = null;
          }
          if (message.role === "assistant" && message.usage?.totalIcp > 0) lastUsage = message.usage;
        }
        if (lastUsage) {
          summary.inputIcp += lastUsage.inputIcp ?? 0;
          summary.reasoningIcp += lastUsage.reasoningIcp ?? 0;
          summary.answerIcp += lastUsage.answerIcp ?? 0;
          summary.totalIcp += lastUsage.totalIcp ?? 0;
          summary.inputTokens += lastUsage.inputTokens ?? 0;
          summary.outputTokens += lastUsage.outputTokens ?? 0;
          summary.cachedInputTokens += lastUsage.cachedInputTokens ?? 0;
          summary.reasoningTokens += lastUsage.reasoningTokens ?? 0;
        }
        return summary;
      }

      async function loadMetrics() {
        panel.textContent = "";
        panel.hidden = false;
        panel.append(ctx.panelHeader(ctx.t("metricsTitle2"), close));
        if (ctx.state.current === null) {
          const empty = document.createElement("p");
          empty.className = "stats";
          empty.textContent = ctx.t("chooseCharacterFirst");
          panel.append(empty);
        } else {
          try {
            const payload = await ctx.api.fetchJson(`/api/characters/${encodeURIComponent(ctx.state.current)}/history`);
            const messages = payload.messages ?? [];
            const summary = summarizeMetrics(messages);
            const metricLabels = ctx.t("metricsRows", undefined, {});
            const label = (key) => metricLabels?.[key] ?? key;
            const rows = [
              [label("turns"), summary.turns],
              [label("modelCalls"), summary.modelCalls],
              [label("toolCalls"), summary.toolCalls],
              [label("toolErrors"), summary.toolErrors],
              [label("reasoningCount"), summary.reasoningCount],
              [label("reasoningChars"), summary.reasoningChars],
              [label("inputIcp"), summary.inputIcp],
              [label("reasoningIcp"), summary.reasoningIcp],
              [label("answerIcp"), summary.answerIcp],
              [label("totalIcp"), summary.totalIcp],
              [label("inputTokens"), summary.inputTokens],
              [label("outputTokens"), summary.outputTokens],
              [label("cachedInputTokens"), summary.cachedInputTokens],
              [label("average"), summary.turns > 0 ? Math.round(summary.totalIcp / summary.turns) : 0],
            ];
            const table = document.createElement("table");
            table.className = "page-table";
            for (const [label, value] of rows) {
              const row = document.createElement("tr");
              const name = document.createElement("th");
              name.textContent = label;
              const cell = document.createElement("td");
              cell.textContent = String(value);
              row.append(name, cell);
              table.append(row);
            }
            panel.append(table);
            const chart = buildUsageChart(messages);
            if (chart) panel.append(chart);
            else {
              const empty = document.createElement("p");
              empty.className = "stats";
              empty.textContent = ctx.t("noUsageChart");
              panel.append(empty);
            }
            void appendQuotaSection();
          } catch (error) {
            const line = document.createElement("p");
            line.className = "stats";
            line.textContent = String(error);
            panel.append(line);
          }
        }
      }

      /** 每次调用的智点柱 + 累计消耗面积，数据来自当前角色历史。 */
      function buildUsageChart(messages) {
        if (typeof document.createElementNS !== "function") return null;
        const points = [];
        let group = [];
        const flush = () => {
          if (group.length === 0) return;
          const earlier = group.slice(0, -1).reduce((sum, item) => sum + item.usage.totalIcp, 0);
          group.forEach((item, index) => {
            const total = index === group.length - 1 ? Math.max(0, item.usage.totalIcp - earlier) : item.usage.totalIcp;
            if (total > 0) points.push({ time: item.time, total, usage: item.usage });
          });
          group = [];
        };
        for (const message of messages) {
          if (plainUser(message)) flush();
          if (message.role !== "assistant" || !message.usage || !(message.usage.totalIcp > 0)) continue;
          group.push({ time: message.time ?? "", usage: message.usage, total: message.usage.totalIcp });
        }
        flush();
        if (points.length === 0) return null;
        const width = 560;
        const height = 210;
        const left = 46;
        const right = 18;
        const top = 22;
        const bottom = 30;
        const plotWidth = width - left - right;
        const plotHeight = height - top - bottom;
        let cumulative = 0;
        const cumulativePoints = points.map((point) => {
          cumulative += point.total;
          return cumulative;
        });
        const maxSingle = Math.max(...points.map((point) => point.total), 1);
        const maxCumulative = Math.max(cumulative, 1);
        const slot = plotWidth / points.length;
        const barWidth = Math.min(30, Math.max(5, slot * 0.45));
        const svgNs = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNs, "svg");
        svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
        svg.setAttribute("class", "usage-chart");
        for (let grid = 0; grid <= 2; grid += 1) {
          const y = top + (plotHeight / 2) * grid;
          const line = document.createElementNS(svgNs, "line");
          line.setAttribute("x1", String(left));
          line.setAttribute("y1", String(y));
          line.setAttribute("x2", String(width - right));
          line.setAttribute("y2", String(y));
          line.setAttribute("class", "usage-grid");
          svg.append(line);
        }
        points.forEach((point, index) => {
          const bar = document.createElementNS(svgNs, "rect");
          const barHeight = (point.total / maxSingle) * plotHeight;
          bar.setAttribute("x", String(left + slot * index + (slot - barWidth) / 2));
          bar.setAttribute("y", String(top + plotHeight - barHeight));
          bar.setAttribute("width", String(barWidth));
          bar.setAttribute("height", String(Math.max(1, barHeight)));
          bar.setAttribute("rx", "3");
          bar.setAttribute("class", "usage-bar");
          const title = document.createElementNS(svgNs, "title");
          title.textContent = ctx.t("chartPoint", undefined, { time: point.time, points: point.total });
          bar.append(title);
          svg.append(bar);
        });
        const linePoints = cumulativePoints
          .map((value, index) => `${left + slot * index + slot / 2},${top + plotHeight - (value / maxCumulative) * plotHeight}`)
          .join(" ");
        const area = document.createElementNS(svgNs, "polygon");
        area.setAttribute("points", `${left + slot / 2},${top + plotHeight} ${linePoints} ${left + slot * (points.length - 1) + slot / 2},${top + plotHeight}`);
        area.setAttribute("class", "usage-area");
        svg.append(area);
        const line = document.createElementNS(svgNs, "polyline");
        line.setAttribute("points", linePoints);
        line.setAttribute("class", "usage-line");
        svg.append(line);
        const axis = document.createElementNS(svgNs, "line");
        axis.setAttribute("x1", String(left));
        axis.setAttribute("y1", String(top + plotHeight));
        axis.setAttribute("x2", String(width - right));
        axis.setAttribute("y2", String(top + plotHeight));
        axis.setAttribute("class", "usage-axis");
        svg.append(axis);
        const maxLabel = document.createElementNS(svgNs, "text");
        maxLabel.setAttribute("x", String(left));
        maxLabel.setAttribute("y", String(top - 6));
        maxLabel.setAttribute("class", "usage-chart-label");
        maxLabel.textContent = ctx.t("chartMax", undefined, { max: maxSingle });
        svg.append(maxLabel);
        const label = document.createElementNS(svgNs, "text");
        label.setAttribute("x", String(width - right));
        label.setAttribute("y", String(top - 6));
        label.setAttribute("text-anchor", "end");
        label.setAttribute("class", "usage-chart-label");
        label.textContent = ctx.t("chartTotal", undefined, { total: cumulative, calls: points.length });
        svg.append(label);
        const wrapper = document.createElement("div");
        wrapper.className = "usage-chart-wrap";
        const caption = document.createElement("div");
        caption.className = "usage-chart-caption";
        caption.textContent = ctx.t("chartCaption");
        wrapper.append(svg, caption);
        return wrapper;
      }
      async function appendQuotaSection() {
        try {
          const payload = await ctx.api.fetchJson(quotaUrl());
          const models = payload.quota?.models ?? [];
          if (models.length === 0) return;
          const box = document.createElement("div");
          box.className = "quota-box";
          const title = document.createElement("h4");
          title.textContent = ctx.t("quotaTitle");
          box.append(title);
          for (const model of models) {
            const line = document.createElement("p");
            const weeklyEnd = model.weekly?.endTime ? new Date(model.weekly.endTime).toLocaleString("zh-CN") : "";
            line.textContent = `${model.modelName}：周 ${model.weekly?.remainingPercent ?? "?"}%（到 ${weeklyEnd}）· 5h ${model.interval?.remainingPercent ?? "?"}%`;
            box.append(line);
          }
          const hint = document.createElement("p");
          hint.className = "stats";
          hint.textContent = ctx.t("quotaHint");
          box.append(hint);
          panel.append(box);
        } catch {
          // 额度接口不可用时不显示。
        }
      }

      async function loadSchedule() {
        panel.textContent = "";
        panel.hidden = false;
        panel.append(ctx.panelHeader(ctx.t("scheduleTitle2"), close));
        try {
          const payload = await ctx.api.fetchJson("/api/schedule");
          const tasks = payload.tasks ?? [];
          if (tasks.length === 0) {
            const empty = document.createElement("p");
            empty.className = "stats";
            empty.textContent = ctx.t("noTasks");
            panel.append(empty);
          }
          for (const task of tasks) {
            const item = document.createElement("div");
            item.className = "schedule-item";
            const title = document.createElement("div");
            title.textContent = `${task.characterName} · ${task.label}`;
            const meta = document.createElement("div");
            meta.className = "stats";
            meta.textContent = ctx.t("scheduleCount", undefined, {
              total: task.timestamps.length,
              fired: task.firedIndices.length,
              id: task.id,
            });
            const cancel = document.createElement("button");
            cancel.type = "button";
            cancel.textContent = ctx.t("cancel");
            cancel.addEventListener("click", async () => {
              await fetch(`/api/schedule/${encodeURIComponent(task.id)}/cancel`, { method: "POST" });
              await loadSchedule();
            });
            item.append(title, meta, cancel);
            panel.append(item);
          }
        } catch (error) {
          const line = document.createElement("p");
          line.className = "stats";
          line.textContent = String(error);
          panel.append(line);
        }
      }

      async function loadJobs() {
        panel.textContent = "";
        panel.hidden = false;
        panel.append(ctx.panelHeader(ctx.t("jobsTitle"), close));
        try {
          const payload = await ctx.api.fetchJson("/api/jobs");
          const jobs = payload.jobs ?? [];
          if (jobs.length === 0) {
            const empty = document.createElement("p");
            empty.className = "stats";
            empty.textContent = ctx.t("noJobs");
            panel.append(empty);
          }
          for (const job of jobs) {
            const item = document.createElement("div");
            item.className = "job-item";
            const title = document.createElement("div");
            title.textContent = `${job.characterName} · ${job.label}（${job.kind}）`;
            const meta = document.createElement("div");
            meta.className = "stats";
            meta.textContent = `${job.id} · ${job.status} · ${job.startedAt}`;
            item.append(title, meta);
            if (job.kind !== "schedule") {
              const output = document.createElement("pre");
              output.className = "job-output";
              const loadOutput = async () => {
                try {
                  const result = await ctx.api.fetchJson(`/api/jobs/${encodeURIComponent(job.id)}/output?from=0`);
                  output.textContent = (result.lines ?? []).join("\n");
                } catch (error) {
                  output.textContent = String(error);
                }
              };
              const refresh = document.createElement("button");
              refresh.type = "button";
              refresh.textContent = ctx.t("refresh");
              refresh.addEventListener("click", () => void loadOutput());
              const stop = document.createElement("button");
              stop.type = "button";
              stop.textContent = ctx.t("stopJob");
              stop.addEventListener("click", async () => {
                await fetch(`/api/jobs/${encodeURIComponent(job.id)}/stop`, { method: "POST" });
                await loadJobs();
              });
              item.append(refresh, stop, output);
            }
            panel.append(item);
          }
        } catch (error) {
          const line = document.createElement("p");
          line.className = "stats";
          line.textContent = String(error);
          panel.append(line);
        }
      }

      async function loadTasks() {
        panel.textContent = "";
        panel.hidden = false;
        panel.append(ctx.panelHeader(ctx.t("tasksTitle"), close));
        if (!ctx.state.current) {
          const empty = document.createElement("p");
          empty.className = "stats";
          empty.textContent = ctx.t("chooseCharacterFirst");
          panel.append(empty);
        } else {
          try {
            const payload = await ctx.api.fetchJson(`/api/characters/${encodeURIComponent(ctx.state.current)}/tasks`);
            const tasks = payload.tasks ?? [];
            if (tasks.length === 0) {
              const empty = document.createElement("p");
              empty.className = "stats";
              empty.textContent = ctx.t("tasksEmpty");
              panel.append(empty);
            }
            for (const task of tasks) {
              const item = document.createElement("div");
              item.className = "schedule-item";
              const title = document.createElement("div");
              title.textContent = `[${task.status}] ${task.title}`;
              const note = document.createElement("p");
              note.className = "stats";
              note.textContent = task.note ?? "";
              item.append(title, note);
              panel.append(item);
            }
          } catch (error) {
            const line = document.createElement("p");
            line.className = "stats";
            line.textContent = String(error);
            panel.append(line);
          }
        }
      }

      function toggle(kind) {
        if (openKind === kind) {
          close();
          return Promise.resolve();
        }
        openKind = kind;
        return kind === "metrics"
          ? loadMetrics()
          : kind === "jobs"
            ? loadJobs()
            : kind === "tasks"
              ? loadTasks()
              : loadSchedule();
      }

      const onMetrics = () => void toggle("metrics");
      const onSchedule = () => void toggle("schedule");
      const onJobs = () => void toggle("jobs");
      const onTasks = () => void toggle("tasks");
      metricsButton.addEventListener("click", onMetrics);
      scheduleButton.addEventListener("click", onSchedule);
      jobsButton.addEventListener("click", onJobs);
      tasksButton.addEventListener("click", onTasks);
      const offCharacterQuota = ctx.on("character:selected", () => void loadQuotaBadge());
      const offRuntimeQuota = ctx.on("runtime:changed", () => void loadQuotaBadge());
      void loadQuotaBadge();
      const quotaTimer = setInterval(() => void loadQuotaBadge(), 5 * 60_000);

      return {
        unmount() {
          metricsButton.removeEventListener("click", onMetrics);
          scheduleButton.removeEventListener("click", onSchedule);
          jobsButton.removeEventListener("click", onJobs);
          tasksButton.removeEventListener("click", onTasks);
          offCharacterQuota();
          offRuntimeQuota();
          clearInterval(quotaTimer);
          const badge = document.getElementById("quota-badge");
          if (badge) badge.hidden = true;
          panel.textContent = "";
          panel.hidden = true;
        },
        loadMetrics,
        loadSchedule,
        loadJobs,
        loadTasks,
        isOpen: () => openKind !== null,
      };
    },
  });
})();
