/**
 * DSH 客户端半边：在「设置」里注册一个佳递叶思分区。
 *
 * 这是迁移到 DSH 原生客户端插件的第一个最小可用面：
 * 只读角色列表和经验文档，数据走宿主插件注册的 /jardias/api。
 * 后续的角色选择、四块上下文、时策、义体都从这个分区扩展。
 */
window.__ModuleLoader__.load({
  id: "@local/jardias3",
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    function cardStyle() {
      return {
        border: "1px solid var(--dsh-border-color, #d9dde3)",
        borderRadius: 8,
        padding: "10px 12px",
        background: "var(--dsh-surface-color, transparent)",
        textAlign: "left",
        cursor: "pointer",
        color: "inherit",
        font: "inherit",
      };
    }

    function JardiasSection() {
      const [characters, setCharacters] = React.useState([]);
      const [selected, setSelected] = React.useState(null);
      const [markdown, setMarkdown] = React.useState("");
      const [error, setError] = React.useState(null);
      const [loading, setLoading] = React.useState(false);

      React.useEffect(() => {
        let alive = true;
        fetch("/jardias/api/characters")
          .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.json();
          })
          .then((payload) => {
            if (alive) setCharacters(payload.characters ?? []);
          })
          .catch((cause) => {
            if (alive) setError(cause instanceof Error ? cause.message : String(cause));
          });
        return () => {
          alive = false;
        };
      }, []);

      async function open(name) {
        setSelected(name);
        setLoading(true);
        setError(null);
        try {
          const response = await fetch(`/jardias/api/characters/${encodeURIComponent(name)}/experience`);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const payload = await response.json();
          setMarkdown(payload.markdown ?? "");
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause));
          setMarkdown("");
        } finally {
          setLoading(false);
        }
      }

      return h(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: 12, padding: "4px 0" } },
        h(
          "p",
          { style: { margin: 0, opacity: 0.72, fontSize: 13 } },
          "来自佳递叶思 3 的角色：持久上下文 + 四块经验文档。当前是只读预览，写入仍走佳递叶思 3 的工具。",
        ),
        error ? h("p", { style: { margin: 0, color: "var(--dsh-danger-color, #c0392b)" } }, error) : null,
        characters.length === 0
          ? h("p", { style: { margin: 0, opacity: 0.6 } }, "没有读到角色，确认佳递叶思 3 的宿主插件已加载。")
          : h(
              "div",
              { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8 } },
              ...characters.map((character) =>
                h(
                  "button",
                  {
                    key: character.name,
                    type: "button",
                    onClick: () => void open(character.name),
                    style: {
                      ...cardStyle(),
                      borderColor: selected === character.name ? "var(--dsh-accent-color, #247bbf)" : undefined,
                    },
                  },
                  h("strong", { style: { display: "block", fontSize: 14 } }, character.name),
                  h(
                    "span",
                    { style: { display: "block", marginTop: 4, fontSize: 12, opacity: 0.65 } },
                    character.stats
                      ? `${character.stats.timelineCount ?? 0} 条摘要 / ${character.stats.recentCount ?? 0} 条原文`
                      : "",
                  ),
                ),
              ),
            ),
        selected
          ? h(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: 8 } },
              h("h3", { style: { margin: "8px 0 0", fontSize: 15 } }, selected),
              loading
                ? h("p", { style: { margin: 0, opacity: 0.6 } }, "读取经验文档…")
                : h(
                    "pre",
                    {
                      style: {
                        margin: 0,
                        maxHeight: 520,
                        overflow: "auto",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        fontSize: 12,
                        lineHeight: 1.55,
                        padding: 12,
                        borderRadius: 8,
                        background: "var(--dsh-surface-secondary, rgba(127,127,127,0.08))",
                      },
                    },
                    markdown,
                  ),
            )
          : null,
      );
    }

    return {
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.inject("settings.section", () =>
          ctx.slots.register(
            {
              name: "settings.section",
              id: "jardias3",
              order: 60,
              label: () => "佳递叶思",
            },
            JardiasSection,
          ),
        );
      },
    };
  },
});
