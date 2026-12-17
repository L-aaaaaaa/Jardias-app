# preflight · 动作预检

动手前给一批**写文件 / 改文件 / 上传**动作做机械体检：重复目标、锚点不唯一、路径未做 realpath 预检、体积超限、非 patch 动作带了锚点字段。

## 形态

**纯 CLI 插件，无宿主入口。** 本项目内没有 `index.js`，`jardias-plugin.json` 里也没有 `entry` 字段——本目录现在能用的只有 `cli.ts`。要挂进 DSH 工具链需另行实现宿主入口并重启 supervisor，当前不支持热挂载。

## 分工

| 文件 | 职责 |
| --- | --- |
| `check.ts` | 纯函数判定核心：不碰文件系统，只接收调用方读好的数据，输出问题清单。含单测 `check.test.ts`。 |
| `cli.ts` | 适配层：所有 FS 工作都在这里——读文件正文、算体积、`assertRealPathInside` 校验边界，然后喂给 `checkActions`。 |

三种动作的边界判定不一样：

- **create**：目标还不该存在，`realpath` 目标必然 `ENOENT`（会误报）。所以检查**最近的已存在祖先目录**真实路径在工作区/白名单内，并且目标此刻确实不存在；
- **patch**：检查**目标文件**本身（必须已存在、必须是文件、体积不超限），然后读正文做锚点匹配；
- **upload**：检查**目标文件**本身，额外 `mustBeFile`，交给外部前必须过 `assertRealPathInside`。

## 跑法

```
node plugins/builtin-dsh/preflight/cli.ts --actions actions.json
node plugins/builtin-dsh/preflight/cli.ts --actions actions.json --workspace <dir> --allowed <dir> --max-mb 50
node plugins/builtin-dsh/preflight/cli.ts --actions actions.json --json
```

参数：

- `--actions`：动作清单（JSON 数组，或 `{ "actions": [...] }`）
- `--workspace`：工作区根目录，默认当前目录
- `--allowed`：额外白名单目录，逗号分隔
- `--max-mb`：单文件体积上限（MB），默认 50
- `--json`：stdout 只输出一个 JSON 对象，不混文本；退出码语义不变

退出码：`0` 全部通过；`1` 有 error；`2` 用法错误 / 清单读不进来。warn 不影响退出码。

### `--json`

脚本消费用。开启后 stdout **只有一个 JSON 对象**（可以整段 `JSON.parse`，不用剥文本行），诊断信息仍走 stderr。顶层字段：

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `ok` | boolean | 是否全部通过（等价于非 JSON 模式的退出码 0） |
| `actionCount` | number | 清单里的动作总数 |
| `errorCount` | number | `level === "error"` 的条数 |
| `warningCount` | number | `level === "warn"` 的条数 |
| `issues` | array | 问题清单，每条含 `index`（0 起）/ `level` / `code` / `message` / `suggestion` |

计数口径与文本模式完全一致（两者共用同一份 `PreflightReport`，JSON 由纯函数 `toJsonReport` 转换）。

用仓库里的 `actions.json` 实跑（8 条动作，`--json`，stdout 原文）：

```json
{
  "ok": false,
  "actionCount": 8,
  "errorCount": 5,
  "warningCount": 1,
  "issues": [
    {
      "index": 2,
      "level": "error",
      "code": "duplicate-target",
      "message": "同一目标在这次动作里出现了两次（第 2 条与第 3 条）",
      "suggestion": "合并成一次写入；重复写同一文件既浪费审批，也容易把前一次改动覆盖掉。"
    },
    {
      "index": 3,
      "level": "error",
      "code": "path-outside",
      "message": "路径越界：../outside/secret.txt（路径越界：C:\\repo\\outside\\secret.txt 不在工作区内（实际解析到 C:\\repo\\outside\\secret.txt））",
      "suggestion": "路径只能落在工作区或偏好白名单内；先用 assertRealPathInside 确认。"
    },
    {
      "index": 4,
      "level": "error",
      "code": "path-missing",
      "message": "目标文件不存在：preflight-big.log（文件不存在：C:\\repo\\preflight-big.log）",
      "suggestion": "先确认路径拼写与目录层级；文件还没生成就先读一次目录确认。"
    },
    {
      "index": 5,
      "level": "error",
      "code": "path-missing",
      "message": "目标文件不存在：preflight-huge.bin（文件不存在：C:\\repo\\preflight-huge.bin）",
      "suggestion": "先确认路径拼写与目录层级；文件还没生成就先读一次目录确认。"
    },
    {
      "index": 6,
      "level": "warn",
      "code": "extra-fields",
      "message": "create 动作带了 oldText，但只有 patch 会用到这个字段：deep/new/dir/notes.md",
      "suggestion": "create 是整文件新建，不带锚点；想改已有文件请改成 patch。"
    },
    {
      "index": 7,
      "level": "error",
      "code": "path-missing",
      "message": "目标文件不存在：preflight-huge.bin（文件不存在：C:\\repo\\preflight-huge.bin）",
      "suggestion": "先确认路径拼写与目录层级；文件还没生成就先读一次目录确认。"
    }
  ]
}
```

## 动作清单格式

```json
[
  { "kind": "create", "path": "deep/new/dir/index.html" },
  { "kind": "patch", "path": "src/tool/access.ts", "oldText": "browser_drag" },
  { "kind": "upload", "path": "some/file.bin" }
]
```

