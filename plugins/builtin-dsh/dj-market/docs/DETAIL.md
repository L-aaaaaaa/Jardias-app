# DJ市场

把 DSH 市场插件接进佳递叶思的**适配层**。它自己不画界面，只把宿主缺的那几样补上，让市场插件误以为自己在 DSH 里。

## 补了什么

| 缺口 | DJ市场 的做法 |
|---|---|
| 设计变量 | 把 `--dsw-alias-*`（背景/边框/文字/品牌色/状态色）映射到佳递叶思的 `--surface / --border / --text / --muted …`，市场插件的样式立刻有颜色 |
| 模块表 | `require('@deepseek-ai/dsh-client-ui-primitives')` 返回一套用宿主主题实现的 `Button / Card / Spinner`，不再抛错 |
| 客户端服务 | `ctx.get('sessions')` → 角色列表（会话即角色，语义有损）；`layout`、`theme`、`uiWorkspace` 给出可用实现 |
| 事件桥 | 把壳的 `character:selected / history:updated / approvals:new / turn:finished …` 转发到 `ctx.on`，订阅真的收得到 |
| 装载顺序 | 声明 `dsh.client.adapter: true`，服务端 `/api/dsh/plugins` 会把它排在市场插件前面 |

## 没补什么

- 服务端只给了 `webServer` / `tools`，`inject: ['sessions' | 'storage' | 'settings' | 'llm' …]` 的市场插件照样激活不了；
- `ctx.remote`、typert 网关、DSH 的 SQLite 会话库都没有实现；
- `sessions` 是「一个角色 = 一个会话」的有损映射，用到 fork / 归档语义的插件行为会怪。

## 怎么确认它在工作

```bash
curl http://127.0.0.1:8090/dj-market/ping          # {"ok":true,...}
curl http://127.0.0.1:8090/dj-market/capabilities  # 补了什么、缺什么
```

页面里 `window.__DJ_MARKET__` 会列出已注册的模块、服务和事件名；`window.__DSH_COMPAT__` 是运行时接口，其它插件也能往里注册。

## 排障顺序

1. 先看 `/dj-market/capabilities`，确认缺的是服务还是界面；
2. 页面控制台找 `[dsh]` 前缀的报错，那是运行时或者插件抛的；
3. 设置 → DSH 插件界面里能看到落到未知 slot 的插件，说明它挂的位置佳递叶思还没有。
