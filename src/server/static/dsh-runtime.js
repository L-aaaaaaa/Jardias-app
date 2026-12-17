/**
 * DSH 客户端插件运行层（佳递叶思网页版）。
 *
 * 实现 DSH 浏览器半边的契约：
 * - window.__ModuleLoader__.load({ id, factory })
 * - factory(require)，require('react') 由 preact/compat 提供
 * - ctx.slots.inject / ctx.slots.register
 *
 * 插件注册的 slot 映射到佳递叶思页面已有的位置；没有对应位置的 slot
 * 放进「设置 → DSH 插件界面」，保证不会静默消失。
 */
(function () {
  "use strict";

  const scope = typeof globalThis !== "undefined" ? globalThis : window;
  const Preact = window.preact || scope.preact;
  const React = window.preactCompat || scope.preactCompat;
  if (!Preact || !React) {
    console.error("[dsh] 缺少 preact / preact-compat，客户端插件无法加载");
    return;
  }
  const h = React.createElement;

  const pending = [];
  const activated = new Set();
  const loadedScripts = new Set();
  const slotEntries = new Map();
  const errors = [];
  const settingsRegistrations = new Map();
  const unknownGroups = new Map();
  let unknownSection = null;
  let pluginsSection = null;
  let booted = false;

  function report(source, error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push({ source: String(source), message });
    console.error(`[dsh] ${source}:`, error);
    renderErrorSection();
  }

  window.__ModuleLoader__ = {
    load(spec) {
      if (!spec || typeof spec.factory !== "function") {
        report("module-loader", new Error("插件没有提供 factory"));
        return;
      }
      pending.push(spec);
      if (booted) activate(spec);
    },
  };

  function requireModule(name) {
    // 适配层可以替换/补上模块，例如 DSH 的设计系统组件。
    if (compat.modules.has(name)) return compat.modules.get(name);
    if (name === "react") return React;
    if (name === "react/jsx-runtime") return window.preactJsxRuntime || scope.preactJsxRuntime || React;
    if (name === "react-dom") return { render: Preact.render, createRoot: () => ({ render: () => undefined }) };
    if (name === "preact") return Preact;
    throw new Error(`插件运行层不提供模块：${name}`);
  }

  const localeDictionaries = new Map();
  const localeListeners = new Set();

  function withParams(text, params) {
    if (!params || typeof params !== "object") return text;
    let output = text;
    for (const [name, value] of Object.entries(params)) output = output.split(`{${name}}`).join(String(value));
    return output;
  }

  const localeService = {
    get current() {
      return document.documentElement.lang || "zh-CN";
    },
    register(id, language, dictionary) {
      if (typeof id !== "string") return;
      // 两种写法都认：register(id, "zh", dict) 与 register(id, { zh: dict, en: dict })。
      if (typeof language === "object" && language !== null) {
        const entry = localeDictionaries.get(id) || {};
        for (const [lang, dict] of Object.entries(language)) {
          if (dict && typeof dict === "object") entry[lang] = dict;
        }
        localeDictionaries.set(id, entry);
        return;
      }
      if (typeof language !== "string" || !dictionary) return;
      const entry = localeDictionaries.get(id) || {};
      entry[language] = dictionary;
      localeDictionaries.set(id, entry);
    },
    bind(id) {
      return (key, params) => {
        const language = localeService.current.toLowerCase().startsWith("en") ? "en" : "zh";
        const dictionary = localeDictionaries.get(id)?.[language] || {};
        let text = typeof dictionary[key] === "string" ? dictionary[key] : typeof key === "string" ? key : "";
        if (params && typeof params === "object") {
          for (const [name, value] of Object.entries(params)) text = text.split(`{${name}}`).join(String(value));
        }
        return text;
      };
    },
    t(key, fallback, params) {
      let text = typeof fallback === "string" ? fallback : typeof key === "string" ? key : "";
      if (params && typeof params === "object") {
        for (const [name, value] of Object.entries(params)) text = text.split(`{${name}}`).join(String(value));
      }
      return text;
    },
    subscribe(listener) {
      if (typeof listener === "function") localeListeners.add(listener);
      return () => localeListeners.delete(listener);
    },
  };
  const services = {
    locale: localeService,
    theme: { tokens: {} },
  };

  /**
   * 适配层接口：让「兼容插件」（例如 DJ市场）在运行时补上 DSH 有、佳递叶思没有的东西。
   * 适配插件声明 `dsh.client.adapter: true`，服务端会把它排在最前面，先于市场插件加载。
   */
  const compat = {
    version: 1,
    modules: new Map(),
    services: new Map(),
    slotHosts: new Map(),
    listeners: new Map(),
    /** 追加给 slot 组件的标准属性（sessionId、useSession…）。 */
    props: new Map(),
    /** 换掉 require(name) 的返回值，例如 DSH 的设计系统组件。 */
    registerModule(name, moduleValue) {
      if (typeof name !== "string" || name.length === 0) throw new Error("registerModule 需要模块名");
      compat.modules.set(name, moduleValue);
      return () => compat.modules.delete(name);
    },
    /** 补一个客户端服务；ctx.get(name) 会先查这里。 */
    registerService(name, service) {
      if (typeof name !== "string" || name.length === 0) throw new Error("registerService 需要服务名");
      compat.services.set(name, service);
      // 市场插件既可能用 ctx.get('x')，也可能直接读 ctx.x —— 两个入口都要有。
      if (ctxRef !== null) ctxRef[name] = service;
      return () => {
        compat.services.delete(name);
        if (ctxRef !== null && ctxRef[name] === service) delete ctxRef[name];
      };
    },
    /** 给某个 slot 换挂载点（返回 DOM 节点）。 */
    registerSlotHost(name, resolve) {
      if (typeof name !== "string" || typeof resolve !== "function") throw new Error("registerSlotHost 需要名字与函数");
      compat.slotHosts.set(name, resolve);
      return () => compat.slotHosts.delete(name);
    },
    /** 发一个事件给订阅者，替代空壳 ctx.on。 */
    emit(name, payload) {
      for (const handler of compat.listeners.get(name) ?? []) {
        try {
          handler(payload);
        } catch (error) {
          report(`compat:${name}`, error);
        }
      }
    },
    on(name, handler) {
      if (typeof name !== "string" || typeof handler !== "function") return () => undefined;
      const list = compat.listeners.get(name) || [];
      list.push(handler);
      compat.listeners.set(name, list);
      return () => {
        const current = compat.listeners.get(name) || [];
        const index = current.indexOf(handler);
        if (index >= 0) current.splice(index, 1);
      };
    },
    /**
     * 补一段标准 slot 属性。市场插件的组件普遍按 DSH 的契约解构 props，
     * 缺一个 useSession 就会在渲染时炸掉，所以要能一层层往上加。
     */
    registerProps(provider) {
      if (typeof provider !== "function") throw new Error("registerProps 需要函数");
      compat.props.set(provider, provider);
      return () => compat.props.delete(provider);
    },
    /** 不知道命名空间时的兜底翻译：在所有已注册字典里找这个 key。 */
    translate(key, params) {
      if (typeof key !== "string") return "";
      const language = localeService.current.toLowerCase().startsWith("en") ? "en" : "zh";
      for (const dictionaries of localeDictionaries.values()) {
        const dictionary = dictionaries[language] || dictionaries.zh || {};
        const value = dictionary[key];
        if (typeof value === "string") return withParams(value, params);
      }
      return withParams(key, params);
    },
  };
  /** registerService 需要给 ctx 挂属性，而 ctx 在它之后才创建。 */
  let ctxRef = null;
  window.__DSH_COMPAT__ = compat;

  function serviceOf(name) {
    if (compat.services.has(name)) return compat.services.get(name);
    return services[name];
  }

  const slots = {
    inject(owner, factory) {
      try {
        factory();
      } catch (error) {
        report(owner, error);
      }
    },
    register(options, component) {
      if (!options || typeof options.name !== "string" || typeof component !== "function") {
        throw new Error("slots.register 需要 name 与组件");
      }
      const entry = { options, component, rendered: false, componentDisposer: null };
      const list = slotEntries.get(options.name) || [];
      list.push(entry);
      slotEntries.set(options.name, list);
      renderEntry(entry);
      return () => {
        entry.componentDisposer?.();
        entry.componentDisposer = null;
        const current = slotEntries.get(options.name) || [];
        const index = current.indexOf(entry);
        if (index >= 0) current.splice(index, 1);
      };
    },
  };

  const ctx = {
    slots,
    locale: localeService,
    theme: services.theme,
    effect(fn) {
      try {
        const disposer = fn();
        return typeof disposer === "function" ? disposer : () => undefined;
      } catch (error) {
        report("effect", error);
        return () => undefined;
      }
    },
    on(name, handler) {
      // 适配层可以把宿主事件转发进来；没有适配层时就是空订阅（保持旧行为）。
      return compat.on(name, handler);
    },
    get(name) {
      return serviceOf(name);
    },
    inject(deps, callback) {
      // 声明了依赖就等依赖出现；最多等 3 秒，超时照样执行并把缺的名字记进错误面板。
      const wanted = Array.isArray(deps) ? deps.filter((name) => typeof name === "string") : [];
      const startedAt = Date.now();
      const run = () => {
        try {
          callback(ctx);
        } catch (error) {
          report("inject", error);
        }
      };
      if (wanted.length === 0) {
        run();
        return;
      }
      const tick = () => {
        const missing = wanted.filter((name) => serviceOf(name) === undefined);
        if (missing.length === 0) {
          run();
          return;
        }
        if (Date.now() - startedAt > 3000) {
          report("inject", new Error(`缺少服务：${missing.join("、")}（适配层没有提供）`));
          run();
          return;
        }
        setTimeout(tick, 50);
      };
      tick();
    },
    logger: console,
  };
  ctxRef = ctx;
  // 适配层可能先于本次加载注册过服务，这里补挂到 ctx 上。
  for (const [name, service] of compat.services) ctx[name] = service;

  function activate(spec) {
    const id = spec && typeof spec.id === "string" ? spec.id : "unknown";
    if (activated.has(id)) return;
    activated.add(id);
    try {
      const plugin = spec.factory(requireModule);
      if (!plugin || typeof plugin.apply !== "function") throw new Error("插件没有 apply()");
      plugin.apply(ctx);
    } catch (error) {
      report(id, error);
    }
  }

  function hostFor(slotName) {
    const custom = compat.slotHosts.get(slotName);
    if (typeof custom === "function") {
      try {
        const node = custom();
        if (node) return node;
      } catch (error) {
        report(`slot:${slotName}`, error);
      }
    }
    if (slotName === "conversation.session.header.utilities") return document.getElementById("dsh-slot-header");
    if (slotName === "conversation.composer.dock") return document.getElementById("dsh-slot-composer");
    if (slotName === "conversation.input.right") return document.getElementById("dsh-slot-composer");
    if (slotName === "shell.overlay") return document.getElementById("dsh-slot-overlay");
    return unknownContainer(slotName);
  }

  function unknownContainer(slotName) {
    if (unknownSection === null) {
      unknownSection = document.createElement("div");
      unknownSection.className = "dsh-unknown-slots";
      if (window.Jardias?.registerSettingsSection) {
        window.Jardias.registerSettingsSection("dsh-unknown-slots", () => unknownSection);
      }
    }
    let group = unknownGroups.get(slotName);
    if (!group) {
      group = document.createElement("section");
      group.className = "dsh-slot-group";
      const heading = document.createElement("h4");
      heading.textContent = slotName;
      const body = document.createElement("div");
      body.className = "dsh-slot-group-body";
      group.append(heading, body);
      unknownSection.append(group);
      unknownGroups.set(slotName, body);
    }
    return group;
  }

  function renderEntry(entry) {
    const slotName = entry.options.name;
    if (entry.rendered) return;
    entry.rendered = true;
    // 适配层可以补标准属性（sessionId / useSession / useTheme…），市场插件按 DSH 契约解构它们。
    const standardProps = { close: () => undefined };
    for (const provider of compat.props.values()) {
      try {
        Object.assign(standardProps, provider() || {});
      } catch (error) {
        report("compat:props", error);
      }
    }
    try {
      if (slotName === "settings.section") {
        const id = `dsh:${entry.options.id || slotName}`;
        settingsRegistrations.get(id)?.();
        const dispose = window.Jardias?.registerSettingsSection?.(id, () => {
          const container = document.createElement("div");
          container.className = "dsh-settings-entry";
          Preact.render(h(entry.component, standardProps), container);
          return container;
        });
        settingsRegistrations.set(id, typeof dispose === "function" ? dispose : () => undefined);
        entry.componentDisposer = () => {
          settingsRegistrations.get(id)?.();
          settingsRegistrations.delete(id);
        };
        return;
      }
      const host = hostFor(slotName);
      if (!host) {
        report(slotName, new Error("页面没有这个 slot 的挂载点"));
        return;
      }
      const container = document.createElement("div");
      container.className = "dsh-slot-entry";
      container.dataset.dshSlot = slotName;
      container.dataset.dshPlugin = entry.options.id || "";
      host.append(container);
      Preact.render(h(entry.component, standardProps), container);
      entry.componentDisposer = () => {
        Preact.render(null, container);
        container.remove();
      };
    } catch (error) {
      report(slotName, error);
    }
  }

  function renderErrorSection() {
    if (!window.Jardias?.registerSettingsSection) return;
    if (!renderErrorSection.registered) {
      renderErrorSection.registered = true;
      window.Jardias.registerSettingsSection("dsh-errors", () => {
        const box = document.createElement("div");
        box.className = "dsh-errors";
        if (errors.length === 0) {
          box.textContent = "没有插件错误。";
          return box;
        }
        for (const item of errors) {
          const line = document.createElement("p");
          line.className = "dsh-error-line";
          line.textContent = `${item.source}：${item.message}`;
          box.append(line);
        }
        return box;
      });
    }
  }

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      script.async = false;
      script.addEventListener("load", () => resolve());
      script.addEventListener("error", () => reject(new Error(`脚本加载失败：${url}`)));
      document.head.append(script);
    });
  }

  async function loadPlugins() {
    const response = await fetch("/api/dsh/plugins", { cache: "no-store" });
    if (!response.ok) throw new Error(`插件清单读取失败（HTTP ${response.status}）`);
    const payload = await response.json();
    for (const plugin of payload.plugins || []) {
      if (!plugin.enabled || !plugin.clientUrl) continue;
      if (loadedScripts.has(plugin.clientUrl)) continue;
      loadedScripts.add(plugin.clientUrl);
      try {
        await loadScript(plugin.clientUrl);
      } catch (error) {
        report(plugin.id, error);
      }
    }
    booted = true;
    for (const spec of pending) activate(spec);
  }

  function buildPluginsSection() {
    const box = document.createElement("div");
    box.className = "dsh-plugins-settings";
    const status = document.createElement("p");
    status.className = "stats";
    const list = document.createElement("div");
    list.className = "dsh-plugins-list";

    const searchRow = document.createElement("div");
    searchRow.className = "dsh-market-search";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "search-input";
    input.placeholder = "搜索 DSH 插件市场（npm 包名 / 关键词）";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button";
    button.textContent = "搜索";
    const results = document.createElement("div");
    results.className = "dsh-market-results";
    searchRow.append(input, button);

    async function refresh() {
      list.textContent = "";
      try {
        const payload = await window.Jardias.fetchJson("/api/dsh/plugins");
        if (!payload.plugins || payload.plugins.length === 0) {
          const empty = document.createElement("p");
          empty.className = "stats";
          empty.textContent = "还没有安装 DSH 插件。";
          list.append(empty);
        }
        for (const plugin of payload.plugins || []) {
          const row = document.createElement("div");
          row.className = "dsh-plugin-row";
          const label = document.createElement("span");
          label.textContent = `${plugin.id}@${plugin.version}${plugin.description ? ` · ${plugin.description}` : ""}`;
          const toggle = document.createElement("input");
          toggle.type = "checkbox";
          toggle.checked = plugin.enabled;
          toggle.addEventListener("change", async () => {
            try {
              await fetch(`/api/dsh/plugins/${encodeURIComponent(plugin.id)}/${toggle.checked ? "enable" : "disable"}`, { method: "POST" });
              window.location.reload();
            } catch (error) {
              status.textContent = String(error);
              toggle.checked = !toggle.checked;
            }
          });
          const remove = document.createElement("button");
          remove.type = "button";
          remove.className = "ghost";
          remove.textContent = "卸载";
          remove.addEventListener("click", async () => {
            if (!window.confirm(`卸载 ${plugin.id}？`)) return;
            await fetch(`/api/dsh/plugins/${encodeURIComponent(plugin.id)}`, { method: "DELETE" });
            window.location.reload();
          });
          row.append(label, toggle, remove);
          list.append(row);
        }
        const errorsPayload = payload.status && payload.status.errors ? payload.status.errors : [];
        if (errorsPayload.length > 0) {
          const errorBox = document.createElement("div");
          errorBox.className = "dsh-errors";
          for (const item of errorsPayload) {
            const line = document.createElement("p");
            line.className = "dsh-error-line";
            line.textContent = `${item.plugin}：${item.message}`;
            errorBox.append(line);
          }
          list.append(errorBox);
        }
      } catch (error) {
        status.textContent = String(error);
      }
    }

    async function search() {
      results.textContent = "";
      status.textContent = "搜索中…";
      try {
        const query = encodeURIComponent(input.value.trim());
        const payload = await window.Jardias.fetchJson(`/api/dsh/plugins/search?q=${query}&limit=20`);
        status.textContent = `找到 ${(payload.plugins || []).length} 个`;
        for (const plugin of payload.plugins || []) {
          const row = document.createElement("div");
          row.className = "dsh-plugin-row";
          const label = document.createElement("span");
          label.textContent = `${plugin.npm}${plugin.version ? `@${plugin.version}` : ""}${plugin.description ? ` · ${plugin.description}` : ""}`;
          const install = document.createElement("button");
          install.type = "button";
          install.className = "ghost";
          install.textContent = "安装";
          install.addEventListener("click", async () => {
            install.disabled = true;
            status.textContent = `安装 ${plugin.npm}…`;
            try {
              const response = await fetch("/api/dsh/plugins/install", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ source: plugin.npm }),
              });
              const result = await response.json();
              if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
              status.textContent = `已安装 ${result.plugin.id}@${result.plugin.version}，正在刷新…`;
              setTimeout(() => window.location.reload(), 600);
            } catch (error) {
              status.textContent = String(error);
              install.disabled = false;
            }
          });
          row.append(label, install);
          results.append(row);
        }
      } catch (error) {
        status.textContent = String(error);
      }
    }

    button.addEventListener("click", () => void search());
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") void search();
    });
    box.append(searchRow, results, list, status);
    void refresh();
    return box;
  }

  function registerManagementSections() {
    if (!window.Jardias?.registerSettingsSection || pluginsSection !== null) return;
    pluginsSection = window.Jardias.registerSettingsSection("dsh-plugins", buildPluginsSection);
  }

  async function boot() {
    try {
      await loadPlugins();
    } catch (error) {
      report("boot", error);
    }
    renderErrorSection();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => void boot());
  } else {
    void boot();
  }
})();
