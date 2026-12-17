---
name: ui-review
description: 界面/布局/响应式问题的核查与改动流程：先截图看现状，再读代码，五查后给结论。
---

# 界面核查

## 什么时候用

用户问界面、布局、样式、按钮、窄屏、响应式，或要改界面时。

## 步骤

1. **先看现状**：`preview_page(url="http://127.0.0.1:8090/", widths=[1280, 900, 700])`，三张图直接看。
2. **再读代码**：`index.html`、`style.css`、`plugins/chat.js`、`i18n.js`，只读相关段，不要整份吞。
   需要交互时：`load_tools(["browser"])` → `browser_open` → `browser_snapshot` →
   `click` / `type` / `press` / `hover` / `drag` / `scroll` / `wait` → `browser_screenshot` →
   `read_image` → `browser_close`。
3. **五查**：
   - 实际渲染：元素层级、间距、对齐；
   - 窄屏：720 断点的 `order` / `flex-wrap` / 按钮换行；
   - 状态：录音中、上传中、生成中、禁用/停止；
   - i18n：`data-i18n` / 文案是否硬编码；
   - 可达性：`aria-label`、键盘 Esc/焦点、拖拽/粘贴。
4. **输出**：结论 → 主推方案 → 保守方案 → 需要拍板的点 → 验证方式与工时。
5. **改完再截**：`preview_page` 三档截图，前后对比。

## 注意

- 没有截图或 DOM 证据，不要对布局下断言。
- 能复用现有 `.more-menu` / `.menu-item` / `.composer-tool` 就不要新造一套。
- 改 UI 只动必要的 HTML/CSS/JS；上传逻辑和 file input 尽量不动。
- 涉及多视口时，先 1280 再 700，最后 900 复核中间态。
