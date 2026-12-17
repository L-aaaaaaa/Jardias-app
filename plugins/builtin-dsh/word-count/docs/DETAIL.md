# 字数统计

在输入框下方显示当前对话的字符数，每 0.8 秒更新一次。

这是旧 `jardias-plugin.json` 单文件插件迁移成 DSH bundle 的样例：

- `package.json` 声明 `dsh.bundle.patch` 与 `dsh.client`；
- `client.js` 用 `__ModuleLoader__.load` + `ctx.slots.register`；
- 同一个包可以安装到佳递叶思，也可以安装到 DSH。
