(function () {
  window.Jardias.register({
    id: "word-count",
    order: 90,
    mount(ctx) {
      const badge = document.createElement("div");
      badge.className = "plugin-badge";
      badge.style.cssText = "position:fixed;right:14px;bottom:76px;z-index:20;padding:4px 8px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--muted);font-size:11px";
      const update = () => {
        const text = document.getElementById("conversation")?.innerText ?? "";
        badge.textContent = `${text.length} 字符`;
      };
      document.body.append(badge);
      update();
      const timer = setInterval(update, 800);
      return {
        unmount() {
          clearInterval(timer);
          badge.remove();
        },
      };
    },
  });
})();
