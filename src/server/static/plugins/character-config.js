/** 插件：当前角色的配置弹窗（身份/系统提示词、模型参数、权限预设）。 */
(function () {
  window.Jardias.register({
    id: "character-config",
    order: 45,
    mount(ctx) {
      const modal = document.getElementById("character-modal");
      const body = document.getElementById("character-config-body");
      const foot = document.getElementById("character-config-foot");
      const toggle = document.getElementById("character-config-toggle");
      const nameLabel = document.getElementById("character-modal-name");
      let currentName = null;

      function close() {
        if (modal) modal.hidden = true;
      }

      function field(labelText, input) {
        const label = document.createElement("label");
        const span = document.createElement("span");
        span.textContent = labelText;
        label.append(span, input);
        return label;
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

      function grid(...nodes) {
        const box = document.createElement("div");
        box.className = "form-grid";
        box.append(...nodes);
        return box;
      }

      function statusLine() {
        const node = document.createElement("p");
        node.className = "stats";
        return node;
      }

      function hint(text) {
        const node = document.createElement("p");
        node.className = "stats";
        node.textContent = text;
        return node;
      }

      async function open() {
        const name = ctx.state.current;
        if (!name || !modal || !body) return;
        currentName = name;
        modal.hidden = false;
        if (nameLabel) nameLabel.textContent = ` · ${name}`;
        body.textContent = "加载中…";
        if (foot) foot.textContent = "";
        try {
          const [catalogPayload, identityPayload, runtimePayload, preferencesPayload, promptPayload] = await Promise.all([
            ctx.api.fetchJson("/api/ipu-catalog"),
            ctx.api.fetchJson(`/api/characters/${encodeURIComponent(name)}/identity`),
            ctx.api.fetchJson(`/api/characters/${encodeURIComponent(name)}/runtime`),
            ctx.api.fetchJson(`/api/preferences?character=${encodeURIComponent(name)}`),
            ctx.api.fetchJson(`/api/characters/${encodeURIComponent(name)}/system-prompt`).catch(() => ({ systemPrompt: "" })),
          ]);
          const catalog = catalogPayload.catalog ?? [];
          const identity = identityPayload.identity ?? {};
          const runtime = runtimePayload.runtime ?? {};
          const preferences = preferencesPayload.preferences ?? {};
          const fullPrompt = String(promptPayload.systemPrompt ?? "");

          const titleInput = document.createElement("input");
          titleInput.type = "text";
          titleInput.value = identity.title ?? "";
          const nameInput = document.createElement("input");
          nameInput.type = "text";
          nameInput.value = name;
          nameInput.readOnly = true;
          const traitsInput = document.createElement("input");
          traitsInput.type = "text";
          traitsInput.value = identity.traits ?? "";
          const promptInput = document.createElement("textarea");
          promptInput.rows = 16;
          promptInput.value = identity.system_prompt_override?.trim()
            ? identity.system_prompt_override
            : fullPrompt;
          const appendInput = document.createElement("textarea");
          appendInput.rows = 6;
          appendInput.value = identity.append_prompt ?? "";
          appendInput.placeholder = ctx.t("appendPromptHint");

          const ipuSelect = document.createElement("select");
          for (const provider of catalog) {
            for (const ipu of provider.ipus ?? []) {
              const option = document.createElement("option");
              option.value = `${provider.provider}/${ipu.name}`;
              option.textContent = `${provider.provider}/${ipu.name}（${ipu.model}）`;
              if (provider.provider === runtime.provider && ipu.name === runtime.ipu) option.selected = true;
              ipuSelect.append(option);
            }
          }
          if (runtime.provider && runtime.ipu) ipuSelect.value = `${runtime.provider}/${runtime.ipu}`;

          const temperature = document.createElement("input");
          temperature.type = "number";
          temperature.min = "0";
          temperature.max = "2";
          temperature.step = "0.1";
          temperature.value = String(runtime.temperature ?? 1);
          const topP = document.createElement("input");
          topP.type = "number";
          topP.min = "0";
          topP.max = "1";
          topP.step = "0.01";
          topP.value = String(runtime.topP ?? 0.95);
          const maxIcp = document.createElement("input");
          maxIcp.type = "number";
          maxIcp.min = "1";
          maxIcp.value = String(runtime.maxIcp ?? 8192);
          const thinking = document.createElement("input");
          thinking.type = "checkbox";
          thinking.checked = runtime.thinkingEnabled === true;
          const effort = selectOf(
            ["low", "medium", "high", "xhigh", "max"].map((level) => [level, level]),
            runtime.reasoningEffort ?? "max",
          );
          // 选择思考深度本身就是“要思考”的意图；不自动打开的话，effort 只是摆设。
          effort.addEventListener("change", () => {
            thinking.checked = true;
          });
          const preset = selectOf(
            [
              ["workspace-write", "workspace-write（默认，可写工作区）"],
              ["read-only", "read-only（只读）"],
              ["danger", "danger（全放行）"],
            ],
            preferences.permissionPreset ?? "workspace-write",
          );
          const allowedPathsInput = document.createElement("textarea");
          allowedPathsInput.rows = 3;
          allowedPathsInput.placeholder = ctx.t("allowedPathsPlaceholder");
          allowedPathsInput.value = (preferences.allowedPaths ?? []).join("\n");
          const initialAllowedPaths = allowedPathsInput.value;

          const status = statusLine();
          const actions = document.createElement("div");
          actions.className = "modal-actions";
          const reset = document.createElement("button");
          reset.type = "button";
          reset.className = "ghost reset-character";
          reset.textContent = ctx.t("resetCharacter");
          reset.addEventListener("click", async () => {
            if (!window.confirm(ctx.t("resetCharacterConfirm", undefined, { name }))) return;
            reset.disabled = true;
            status.textContent = ctx.t("resetCharacterWorking");
            try {
              await ctx.api.postJson(`/api/characters/${encodeURIComponent(name)}/reset`, {});
              const [historyPayload, experiencePayload] = await Promise.all([
                ctx.api.fetchJson(`/api/characters/${encodeURIComponent(name)}/history`).catch(() => ({ messages: [] })),
                ctx.api.fetchJson(`/api/characters/${encodeURIComponent(name)}/experience`).catch(() => null),
              ]);
              ctx.emit("history:loaded", { name, messages: historyPayload.messages ?? [] });
              if (experiencePayload) {
                ctx.emit("experience:updated", {
                  name,
                  markdown: experiencePayload.markdown,
                  stats: experiencePayload.stats,
                });
              }
              await ctx.loadCharacters();
              close();
            } catch (error) {
              status.textContent = String(error);
              reset.disabled = false;
            }
          });
          const cancel = document.createElement("button");
          cancel.type = "button";
          cancel.className = "ghost";
          cancel.textContent = ctx.t("cancel");
          cancel.addEventListener("click", close);
          const save = document.createElement("button");
          save.type = "button";
          save.textContent = ctx.t("save");
          save.addEventListener("click", async () => {
            save.disabled = true;
            status.textContent = "保存中…";
            try {
              const [providerName, ipuName] = String(ipuSelect.value).split("/");
              await ctx.api.postJson(`/api/characters/${encodeURIComponent(name)}/identity`, {
                title: titleInput.value,
                traits: traitsInput.value,
                append_prompt: appendInput.value,
                system_prompt_override: promptInput.value.trim() === fullPrompt.trim() ? "" : promptInput.value,
              });
              await ctx.api.postJson(`/api/characters/${encodeURIComponent(name)}/runtime`, {
                provider: providerName,
                ipu: ipuName,
                temperature: Number(temperature.value),
                topP: Number(topP.value),
                maxIcp: Number(maxIcp.value),
                thinkingEnabled: thinking.checked,
                reasoningEffort: effort.value,
              }, "PUT");
              const preferencePatch = { permissionPreset: preset.value };
              // 没动过白名单就不写：否则会把全局白名单固定成这个角色的覆盖项。
              if (allowedPathsInput.value !== initialAllowedPaths) {
                preferencePatch.allowedPaths = allowedPathsInput.value
                  .split(/\r?\n/)
                  .map((line) => line.trim())
                  .filter((line) => line.length > 0);
              }
              await ctx.api.postJson(`/api/preferences?character=${encodeURIComponent(name)}`, preferencePatch, "PUT");
              status.textContent = ctx.t("saved");
              ctx.emit("runtime:changed", { name });
              await ctx.loadCharacters();
            } catch (error) {
              status.textContent = String(error);
            } finally {
              save.disabled = false;
            }
          });
          actions.append(reset, cancel, save);

          const basicCard = document.createElement("section");
          basicCard.className = "form-section";
          const basicTitle = document.createElement("h4");
          basicTitle.className = "form-section-title";
          basicTitle.textContent = "基本信息";
          basicCard.append(
            basicTitle,
            grid(field(ctx.t("fieldName"), nameInput), field(ctx.t("fieldTitle"), titleInput)),
            field(ctx.t("fieldTraits"), traitsInput),
          );

          const identityCard = document.createElement("section");
          identityCard.className = "form-section";
          const identityTitle = document.createElement("h4");
          identityTitle.className = "form-section-title";
          identityTitle.textContent = "身份与提示词";
          const originalDetails = document.createElement("details");
          originalDetails.className = "settings-reset";
          const originalSummary = document.createElement("summary");
          originalSummary.textContent = ctx.t("editOriginalPrompt");
          const resetPrompt = document.createElement("button");
          resetPrompt.type = "button";
          resetPrompt.className = "ghost";
          resetPrompt.textContent = ctx.t("resetToAuto");
          resetPrompt.addEventListener("click", () => {
            promptInput.value = fullPrompt;
            promptInput.focus();
          });
          originalDetails.append(
            originalSummary,
            field(ctx.t("fieldFullPrompt"), promptInput),
            hint(ctx.t("fullPromptHint")),
            resetPrompt,
          );
          identityCard.append(
            identityTitle,
            field(ctx.t("fieldAppendPrompt"), appendInput),
            originalDetails,
          );

          const runtimeCard = document.createElement("section");
          runtimeCard.className = "form-section";
          const runtimeTitle = document.createElement("h4");
          runtimeTitle.className = "form-section-title";
          runtimeTitle.textContent = "运行参数";
          runtimeCard.append(
            runtimeTitle,
            grid(field(ctx.t("fieldIPU"), ipuSelect)),
            grid(field("temperature", temperature), field("top_p", topP), field("max_icp", maxIcp)),
            grid(field(ctx.t("fieldThinking"), thinking), field(ctx.t("fieldEffort"), effort)),
          );

          const permissionCard = document.createElement("section");
          permissionCard.className = "form-section";
          const permissionTitle = document.createElement("h4");
          permissionTitle.className = "form-section-title";
          permissionTitle.textContent = "权限";
          permissionCard.append(
            permissionTitle,
            grid(field(ctx.t("fieldPermissionPreset"), preset)),
            field(ctx.t("fieldAllowedPaths"), allowedPathsInput),
            hint(ctx.t("allowedPathsHint")),
          );

          body.textContent = "";
          body.append(basicCard, identityCard, runtimeCard, permissionCard);
          if (foot) {
            foot.textContent = "";
            foot.append(actions, status);
          } else {
            body.append(actions, status);
          }
        } catch (error) {
          body.textContent = String(error);
        }
      }

      function syncToggle() {
        if (!toggle) return;
        toggle.disabled = !ctx.state.current;
        toggle.title = ctx.state.current ? `${ctx.t("characterConfig")} · ${ctx.state.current}` : ctx.t("characterConfig");
      }

      const openClick = () => void open();
      toggle?.addEventListener("click", openClick);
      modal?.querySelectorAll("[data-modal-close]").forEach((button) => {
        button.addEventListener("click", close);
      });
      modal?.addEventListener("click", (event) => {
        if (event.target === modal) close();
      });
      const offSelected = ctx.on("character:selected", () => {
        syncToggle();
        if (modal && !modal.hidden) void open();
      });
      syncToggle();

      return {
        open,
        close,
        unmount() {
          offSelected();
          toggle?.removeEventListener("click", openClick);
          if (modal) modal.hidden = true;
        },
      };
    },
  });
})();
