/**
 * 字数统计（DSH 浏览器半边）。
 *
 * 同一个文件在佳递叶思和 DSH 里都能加载；统计对象优先找 DSH 的
 * [data-conversation-scroll]，找不到再退回佳递叶思的 #conversation。
 */
window.__ModuleLoader__.load({
  id: "@local/word-count",
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    function Badge() {
      const [count, setCount] = React.useState(0);
      React.useEffect(() => {
        const update = () => {
          const node = document.querySelector("[data-conversation-scroll]") || document.getElementById("conversation");
          setCount((node && node.innerText ? node.innerText : "").length);
        };
        update();
        const timer = setInterval(update, 800);
        return () => clearInterval(timer);
      }, []);
      return h(
        "span",
        {
          style: {
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            padding: "2px 8px",
            border: "1px solid var(--dsw-alias-border-color, #e4e4e7)",
            borderRadius: 999,
            color: "var(--dsw-alias-text-secondary, #71717a)",
            fontSize: 11,
          },
        },
        `${count} 字符`,
      );
    }

    return {
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.inject("conversation.composer.dock", () =>
          ctx.slots.register(
            { name: "conversation.composer.dock", id: "word-count", order: 90, label: () => "字数统计" },
            Badge,
          ),
        );
      },
    };
  },
});
