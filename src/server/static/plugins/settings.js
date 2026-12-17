/** 插件：设置面板（通用偏好、快捷键、模型、分工、内置工具、身份、插件分区）。 */
(function () {
  window.Jardias.register({
    id: "settings",
    order: 50,
    mount(ctx) {
      const panel = document.getElementById("settings-panel");
      const toggleButton = document.getElementById("settings-toggle");
      let open = false;
      let statusLine = null;
      let hookValues = () => null;

      function field(labelText, input, hint) {
        const wrapper = document.createElement("label");
        wrapper.textContent = labelText;
        wrapper.append(input);
        if (hint) {
          const note = document.createElement("span");
          note.className = "field-hint";
          note.textContent = hint;
          wrapper.append(note);
        }
        return wrapper;
      }

      function selectOf(options, selected) {
        const select = document.createElement("select");
        for (const [value, label] of options) {
          const option = document.createElement("option");
          option.value = value;
          option.textContent = label;
          if (value === selected) option.selected = true;
          select.append(option);
        }
        return select;
      }

      function card(id, titleText) {
        const section = document.createElement("section");
        section.className = "settings-card";
        if (id) section.id = id;
        const heading = document.createElement("h4");
        heading.textContent = titleText;
        section.append(heading);
        return section;
      }

      function grid(...nodes) {
        const box = document.createElement("div");
        box.className = "settings-grid";
        box.append(...nodes);
        return box;
      }

      function hint(text) {
        const node = document.createElement("p");
        node.className = "stats";
        node.textContent = text;
        return node;
      }

      function actions(...nodes) {
        const box = document.createElement("div");
        box.className = "settings-actions";
        box.append(...nodes);
        return box;
      }

      function button(text, onClick) {
        const node = document.createElement("button");
        node.type = "button";
        node.textContent = text;
        node.addEventListener("click", onClick);
        return node;
      }

      function scopeRow(character) {
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = Boolean(character);
        const label = document.createElement("label");
        label.className = "settings-scope";
        label.textContent = character
          ? ctx.t("preferenceScopeCharacter", undefined, { name: character })
          : ctx.t("preferenceScopeGlobal");
        label.append(input);
        return { input, label };
      }

      function preferenceUrl(character, scoped) {
        return scoped && character
          ? `/api/preferences?character=${encodeURIComponent(character)}`
          : "/api/preferences";
      }

      /** 只写本卡片的键，避免一个保存按钮把别的分区也覆盖掉。 */
      async function savePreferences(patch, character, scoped, status, local) {
        try {
          const saved = await ctx.api.postJson(preferenceUrl(character, scoped), patch, "PUT");
          if (local) {
            for (const [key, value] of Object.entries(local)) {
              window.localStorage.setItem(key, value);
            }
          }
          status.textContent = ctx.t("preferencesSaved");
          ctx.emit("preferences:changed", { preferences: saved.preferences ?? patch });
          return true;
        } catch (error) {
          status.textContent = String(error);
          return false;
        }
      }

      async function resetPreferenceKeys(keys, label, character, status) {
        if (!character) return;
        try {
          const url = `/api/preferences?character=${encodeURIComponent(character)}&${keys
            .map((key) => `key=${encodeURIComponent(key)}`)
            .join("&")}`;
          const response = await fetch(url, { method: "DELETE" });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          closePanel();
          await openPanel();
        } catch (error) {
          status.textContent = `${label}: ${String(error)}`;
        }
      }

      function resetDetails(entries, character, status) {
        const details = document.createElement("details");
        details.className = "settings-reset";
        const summary = document.createElement("summary");
        summary.textContent = ctx.t("resetOverrides", undefined, { n: entries.length });
        details.append(summary);
        const row = document.createElement("div");
        row.className = "settings-actions";
        for (const [label, keys] of entries) {
          const reset = button(ctx.t("reset"), () => void resetPreferenceKeys(keys, label, character, status));
          reset.className = "ghost";
          reset.title = `${ctx.t("resetToGlobal")}：${label}`;
          row.append(reset);
        }
        details.append(row);
        return details;
      }

      function buildAppearanceCard(preferences, character) {
        const section = card("settings-general", ctx.t("settingsGeneral"));
        const themeSelect = selectOf(
          [
            ["light", ctx.t("themeLight")],
            ["dark", ctx.t("theme")],
            ["system", ctx.t("themeSystem")],
          ],
          preferences.theme ?? "system",
        );
        const languageSelect = selectOf(
          [
            ["zh", "中文"],
            ["en", "English"],
            ["ja", "日本語"],
            ["zh-TW", "繁體中文"],
          ],
          preferences.language ?? "zh",
        );
        const { input: scopeInput, label: scopeLabel } = scopeRow(character);
        const status = hint("");
        const save = button(ctx.t("savePreferences"), async () => {
          const saved = await savePreferences(
            { theme: themeSelect.value, language: languageSelect.value },
            character,
            scopeInput.checked,
            status,
            { jardias3_theme: themeSelect.value, jardias3_language: languageSelect.value },
          );
          if (!saved) return;
          window.JardiasI18n?.setLang?.(languageSelect.value);
          window.JardiasI18n?.apply?.();
        });
        section.append(
          grid(field(ctx.t("fieldTheme"), themeSelect), field(ctx.t("fieldLanguage"), languageSelect)),
          scopeLabel,
          actions(save),
          status,
        );
        if (character) {
          section.append(resetDetails([
            [ctx.t("fieldTheme"), ["theme"]],
            [ctx.t("fieldLanguage"), ["language"]],
          ], character, status));
        }
        return section;
      }

      function buildMediaCard(preferences, character) {
        const section = card("settings-media", ctx.t("mediaSection"));
        const imageDetail = selectOf(
          [
            ["low", "low"],
            ["default", "default"],
            ["high", "high"],
          ],
          preferences.imageDetail ?? window.localStorage.getItem("jardias3_image_detail") ?? "high",
        );
        const imageMaxLongSide = document.createElement("input");
        imageMaxLongSide.type = "number";
        imageMaxLongSide.min = "256";
        imageMaxLongSide.max = "8192";
        imageMaxLongSide.placeholder = ctx.t("defaultValue");
        if (preferences.imageMaxLongSidePixel !== undefined) imageMaxLongSide.value = String(preferences.imageMaxLongSidePixel);
        const videoDetail = selectOf(
          [
            ["low", "low"],
            ["default", "default"],
            ["high", "high"],
          ],
          preferences.videoDetail ?? "default",
        );
        const videoFps = document.createElement("input");
        videoFps.type = "number";
        videoFps.min = "0.2";
        videoFps.max = "5";
        videoFps.step = "0.2";
        videoFps.placeholder = ctx.t("defaultValue");
        if (preferences.videoFps !== undefined) videoFps.value = String(preferences.videoFps);
        const voiceId = document.createElement("input");
        voiceId.type = "text";
        voiceId.placeholder = "male-qn-qingse";
        voiceId.value = preferences.voiceId ?? "";
        const voiceSpeed = document.createElement("input");
        voiceSpeed.type = "number";
        voiceSpeed.min = "0.5";
        voiceSpeed.max = "2";
        voiceSpeed.step = "0.1";
        voiceSpeed.value = String(preferences.voiceSpeed ?? 1);
        const voiceVolume = document.createElement("input");
        voiceVolume.type = "number";
        voiceVolume.min = "0.1";
        voiceVolume.max = "10";
        voiceVolume.step = "0.1";
        voiceVolume.value = String(preferences.voiceVolume ?? 1);
        const thinkingTranslation = document.createElement("input");
        thinkingTranslation.type = "checkbox";
        thinkingTranslation.checked = preferences.thinkingTranslation === true;
        const reasoningInContext = document.createElement("input");
        reasoningInContext.type = "checkbox";
        reasoningInContext.checked = preferences.reasoningInContext === true;
        const { input: scopeInput, label: scopeLabel } = scopeRow(character);
        const status = hint("");
        const save = button(ctx.t("savePreferences"), async () => {
          await savePreferences(
            {
              imageDetail: imageDetail.value,
              ...(imageMaxLongSide.value.trim().length > 0
                ? { imageMaxLongSidePixel: Number(imageMaxLongSide.value) }
                : {}),
              videoDetail: videoDetail.value,
              ...(videoFps.value.trim().length > 0 ? { videoFps: Number(videoFps.value) } : {}),
              ...(voiceId.value.trim().length > 0 ? { voiceId: voiceId.value.trim() } : {}),
              voiceSpeed: Number(voiceSpeed.value),
              voiceVolume: Number(voiceVolume.value),
              thinkingTranslation: thinkingTranslation.checked,
              reasoningInContext: reasoningInContext.checked,
            },
            character,
            scopeInput.checked,
            status,
            { jardias3_image_detail: imageDetail.value },
          );
        });
        section.append(
          grid(field(ctx.t("fieldImageDetail"), imageDetail), field(ctx.t("fieldImageMaxLongSide"), imageMaxLongSide, ctx.t("imageMaxLongSideHint"))),
          grid(field(ctx.t("fieldVideoDetail"), videoDetail), field(ctx.t("fieldVideoFps"), videoFps)),
          grid(field(ctx.t("fieldVoiceId"), voiceId), field(ctx.t("fieldVoiceSpeed"), voiceSpeed), field(ctx.t("fieldVoiceVolume"), voiceVolume)),
          field(ctx.t("fieldThinkingTranslation"), thinkingTranslation),
          field(ctx.t("fieldReasoningInContext"), reasoningInContext, ctx.t("fieldReasoningInContextHint")),
          scopeLabel,
          actions(save),
          status,
        );
        if (character) {
          section.append(resetDetails([
            [ctx.t("fieldImageDetail"), ["imageDetail"]],
            [ctx.t("fieldImageMaxLongSide"), ["imageMaxLongSidePixel"]],
            [ctx.t("fieldVideoDetail"), ["videoDetail"]],
            [ctx.t("fieldVideoFps"), ["videoFps"]],
            [ctx.t("fieldVoiceId"), ["voiceId"]],
            [ctx.t("fieldVoiceSpeed"), ["voiceSpeed"]],
            [ctx.t("fieldVoiceVolume"), ["voiceVolume"]],
            [ctx.t("fieldThinkingTranslation"), ["thinkingTranslation"]],
            [ctx.t("fieldReasoningInContext"), ["reasoningInContext"]],
          ], character, status));
        }
        return section;
      }
      function buildCuaCard(preferences, character) {
        const section = card("settings-cua", ctx.t("cuaSection"));
        const mode = selectOf(
          [
            ["foreground", ctx.t("cuaModeForeground")],
            ["background", ctx.t("cuaModeBackground")],
          ],
          preferences.cuaMode === "background" ? "background" : "foreground",
        );
        const { input: scopeInput, label: scopeLabel } = scopeRow(character);
        const status = hint("");
        const save = button(ctx.t("savePreferences"), async () => {
          await savePreferences({ cuaMode: mode.value }, character, scopeInput.checked, status);
        });
        section.append(
          field(ctx.t("fieldCuaMode"), mode, ctx.t("cuaModeHint")),
          scopeLabel,
          actions(save),
          status,
        );
        if (character) {
          section.append(resetDetails([[ctx.t("fieldCuaMode"), ["cuaMode"]]], character, status));
        }
        return section;
      }
      function buildShortcutsCard(preferences, character) {
        const section = card("settings-shortcuts", ctx.t("fieldShortcuts"));
        const shortcutDefaults = { send: "Mod+Enter", close: "Escape", focusSearch: "Mod+K" };
        const shortcutValues = { ...shortcutDefaults, ...(preferences.shortcuts ?? {}) };
        function shortcutInput(value) {
          const input = document.createElement("input");
          input.type = "text";
          input.value = value;
          input.addEventListener("keydown", (event) => {
            event.preventDefault();
            const parts = [];
            if (event.ctrlKey) parts.push("Ctrl");
            if (event.metaKey) parts.push("Meta");
            if (event.altKey) parts.push("Alt");
            if (event.shiftKey) parts.push("Shift");
            const key = event.key === " " ? "Space" : event.key.length === 1 ? event.key.toUpperCase() : event.key;
            if (!key || ["Control", "Meta", "Alt", "Shift"].includes(key)) return;
            input.value = [...parts, key].join("+");
          });
          return input;
        }
        const sendInput = shortcutInput(shortcutValues.send ?? shortcutDefaults.send);
        const closeInput = shortcutInput(shortcutValues.close ?? shortcutDefaults.close);
        const searchInput = shortcutInput(shortcutValues.focusSearch ?? shortcutDefaults.focusSearch);
        const status = hint("");
        const { input: scopeInput, label: scopeLabel } = scopeRow(character);
        const reset = button(ctx.t("resetShortcuts"), () => {
          sendInput.value = shortcutDefaults.send;
          closeInput.value = shortcutDefaults.close;
          searchInput.value = shortcutDefaults.focusSearch;
        });
        const save = button(ctx.t("saveShortcuts"), async () => {
          const ok = await savePreferences(
            { shortcuts: { send: sendInput.value, close: closeInput.value, focusSearch: searchInput.value } },
            character,
            scopeInput.checked,
            status,
          );
          if (!ok) return;
          try {
            const table = await ctx.api.fetchJson("/api/shortcuts");
            window.Jardias.hooks?.ui?.setShortcuts?.(table.shortcuts);
            if (Array.isArray(table.conflicts) && table.conflicts.length > 0) {
              status.textContent = ctx.t("shortcutConflicts", undefined, {
                list: table.conflicts.map((item) => item.combo).join("、"),
              });
            }
          } catch {
            // 快捷键表刷新失败不影响保存。
          }
        });
        section.append(
          grid(field(ctx.t("shortcutSend"), sendInput), field(ctx.t("shortcutClose"), closeInput), field(ctx.t("shortcutSearch"), searchInput)),
          hint(ctx.t("shortcutHint")),
          scopeLabel,
          actions(reset, save),
          status,
        );
        if (character) {
          section.append(actions(button(`${ctx.t("resetToGlobal")}：${ctx.t("fieldShortcuts")}`, () =>
            void resetPreferenceKeys(["shortcuts"], ctx.t("fieldShortcuts"), character, status))));
        }
        return section;
      }

      /** 模型分工：主模型 / 摘要 / 子代理三个槽。为空表示跟随角色当前模型。 */
      async function buildRoutingSection() {
        const section = card("settings-routing", ctx.t("modelRouting"));
        try {
          const [catalogPayload, routingPayload] = await Promise.all([
            ctx.api.fetchJson("/api/ipu-catalog"),
            ctx.api.fetchJson("/api/model-routing"),
          ]);
          const catalog = catalogPayload.catalog ?? [];
          const routing = routingPayload.routing ?? {};
          const options = [];
          for (const provider of catalog) {
            for (const ipu of provider.ipus) {
              options.push({ value: `${provider.provider}/${ipu.name}`, label: `${provider.provider}/${ipu.name}（${ipu.model}）` });
            }
          }
          const selects = {};
          for (const [key, label] of [
            ["main", ctx.t("slotMain")],
            ["summary", ctx.t("slotSummary")],
            ["subagent", ctx.t("slotSubagent")],
          ]) {
            const select = document.createElement("select");
            const follow = document.createElement("option");
            follow.value = "";
            follow.textContent = ctx.t("slotFollow");
            select.append(follow);
            for (const option of options) {
              const node = document.createElement("option");
              node.value = option.value;
              node.textContent = option.label;
              if (routing[key] && routing[key].provider === option.value.split("/")[0] && routing[key].ipu === option.value.split("/")[1]) {
                node.selected = true;
              }
              select.append(node);
            }
            selects[key] = select;
            section.append(field(label, select));
          }
          const status = hint("");
          const save = button(ctx.t("saveRouting"), async () => {
            const payload = {};
            for (const key of ["main", "summary", "subagent"]) {
              const value = selects[key].value;
              if (value.length === 0) payload[key] = null;
              else {
                const [provider, ipu] = value.split("/");
                payload[key] = { provider, ipu };
              }
            }
            try {
              await ctx.api.postJson("/api/model-routing", payload, "PUT");
              status.textContent = ctx.t("routingSaved");
            } catch (error) {
              status.textContent = String(error);
            }
          });
          section.append(hint(ctx.t("routingHint")), actions(save), status);
        } catch {
          section.append(hint(ctx.t("routingUnavailable")));
        }
        return section;
      }

      /** 内置工具逐项开关：白名单写偏好，重启后生效（ipu 实例是缓存的）。 */
      async function buildBuiltinToolsSection() {
        const section = card("settings-builtin", ctx.t("builtinTools"));
        try {
          const [catalogPayload, preferencesPayload] = await Promise.all([
            ctx.api.fetchJson("/api/ipu-catalog"),
            ctx.api.fetchJson("/api/preferences"),
          ]);
          const names = new Set();
          for (const provider of catalogPayload.catalog ?? []) {
            for (const ipu of provider.ipus ?? []) {
              for (const tool of ipu.builtinTools ?? []) names.add(String(tool));
            }
          }
          const stored = preferencesPayload.preferences?.builtinTools;
          if (names.size === 0) {
            section.append(hint(ctx.t("builtinToolsEmpty")));
            return section;
          }
          const boxes = new Map();
          const box = document.createElement("div");
          box.className = "settings-grid";
          for (const name of [...names]) {
            const input = document.createElement("input");
            input.type = "checkbox";
            input.checked = !Array.isArray(stored) || stored.includes(name);
            boxes.set(name, input);
            box.append(field(name, input));
          }
          section.append(box);
          const status = hint("");
          const save = button(ctx.t("saveBuiltinTools"), async () => {
            const enabled = [...boxes.entries()].filter(([, input]) => input.checked).map(([name]) => name);
            try {
              await ctx.api.postJson("/api/preferences", { builtinTools: enabled }, "PUT");
              status.textContent = ctx.t("builtinToolsSaved");
            } catch (error) {
              status.textContent = String(error);
            }
          });
          section.append(hint(ctx.t("builtinToolsHint")), actions(save), status);
        } catch {
          section.append(hint(ctx.t("builtinToolsEmpty")));
        }
        return section;
      }

      /** 模型参数 + 身份：需要先选角色。 */
      async function buildModelSections(name) {
        const nodes = [];
        try {
          const [catalogPayload, identityPayload, runtimePayload] = await Promise.all([
            ctx.api.fetchJson("/api/ipu-catalog"),
            ctx.api.fetchJson(`/api/characters/${encodeURIComponent(name)}/identity`),
            ctx.api.fetchJson(`/api/characters/${encodeURIComponent(name)}/runtime`),
          ]);
          const catalog = catalogPayload.catalog ?? [];
          const identity = identityPayload.identity ?? { system_prompt: "" };
          const runtime = runtimePayload.runtime ?? {};

          const runtimeCard = card("settings-model", ctx.t("modelParams"));
          const ipuSelect = document.createElement("select");
          const catalogLabels = new Map();
          for (const provider of catalog) {
            for (const ipu of provider.ipus) {
              const option = document.createElement("option");
              option.value = `${provider.provider}/${ipu.name}`;
              option.textContent = `${provider.provider}/${ipu.name}（${ipu.model}）`;
              if (provider.provider === runtime.provider && ipu.name === runtime.ipu) option.selected = true;
              ipuSelect.append(option);
              catalogLabels.set(`${provider.provider}/${ipu.name}`, ipu.labels ?? []);
            }
          }
          if (runtime.provider && runtime.ipu) ipuSelect.value = `${runtime.provider}/${runtime.ipu}`;
          const temperature = document.createElement("input");
          temperature.type = "number";
          temperature.step = "0.1";
          temperature.min = "0";
          temperature.max = "2";
          temperature.value = String(runtime.temperature ?? 1);
          const topP = document.createElement("input");
          topP.type = "number";
          topP.step = "0.01";
          topP.min = "0";
          topP.max = "1";
          topP.value = String(runtime.topP ?? 0.95);
          const maxIcp = document.createElement("input");
          maxIcp.type = "number";
          maxIcp.value = String(runtime.maxIcp ?? 8192);
          const thinking = document.createElement("input");
          thinking.type = "checkbox";
          thinking.checked = runtime.thinkingEnabled === true;
          const effort = selectOf(["low", "medium", "high", "xhigh", "max"].map((level) => [level, level]), runtime.reasoningEffort ?? "max");
          effort.addEventListener("change", () => {
            thinking.checked = true;
          });
          const samplingHint = hint("");
          samplingHint.hidden = true;
          function applySamplingHint() {
            const fixed = (catalogLabels.get(ipuSelect.value) ?? []).includes("采样固定");
            temperature.disabled = fixed;
            topP.disabled = fixed;
            samplingHint.hidden = !fixed;
            samplingHint.textContent = fixed ? ctx.t("samplingFixedHint") : "";
          }
          ipuSelect.addEventListener("change", applySamplingHint);
          applySamplingHint();

          statusLine = hint("");
          hookValues = () => ({
            title: titleInput.value,
            traits: traitsInput.value,
            systemPrompt: systemPromptInput.value,
            temperature: Number(temperature.value),
            topP: Number(topP.value),
            maxIcp: Number(maxIcp.value),
            thinking: thinking.checked,
            reasoningEffort: effort.value,
            ipu: ipuSelect.value,
          });

          const saveRuntime = button(ctx.t("saveRuntime"), async () => {
            const [provider, ipuName] = String(ipuSelect.value).split("/");
            try {
              await ctx.api.postJson(`/api/characters/${encodeURIComponent(name)}/runtime`, {
                provider,
                ipu: ipuName,
                temperature: Number(temperature.value),
                topP: Number(topP.value),
                maxIcp: Number(maxIcp.value),
                thinkingEnabled: thinking.checked,
                reasoningEffort: effort.value,
              }, "PUT");
              statusLine.textContent = ctx.t("runtimeSaved");
              ctx.emit("runtime:changed", { name });
            } catch (error) {
              statusLine.textContent = String(error);
            }
          });
          runtimeCard.append(
            field(ctx.t("fieldIPU"), ipuSelect),
            grid(field("temperature", temperature), field("top_p", topP), field("max_icp", maxIcp)),
            samplingHint,
            grid(field(ctx.t("fieldThinking"), thinking), field(ctx.t("fieldEffort"), effort)),
            actions(saveRuntime),
            statusLine,
          );
          nodes.push(runtimeCard);

          const identityCard = card("settings-identity", ctx.t("identity"));
          const titleInput = document.createElement("input");
          titleInput.type = "text";
          titleInput.value = identity.title ?? "";
          const traitsInput = document.createElement("input");
          traitsInput.type = "text";
          traitsInput.value = identity.traits ?? "";
          const systemPromptInput = document.createElement("textarea");
          systemPromptInput.value = identity.system_prompt ?? "";
          const identityStatus = hint("");
          const saveIdentity = button(ctx.t("saveIdentity"), async () => {
            try {
              await ctx.api.postJson(`/api/characters/${encodeURIComponent(name)}/identity`, {
                title: titleInput.value,
                traits: traitsInput.value,
                system_prompt: systemPromptInput.value,
              });
              identityStatus.textContent = ctx.t("identitySaved");
            } catch (error) {
              identityStatus.textContent = String(error);
            }
          });
          identityCard.append(
            grid(field(ctx.t("fieldTitle"), titleInput), field(ctx.t("fieldTraits"), traitsInput)),
            field(ctx.t("fieldIdentity"), systemPromptInput),
            actions(saveIdentity),
            identityStatus,
          );
          nodes.push(identityCard);
        } catch (error) {
          const failed = card("", ctx.t("modelParams"));
          failed.append(hint(String(error)));
          nodes.push(failed);
        }
        return nodes;
      }

      function buildNav(items) {
        const nav = document.createElement("nav");
        nav.className = "settings-nav";
        nav.setAttribute("aria-label", ctx.t("settings"));
        const buttons = new Map();
        for (const item of items) {
          const node = document.createElement("button");
          node.type = "button";
          node.className = "settings-tab";
          node.textContent = item.label;
          node.dataset.settingsId = item.id;
          node.setAttribute("aria-pressed", "false");
          node.addEventListener("click", () => {
            for (const [id, other] of buttons) {
              other.setAttribute("aria-pressed", String(id === item.id));
              other.classList?.toggle?.("active", id === item.id);
            }
            const target = document.getElementById(item.target);
            const scroller = target?.closest?.(".settings-body") ?? null;
            if (target && scroller && typeof target.offsetTop === "number") {
              scroller.scrollTop = Math.max(0, target.offsetTop - 10);
            }
            target?.scrollIntoView?.({ block: "start", behavior: "auto" });
          });
          buttons.set(item.id, node);
          nav.append(node);
        }
        buttons.values().next().value?.setAttribute("aria-pressed", "true");
        buttons.values().next().value?.classList?.add?.("active");
        return nav;
      }

      async function openPanel() {
        panel.textContent = "";
        panel.hidden = false;
        open = true;
        const header = document.createElement("div");
        header.className = "panel-head";
        const title = document.createElement("h3");
        title.textContent = ctx.t("settings");
        const closeTop = document.createElement("button");
        closeTop.type = "button";
        closeTop.className = "panel-close";
        closeTop.textContent = "×";
        closeTop.setAttribute("aria-label", ctx.t("close"));
        closeTop.addEventListener("click", closePanel);
        header.append(title, closeTop);
        panel.append(header);

        const name = ctx.state.current;
        let preferences = {};
        try {
          const url = name ? `/api/preferences?character=${encodeURIComponent(name)}` : "/api/preferences";
          preferences = (await ctx.api.fetchJson(url)).preferences ?? {};
        } catch {
          preferences = {};
        }

        const navItems = [
          { id: "general", label: ctx.t("settingsGeneral"), target: "settings-general" },
          { id: "media", label: ctx.t("mediaSection"), target: "settings-media" },
          { id: "cua", label: ctx.t("cuaSection"), target: "settings-cua" },
          { id: "shortcuts", label: ctx.t("fieldShortcuts"), target: "settings-shortcuts" },
          { id: "model", label: ctx.t("modelParams"), target: name ? "settings-model" : "settings-routing" },
          ...(name ? [{ id: "identity", label: ctx.t("identity"), target: "settings-identity" }] : []),
          ...([...(ctx.settingsSections ?? [])].some(([id]) => id !== "plugin-market")
            ? [{ id: "notifications", label: ctx.t("pluginSectionNotifications"), target: "settings-notifications" }]
            : []),
        ];
        const body = document.createElement("div");
        body.className = "settings-body";

        body.append(
          buildAppearanceCard(preferences, name),
          buildMediaCard(preferences, name),
          buildCuaCard(preferences, name),
          buildShortcutsCard(preferences, name),
        );
        body.append(await buildRoutingSection());
        if (name) {
          for (const node of await buildModelSections(name)) body.append(node);
        } else {
          body.append(hint(ctx.t("preferencesNoCharacter")));
        }
        body.append(await buildBuiltinToolsSection());

        const notificationSections = [...(ctx.settingsSections ?? [])].filter(([id]) => id !== "plugin-market");
        if (notificationSections.length > 0) {
          const notificationsCard = card("settings-notifications", ctx.t("pluginSectionNotifications"));
          for (const [id, render] of notificationSections) {
          try {
            const node = render();
            if (!node) continue;
            const wrapper = document.createElement("div");
            wrapper.className = "settings-form";
            wrapper.setAttribute("data-plugin-section", id);
            wrapper.append(node);
            notificationsCard.append(wrapper);
          } catch (error) {
            notificationsCard.append(hint(`${id}: ${String(error)}`));
          }
          }
          body.append(notificationsCard);
        }

        const nav = buildNav(navItems);
        panel.append(nav, body);
        const requestedTab = new URLSearchParams(window.location.search).get("settingsTab");
        if (requestedTab) {
          const target = [...(nav.children ?? [])].find((child) => child.dataset?.settingsId === requestedTab);
          target?.click?.();
        }
      }

      function closePanel() {
        panel.hidden = true;
        open = false;
        panel.textContent = "";
      }

      function toggle() {
        if (open) {
          closePanel();
          return Promise.resolve();
        }
        return openPanel();
      }

      toggleButton.addEventListener("click", toggle);
      return {
        unmount() {
          toggleButton.removeEventListener("click", toggle);
          panel.textContent = "";
          panel.hidden = true;
        },
        toggle,
        isOpen: () => open,
        values: () => hookValues(),
      };
    },
  });
})();