- `kind`：`create` / `patch` / `upload`，其他值直接报用法错误；
- `path`：工作区相对路径或绝对路径；
- `oldText`：仅 `patch` 用，用于定位替换位置。非 `patch` 动作带了这个字段会报 `extra-fields` warn（见下）。

## 问题码

| code | level | 含义 |
| --- | --- | --- |
| `duplicate-target` | error | 同一目标在一次动作里出现两次 |
| `anchor-empty` | error | `patch` 的 `oldText` 为空（等于整文件覆盖） |
| `anchor-missing` | error | `oldText` 在目标文件里一次都没出现 |
| `anchor-not-unique` | error | `oldText` 出现多次，锚点不唯一 |
| `path-outside` | error | 路径越界（目标可能同时不存在，但越界优先报） |
| `path-missing` | error | 目标文件不存在（路径本身合法，只是没找到） |
| `path-missing-verdict` | error | 路径为空 |
| `size-overlimit` | error | 文件体积超过 `--max-mb` |
| `create-existing` | error | `create` 的目标已存在（该走 `patch`） |
| `extra-fields` | warn | 非 `patch` 动作带了 `oldText`（该字段只有 `patch` 会用到，多半是动作类型写错了） |

`error` 让报告失败（`ok=false`、退出码 1）；`warn` 只是提醒，不影响 `ok` 与退出码。

### 判定顺序

- **越界优先，缺失其次。** 两者可能同时为真（越界的目标通常也不存在），此时只报 `path-outside`——「不该碰这个位置」比「没找到文件」严重，否则越界会被降级成路径拼写问题。
- 命中 `path-outside` / `path-missing` 后向后短路，不再判重复目标、锚点、体积、冗余字段：读不到文件时，这些判定没有意义。
- `create` 的目标不存在是正常情况，**永远不判** `path-missing`。
- create 的目标已存在时，`checkPath` 返回 `outside=false`，由 `create-existing` 报错，不会伪造一条越界判定。
- `extra-fields` 也排在路径判定之后：目标文件不存在时先报 `path-missing`，不报 `extra-fields`。这不是 warn 失效，而是「缺失优先于字段检查」。

## 真实输出示例

用仓库里的 `actions.json`（8 条动作）实跑：

```
$ node plugins/builtin-dsh/preflight/cli.ts --actions plugins/builtin-dsh/preflight/actions.json
error [#3] duplicate-target：同一目标在这次动作里出现了两次（第 2 条与第 3 条）
      建议：合并成一次写入；重复写同一文件既浪费审批，也容易把前一次改动覆盖掉。
error [#4] path-outside：路径越界：../outside/secret.txt（路径越界：C:\repo\outside\secret.txt 不在工作区内（实际解析到 C:\repo\outside\secret.txt））
      建议：路径只能落在工作区或偏好白名单内；先用 assertRealPathInside 确认。
error [#5] path-missing：目标文件不存在：preflight-big.log（文件不存在：C:\repo\preflight-big.log）
      建议：先确认路径拼写与目录层级；文件还没生成就先读一次目录确认。
error [#6] path-missing：目标文件不存在：preflight-huge.bin（文件不存在：C:\repo\preflight-huge.bin）
      建议：先确认路径拼写与目录层级；文件还没生成就先读一次目录确认。
warn [#7] extra-fields：create 动作带了 oldText，但只有 patch 会用到这个字段：deep/new/dir/notes.md
      建议：create 是整文件新建，不带锚点；想改已有文件请改成 patch。
error [#8] path-missing：目标文件不存在：preflight-huge.bin（文件不存在：C:\repo\preflight-huge.bin）
      建议：先确认路径拼写与目录层级；文件还没生成就先读一次目录确认。
preflight: 8 个动作，5 个 error / 1 个 warn
```

说明：

- `#4` 越界，即使目标文件不存在也报 `path-outside`（越界优先）；
- `#5`、`#6`、`#8` 路径合法但文件不存在，报 `path-missing`；
- `#7` 是 `create` 动作带了 `oldText`，报 `extra-fields` warn，不影响 `ok` 与退出码（退出码仍是 1，因为还有 error）；
- 第 8 条 `upload` 同样带了 `oldText`，但它的目标文件不存在，先命中 `path-missing` 短路，所以 CLI 只看到 `#7` 这一条 `extra-fields`。这是「缺失优先于字段检查」，不是 warn 失效。

## 体积超限（size-overlimit）

`size-overlimit` 只在目标文件**真实存在且体积超限**时触发，且排在路径判定之后：

- 路径越界（存在或不存在）→ 只报 `path-outside`，不判体积；
- 路径合法但文件不存在 → 只报 `path-missing`，不判体积；
- 路径合法且文件存在、体积超过 `--max-mb` → 才报 `size-overlimit`。

仓库 `actions.json` 里的 `preflight-big.log` / `preflight-huge.bin` 当前不存在，所以上面实跑报的是 `path-missing`，不是体积超限。

这一分支不做 CLI 示例，验证见 `check.test.ts` 的体积用例：注入假的 `checkPath` 返回超限 `bytes`，断言产出 `size-overlimit`。

## 单测

```
node --test plugins/builtin-dsh/preflight/check.test.ts
```

`check.test.ts` 用假的 `checkPath` 注入，覆盖重复目标、锚点空/缺失/不唯一、越界、缺失、体积、create 已存在、冗余字段（`extra-fields`）与 JSON 报告等分支，不依赖真实文件系统；当前 30 个用例全绿。

