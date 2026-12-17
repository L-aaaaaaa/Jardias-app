/**
 * DJ市场（浏览器半边）：DSH 市场插件接进佳递叶思的适配层。
 *
 * 它不画界面，只在宿主的运行时上补齐四样东西：
 * 1. 主题变量：把 DSH 的 `--dsw-alias-*` 映射到佳递叶思的 `--surface / --text / ...`；
 * 2. 模块表：`require('@deepseek-ai/...')` 不再直接抛错；
 * 3. 客户端服务：`ctx.get('sessions' | 'layout' | 'theme' | 'uiWorkspace')` 给出可用实现；
 * 4. 事件桥：把壳的事件转发到 `ctx.on`，让订阅方真的收得到。
 *
 * 装载顺序由服务端保证：声明了 `dsh.client.adapter` 的包排在市场插件前面。
 */
window.__ModuleLoader__.load({
  id: "@local/dj-market",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const VERSION = "0.1.0";
    const compat = window.__DSH_COMPAT__;
    if (!compat) {
      // 真 DSH 里没有这个运行时接口；此时 DJ市场 是个空插件，装上也无害。
      return { apply() {} };
    }

    /** DSH 的设计变量名 → 佳递叶思已有的变量；缺一个，插件界面就少一块颜色。 */
    const TOKEN_MAP = {
      "--dsw-alias-bg-base": "var(--bg, #fafafa)",
      "--dsw-alias-bg-layer-1": "var(--surface, #ffffff)",
      "--dsw-alias-bg-layer-2": "var(--code-bg, #f4f4f5)",
      "--dsw-alias-bg-overlay": "var(--surface, #ffffff)",
      "--dsw-alias-border-l1": "var(--border, #e4e4e7)",
      "--dsw-alias-border-l2": "var(--border-strong, #d4d4d8)",
      "--dsw-alias-label-primary": "var(--text, #18181b)",
      "--dsw-alias-label-secondary": "var(--muted, #71717a)",
      "--dsw-alias-brand-primary": "var(--accent, #18181b)",
      "--dsw-alias-state-error-primary": "var(--danger, #b42318)",
      "--dsw-alias-state-success-primary": "#16a34a",
      "--dsw-alias-state-warn-primary": "#d97706",
      "--dsw-alias-state-idle-primary": "var(--muted, #71717a)",
      "--dsw-specific-sidebar-fill": "var(--bg, #fafafa)",
    };

    const STYLE_ID = "dj-market-compat-style";
    const STYLES = `
:root{${Object.entries(TOKEN_MAP).map(([name, value]) => `${name}:${value}`).join(";")}}
.djm-button{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l2,var(--border-strong,#d4d4d8));border-radius:8px;background:var(--dsw-alias-bg-layer-1,var(--surface,#fff));color:var(--dsw-alias-label-primary,var(--text,#18181b));font:inherit;font-size:12px;cursor:pointer}
.djm-button:hover{background:var(--dsw-alias-bg-layer-2,var(--code-bg,#f4f4f5))}
.djm-card{padding:10px 12px;border:1px solid var(--dsw-alias-border-l1,var(--border,#e4e4e7));border-radius:10px;background:var(--dsw-alias-bg-layer-1,var(--surface,#fff))}
.djm-spinner{display:inline-block;width:12px;height:12px;border:2px solid var(--dsw-alias-border-l2,var(--border-strong,#d4d4d8));border-top-color:var(--dsw-alias-brand-primary,var(--accent,#18181b));border-radius:50%;animation:djm-spin .8s linear infinite}
@keyframes djm-spin{to{transform:rotate(360deg)}}
`;

    function ensureStyles() {
      if (document.getElementById(STYLE_ID)) return () => {};
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = STYLES;
      document.head.append(style);
      return () => style.remove();
    }

    /** 只补最常用的几个接口；形状按 DSH 的可见契约猜，缺的字段是 undefined 而不是抛错。 */
    const primitives = {
      Button: (props) => h("button", { type: "button", ...props, className: `djm-button${props && props.className ? ` ${props.className}` : ""}` }),
      Card: (props) => h("div", { ...props, className: `djm-card${props && props.className ? ` ${props.className}` : ""}` }),
      Spinner: () => h("span", { className: "djm-spinner", "aria-hidden": "true" }),
    };

    const jardias = window.Jardias;

    function characterNames() {
      const list = jardias && jardias.state ? jardias.state.characters : null;
      return Array.isArray(list) ? list.map((item) => (typeof item === "string" ? item : item && item.name)).filter(Boolean) : [];
    }

    /** DSH 的「会话」对到佳递叶思的「角色」：同一条轴，语义有损，但界面类插件能跑。 */
    const sessions = {
      list: () => characterNames().map((name) => ({ id: name, title: name, sessionId: name })),
      get: (id) => (characterNames().includes(id) ? { id, title: id, sessionId: id } : undefined),
      current: () => (jardias && jardias.state ? jardias.state.current : null),
      using: (target, _options, operation) => Promise.resolve(operation({ id: target && target.id })),
      retain: () => ({ id: null, dispose() {} }),
      search: async () => ({ ok: true, value: { items: [], hasMore: false } }),
      fork: async () => null,
    };

    const layout = {
      selectPanel() {},
      beginNavigation: () => new AbortController().signal,
      toggleSidebar() {
        document.getElementById("sidebar-toggle")?.click();
      },
      openRightbar() {},
      closeRightbar() {},
    };

    const theme = {
      tokens: TOKEN_MAP,
      getTheme: () => ({ id: document.documentElement.dataset.theme === "dark" ? "dark" : "light" }),
      setTheme(id) {
        document.documentElement.dataset.theme = id === "dark" ? "dark" : "light";
      },
      register() {
        return () => {};
      },
    };

    const uiWorkspace = {
      openSession(target) {
        const name = typeof target === "string" ? target : target && (target.id || target.sessionId);
        if (name && jardias && typeof jardias.selectCharacter === "function") void jardias.selectCharacter(name);
      },
      startSession() {},
      archiveSession: async () => undefined,
      listDirectory: async () => [],
      pickDirectory: async () => null,
    };

    /** 极简 observable：市场插件订阅 `sessionStatus` 时能收到、能读快照。 */
    function makeObservable(initial) {
      let value = initial;
      const listeners = new Set();
      return {
        get() {
          return value;
        },
        set(next) {
          const resolved = typeof next === "function" ? next(value) : next;
          if (resolved === value) return;
          value = resolved;
          for (const listener of [...listeners]) {
            try {
              listener();
            } catch (error) {
              console.error("[dj-market] status 订阅者抛错", error);
            }
          }
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
    }

    /** 佳递叶思没有 DSH 的会话状态机，用「停止按钮可见 = 正在生成」当近似。 */
    const sessionStatus = makeObservable({ running: false, status: "idle" });
    function isRunning() {
      const stop = document.getElementById("stop-button");
      return Boolean(stop && !stop.hidden);
    }
    function syncStatus() {
      const running = isRunning();
      if (running !== sessionStatus.get().running) {
        sessionStatus.set({ running, status: running ? "running" : "idle" });
      }
    }

    const uiSession = {
      sessionStatus: {
        get() {
          return snapshotMap();
        },
        getSnapshot() {
          return snapshotMap();
        },
        get snapshot() {
          return snapshotMap();
        },
        subscribe(listener) {
          return sessionStatus.subscribe(listener);
        },
      },
    };

    /** DSH 里 sessionStatus 是 Map<SessionId, 状态>；这里用「一个当前角色」凑出同样的形状。 */
    function snapshotMap() {
      syncStatus();
      const name = (jardias && jardias.state && jardias.state.current) || "";
      const map = new Map();
      if (name) map.set(name, { sessionId: name, running: sessionStatus.get().running });
      return map;
    }

    /** 市场插件的组件按 DSH 契约解构 props；缺 `useSession` 之类会在渲染时直接炸。 */
    function standardProps() {
      syncStatus();
      const snapshot = {
        running: sessionStatus.get().running,
        blank: false,
        awaitingFirstTurn: false,
        promptAttempted: true,
        sessionId: (jardias && jardias.state && jardias.state.current) || "",
      };
      const pick = (selector, value) => (typeof selector === "function" ? selector(value) : value);
      return {
        sessionId: snapshot.sessionId,
        // 不知道命名空间时的兜底翻译（市场的设置行会解构 t）。
        t: (key, params) => (typeof compat.translate === "function" ? compat.translate(key, params) : key),
        useSession: (selector) => pick(selector, snapshot),
        useSessionStatus: (selector) => pick(selector, sessionStatus.get()),
        useConversation: (selector) => pick(selector, { views: [], activeTargets: new Set() }),
        useSessions: (selector) => pick(selector, { list: sessions.list() }),
        useInput: (selector) => pick(selector, { text: "" }),
        inputActions: { setText() {}, clear() {} },
        useTheme: (selector) => pick(selector, { id: "light" }),
        useAccess: () => true,
        useSessionAccess: () => true,
        useRemoteAccess: () => false,
        useWorkspaceAccess: () => false,
        useWorkspaces: (selector) => pick(selector, { list: [] }),
        useContextMenu: () => ({ open() {}, close() {} }),
        usePanelInfo: () => null,
        useProjection: () => undefined,
        useTrajectory: () => null,
        useMediaQuery: (query) =>
          typeof window.matchMedia === "function" ? window.matchMedia(query).matches : false,
        useMobile: () =>
          typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 720px)").matches : false,
      };
    }

    /** 壳里能转发的事件名；市场插件按自己的名字订阅也能收到同一次广播。 */
    const BRIDGED_EVENTS = [
      "characters:changed",
      "character:selected",
      "history:loaded",
      "history:updated",
      "experience:updated",
      "approvals:new",
      "approvals:refresh",
      "assistant:finished",
      "turn:finished",
    ];

    const registered = { modules: [], services: [], bridges: [] };

    return {
      apply(ctx) {
        ctx.effect(() => ensureStyles());

        const registerModule = (name, value) => {
          registered.modules.push(name);
          return compat.registerModule(name, value);
        };
        registerModule("@deepseek-ai/dsh-client-ui-primitives", primitives);

        for (const [name, service] of [
          ["sessions", sessions],
          ["uiSession", uiSession],
          ["layout", layout],
          ["theme", theme],
          ["uiWorkspace", uiWorkspace],
        ]) {
          registered.services.push(name);
          const dispose = compat.registerService(name, service);
          ctx.effect(() => dispose);
        }

        // 标准 slot 属性：sessionId、useSession、useTheme…
        ctx.effect(() => compat.registerProps(standardProps));

        if (jardias && typeof jardias.on === "function") {
          for (const event of BRIDGED_EVENTS) {
            const off = jardias.on(event, (payload) => {
              if (event === "character:selected" || event === "approvals:refresh") syncStatus();
              compat.emit(event, payload);
            });
            registered.bridges.push(event);
            ctx.effect(() => off);
          }
        }

        // 给界面和排障用：DJ市场 到底补上了什么。
        window.__DJ_MARKET__ = {
          version: VERSION,
          ready: true,
          modules: [...registered.modules],
          services: [...registered.services],
          events: [...registered.bridges],
          tokenCount: Object.keys(TOKEN_MAP).length,
        };
      },
    };
  },
});
