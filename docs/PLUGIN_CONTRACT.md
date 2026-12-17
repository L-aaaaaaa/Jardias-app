# Plugin contract

Jardias' plugin packages follow the DSH bundle shape. The same package can be
loaded by Jardias or by a compatible DSH host.

## Package

An installable package is a normal npm-style ESM package with:

```json
{
  "name": "my-plugin",
  "type": "module",
  "exports": {
    ".": "./index.js",
    "./client": "./client.js",
    "./locale/*.json": "./locale/*.json"
  },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web" }
  }
}
```

- `index.js` is the server half. It exports `inject` when it needs services and
  `apply(ctx)` to register effects.
- `client.js` is the browser half.
- `cordis.patch.yml` declares the plugin entry and any default config.
- `docs/` and `locale/` are optional description/localization material.

## Server half

Server plugins use Cordis services:

```js
export const inject = ["webServer"];

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: "/my-plugin/ping",
    handler(request, response) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    },
  }));
}
```

The web server, tool registry and other services are injected by the host.
Effects are disposed when a plugin unloads, so `ctx.effect` should own routes,
timers and subscriptions.

## Browser half

Browser plugins use the host module loader and UI slots:

```js
window.__ModuleLoader__.load({
  id: "my-plugin",
  factory() {
    return {
      apply(ctx) {
        ctx.slots.register({
          name: "conversation.session.header.utilities",
          id: "my-plugin-toggle",
        }, MyButton);
      },
    };
  },
});
```

The host provides the React-compatible runtime, the event bus and slot
registration. A plugin must dispose any listeners it attaches.

## Installation and lifecycle

Built-in packages live under `plugins/builtin/` and `plugins/builtin-dsh/`.
Installed third-party packages live under `plugins/dsh/`; the local state file
records enable/disable state. Built-in packages are seeded once and are not
installed again if the user removes them.

Examples in this repository:

- `plugins/builtin/word-count` — a small browser/UI plugin;
- `plugins/builtin-dsh/usage` — a server + browser usage panel;
- `plugins/builtin-dsh/dj-market` — a market adapter;
- `plugins/builtin-dsh/preflight` — a CLI-first plugin.

## Compatibility

The package manifest and lifecycle are intentionally small; the host does not
promise arbitrary DSH internals. Before publishing a package, test it against
the hosts you intend to support and pin any peer packages that are required.

## Trust

Plugins are code. The host does not run them in a process sandbox. Install only
packages you trust, and review new code before enabling it. See
[`SECURITY.md`](../SECURITY.md).
