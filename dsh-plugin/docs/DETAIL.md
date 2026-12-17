# 佳递叶思角色（Jardias3）

把 [佳递叶思](../README.md) 的角色能力接进 DeepSeek Harness：DSH 的智能体可以直接列角色、给角色发消息、归档一段时间、按区间回忆原文。

## 它做了什么

- 在 DSH 进程内直接加载佳递叶思的核心（`src/server/host.ts` 等 TypeScript 源码），不复制实现、不需要先编译；
- 角色数据存在 `characterData` 目录里：每个角色一份 `experience.md`（四块上下文）与一份 `history.json`；
- 智能基元从 `ipu_config.json` 与进程环境变量解析，默认 `deepseek/v4-flash`。

## 工具

| 工具 | 作用 |
|---|---|
| `jardias_list_characters` | 列出角色与上下文规模 |
| `jardias_chat` | 给角色发一条消息，拿到回复；回复写进角色历史 |
| `jardias_list_tools` | 列出某个角色可用的全部工具（时策、运行时、状态、文件、命令、网络） |
| `jardias_call_tool` | 调用角色自己的任意工具，参数原样转交 |
| `jardias_summarize` | 把一段时间总结成时间线摘要并从上下文移出（不可逆） |
| `jardias_archive_topic` | 按话题归档：原文保留，只建索引 |
| `jardias_recall_topic` | 按话题名召回原文（只读） |

插件激活时会启动该角色的时策调度器，并做一次启动补唤醒（把"最后一条是用户消息"的角色补答一轮）。

## 接口

主半注册同源接口 `/jardias/api/*`（角色列表、历史、用量、待审批、批准/打回、发消息、指标），
保留给外部或宿主内嵌集成；接口要求登录凭据（`auth: required`）。图形界面以 8090 网页版为准。

自检工具 `jardias_self_check` 会报告 `webServer` 是否可用、页面接口是否注册成功。

## 配置

插件行配置字段：

- `rootDirectory`：角色数据目录，默认包目录旁的 `character_data`；
- `workspaceDirectory`：角色可读写的工作区，默认包目录旁的 `workspace`。

## 限制

- 需要 `DEEPSEEK_API_KEY`（或其他供应商的密钥）可用，否则插件加载时会报"没有可用的智能基元"；
- 定时任务（时策）由独立的 Jardias3 服务负责，本插件暂不暴露；
- 逐字流与界面面板尚未接入。



