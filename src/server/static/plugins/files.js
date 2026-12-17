/** 插件：工作区文件树与文件查看/编辑。 */
(function () {
  window.Jardias.register({
    id: "files",
    order: 70,
    mount(ctx) {
      const panel = document.getElementById("files-panel");
      const toggleButton = document.getElementById("files-toggle");
      let currentPath = ".";
      let opened = false;
      let lastFile = null;
      let workspaces = [];
      let currentWorkspace = null;

      function heading(text) {
        const node = document.createElement("h3");
        node.textContent = text;
        return node;
      }

      function close() {
        panel.hidden = true;
        panel.textContent = "";
        opened = false;
      }

      async function openFile(path) {
        const payload = await ctx.api.fetchJson(`/api/files/content?path=${encodeURIComponent(path)}`);
        lastFile = { path, text: payload.text ?? "" };
        panel.textContent = "";
        panel.append(ctx.panelHeader(ctx.t("files"), close));
        panel.append(heading(path));
        const textarea = document.createElement("textarea");
        textarea.value = payload.text ?? "";
        const actions = document.createElement("div");
        actions.className = "settings-actions";
        const save = document.createElement("button");
        save.type = "button";
        save.textContent = ctx.t("saveAction");
        const status = document.createElement("p");
        status.className = "stats";
        save.addEventListener("click", async () => {
          const response = await fetch(`/api/files/content?path=${encodeURIComponent(path)}`, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text: textarea.value }),
          });
          status.textContent = response.ok ? ctx.t("saved") : ctx.t("saveFailed", undefined, { status: response.status });
        });
        const back = document.createElement("button");
        back.type = "button";
        back.textContent = ctx.t("backAction");
        back.addEventListener("click", () => void openPath(currentPath));
        actions.append(save, back);
        panel.append(textarea, actions, status);
      }

      async function openPath(path) {
        currentPath = path;
        const payload = await ctx.api.fetchJson(`/api/files?path=${encodeURIComponent(path)}`);
        panel.textContent = "";
        panel.hidden = false;
        panel.append(ctx.panelHeader(ctx.t("files"), close));
        opened = true;
        const workspaceBar = document.createElement("div");
        workspaceBar.className = "workspace-bar";
        try {
          const registry = await ctx.api.fetchJson("/api/workspaces");
          workspaces = registry.workspaces ?? [];
          currentWorkspace = registry.current;
          const select = document.createElement("select");
          for (const workspace of workspaces) {
            const option = document.createElement("option");
            option.value = workspace.id;
            option.textContent = workspace.alias;
            if (workspace.id === currentWorkspace.id) option.selected = true;
            select.append(option);
          }
          select.addEventListener("change", async () => {
            await ctx.api.postJson("/api/workspaces/current", { id: select.value }, "PUT");
            await openPath(".");
          });
          const add = document.createElement("button");
          add.type = "button";
          add.textContent = ctx.t("addWorkspace");
          add.addEventListener("click", async () => {
            const path = window.prompt?.(ctx.t("workspacePathPrompt"), "") ?? "";
            if (path.trim().length === 0) return;
            try {
              await ctx.api.postJson("/api/workspaces", { path: path.trim() });
              await openPath(".");
            } catch (error) {
              window.alert?.(String(error));
            }
          });
          workspaceBar.append(select, add);
        } catch {
          // 多工作区没启用时退回固定目录。
        }
        panel.append(workspaceBar, heading(ctx.t("workspacePath", undefined, { path: payload.path })));
        const changesBox = document.createElement("div");
        changesBox.className = "changes-box";
        panel.append(changesBox);
        void loadChanges(changesBox);
        const worktreeBox = document.createElement("div");
        worktreeBox.className = "worktree-box";
        panel.append(worktreeBox);
        void loadWorktrees(worktreeBox);
        const upload = document.createElement("input");
        upload.type = "file";
        upload.hidden = true;
        const uploadButton = document.createElement("button");
        uploadButton.type = "button";
        uploadButton.textContent = ctx.t("uploadFile");
        uploadButton.addEventListener("click", () => upload.click());
        upload.addEventListener("change", async () => {
          const file = upload.files?.[0];
          if (!file) return;
          const reader = new FileReader();
          reader.addEventListener("load", async () => {
            const target = path === "." ? file.name : `${path}/${file.name}`;
            try {
              await ctx.api.postJson("/api/files", { path: target, dataUrl: String(reader.result) });
              await openPath(path);
            } catch (error) {
              window.alert?.(String(error));
            }
          });
          reader.readAsDataURL(file);
        });
        panel.append(uploadButton, upload);
        for (const entry of payload.entries ?? []) {
          const row = document.createElement("div");
          row.className = "file-row";
          row.textContent = `${entry.type === "directory" ? "📁" : "📄"} ${entry.name}${entry.size ? ctx.t("bytes", undefined, { bytes: entry.size }) : ""}`;
          row.addEventListener("click", () => {
            const next = path === "." ? entry.name : `${path}/${entry.name}`;
            if (entry.type === "directory") void openPath(next);
            else if (/\.(png|jpe?g|gif|webp|svg)$/i.test(entry.name)) void openImage(next);
            else void openFile(next);
          });
          if (entry.type === "file") {
            const actions = document.createElement("span");
            actions.className = "file-actions";
            const download = document.createElement("a");
            const target = path === "." ? entry.name : `${path}/${entry.name}`;
            download.href = `/api/files/download?path=${encodeURIComponent(target)}`;
            download.textContent = ctx.t("downloadFile");
            const rename = document.createElement("button");
            rename.type = "button";
            rename.textContent = ctx.t("renameFile");
            rename.addEventListener("click", (event) => {
              event.stopPropagation();
              const next = window.prompt?.(ctx.t("renamePrompt"), entry.name) ?? "";
              if (next.trim().length === 0 || next.trim() === entry.name) return;
              const to = path === "." ? next.trim() : `${path}/${next.trim()}`;
              void ctx.api.postJson("/api/files", { from: target, to }, "PUT").then(() => openPath(path)).catch((error) => window.alert?.(String(error)));
            });
            const remove = document.createElement("button");
            remove.type = "button";
            remove.textContent = ctx.t("deleteFile");
            remove.addEventListener("click", (event) => {
              event.stopPropagation();
              if (!window.confirm?.(ctx.t("deleteConfirm", undefined, { name: entry.name }))) return;
              void fetch(`/api/files?path=${encodeURIComponent(target)}`, { method: "DELETE" })
                .then(() => openPath(path))
                .catch((error) => window.alert?.(String(error)));
            });
            const open = document.createElement("button");
            open.type = "button";
            open.textContent = ctx.t("openLocally");
            open.addEventListener("click", (event) => {
              event.stopPropagation();
              void ctx.api.postJson("/api/files/open", { path: target }).catch((error) => window.alert?.(String(error)));
            });
            actions.append(download, rename, remove, open);
            row.append(actions);
          }
          panel.append(row);
        }
        if (path !== ".") {
          const up = document.createElement("button");
          up.type = "button";
        up.textContent = ctx.t("upLevel");
          up.addEventListener("click", () => {
            const parent = path.split("/").slice(0, -1).join("/") || ".";
            void openPath(parent);
          });
          panel.append(up);
        }
      }

      /** 本轮改动：路径 + diff + 回滚。 */
      async function loadChanges(box) {
        box.textContent = "";
        if (!ctx.state.current) return;
        try {
          const payload = await ctx.api.fetchJson(`/api/changes?character=${encodeURIComponent(ctx.state.current)}`);
          const changes = payload.changes ?? [];
          if (changes.length === 0) return;
          const title = document.createElement("h4");
          title.textContent = ctx.t("changesTitle");
          box.append(title);
          for (const change of changes.slice(0, 20)) {
            const item = document.createElement("div");
            item.className = "change-item";
            const head = document.createElement("div");
            head.textContent = `${change.tool} · ${change.path} · ${change.at}`;
            const rollback = document.createElement("button");
            rollback.type = "button";
            rollback.textContent = ctx.t("rollback");
            rollback.addEventListener("click", async () => {
              try {
                await ctx.api.postJson(`/api/changes/${encodeURIComponent(change.id)}/rollback`, {});
                await openPath(currentPath);
              } catch (error) {
                window.alert?.(String(error));
              }
            });
            item.append(head, rollback);
            if (change.diff) {
              const details = document.createElement("details");
              const summary = document.createElement("summary");
              summary.textContent = ctx.t("viewDiff");
              const pre = document.createElement("pre");
              pre.textContent = change.diff;
              details.append(summary, pre);
              item.append(details);
            }
            box.append(item);
          }
        } catch {
          // 改动集没启用时忽略。
        }
      }

      async function loadWorktrees(box) {
        box.textContent = "";
        try {
          const payload = await ctx.api.fetchJson("/api/worktrees");
          const worktrees = payload.worktrees ?? [];
          if (worktrees.length === 0) return;
          const title = document.createElement("h4");
          title.textContent = ctx.t("worktreesTitle");
          box.append(title);
          for (const worktree of worktrees) {
            const item = document.createElement("div");
            item.className = "change-item";
            const label = document.createElement("span");
            label.textContent = `${worktree.path}${worktree.branch ? `（${worktree.branch}）` : ""}`;
            const remove = document.createElement("button");
            remove.type = "button";
            remove.textContent = ctx.t("deleteWorktree");
            remove.addEventListener("click", async () => {
              if (!window.confirm?.(ctx.t("deleteWorktreeConfirm", undefined, { path: worktree.path }))) return;
              try {
                await fetch(`/api/worktrees?path=${encodeURIComponent(worktree.path)}`, { method: "DELETE" });
                await openPath(currentPath);
              } catch (error) {
                window.alert?.(String(error));
              }
            });
            item.append(label, remove);
            box.append(item);
          }
        } catch {
          // 非 git 仓库或接口未启用时忽略。
        }
      }

      async function openImage(path) {
        panel.textContent = "";
        panel.hidden = false;
        opened = true;
        panel.append(ctx.panelHeader(ctx.t("files"), close));
        panel.append(heading(path));
        const image = document.createElement("img");
        image.src = `/api/files/raw?path=${encodeURIComponent(path)}`;
        image.className = "file-image-preview";
        const back = document.createElement("button");
        back.type = "button";
        back.textContent = ctx.t("backAction");
        back.addEventListener("click", () => void openPath(currentPath));
        panel.append(image, back);
      }

      function toggle() {
        if (opened) {
          close();
          return Promise.resolve();
        }
        return openPath(currentPath);
      }

      const onToggle = () => void toggle();
      toggleButton.addEventListener("click", onToggle);
      return {
        unmount() {
          toggleButton.removeEventListener("click", onToggle);
          panel.textContent = "";
          panel.hidden = true;
        },
        toggle,
        openPath,
        openFile,
        openImage,
        currentFile: () => lastFile,
      };
    },
  });
})();
