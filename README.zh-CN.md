[English](README.md) · **简体中文**

# Jardias · 佳递叶思

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Node](https://img.shields.io/badge/node-%3E%3D24-339933)

**持久存在的角色，不是聊完就散的对话。**

佳递叶思是一个本地优先的智能体运行时。它把模型上下文当作一个持续存在的
对象：**角色**跨对话持久存在，**回合**是工作单位，模型只读取一份**经验文档**，
而不是不断膨胀的消息数组。经验文档通过历史折叠、摘要、归档与回忆维护，
需要时可以展开到原文。

这不是一个套在模型外面的聊天壳。运行时包含工具循环、审批、监理模式、
角色互投、时策调度、插件宿主和网页界面。

![佳递叶思网页界面；演示角色和对话都是合成的](docs/screenshot.png)

*由 `npm run demo` 生成的合成演示对话；不含真实角色数据。*

> 状态：早期公开预览版。API 与数据格式仍可能变化。真实的角色数据、对话日志、
> 开发笔记和基准测试材料有意不包含在本仓库中。

## 它有什么不同

- **单位是角色，不是会话。** 每个角色拥有独立身份、经验文档、历史和摘要。
- **上下文只有一个入口。** 模型看到的是有界的经验文档：常驻工具 +
  系统提示词、历史、临时工具、状态、本轮消息。
- **记忆可编辑，不是只增不减。** 摘要组成金字塔；旧历史可以归档、回忆和回滚，
  原文不会丢。
- **本地优先、可检查。** 状态是磁盘上的文件；工具循环和审批规则都在这个仓库里；
  不依赖遥测服务。
- **完整的智能体运行时。** 工具、审批、监理、后台任务、时策、MCP、Skills、
  子代理和网页界面都在这里。

## 核心能力

| 领域 | 内容 |
|---|---|
| 记忆 | 经验文档、摘要金字塔、归档/回忆、话题摘要、原文回溯 |
| 角色 | 身份配置、角色级上下文、跨角色消息、创建与删除 |
| 回合 | 回合日志、流式输出、取消、进程中断后的恢复 |
| 工具 | 文件、git、开发工具、网页、时策、资料库、图片/媒体、子代理、MCP |
| 安全 | 审批队列、权限预设、路径白名单、Always allow、可选监理 |
| 模型 | OpenAI 兼容 Chat/Responses、Anthropic 风格消息、MiniMax 多模态 |
| 自动化 | 定时任务、后台任务、交付物、改动集 |
| 插件 | DSH 兼容的 bundle 格式、内置浏览器/服务端插件、安装管理 |
| 界面 | 本地 Web UI：聊天、上下文查看、文件、指标、设置和插件页 |

实现说明见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 和
[`docs/PLUGIN_CONTRACT.md`](docs/PLUGIN_CONTRACT.md)。

## 快速开始

需要 **Node.js 24 或更高版本**（直接运行 TypeScript 源码，不需要旧式构建链）。

```bash
npm ci

# 可选：连接真实模型。不配置时自动退回回声 IPU，仍可跑通工具与记忆链路。
export DEEPSEEK_API_KEY=sk-...

npm run web
# 打开 http://127.0.0.1:8090
```

试用自带的演示角色：

```bash
mkdir -p character_data
cp -R examples/demo character_data/demo
```

Windows PowerShell 用 `New-Item -ItemType Directory -Force character_data` 和
`Copy-Item -Recurse examples/demo character_data/demo` 效果相同。

### 模型配置

`ipu_config.json` 定义供应商、模型能力、上下文上限和价格。它只写**环境变量名**，
不保存密钥：

```bash
export DEEPSEEK_API_KEY=...
export DASHSCOPE_API_KEY=...     # 可选
export MINIMAX_API_KEY=...       # 可选
export MINERU_API_KEY=...        # 可选 OCR
export FEISHU_WEBHOOK_URL=...    # 可选通知连接器
```

选择供应商和模型：

```bash
export JARDIAS_PROVIDER=deepseek
export JARDIAS_IPU=v4-flash
```

常用运行变量见 [`.env.example`](.env.example)；它是给 shell 环境用的模板
（程序不会自动读取 `.env`）。Web 服务默认只监听 `127.0.0.1`。如果要改监听地址
或共享端口，请设置 `JARDIAS_AUTH_TOKEN`。

## 数据与隐私

默认状态写在进程工作目录下：

- `character_data/` —— 角色、身份、经验文档、历史、摘要；
- `runtime/` —— 宿主侧状态、用量、调用记录、缓存与上下文快照，和可迁移的角色目录分开；
- `workspace/` —— 角色工具可访问的文件；
- `library/` —— 用户提供的外部资料；
- `ui_state/` —— 偏好、审批、任务与本地服务状态；
- `shice/` —— 时策任务；
- `plugins/dsh/` —— 安装的插件包。

这些目录默认被 git 忽略。请不要把它们提交到公开仓库。模型、媒体和连接器功能
只会把数据发往你配置的供应商/端点；仓库本身不包含遥测服务。
旧版本把宿主运行时文件写在角色目录内；启动时会自动迁移，也可以手动运行
`npm run migrate:role-runtime`。

## 安全

这是一个拥有文件、shell 和插件能力的智能体运行时。策略检查不是操作系统级
沙箱；插件的代码拥有与进程相同的操作系统权限。把界面暴露到网络或安装不受信任
插件前，请先阅读 [`SECURITY.md`](SECURITY.md)。

## 开发

```bash
npm ci
npm test            # 全量测试（648 项）
npm run typecheck   # TypeScript 类型检查
npm run test:usage  # 用量插件归因/价目测试
npm run test:preflight
```

测试套件是主要的回归契约。可选的桌面边车（CUA 与 Office）目前以 Windows 为
目标；核心 Node 运行时和测试本身是平台中立的。改引擎时，请保持
[`AGENTS.md`](AGENTS.md) 里的记忆不变量。

## 目录

```text
src/
  character/      身份、配置、角色目录
  experience/     经验文档、摘要、金字塔、回忆、持久化
  weaver/ tool/   回合循环、工具、审批、执行
  ipu/ yinao/     模型接口与协议适配
  server/         HTTP/SSE 宿主与网页界面
  plugin-bundle/  DSH 兼容插件宿主与安装器
  integrations/   浏览器、CUA、Office、MCP 等可选边缘
plugins/          内置与示例插件包
tests/            Node 测试套件
dsh-plugin/       DSH 集成包
docs/             公开架构与插件文档
```

## 贡献

欢迎贡献。请先阅读 [`CONTRIBUTING.md`](CONTRIBUTING.md) 和
[`AGENTS.md`](AGENTS.md) 中的工程不变量。不要带着真实角色数据、对话日志或凭据
开公开 issue。

## 许可证

代码与文档采用 [MIT License](LICENSE)。第三方组件与打包文件见
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
