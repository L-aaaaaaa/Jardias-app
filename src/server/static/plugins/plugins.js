/** 插件市场：本地目录安装、启停、卸载；变更后重启生效。 */
(function () {
  window.Jardias.register({
    id: "plugin-market",
    order: 27,
    mount(ctx) {
      const toggle = document.getElementById("plugins-toggle");
      const panel = document.getElementById("plugins-panel");
      if (!toggle || !panel) return { unmount() {} };

      async function post(path, body) {
        const response = await fetch(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`);
        return payload;
      }

      /** 外部插件包热加载/卸载：装完立刻挂上，停用立刻摘掉，不需要重启或刷新。 */
      async function applyLoaded(pluginId, enabled) {
        try {
          if (enabled) await window.Jardias?.loadPluginScript?.(pluginId);
          else await window.Jardias?.setPluginEnabled?.(pluginId, false);
        } catch (error) {
          ctx.setStatus?.(error instanceof Error ? error.message : String(error));
        }
      }

      async function render() {
        panel.textContent = "";
        const payload = await ctx.api.fetchJson("/api/plugins");
        const close = () => {
          panel.hidden = true;
          panel.textContent = "";
        };
        panel.append(ctx.panelHeader(ctx.t("marketTitle"), close));
        try {
          const capabilities = await ctx.api.fetchJson("/api/ui-plugins");
          const manager = (capabilities.capabilities ?? []).find((entry) => entry.id === "cap:plugin-manager");
          if (manager?.enabled === false) {
            const note = document.createElement("p");
            note.className = "empty";
            note.textContent = "插件市场已在能力目录中停用；到 设置 → 插件 → 能力目录 重新启用。";
            panel.append(note);
            return;
          }
        } catch {
          // 能力状态取不到时不影响原有插件市场。
        }

        const source = document.createElement("input");
        source.className = "search-input";
        source.placeholder = ctx.t("marketSourceHint");
        const install = document.createElement("button");
        install.className = "button";
        install.textContent = ctx.t("marketInstall");
        install.addEventListener("click", async () => {
          try {
            const installed = await post("/api/plugins/install", { source: source.value.trim() });
            if (installed.plugin?.id) await applyLoaded(installed.plugin.id, true);
            await render();
            ctx.setStatus(ctx.t("marketInstalled"));
          } catch (error) {
            ctx.setStatus(error instanceof Error ? error.message : String(error));
          }
        });
        const installRow = document.createElement("div");
        installRow.className = "market-install";
        installRow.append(source, install);
        panel.append(installRow);

        const installedHeading = document.createElement("h3");
        installedHeading.textContent = ctx.t("marketInstalledTitle");
        panel.append(installedHeading);
        if (payload.installed.length === 0) {
          const empty = document.createElement("p");
          empty.className = "empty";
          empty.textContent = ctx.t("marketEmpty");
          panel.append(empty);
        }
        for (const plugin of payload.installed) {
          const row = document.createElement("div");
          row.className = "market-row";
          const label = document.createElement("span");
          label.textContent = `${plugin.name} ${plugin.version}${plugin.description ? ` · ${plugin.description}` : ""}`;
          const toggleButton = document.createElement("button");
          toggleButton.className = "button";
          toggleButton.textContent = plugin.enabled ? ctx.t("marketDisable") : ctx.t("marketEnable");
          toggleButton.addEventListener("click", async () => {
            await post(`/api/plugins/${encodeURIComponent(plugin.id)}/${plugin.enabled ? "disable" : "enable"}`);
            await applyLoaded(plugin.id, !plugin.enabled);
            await render();
          });
          const remove = document.createElement("button");
          remove.className = "button";
          remove.textContent = ctx.t("marketRemove");
          remove.addEventListener("click", async () => {
            if (window.confirm?.(ctx.t("marketRemoveConfirm", undefined, { name: plugin.name }))) {
              await fetch(`/api/plugins/${encodeURIComponent(plugin.id)}`, { method: "DELETE" });
              window.Jardias?.unregisterPlugin?.(plugin.id);
              await render();
            }
          });
          row.append(label, toggleButton, remove);
          panel.append(row);
        }

        const catalogHeading = document.createElement("h3");
        catalogHeading.textContent = ctx.t("marketCatalogTitle");
        panel.append(catalogHeading);
        for (const item of payload.catalog) {
          const row = document.createElement("div");
          row.className = "market-row";
          const label = document.createElement("span");
          label.textContent = `${item.name} ${item.version}${item.description ? ` · ${item.description}` : ""}`;
          const button = document.createElement("button");
          button.className = "button";
          button.textContent = ctx.t("marketInstall");
          button.addEventListener("click", async () => {
            const installed = await post("/api/plugins/install", { source: item.id });
            if (installed.plugin?.id) await applyLoaded(installed.plugin.id, true);
            await render();
          });
          row.append(label, button);
          panel.append(row);
        }

        const restart = document.createElement("button");
        restart.className = "button";
        restart.textContent = ctx.t("marketRestart");
        restart.addEventListener("click", () => {
          if (window.confirm?.(ctx.t("restartConfirm"))) {
            void fetch("/api/system/restart", { method: "POST" }).catch(() => undefined);
            setTimeout(() => window.location.reload(), 2000);
          }
        });
        panel.append(restart);
      }

      function onToggle() {
        if (panel.hidden) {
          panel.hidden = false;
          panel.textContent = "";
          panel.append(
            ctx.panelHeader(ctx.t("pluginsSection"), () => {
              panel.hidden = true;
              panel.textContent = "";
            }),
            buildSettingsSection(),
          );
        } else {
          panel.hidden = true;
          panel.textContent = "";
        }
      }
      toggle.addEventListener("click", onToggle);
      /** 设置面板里的“插件管理”分区：安装列表 + 启停 + 打开市场。 */
      function buildSettingsSection() {
        const box = document.createElement("div");
        box.className = "settings-plugin-block";
        const list = document.createElement("div");
        list.className = "settings-plugin-list";
        const status = document.createElement("p");
        status.className = "stats";
        async function renderCapabilities() {
          const payload = await ctx.api.fetchJson("/api/ui-plugins");
          const capabilities = payload.capabilities ?? [];
          if (capabilities.length === 0) return;
          let disabledUi = [];
          let uninstalledUi = [];
          try {
            const parsed = JSON.parse(window.localStorage.getItem("jardias3_ui_plugins_disabled") ?? "[]");
            disabledUi = Array.isArray(parsed) ? parsed : [];
          } catch {
            disabledUi = [];
          }
          try {
            const parsed = JSON.parse(window.localStorage.getItem("jardias3_ui_plugins_uninstalled") ?? "[]");
            uninstalledUi = Array.isArray(parsed) ? parsed : [];
          } catch {
            uninstalledUi = [];
          }
          const enabledOf = (item) => item.id.startsWith("ui:")
            ? !disabledUi.includes(item.id.slice(3))
            : item.enabled !== false;
          const installedOf = (item) => item.id.startsWith("ui:")
            ? !uninstalledUi.includes(item.id.slice(3))
            : item.installed !== false;
          const heading = document.createElement("div");
          heading.className = "settings-plugin-group-title";
          heading.textContent = ctx.t("capabilityTitle");
          list.append(heading);
          const hint = document.createElement("p");
          hint.className = "stats";
          hint.textContent = ctx.t("capabilityHint");
          list.append(hint);
          for (const level of ["A", "B", "C"]) {
            const section = document.createElement("div");
            section.className = `capability-section capability-${level}`;
            const title = document.createElement("div");
            title.className = "capability-level-title";
            title.textContent = level === "A"
              ? ctx.t("capabilityLevelA")
              : level === "B"
                ? ctx.t("capabilityLevelB")
                : ctx.t("capabilityLevelC");
            section.append(title);
            for (const item of capabilities.filter((entry) => entry.level === level)) {
              const row = document.createElement("div");
              row.className = "capability-row";
              const main = document.createElement("div");
              main.className = "capability-main";
              const name = document.createElement("span");
              name.className = "capability-name";
              name.textContent = `${item.label}${item.note ? `（${item.note}）` : ""}`;
              const desc = document.createElement("span");
              desc.className = "capability-desc";
              desc.textContent = item.description;
              main.append(name, desc);
              main.addEventListener("click", () => {
                const detail = row.querySelector(".capability-detail");
                if (detail) {
                  detail.hidden = !detail.hidden;
                  return;
                }
                const panel = document.createElement("div");
                panel.className = "capability-detail";
                panel.textContent = `${ctx.t("capabilityUsage")}：${item.usage}\n${ctx.t("capabilityImpact")}：${item.dataImpact}`;
                row.append(panel);
              });
              row.append(main);
              if (level !== "C") {
                const controls = document.createElement("div");
                controls.className = "capability-controls";
                const enabledLabel = document.createElement("label");
                const enable = document.createElement("input");
                enable.type = "checkbox";
                enable.checked = enabledOf(item);
                enable.addEventListener("change", async () => {
                  try {
                    await post(`/api/capabilities/${encodeURIComponent(item.id)}`, { enabled: enable.checked });
                    if (item.id.startsWith("ui:")) {
                      const pluginId = item.id.slice(3);
                      const next = new Set(disabledUi);
                      if (enable.checked) next.delete(pluginId);
                      else next.add(pluginId);
                      disabledUi = [...next];
                      window.localStorage.setItem("jardias3_ui_plugins_disabled", JSON.stringify(disabledUi));
                      await window.Jardias?.setPluginEnabled?.(pluginId, enable.checked && installedOf(item));
                    }
                    status.textContent = `${item.label}：${enable.checked ? "已启用" : "已停用"}`;
                  } catch (error) {
                    enable.checked = !enable.checked;
                    status.textContent = String(error);
                  }
                });
                enabledLabel.append(enable, document.createTextNode(ctx.t("capabilityEnable")));
                controls.append(enabledLabel);
                if (level === "A") {
                  const installedLabel = document.createElement("label");
                  const installed = document.createElement("input");
                  installed.type = "checkbox";
                  installed.checked = installedOf(item);
                  installed.addEventListener("change", async () => {
                    try {
                      await post(`/api/capabilities/${encodeURIComponent(item.id)}`, { installed: installed.checked });
                      if (item.id.startsWith("ui:")) {
                        const pluginId = item.id.slice(3);
                        const nextUninstalled = new Set(uninstalledUi);
                        if (installed.checked) nextUninstalled.delete(pluginId);
                        else nextUninstalled.add(pluginId);
                        uninstalledUi = [...nextUninstalled];
                        window.localStorage.setItem("jardias3_ui_plugins_uninstalled", JSON.stringify(uninstalledUi));
                        await window.Jardias?.setPluginEnabled?.(pluginId, installed.checked && enabledOf(item));
                      }
                      status.textContent = `${item.label}：${installed.checked ? "已拔插" : "已卸载"}`;
                    } catch (error) {
                      installed.checked = !installed.checked;
                      status.textContent = String(error);
                    }
                  });
                  installedLabel.append(installed, document.createTextNode(ctx.t("capabilityInstall")));
                  controls.append(installedLabel);
                }
                row.append(controls);
              } else {
                const badge = document.createElement("span");
                badge.className = "plugin-core-badge";
                badge.textContent = ctx.t("capabilityCore");
                row.append(badge);
              }
              section.append(row);
            }
            list.append(section);
          }
        }
        async function refresh() {
          list.textContent = "";
          try {
            try {
              await renderCapabilities();
            } catch (error) {
              status.textContent = String(error);
            }
            const payload = await ctx.api.fetchJson("/api/plugins");
            const installed = payload.installed ?? [];
            const catalog = payload.catalog ?? [];
            const installedIds = new Set(installed.map((plugin) => plugin.id));
            // 仓库自带的 builtin 插件算“已安装/可用”，只是还没复制到 installed 目录。
            const builtin = catalog.filter((item) => !installedIds.has(item.id) && /(^|[\\/])builtin([\\/]|$)/.test(String(item.source ?? "")));
            const installedTitle = document.createElement("div");
            installedTitle.className = "settings-plugin-group-title";
            installedTitle.textContent = builtin.length > 0 ? ctx.t("marketInstalledAndBuiltin") : ctx.t("marketInstalledTitle");
            list.append(installedTitle);
            if (installed.length === 0 && builtin.length === 0) {
              const empty = document.createElement("p");
              empty.className = "stats";
              empty.textContent = ctx.t("marketEmpty");
              list.append(empty);
            }
            for (const plugin of installed) {
              const row = document.createElement("div");
              row.className = "settings-plugin-row";
              const label = document.createElement("span");
              label.textContent = `${plugin.name} ${plugin.version}${plugin.enabled ? "" : `（${ctx.t("marketDisabled")}）`}`;
              const enable = document.createElement("input");
              enable.type = "checkbox";
              enable.checked = plugin.enabled;
              enable.addEventListener("change", async () => {
                try {
                  await post(`/api/plugins/${encodeURIComponent(plugin.id)}/${enable.checked ? "enable" : "disable"}`);
                  await applyLoaded(plugin.id, enable.checked);
                  status.textContent = ctx.t("marketRestart");
                  await refresh();
                } catch (error) {
                  enable.checked = !enable.checked;
                  status.textContent = String(error);
                }
              });
              row.append(label, enable);
              list.append(row);
            }
            for (const item of builtin) {
              const row = document.createElement("div");
              row.className = "settings-plugin-row";
              const label = document.createElement("span");
              label.textContent = `${item.name} ${item.version}（${ctx.t("marketBuiltin")}）`;
              const enable = document.createElement("input");
              enable.type = "checkbox";
              enable.checked = false;
              enable.addEventListener("change", async () => {
                if (!enable.checked) return;
                try {
                  const installed = await post("/api/plugins/install", { source: item.id });
                  if (installed.plugin?.id) await applyLoaded(installed.plugin.id, true);
                  status.textContent = ctx.t("marketInstalled");
                  await refresh();
                } catch (error) {
                  enable.checked = false;
                  status.textContent = String(error);
                }
              });
              row.append(label, enable);
              list.append(row);
            }
            if (builtin.length > 0) {
              const builtinHint = document.createElement("p");
              builtinHint.className = "stats";
              builtinHint.textContent = ctx.t("marketBuiltinHint");
              list.append(builtinHint);
            }
            const available = catalog.filter((item) => !installedIds.has(item.id) && !builtin.includes(item));
            if (available.length > 0) {
              const catalogTitle = document.createElement("div");
              catalogTitle.className = "settings-plugin-group-title";
              catalogTitle.textContent = ctx.t("marketCatalogTitle");
              list.append(catalogTitle);
              for (const item of available) {
                const row = document.createElement("div");
                row.className = "settings-plugin-row";
                const label = document.createElement("span");
                label.textContent = `${item.name} ${item.version}${item.description ? ` · ${item.description}` : ""}`;
                const installButton = document.createElement("button");
                installButton.type = "button";
                installButton.className = "ghost";
                installButton.textContent = ctx.t("marketInstall");
                installButton.addEventListener("click", async () => {
                  try {
                    const installed = await post("/api/plugins/install", { source: item.id });
                    if (installed.plugin?.id) await applyLoaded(installed.plugin.id, true);
                    status.textContent = ctx.t("marketInstalled");
                    await refresh();
                  } catch (error) {
                    status.textContent = String(error);
                  }
                });
                row.append(label, installButton);
                list.append(row);
              }
            }
          } catch (error) {
            status.textContent = String(error);
          }
        }
        const openMarket = document.createElement("button");
        openMarket.type = "button";
        openMarket.textContent = ctx.t("openMarket");
        openMarket.addEventListener("click", () => {
          list.scrollIntoView({ block: "start" });
        });
        const actions = document.createElement("div");
        actions.className = "settings-actions";
        actions.append(openMarket);
        box.append(list, actions, status);
        void refresh();
        return box;
      }

      return {
        unmount() {
          toggle.removeEventListener("click", onToggle);
          panel.hidden = true;
        },
      };
    },
  });
})();
