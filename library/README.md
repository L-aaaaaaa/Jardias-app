# 外部资料库（图书馆）

这里放用户提供的外部资料，不放角色人格/记忆。

```text
library/
  images/YYYY-MM/<sha256>.<ext>
  documents/YYYY-MM/<sha256>.<ext>
  audio/YYYY-MM/<sha256>.<ext>
  video/YYYY-MM/<sha256>.<ext>
  metadata/<sha256>.json
  index.sqlite            # 可选
```

- 文件内容按 sha256 去重，不修改原文件；
- 角色历史只保存 `library:<sha256>` 引用和角色自己写的阅读笔记；
- 角色通过 `library_search` / `library_get` / `library_read` / `read_image` 查询；
- 目录整体不进 git，只保留本说明。
