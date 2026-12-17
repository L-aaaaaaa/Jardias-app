/** 插件：主题、快捷键、连接状态。 */
(function () {
  window.Jardias.register({
    id: "ui",
    order: 5,
    mount(ctx) {
      const themeButton = document.getElementById("theme-toggle");
      const langButton = document.getElementById("lang-toggle");
      const restartButton = document.getElementById("restart-button");
      const THEME_KEY = "jardias3_theme";
      const requestedTheme = new URLSearchParams(window.location.search).get("theme");
      const prefersDark =
        typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)").matches : false;
      function resolveTheme(value) {
        if (value === "system") return prefersDark ? "dark" : "light";
        return value === "dark" ? "dark" : "light";
      }
      let theme = resolveTheme(requestedTheme ?? window.localStorage.getItem(THEME_KEY) ?? "light");

      function applyTheme() {
        if (document.documentElement?.dataset) document.documentElement.dataset.theme = theme;
        if (themeButton) themeButton.textContent = ctx.t(theme === "dark" ? "themeLight" : "theme");
      }

      function toggleTheme() {
        theme = theme === "dark" ? "light" : "dark";
        window.localStorage.setItem(THEME_KEY, theme);
        applyTheme();
        return theme;
      }

      const FALLBACK_SHORTCUTS = { send: "Mod+Enter", close: "Escape", focusSearch: "Mod+K" };
      let shortcutTable = { ...FALLBACK_SHORTCUTS };

      function eventKeyName(event) {
        const key = String(event.key ?? "");
        if (key === " ") return "Space";
        return key.length === 1 ? key.toUpperCase() : key;
      }

      function matchesCombo(combo, event) {
        const parts = String(combo).split("+");
        const key = (parts.pop() ?? "").toLowerCase();
        if (eventKeyName(event).toLowerCase() !== key) return false;
        const modifiers = new Set(parts);
        if (modifiers.has("Mod")) {
          if (!(event.ctrlKey || event.metaKey)) return false;
        } else {
          if (modifiers.has("Ctrl") !== Boolean(event.ctrlKey)) return false;
          if (modifiers.has("Meta") !== Boolean(event.metaKey)) return false;
        }
        if (modifiers.has("Alt") !== Boolean(event.altKey)) return false;
        if (modifiers.has("Shift") !== Boolean(event.shiftKey)) return false;
        return true;
      }

      function actionOf(event) {
        for (const [action, combo] of Object.entries(shortcutTable)) {
          if (matchesCombo(combo, event)) return action;
        }
        return null;
      }

      function onKeydown(event) {
        const action = actionOf(event);
        if (!action) return;
        event.preventDefault?.();
        if (action === "send") ctx.emit("ui:send");
        else if (action === "close") ctx.emit("ui:escape");
      }

      function onOffline() {
        ctx.setStatus(ctx.t("offline"));
      }

      function onOnline() {
        ctx.setStatus(ctx.t("online"));
      }

      function toggleLanguage() {
        window.JardiasI18n?.toggle();
        window.JardiasI18n?.apply();
        applyTheme();
        return window.JardiasI18n?.currentLang();
      }
      async function restartServer() {
        if (typeof window.confirm === "function" && !window.confirm(ctx.t("restartConfirm"))) return;
        ctx.setStatus(ctx.t("restarting"));
        try {
          await fetch("/api/system/restart", { method: "POST" });
        } catch {
          // 进程退出时连接可能先断，继续轮询即可。
        }
        for (let attempt = 0; attempt < 40; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          try {
            const response = await fetch("/api/characters", { cache: "no-store" });
            if (response.ok) {
              window.location.reload();
              return;
            }
          } catch {
            // 还没起来，继续等。
          }
        }
        ctx.setStatus(ctx.t("restartFailed"));
      }
      themeButton?.addEventListener("click", toggleTheme);
      langButton?.addEventListener("click", toggleLanguage);
      restartButton?.addEventListener("click", restartServer);
      document.addEventListener("keydown", onKeydown);
      window.addEventListener("offline", onOffline);
      window.addEventListener("online", onOnline);
      applyTheme();

      const offPreferences = ctx.on("preferences:changed", ({ preferences }) => {
        if (!preferences || typeof preferences.theme !== "string") return;
        theme = resolveTheme(preferences.theme);
        applyTheme();
      });
      // 启动时以服务端偏好为准；拿不到就继续用 localStorage。
      void ctx.api
        .fetchJson("/api/preferences")
        .then((payload) => {
          const preferenceTheme = payload?.preferences?.theme;
          if (typeof preferenceTheme === "string") {
            theme = resolveTheme(preferenceTheme);
            applyTheme();
          }
        })
        .catch(() => {});
      void ctx.api
        .fetchJson("/api/shortcuts")
        .then((payload) => {
          if (payload?.shortcuts) shortcutTable = { ...FALLBACK_SHORTCUTS, ...payload.shortcuts };
        })
        .catch(() => {});

      return {
        unmount() {
          offPreferences();
          themeButton?.removeEventListener("click", toggleTheme);
          langButton?.removeEventListener("click", toggleLanguage);
          restartButton?.removeEventListener("click", restartServer);
          document.removeEventListener("keydown", onKeydown);
          window.removeEventListener("offline", onOffline);
          window.removeEventListener("online", onOnline);
        },
        toggleTheme,
        toggleLanguage,
        restartServer,
        currentTheme: () => theme,
        matchShortcut: (event) => actionOf(event),
        shortcuts: () => ({ ...shortcutTable }),
        setShortcuts: (overrides) => {
          shortcutTable = { ...FALLBACK_SHORTCUTS, ...(overrides ?? {}) };
          return { ...shortcutTable };
        },
      };
    },
  });
})();
