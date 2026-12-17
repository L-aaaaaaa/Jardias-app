/**
 * 界面壳：布局槽位、角色上下文、事件总线、插件注册表。
 *
 * 具体功能都在 plugins/*.js 里：插件注册 { id, order, mount(ctx) }，壳负责按顺序挂载、
 * 通过 config.ui.plugins（这里用 window.__JARDIAS_UI_PLUGINS 或 ?plugins=）启停。
 */

(function () {
  const LAST_CHARACTER_KEY = "jardias3_last_character";
  const state = { characters: [], current: null, experience: null };

  const listeners = new Map();
  function on(event, handler) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return () => listeners.get(event)?.delete(handler);
  }
  function emit(event, payload) {
    for (const handler of listeners.get(event) ?? []) {
      try {
        handler(payload);
      } catch (error) {
        console.error(`[jardias] 插件处理 ${event} 失败`, error);
      }
    }
  }

  async function fetchJson(url) {
    const response = await fetch(url, { cache: "no-store" });
    const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? window.JardiasI18n?.t("requestFailed", undefined, { status: response.status }) ?? `Request failed: ${response.status}`);
    return payload;
  }

  async function postJson(url, payload, method = "POST") {
    const response = await fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload ?? {}),
    });
    const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? window.JardiasI18n?.t("requestFailed", undefined, { status: response.status }) ?? `Request failed: ${response.status}`);
    return data;
  }

  function setStatus(text) {
    const target = document.getElementById("composer-status");
    if (target) target.textContent = text;
  }

  function enabledPluginIds() {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get("plugins");
    if (fromQuery) return fromQuery.split(",").map((item) => item.trim()).filter(Boolean);
    const fromWindow = window.__JARDIAS_UI_PLUGINS;
    if (Array.isArray(fromWindow)) return fromWindow;
    return null; // null = 全部
  }

  /** 内置界面插件的客户端启停：存 localStorage 的“停用 id”列表。 */
  const UI_PLUGINS_DISABLED_KEY = "jardias3_ui_plugins_disabled";
  const UI_PLUGINS_UNINSTALLED_KEY = "jardias3_ui_plugins_uninstalled";
  function disabledPluginIds() {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(UI_PLUGINS_DISABLED_KEY) ?? "[]");
      return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : []);
    } catch {
      return new Set();
    }
  }
  function uninstalledPluginIds() {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(UI_PLUGINS_UNINSTALLED_KEY) ?? "[]");
      return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : []);
    } catch {
      return new Set();
    }
  }

  /** 插件注册的设置分区：id → () => DOM 节点。 */
  const settingsSections = new Map();

  /** 统一的抽屉头：标题 + 右上角关闭 ×。所有按钮打开的弹层都用它。 */
  function panelHeader(title, onClose) {
    const head = document.createElement("div");
    head.className = "panel-head";
    const heading = document.createElement("h2");
    heading.textContent = title;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "panel-close";
    close.textContent = "×";
    close.setAttribute("aria-label", window.JardiasI18n?.t("close") ?? "关闭");
    close.addEventListener("click", onClose);
    head.append(heading, close);
    return head;
  }

  function registerSettingsSection(id, render) {
    if (typeof id !== "string" || id.length === 0 || typeof render !== "function") return () => {};
    settingsSections.set(id, render);
    return () => settingsSections.delete(id);
  }

  const ctx = {
    state,
    api: { fetchJson, postJson },
    on,
    emit,
    setStatus,
    settingsSections,
    registerSettingsSection,
    panelHeader,
    t: (key, fallback, params) => window.JardiasI18n?.t(key, fallback, params) ?? fallback ?? key,
    selectCharacter,
    loadCharacters,
    LAST_CHARACTER_KEY,
  };

  async function selectCharacter(name) {
    setSidebarOpen(false);
    state.current = name;
    window.localStorage.setItem(LAST_CHARACTER_KEY, name);
    emit("character:selected", { name });
    document.getElementById("current-name").textContent = name;
    try {
      const [experience, history] = await Promise.all([
        fetchJson(`/api/characters/${encodeURIComponent(name)}/experience`),
        fetchJson(`/api/characters/${encodeURIComponent(name)}/history`),
      ]);
      state.experience = experience;
      emit("history:loaded", { name, messages: history.messages });
      emit("experience:updated", { name, markdown: experience.markdown, stats: experience.stats });
    } catch (error) {
      setStatus(String(error));
      emit("history:failed", { error });
    }
  }

  async function loadCharacters() {
    const payload = await fetchJson("/api/characters");
    state.characters = payload.characters;
    emit("characters:changed", { characters: payload.characters });
  }

  function setSidebarOpen(open) {
    const sidebar = document.querySelector?.(".sidebar");
    const backdrop = document.getElementById("sidebar-backdrop");
    const toggle = document.getElementById("sidebar-toggle");
    if (!sidebar) return;
    sidebar.classList?.toggle("open", open);
    if (backdrop) backdrop.hidden = !open;
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function pickInitialCharacter() {
    const requested = new URLSearchParams(window.location.search).get("character");
    if (requested && state.characters.some((character) => character.name === requested)) return requested;
    const remembered = window.localStorage.getItem(LAST_CHARACTER_KEY);
    if (remembered && state.characters.some((character) => character.name === remembered)) return remembered;
    return state.characters[0]?.name ?? null;
  }

  async function loadRuntime() {
    const target = document.getElementById("runtime-info");
    if (!target) return;
    try {
      const payload = await fetchJson("/api/runtime");
      const ipu = payload.runtime?.ipu;
      target.textContent = ipu
        ? ipu.configured
          ? `${ipu.provider}/${ipu.ipu}`
          : window.JardiasI18n?.t("echoIPUUnconfigured") ?? "Echo IPU"
        : "";
      target.title = ipu
        ? ipu.configured
          ? `${ipu.provider}/${ipu.ipu}（${ipu.model}）`
          : window.JardiasI18n?.t("echoIPUReason", undefined, { reason: ipu.reason ?? window.JardiasI18n?.t("notConfigured") }) ?? `Echo IPU: ${ipu.reason ?? ""}`
        : "";
    } catch {
      target.textContent = "";
    }
  }

  /** 轮询对账：时策触发、跨角色投递都不需要手动刷新。 */
  let seenCount = 0;
  function startWatching() {
    setInterval(() => {
      void refreshFromServer();
    }, 1500);
  }

  async function refreshFromServer() {
    const current = state.current;
    if (current === null) return;
    try {
      const history = await fetchJson(`/api/characters/${encodeURIComponent(current)}/history`);
      if (state.current !== current) return;
      if (history.messages.length !== seenCount) {
        seenCount = history.messages.length;
        emit("history:updated", { name: current, messages: history.messages });
      }
      const runtime = await fetchJson(`/api/characters/${encodeURIComponent(current)}/runtime`).catch(() => ({}));
      if (state.current !== current) return;
      emit("runtime:updated", { name: current, running: runtime.running === true });
      const experience = await fetchJson(`/api/characters/${encodeURIComponent(current)}/experience`);
      if (state.current !== current) return;
      emit("experience:updated", { name: current, markdown: experience.markdown, stats: experience.stats });
    } catch {
      // 拉不到就等下一轮
    }
  }

  const plugins = new Map();
  const mounted = new Map();
  let runtime = null;
  let started = false;

  function pluginEnabled(id) {
    const allowlist = enabledPluginIds();
    if (allowlist !== null) return allowlist.includes(id);
    return !disabledPluginIds().has(id) && !uninstalledPluginIds().has(id);
  }

  function mountPlugin(plugin) {
    if (!runtime || mounted.has(plugin.id)) return;
    try {
      const api = plugin.mount(runtime.ctx) ?? {};
      mounted.set(plugin.id, api);
      runtime.ctx.hooks[plugin.id] = api;
      emit("plugin:mounted", { id: plugin.id });
    } catch (error) {
      console.error(`[jardias] 插件 ${plugin.id} 挂载失败`, error);
    }
  }

  function unmountPlugin(id) {
    const api = mounted.get(id);
    if (!api) return;
    try {
      api.unmount?.();
    } catch (error) {
      console.error(`[jardias] 插件 ${id} 卸载失败`, error);
    }
    mounted.delete(id);
    if (runtime) delete runtime.ctx.hooks[id];
    emit("plugin:unmounted", { id });
  }

  function register(plugin) {
    if (!plugin || typeof plugin.id !== "string" || typeof plugin.mount !== "function") {
      console.error("[jardias] 插件必须提供 id 与 mount", plugin);
      return;
    }
    plugins.set(plugin.id, plugin);
    if (started && pluginEnabled(plugin.id)) mountPlugin(plugin);
  }

  /** 挂载/卸载后把当前角色的历史与经验文档补发一次，让新挂上的界面拿到状态。 */
  async function replayCurrentState() {
    const current = state.current;
    if (current === null) return;
    try {
      const history = await fetchJson(`/api/characters/${encodeURIComponent(current)}/history`);
      emit("history:loaded", { name: current, messages: history.messages });
      const experience = await fetchJson(`/api/characters/${encodeURIComponent(current)}/experience`);
      emit("experience:updated", { name: current, markdown: experience.markdown, stats: experience.stats });
    } catch {
      // 拉不到就等轮询。
    }
  }

  async function setPluginEnabled(id, enabled) {
    const plugin = plugins.get(id);
    if (!plugin) return false;
    if (enabled) {
      mountPlugin(plugin);
      await replayCurrentState();
    } else {
      unmountPlugin(id);
    }
    return true;
  }

  function unregisterPlugin(id) {
    unmountPlugin(id);
    plugins.delete(id);
  }

  /** 运行时加载一个已安装插件包：注入入口脚本，register 后自动挂载。 */
  async function loadPluginScript(id) {
    if (plugins.has(id)) return setPluginEnabled(id, true);
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `/plugins/package/${encodeURIComponent(id)}.js`;
      script.dataset.jardiasPlugin = id;
      script.addEventListener("load", () => {
        if (!plugins.has(id)) {
          reject(new Error(`插件脚本没有注册：${id}`));
          return;
        }
        void setPluginEnabled(id, true).then(() => resolve(true));
      });
      script.addEventListener("error", () => reject(new Error(`插件脚本加载失败：${id}`)));
      document.body.append(script);
    });
  }

  /** 「更多」菜单：桌面浮层、手机底部抽屉；点外面 / Esc / 点菜单项关闭。 */
  function setupMoreMenu() {
    const toggle = document.getElementById("more-toggle");
    const menu = document.getElementById("more-menu");
    const backdrop = document.getElementById("more-menu-backdrop");
    if (!toggle || !menu) return () => {};
    const isMobile = () =>
      typeof window.matchMedia === "function" && window.matchMedia("(max-width: 720px)").matches;
    const close = () => {
      menu.hidden = true;
      if (backdrop) backdrop.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
    };
    const open = () => {
      menu.hidden = false;
      if (backdrop) backdrop.hidden = false;
      toggle.setAttribute("aria-expanded", "true");
      if (isMobile()) {
        menu.style.top = "";
        menu.style.left = "";
        menu.style.right = "";
        return;
      }
      const rect = typeof toggle.getBoundingClientRect === "function" ? toggle.getBoundingClientRect() : null;
      if (!rect) return;
      const width = menu.offsetWidth || 240;
      const left = Math.min(Math.max(8, rect.right - width), Math.max(8, window.innerWidth - width - 8));
      menu.style.top = `${Math.round(rect.bottom + 6)}px`;
      menu.style.left = `${Math.round(left)}px`;
      menu.style.right = "auto";
    };
    const onToggle = (event) => {
      event.stopPropagation?.();
      if (menu.hidden) open();
      else close();
    };
    const onMenuClick = (event) => {
      const target = event.target;
      if (target && typeof target.closest === "function" && target.closest("button")) {
        close();
        return;
      }
      if (target && target.tagName === "BUTTON") close();
    };
    const onDocumentClick = (event) => {
      if (menu.hidden) return;
      const target = event.target;
      if (menu.contains && menu.contains(target)) return;
      if (toggle.contains && toggle.contains(target)) return;
      close();
    };
    const onKeydown = (event) => {
      if (event.key === "Escape" && !menu.hidden) close();
    };
    const onResize = () => {
      if (!menu.hidden) open();
    };
    toggle.addEventListener("click", onToggle);
    menu.addEventListener("click", onMenuClick);
    document.addEventListener("click", onDocumentClick);
    document.addEventListener("keydown", onKeydown);
    window.addEventListener("resize", onResize);
    backdrop?.addEventListener("click", close);
    return () => {
      toggle.removeEventListener("click", onToggle);
      menu.removeEventListener("click", onMenuClick);
      document.removeEventListener("click", onDocumentClick);
      document.removeEventListener("keydown", onKeydown);
      window.removeEventListener("resize", onResize);
      backdrop?.removeEventListener("click", close);
    };
  }

  async function start() {
    window.JardiasI18n?.apply();
    setupMoreMenu();
    const contextStats = document.getElementById("context-stats");
    on("experience:updated", ({ stats }) => {
      if (!contextStats) return;
      contextStats.textContent = stats
        ? window.JardiasI18n?.t("contextStats", undefined, {
            timeline: stats.timelineCount,
            topic: stats.topicCount,
            recent: stats.recentCount,
          }) ?? ""
        : "";
    });
    on("character:selected", () => {
      if (contextStats) contextStats.textContent = "";
    });
    document.getElementById("current-name")?.addEventListener("click", () => {
      document.getElementById("character-config-toggle")?.click();
    });
    for (const id of ["context-usage", "context-ring", "context-stats"]) {
      document.getElementById(id)?.addEventListener("click", () => {
        document.querySelector(".jardias-usage-button")?.click();
      });
    }
    const sidebarToggle = document.getElementById("sidebar-toggle");
    const sidebarBackdrop = document.getElementById("sidebar-backdrop");
    const sidebarClose = document.getElementById("sidebar-close");
    sidebarToggle?.addEventListener("click", () => {
      const open = !document.querySelector?.(".sidebar")?.classList?.contains("open");
      setSidebarOpen(open);
    });
    sidebarClose?.addEventListener("click", () => setSidebarOpen(false));
    sidebarBackdrop?.addEventListener("click", () => setSidebarOpen(false));
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      setSidebarOpen(false);
      const openPanels = [...document.querySelectorAll(".settings-panel")].filter((panel) => !panel.hidden);
      const top = openPanels[openPanels.length - 1];
      top?.querySelector(".panel-close")?.click();
    });
    const ctxWithHooks = { ...ctx, hooks: {} };
    window.Jardias.hooks = ctxWithHooks.hooks;
    runtime = { ctx: ctxWithHooks };
    started = true;
    const enabled = enabledPluginIds();
    const disabled = disabledPluginIds();
    const active = [...plugins.values()]
      .filter((plugin) => (enabled === null ? !disabled.has(plugin.id) : enabled.includes(plugin.id)))
      .sort((left, right) => (left.order ?? 100) - (right.order ?? 100));
    for (const plugin of active) {
      mountPlugin(plugin);
    }
    try {
      await loadCharacters();
      const initial = pickInitialCharacter();
      if (initial !== null) {
        seenCount = 0;
        await selectCharacter(initial);
        const history = await fetchJson(`/api/characters/${encodeURIComponent(initial)}/history`);
        seenCount = history.messages.length;
      }
      if (new URLSearchParams(window.location.search).get("scroll") === "top") {
        document.getElementById("conversation").scrollTop = 0;
      }
      if (new URLSearchParams(window.location.search).get("settings") === "1") {
        await ctxWithHooks.hooks["settings"]?.toggle();
      }
      const page = new URLSearchParams(window.location.search).get("page");
      if (page === "metrics") await ctxWithHooks.hooks["pages"]?.loadMetrics();
      if (page === "schedule") await ctxWithHooks.hooks["pages"]?.loadSchedule();
      if (page === "files") await ctxWithHooks.hooks["files"]?.openPath(".");
      if (page === "search") await ctxWithHooks.hooks["search"]?.search(new URLSearchParams(window.location.search).get("q") ?? "");
      await loadRuntime();
      startWatching();
    } catch (error) {
      setStatus(String(error));
    }
  }

  window.Jardias = {
    register,
    panelHeader,
    setPluginEnabled,
    unregisterPlugin,
    loadPluginScript,
    isPluginEnabled: (id) => mounted.has(id),
    mountedPluginIds: () => [...mounted.keys()],
    registerSettingsSection,
    on,
    emit,
    start,
    state,
    fetchJson,
    postJson,
    selectCharacter,
    loadCharacters,
    LAST_CHARACTER_KEY,
    getPlugins: () => [...plugins.values()],
  };
})();
