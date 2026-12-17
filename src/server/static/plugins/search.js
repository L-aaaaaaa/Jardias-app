/** 插件：全局搜索（角色名与消息内容）。 */
(function () {
  window.Jardias.register({
    id: "search",
    order: 80,
    mount(ctx) {
      const input = document.getElementById("global-search");
      const panel = document.getElementById("search-panel");
      let timer = null;

      async function search(query) {
        const q = String(query ?? "").trim();
        if (q.length === 0) {
          panel.hidden = true;
          panel.textContent = "";
          return;
        }
        const payload = await ctx.api.fetchJson(`/api/search?q=${encodeURIComponent(q)}`);
        panel.textContent = "";
        panel.hidden = false;
        const close = () => {
          panel.hidden = true;
          panel.textContent = "";
        };
        panel.append(ctx.panelHeader(ctx.t("searchGlobal"), close));
        const heading = document.createElement("h3");
        heading.textContent = ctx.t("searchHeading", undefined, { query: q });
        panel.append(heading);
        const results = payload.results ?? [];
        if (results.length === 0) {
          const empty = document.createElement("p");
          empty.className = "stats";
          empty.textContent = ctx.t("noResults");
          panel.append(empty);
        }
        for (const hit of results) {
          const item = document.createElement("div");
          item.className = "search-hit";
          item.textContent = `${hit.character}${hit.role ? ` · ${hit.role}` : ""}：${hit.text}`;
          item.addEventListener("click", async () => {
            await ctx.selectCharacter(hit.character);
            if (typeof hit.id === "number") ctx.emit("chat:jump", { id: hit.id });
            panel.hidden = true;
          });
          panel.append(item);
        }
      }

      const onInput = () => {
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => void search(input.value), 250);
      };
      input.addEventListener("input", onInput);
      return {
        unmount() {
          input.removeEventListener("input", onInput);
          if (timer !== null) clearTimeout(timer);
          panel.hidden = true;
          panel.textContent = "";
        },
        search,
      };
    },
  });
})();
