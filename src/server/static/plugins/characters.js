/** 插件：角色列表与新建角色。 */
(function () {
  window.Jardias.register({
    id: "characters",
    order: 10,
    mount(ctx) {
      const list = document.getElementById("character-list");
      const empty = document.getElementById("character-empty");
      const form = document.getElementById("create-form");
      const search = document.getElementById("character-search");
      const createModal = document.getElementById("create-modal");
      const createToggle = document.getElementById("create-toggle");
      let query = "";
      let optionsLoaded = false;

      function render(characters) {
        list.textContent = "";
        const visible = characters
          .filter((character) => character.name.toLowerCase().includes(query.toLowerCase()))
          .sort(
            (left, right) =>
              Number(right.pinned === true) - Number(left.pinned === true) ||
              left.name.localeCompare(right.name, "zh"),
          );
        empty.hidden = visible.length > 0;
        empty.textContent = characters.length === 0 ? ctx.t("noCharacters") : ctx.t("noMatch");
        for (const character of visible) {
          const item = document.createElement("li");
          item.className = "character-row";
          const button = document.createElement("button");
          button.type = "button";
          button.className = "character-button";
          button.textContent = character.name;
          button.dataset.initial = character.name.slice(0, 1);
          button.setAttribute("aria-current", String(character.name === ctx.state.current));
          button.addEventListener("click", () => void ctx.selectCharacter(character.name));
          const pin = document.createElement("button");
          pin.type = "button";
          pin.className = character.pinned === true ? "character-pin pinned" : "character-pin";
        pin.title = character.pinned === true ? ctx.t("unpin") : ctx.t("pin");
          pin.setAttribute("aria-label", pin.title);
          pin.textContent = character.pinned === true ? "★" : "☆";
          pin.addEventListener("click", () => void togglePin(character.name, character.pinned !== true));
          const remove = document.createElement("button");
          remove.type = "button";
          remove.className = "character-delete";
        remove.title = ctx.t("deleteCharacter");
        remove.setAttribute("aria-label", `${ctx.t("deleteCharacter")} ${character.name}`);
          remove.textContent = "×";
          remove.addEventListener("click", () => void deleteCharacter(character.name));
          const archive = document.createElement("button");
          archive.type = "button";
          archive.className = "character-delete";
          archive.title = ctx.t("archiveCharacter");
          archive.setAttribute("aria-label", `${ctx.t("archiveCharacter")} ${character.name}`);
          archive.textContent = "▣";
          archive.addEventListener("click", () => void archiveCharacter(character.name, character.archived !== true));
          item.append(button, pin, archive, remove);
          list.append(item);
        }
      }

      async function togglePin(name, pinned) {
        try {
          await ctx.api.postJson(`/api/characters/${encodeURIComponent(name)}/pin`, { pinned });
          await ctx.loadCharacters();
        } catch (error) {
          ctx.setStatus(String(error));
        }
      }

      async function deleteCharacter(name) {
        if (!window.confirm(ctx.t("deleteConfirm", undefined, { name }))) return;
        try {
          const response = await fetch(`/api/characters/${encodeURIComponent(name)}`, { method: "DELETE" });
          if (!response.ok) {
            const payload = await response.json();
          throw new Error(payload.error ?? ctx.t("deleteFailed", undefined, { status: response.status }));
          }
          await ctx.loadCharacters();
          if (ctx.state.current === name) {
            const next = ctx.state.characters[0]?.name ?? null;
            if (next) await ctx.selectCharacter(next);
          }
        } catch (error) {
          ctx.setStatus(String(error));
        }
      }

      async function archiveCharacter(name, archived) {
        try {
          await ctx.api.postJson(`/api/characters/${encodeURIComponent(name)}/archive`, { archived });
          await ctx.loadCharacters();
          if (archived && ctx.state.current === name) {
            const next = ctx.state.characters.find((character) => character.name !== name)?.name ?? null;
            if (next) await ctx.selectCharacter(next);
          }
        } catch (error) {
          ctx.setStatus(String(error));
        }
      }

      function closeCreate() {
        if (createModal) createModal.hidden = true;
      }

      async function openCreate() {
        if (!createModal) return;
        createModal.hidden = false;
        const status = document.getElementById("create-status");
        if (status) status.textContent = "";
        if (optionsLoaded) return;
        try {
          const catalogPayload = await ctx.api.fetchJson("/api/ipu-catalog");
          const select = document.getElementById("new-ipu");
          if (select) {
            select.textContent = "";
            for (const provider of catalogPayload.catalog ?? []) {
              for (const ipu of provider.ipus ?? []) {
                const option = document.createElement("option");
                option.value = `${provider.provider}/${ipu.name}`;
                option.textContent = `${provider.provider}/${ipu.name}（${ipu.model}）`;
                select.append(option);
              }
            }
          }
          const effort = document.getElementById("new-effort");
          if (effort) {
            effort.textContent = "";
            for (const level of ["low", "medium", "high", "xhigh", "max"]) {
              const option = document.createElement("option");
              option.value = level;
              option.textContent = level;
              if (level === "max") option.selected = true;
              effort.append(option);
            }
            effort.addEventListener("change", () => {
              const thinking = document.getElementById("new-thinking");
              if (thinking) thinking.checked = true;
            });
          }
          const preset = document.getElementById("new-preset");
          if (preset) {
            preset.textContent = "";
            for (const [value, label] of [
              ["workspace-write", "workspace-write（默认，可写工作区）"],
              ["read-only", "read-only（只读）"],
              ["danger", "danger（全放行）"],
            ]) {
              const option = document.createElement("option");
              option.value = value;
              option.textContent = label;
              preset.append(option);
            }
          }
          optionsLoaded = true;
        } catch (error) {
          if (status) status.textContent = String(error);
        }
      }

      async function createCharacter(event) {
        event.preventDefault();
        const nameInput = document.getElementById("new-name");
        const promptInput = document.getElementById("new-prompt");
        const titleInput = document.getElementById("new-title");
        const traitsInput = document.getElementById("new-traits");
        const ipuSelect = document.getElementById("new-ipu");
        const status = document.getElementById("create-status");
        const [provider, ipu] = String(ipuSelect?.value ?? "").split("/");
        try {
          const payload = await ctx.api.postJson("/api/characters", {
            name: nameInput.value.trim(),
            systemPrompt: promptInput.value.trim(),
            title: titleInput?.value.trim() ?? "",
            traits: traitsInput?.value.trim() ?? "",
            provider,
            ipu,
          });
          const name = payload.character.name;
          if (provider && ipu) {
            await ctx.api.postJson(`/api/characters/${encodeURIComponent(name)}/runtime`, {
              provider,
              ipu,
              temperature: Number(document.getElementById("new-temperature")?.value ?? 1),
              topP: Number(document.getElementById("new-top-p")?.value ?? 0.95),
              maxIcp: Number(document.getElementById("new-max-icp")?.value ?? 8192),
              thinkingEnabled: Boolean(document.getElementById("new-thinking")?.checked),
              reasoningEffort: document.getElementById("new-effort")?.value ?? "max",
            }, "PUT");
          }
          const preset = document.getElementById("new-preset")?.value;
          if (preset) {
            const allowedPaths = String(document.getElementById("new-allowed-paths")?.value ?? "")
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean);
            await ctx.api.postJson(`/api/preferences?character=${encodeURIComponent(name)}`, {
              permissionPreset: preset,
              ...(allowedPaths.length > 0 ? { allowedPaths } : {}),
            }, "PUT");
          }
          const appendPrompt = String(document.getElementById("new-append")?.value ?? "").trim();
          if (appendPrompt) {
            await ctx.api.postJson(`/api/characters/${encodeURIComponent(name)}/identity`, {
              append_prompt: appendPrompt,
            }, "POST");
          }
          form.reset();
          closeCreate();
          await ctx.loadCharacters();
          await ctx.selectCharacter(name);
          ctx.setStatus(ctx.t("characterCreated", undefined, { name }));
        } catch (error) {
          if (status) status.textContent = String(error);
          else ctx.setStatus(String(error));
        }
      }

      function filter(value) {
        query = String(value ?? "");
        render(ctx.state.characters);
      }
      const onSearch = () => filter(search.value);
      search.addEventListener("input", onSearch);
      const offChanged = ctx.on("characters:changed", ({ characters }) => render(characters));
      const offSelected = ctx.on("character:selected", () => render(ctx.state.characters));
      form.addEventListener("submit", createCharacter);
      const openCreateClick = () => void openCreate();
      createToggle?.addEventListener("click", openCreateClick);
      createModal?.querySelectorAll("[data-modal-close]").forEach((button) => {
        button.addEventListener("click", closeCreate);
      });
      createModal?.addEventListener("click", (event) => {
        if (event.target === createModal) closeCreate();
      });
      render(ctx.state.characters);

      return {
        unmount() {
          offChanged();
          offSelected();
          form.removeEventListener("submit", createCharacter);
          search.removeEventListener("input", onSearch);
          createToggle?.removeEventListener?.("click", openCreateClick);
          list.textContent = "";
        },
        filter,
        togglePin,
        deleteCharacter,
        archiveCharacter,
      };
    },
  });
})();
