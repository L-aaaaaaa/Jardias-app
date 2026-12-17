/**
 * 对话窗：Turn / Part 模型。
 *
 * 与参考实现（DSH）的思路一致：先把消息归一化成「一轮 = 用户输入 + 过程块 + 回复块」，
 * 渲染只依赖这份结构；流式时更新同一份结构，结束时用历史重建同一份结构。
 * 不再先 append DOM、结束后再按另一套逻辑重绘。
 */
(function () {
  window.Jardias.register({
    id: "chat",
    order: 20,
    mount(ctx) {
      const conversation = document.getElementById("conversation");
      const input = document.getElementById("message-input");
      const sendButton = document.getElementById("send-button");
      const stopButton = document.getElementById("stop-button");
      const status = document.getElementById("composer-status");
      const imageInput = document.getElementById("image-input");
      const imageButton = document.getElementById("image-button");
      const fileInput = document.getElementById("file-input");
      const fileButton = document.getElementById("file-button");
      const videoInput = document.getElementById("video-input");
      const videoButton = document.getElementById("video-button");
      const recordButton = document.getElementById("record-button");
      const composer = document.getElementById("composer");
      const attachButton = document.getElementById("attach-button");
      const attachMenu = document.getElementById("attach-menu");
      const attachmentPreview = document.getElementById("composer-attachments");
      const lightbox = document.getElementById("image-lightbox");
      const lightboxImage = document.getElementById("image-lightbox-image");
      const lightboxClose = document.getElementById("image-lightbox-close");
      const commandMenu = document.getElementById("command-menu");
      if (lightbox) lightbox.hidden = true;
      const contextUsage = document.getElementById("context-usage");
      const contextRing = document.getElementById("context-ring");
      const thinkingButton = document.getElementById("thinking-mode-toggle");

      let activeController = null;
      let isRecording = false;
      let allMessages = [];
      let visibleCount = 200;
      let turns = [];
      let liveTurn = null;
      const approvalWatchers = new Map();
      let pendingApprovalTimer = null;
      const steerQueue = [];
      let liveTurnElement = null;
      let liveRenderPending = null;
      let followConversation = true;
      let lastRenderedCharacter = null;
      const FOLLOW_THRESHOLD = 24;
      let pendingImages = [];
      let pendingFiles = [];
      let pendingVideos = [];
      let commands = [];

      void ctx.api
        .fetchJson("/api/commands")
        .then((payload) => {
          commands = Array.isArray(payload?.commands) ? payload.commands : [];
        })
        .catch(() => {});

      function parseCommandText(text) {
        const trimmed = String(text ?? "").trim();
        if (!trimmed.startsWith("/")) return null;
        const body = trimmed.slice(1).trim();
        if (body.length === 0) return null;
        const [name, ...args] = body.split(/\s+/);
        if (!/^[a-z][a-z0-9-]*$/i.test(name)) return null;
        return { name: name.toLowerCase(), args, raw: trimmed };
      }

      function matchingCommands(prefix) {
        const query = String(prefix ?? "").toLowerCase();
        return commands.filter((command) => command.name.startsWith(query));
      }

      function hideCommandMenu() {
        if (!commandMenu) return;
        commandMenu.hidden = true;
        commandMenu.textContent = "";
      }

      function renderCommandMenu(prefix) {
        if (!commandMenu) return [];
        const matches = matchingCommands(prefix);
        commandMenu.textContent = "";
        if (matches.length === 0) {
          hideCommandMenu();
          return [];
        }
        commandMenu.hidden = false;
        for (const command of matches) {
          const item = document.createElement("button");
          item.type = "button";
          item.className = "command-item";
          item.textContent = `/${command.name} — ${command.description}`;
          item.addEventListener("click", () => {
            input.value = `/${command.name} `;
            hideCommandMenu();
            input.focus?.();
          });
          commandMenu.append(item);
        }
        return matches;
      }

      async function runCommand(raw) {
        const command = typeof raw === "string" ? parseCommandText(raw) : raw;
        if (!command) return { ok: false, error: "不是命令" };
        hideCommandMenu();
        if (command.name === "help") {
          status.textContent = commands.map((item) => item.usage).join(" · ") || "没有命令";
          return { ok: true };
        }
        if (command.name === "clear") {
          input.value = "";
          resizeInput();
          status.textContent = "";
          return { ok: true };
        }
        if (command.name === "model") {
          if (!command.args[0]) {
            status.textContent = "用法：/model provider/ipu";
            return { ok: false, error: "缺少参数" };
          }
          if (ctx.state.current === null) {
            status.textContent = ctx.t("settingsFirst");
            return { ok: false, error: "没有选中角色" };
          }
          const [provider, ipu] = String(command.args[0]).split("/");
          if (!provider || !ipu) {
            status.textContent = "用法：/model provider/ipu";
            return { ok: false, error: "参数格式不对" };
          }
          try {
            await ctx.api.postJson(`/api/characters/${encodeURIComponent(ctx.state.current)}/runtime`, { provider, ipu }, "PUT");
            ctx.emit("runtime:changed", { name: ctx.state.current });
            status.textContent = `已切到 ${provider}/${ipu}`;
            return { ok: true };
          } catch (error) {
            status.textContent = String(error);
            return { ok: false, error: String(error) };
          }
        }
        if (command.name === "export") {
          if (ctx.state.current === null) {
            status.textContent = "先选一个角色";
            return { ok: false, error: "没有选中角色" };
          }
          const format = command.args[0] === "json" ? "json" : "markdown";
          const url = `/api/characters/${encodeURIComponent(ctx.state.current)}/export?format=${format}`;
          if (typeof document.createElement === "function") {
            const link = document.createElement("a");
            link.href = url;
            link.download = "";
            link.click?.();
          }
          status.textContent = `已导出 ${format}`;
          return { ok: true };
        }
        if (command.name === "skill") {
          const name = command.args[0];
          if (!name) {
            status.textContent = "用法：/skill <name>";
            return { ok: false, error: "缺少技能名" };
          }
          try {
            const payload = await ctx.api.fetchJson(`/api/skills/${encodeURIComponent(name)}`);
            const body = payload.skill?.body ?? "";
            if (body.length === 0) throw new Error("技能内容为空");
            input.value = body;
            resizeInput();
            status.textContent = `已加载技能 ${name}`;
            return { ok: true };
          } catch (error) {
            status.textContent = String(error);
            return { ok: false, error: String(error) };
          }
        }
        status.textContent = `未知命令：/${command.name}`;
        return { ok: false, error: "未知命令" };
      }

      // ── @file / @角色 引用 ─────────────────────────────────────
      const referenceMenu = document.getElementById("reference-menu");
      let referenceSeq = 0;

      function hideReferenceMenu() {
        if (!referenceMenu) return;
        referenceMenu.hidden = true;
        referenceMenu.textContent = "";
      }

      function referenceTokenBeforeCaret() {
        const caret = typeof input.selectionStart === "number" ? input.selectionStart : input.value.length;
        const before = input.value.slice(0, caret);
        const match = /@([^\s@]*)$/.exec(before);
        if (!match) return null;
        return { prefix: match[1], start: match.index, caret };
      }

      async function previewReferences(prefix) {
        const seq = ++referenceSeq;
        let payload;
        try {
          payload = await ctx.api.fetchJson(`/api/references?q=${encodeURIComponent(prefix ?? "")}`);
        } catch {
          hideReferenceMenu();
          return [];
        }
        if (seq !== referenceSeq) return [];
        const items = (payload.references ?? []).slice(0, 20);
        if (!referenceMenu) return items;
        referenceMenu.textContent = "";
        if (items.length === 0) {
          hideReferenceMenu();
          return [];
        }
        referenceMenu.hidden = false;
        for (const item of items) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "command-item";
            button.textContent = `${item.kind === "character" ? "@" : "📄 "}${item.label}`;
          button.addEventListener("click", () => {
            const token = referenceTokenBeforeCaret();
          const insert = `@${item.kind === "character" ? "character" : "file"}:${item.value} `;
            if (token) {
              input.value = `${input.value.slice(0, token.start)}${insert}${input.value.slice(token.caret)}`;
            } else {
              input.value += insert;
            }
            hideReferenceMenu();
            input.focus?.();
          });
          referenceMenu.append(button);
        }
        return items;
      }

      async function refreshReferenceMenu() {
        const token = referenceTokenBeforeCaret();
        if (!token) {
          hideReferenceMenu();
          return;
        }
        await previewReferences(token.prefix);
      }

      function openImage(source) {
        if (!lightbox || !lightboxImage) return;
        lightboxImage.src = source;
        lightbox.hidden = false;
      }

      function closeImage() {
        if (!lightbox) return;
        lightbox.hidden = true;
        if (lightboxImage) lightboxImage.removeAttribute("src");
      }
      let contextLimit = null;
      let remoteRunning = false;

      function syncStopButton() {
        if (!stopButton) return;
        stopButton.hidden = !(activeController || remoteRunning);
      }
      const THINKING_MODES = ["hidden", "final", "compact", "standard", "full"];
      const THINKING_LABEL_KEYS = {
        hidden: "thinkingModeHidden",
        final: "thinkingModeFinal",
        compact: "thinkingModeCompact",
        standard: "thinkingModeStandard",
        full: "thinkingModeFull",
      };
      let thinkingMode = (() => {
        const stored = window.localStorage.getItem("jardias3_thinking_mode");
        if (stored === "collapsed") return "standard";
        if (stored === "expanded") return "full";
        return THINKING_MODES.includes(stored) ? stored : "compact";
      })();

      function thinkingLabel() {
        const key = THINKING_LABEL_KEYS[thinkingMode] ?? "thinkingModeCompact";
        if (thinkingButton) thinkingButton.textContent = ctx.t("thinkingToggle", undefined, { mode: ctx.t(key) });
      }

      function formatTokenCount(value) {
        return typeof value === "number" && Number.isFinite(value)
          ? value.toLocaleString("en-US")
          : String(value);
      }

      /** 顶栏用 k 作单位；不够 1k 就原样显示。 */
      function formatTokenK(value) {
        if (typeof value !== "number" || !Number.isFinite(value)) return String(value);
        return value >= 1000 ? `${Math.floor(value / 1000)}k` : String(value);
      }

      function updateContextUsage(used, cached) {
        if (!contextUsage) return;
        if (typeof used !== "number" || used <= 0) {
          contextUsage.hidden = true;
          if (contextRing) contextRing.hidden = true;
          return;
        }
        contextUsage.hidden = false;
        // 上下文占用看"最后一次请求的输入 token"；累计值会把同一段历史重复计，不能拿来算占比。
        const label = contextLimit
          ? ctx.t("contextUsage", undefined, { used: formatTokenK(used), limit: formatTokenK(contextLimit) })
          : ctx.t("contextUsageUnknown", undefined, { used: formatTokenK(used) });
        const percent = contextLimit ? Math.min(100, Math.round((used / contextLimit) * 100)) : null;
        // 悬停给到个位：精确 token、百分比、缓存命中量。
        const cachedTokens = typeof cached === "number" && cached > 0 ? Math.min(cached, used) : 0;
        const exact = contextLimit
          ? `${formatTokenCount(used)} / ${formatTokenCount(contextLimit)} 智点`
          : `${formatTokenCount(used)} 智点`;
        const tip = [
          label,
          exact,
          ...(percent === null ? [] : [`${percent}%`]),
          ...(cachedTokens > 0
            ? [
                `本次请求缓存命中 ${formatTokenCount(cachedTokens)}（${Math.round((cachedTokens / used) * 100)}%）`,
                `本次新增输入 ${formatTokenCount(used - cachedTokens)} 智点`,
                "绿色 = 缓存命中，深色 = 新增输入",
              ]
            : ["本次请求全部是新增输入"]),
        ].join(" · ");
        contextUsage.textContent = label;
        contextUsage.title = tip;
        if (contextRing) {
          contextRing.hidden = percent === null;
          if (percent !== null) {
            contextRing.title = tip;
            if (contextRing.style && contextRing.style.setProperty) {
              contextRing.style.setProperty("--context-fill", `${percent}%`);
              const cachedPercent = cachedTokens > 0 ? Math.min(percent, (cachedTokens / used) * percent) : 0;
              contextRing.style.setProperty("--context-cached", `${cachedPercent}%`);
            }
          }
        }
      }

      async function refreshRuntimeLimit() {
        const name = ctx.state.current;
        if (!name) return;
        try {
          const payload = await ctx.api.fetchJson(`/api/characters/${encodeURIComponent(name)}/runtime`);
          contextLimit = payload.runtime?.contextTokens ?? payload.contextTokens ?? null;
          remoteRunning = payload.running === true;
          syncStopButton();
        } catch {
          contextLimit = null;
          remoteRunning = false;
          syncStopButton();
        }
      }

      const assistantName = () => ctx.state.current ?? ctx.t("assistantFallback");
      const initialOf = (name) => (name.length > 0 ? name.slice(0, 1) : ctx.t("avatarFallback"));
      const renderedIds = new Set();

      // ── 归一化：消息 → Turn ─────────────────────────────────────
      function isScheduleTrigger(text) {
        return /^【时策任务触发/.test(String(text ?? "").trim());
      }

      function parseIncoming(text) {
        const match = /^\[来自\s+(.+?)\s+的消息\]\s*([\s\S]*)$/.exec(String(text ?? ""));
        return match ? { name: match[1], text: match[2] } : null;
      }

      function parseSendCall(call) {
        try {
          const args = JSON.parse(call.arguments ?? "{}");
          return { target: String(args.target ?? ""), message: String(args.message ?? "") };
        } catch {
          return null;
        }
      }

      function parseSendReply(text) {
        const match = /\[来自\s+(.+?)\s+的回复\]\s*([\s\S]*)$/.exec(String(text ?? ""));
        return match ? { name: match[1], text: match[2].trim() } : null;
      }

      function buildTurns(messages) {
        const built = [];
        let current = null;
        const ensure = () => {
          if (!current) {
            current = { key: `turn-${built.length}`, user: [], parts: [] };
            built.push(current);
          }
          return current;
        };
        const pushProcess = (turn, entry) => {
          const last = turn.parts[turn.parts.length - 1];
          if (last && last.type === "process") last.entries.push(entry);
          else turn.parts.push({ type: "process", entries: [entry] });
          return entry;
        };
        const pushResponse = (turn, entry) => {
          turn.parts.push({ type: "response", entry });
        };
        for (const message of messages) {
          const text = String(message.text ?? "");
          if (message.id !== undefined) renderedIds.add(message.id);
          // 审批回执只进模型上下文，不在聊天界面显示。
          if (message.hidden === true) continue;
          if (message.role === "user") {
            if (isScheduleTrigger(text)) {
              pushProcess(ensure(), { type: "system", text, time: message.time });
              continue;
            }
            const incoming = parseIncoming(text);
            if (incoming) {
              pushResponse(ensure(), { type: "other", name: incoming.name, text: incoming.text, time: message.time, id: message.id, attachments: message.attachments });
              continue;
            }
            // 外部来源（DSH 等）按跨角色消息呈现：右侧、来源名、独立气泡，
            // 不占“用户”位置，也不显示用户头像。
            if (message.source) {
              pushResponse(ensure(), {
                type: "other",
                name: message.source,
                text,
                time: message.time,
                id: message.id,
                attachments: message.attachments,
              });
              continue;
            }
            current = { key: `turn-${built.length}`, user: [message], parts: [] };
            built.push(current);
            continue;
          }
          if (message.role === "system_trigger") {
            pushProcess(ensure(), { type: "system", text, time: message.time });
            continue;
          }
          if (message.role === "assistant") {
            const turn = ensure();
            const reasoning = typeof message.reasoning === "string" ? message.reasoning.trim() : "";
            if (reasoning.length > 0) {
              const duplicate = turn.parts.some(
                (part) => part.type === "process" && part.entries.some((entry) => entry.type === "reasoning" && entry.text === reasoning),
              );
              if (!duplicate) pushProcess(turn, { type: "reasoning", text: reasoning });
            }
            // 服务端搜索落历史后回看：刷新页面仍能看到检索词与结果链接。
            const searches = Array.isArray(message.serverSearches) ? message.serverSearches : [];
            if (searches.length > 0) {
              pushProcess(turn, { type: "search", searches, time: message.time });
            }
            for (const call of Array.isArray(message.toolCalls) ? message.toolCalls : []) {
              if (call.name === "send_to_character") {
                const send = parseSendCall(call);
                if (send) {
                  pushProcess(turn, { type: "cross", target: send.target, message: send.message, time: message.time, usage: message.usage });
                  continue;
                }
              }
              pushProcess(turn, {
                type: "tool",
                name: call.name ?? ctx.t("toolFallback"),
                args: call.arguments ?? "",
                time: message.time,
                usage: message.usage,
                // 审批卡片的"为什么做"就用调用这次工具的那段说明文字。
                reason: text,
              });
            }
            if (text.trim().length > 0) {
              pushResponse(turn, { type: "assistant", text, time: message.time, id: message.id, usage: message.usage, attachments: message.attachments });
            }
            continue;
          }
          if (message.role === "tool") {
            const turn = ensure();
            const reply = parseSendReply(text);
            if (reply) {
              pushResponse(turn, { type: "other", name: reply.name, text: reply.text, time: message.time, id: message.id, attachments: message.attachments });
              continue;
            }
            let target = null;
            for (let index = turn.parts.length - 1; index >= 0 && !target; index -= 1) {
              const part = turn.parts[index];
              if (part.type !== "process") continue;
              for (let entryIndex = part.entries.length - 1; entryIndex >= 0; entryIndex -= 1) {
                const entry = part.entries[entryIndex];
                if (entry.type === "tool" && !entry.result) {
                  target = entry;
                  break;
                }
              }
            }
            if (target) target.result = text;
            else pushProcess(turn, { type: "tool", name: message.toolName ?? ctx.t("toolResultFallback"), args: "", result: text });
          }
        }
        return built;
      }
      // ── 渲染 ───────────────────────────────────────────────────
      function clearEmpty() {
        const empty = conversation.querySelector?.(".empty");
        if (empty) empty.remove();
      }

      /** 朗读：POST /api/tts 合成后播放；音频同时落在资料库。 */
      async function sendFeedback(messageId, value) {
        if (!ctx.state.current) return;
        try {
          await ctx.api.postJson(`/api/characters/${encodeURIComponent(ctx.state.current)}/feedback`, { messageId, value });
          status.textContent = value === "up" ? ctx.t("feedbackUp") : ctx.t("feedbackDown");
        } catch (error) {
          status.textContent = String(error);
        }
      }

      async function speakText(text, button) {
        if (button) button.disabled = true;
        try {
          const result = await ctx.api.postJson("/api/tts", { text: text.slice(0, 2000) });
          const url = result.url ?? result.dataUrl;
          if (!url) throw new Error(ctx.t("speechFailed"));
          if (typeof Audio === "function") {
            const audio = new Audio(url);
            await audio.play().catch(() => {});
          }
        } catch (error) {
          status.textContent = String(error);
        } finally {
          if (button) button.disabled = false;
        }
      }

      function messageRow(role, text, options) {
        const opts = options ?? {};
        const right = role === "user" || role === "other";
        const row = document.createElement("article");
        row.className = `msg role-${role} ${right ? "msg-right" : "msg-left"}`;
        if (opts.avatar === false) row.className += " msg-no-avatar";
        if (opts.id !== undefined) row.setAttribute("data-message-id", String(opts.id));
        const name = opts.name ?? (
          role === "user"
            ? (opts.source ? `${opts.source}（外部）` : ctx.t("you"))
            : assistantName()
        );
        const avatar = document.createElement("div");
        avatar.className = "msg-avatar";
        avatar.textContent = role === "user" ? ctx.t("userAvatar") : initialOf(name);
        const content = document.createElement("div");
        content.className = "msg-content";
        const meta = document.createElement("div");
        meta.className = "msg-meta";
        const label = document.createElement("span");
        label.className = "msg-name";
        label.textContent = name;
        const stamp = document.createElement("span");
        stamp.className = "msg-time";
        stamp.textContent = opts.time ?? "";
        meta.append(label, stamp);
        if (opts.id !== undefined && (role === "user" || role === "assistant")) {
          const edit = document.createElement("button");
          edit.type = "button";
          edit.className = "bubble-edit";
          edit.textContent = ctx.t("edit");
          edit.addEventListener("click", () => void editMessage(opts.id, text));
          meta.append(edit);
        }
        if (role === "assistant" && text.trim().length > 0) {
          const read = document.createElement("button");
          read.type = "button";
          read.className = "bubble-edit";
          read.textContent = ctx.t("readAloud");
          read.addEventListener("click", () => void speakText(text, read));
          meta.append(read);
        }
        if (role === "assistant" && opts.id !== undefined) {
          const continueButton = document.createElement("button");
          continueButton.type = "button";
          continueButton.className = "bubble-edit";
          continueButton.textContent = ctx.t("continueReply");
          continueButton.addEventListener("click", () => {
            input.value = ctx.t("continuePrompt");
            resizeInput();
            void sendMessage();
          });
          const up = document.createElement("button");
          up.type = "button";
          up.className = "bubble-edit";
          up.textContent = "👍";
          up.addEventListener("click", () => void sendFeedback(opts.id, "up"));
          const down = document.createElement("button");
          down.type = "button";
          down.className = "bubble-edit";
          down.textContent = "👎";
          down.addEventListener("click", () => void sendFeedback(opts.id, "down"));
          meta.append(continueButton, up, down);
        }
        const body = document.createElement("div");
        body.className = "bubble-body";
        const imageAttachments = (opts.attachments ?? []).filter(
          (attachment) => attachment.kind === "image" || String(attachment.mime ?? "").startsWith("image/"),
        );
        const videoAttachments = (opts.attachments ?? []).filter(
          (attachment) => attachment.kind === "video" || String(attachment.mime ?? "").startsWith("video/"),
        );
        const fileAttachments = (opts.attachments ?? []).filter(
          (attachment) =>
            attachment.kind !== "image" &&
            attachment.kind !== "video" &&
            !String(attachment.mime ?? "").startsWith("image/") &&
            !String(attachment.mime ?? "").startsWith("video/"),
        );
        const images = [
          ...(opts.images ?? []),
          ...imageAttachments.map((attachment) => `/api/library/${attachment.id}`),
        ];
        if (images.length > 0) {
          const grid = document.createElement("div");
          grid.className = "message-images";
          for (const source of images) {
            const link = document.createElement("a");
            link.href = source;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            const image = document.createElement("img");
            image.src = source;
            image.alt = ctx.t("attachmentImage");
            link.addEventListener("click", (event) => {
              event.preventDefault();
              openImage(source);
            });
            link.append(image);
            grid.append(link);
          }
          body.append(grid);
        }
        const videos = [
          ...(opts.videos ?? []),
          ...videoAttachments.map((attachment) => `/api/library/${attachment.id}`),
        ];
        if (videos.length > 0) {
          const grid = document.createElement("div");
          grid.className = "message-videos";
          for (const source of videos) {
            const video = document.createElement("video");
            video.src = source;
            video.controls = true;
            video.preload = "metadata";
            grid.append(video);
          }
          body.append(grid);
        }
        if (fileAttachments.length > 0) {
          const list = document.createElement("div");
          list.className = "message-files";
          for (const attachment of fileAttachments) {
            const link = document.createElement(attachment.id ? "a" : "span");
            if (attachment.id) {
              const office = /wordprocessingml|spreadsheetml|presentationml/.test(String(attachment.mime ?? ""));
              link.href = office ? `/api/office/${attachment.id}` : `/api/library/${attachment.id}`;
              link.target = "_blank";
              link.rel = "noopener noreferrer";
            }
            link.textContent = `${attachment.name ?? attachment.mime}${attachment.bytes ? `（${attachment.bytes} 字节）` : ""}`;
            list.append(link);
          }
          body.append(list);
        }
        const rendered = typeof opts.markdownState === "function"
          ? opts.markdownState(text)
          : window.JardiasMarkdown.render(text);
        for (const child of [...rendered.children]) body.append(child);
        if (opts.meta !== false) content.append(meta);
        content.append(body);
        if (opts.usage) {
          const usage = document.createElement("div");
          usage.className = "bubble-usage";
          usage.textContent = ctx.t("usageLine", undefined, {
            input: opts.usage.inputIcp,
            reasoning: opts.usage.reasoningIcp,
            answer: opts.usage.answerIcp,
            total: opts.usage.totalIcp,
          });
          content.append(usage);
        }
        if (opts.metrics) {
          const metrics = document.createElement("div");
          metrics.className = "bubble-metrics";
          metrics.textContent = ctx.t("metricsLine", undefined, {
            ttft: opts.metrics.firstTokenMilliseconds ?? "-",
            tps: opts.metrics.outputTokensPerSecond ?? "-",
            duration: ((opts.metrics.durationMilliseconds ?? 0) / 1000).toFixed(1),
          });
          content.append(metrics);
        }
        const actions = document.createElement("div");
        actions.className = "msg-actions";
        const copyPlain = document.createElement("button");
        copyPlain.type = "button";
        copyPlain.className = "copy-button";
        copyPlain.setAttribute("data-copy", "plain");
        copyPlain.textContent = ctx.t("copyPlain");
        copyPlain.title = ctx.t("copyPlainTitle");
        copyPlain.addEventListener("click", () => void copyMessage(markdownToPlain(text), ctx.t("plainText")));
        const copyMarkdown = document.createElement("button");
        copyMarkdown.type = "button";
        copyMarkdown.className = "copy-button";
        copyMarkdown.setAttribute("data-copy", "markdown");
        copyMarkdown.textContent = ctx.t("copyMarkdown");
        copyMarkdown.title = ctx.t("copyMarkdownTitle");
        copyMarkdown.addEventListener("click", () => void copyMessage(text, ctx.t("markdownFormat")));
        actions.append(copyPlain, copyMarkdown);
        content.append(actions);
        if (opts.avatar === false) row.append(content);
        else row.append(avatar, content);
        return row;
      }

      async function copyMessage(value, label) {
        try {
          await navigator.clipboard.writeText(value);
          ctx.setStatus(ctx.t("copied", undefined, { label }));
        } catch {
          ctx.setStatus(ctx.t("copyFailed"));
        }
      }

      /** Markdown → 纯文本：保留段落、列表、代码行的换行，去掉标记符号。 */
      function markdownToPlain(markdown) {
        const lines = String(markdown ?? "").split(/\r?\n/);
        const output = [];
        let inCode = false;
        for (const line of lines) {
          if (/^\s*```/.test(line)) {
            inCode = !inCode;
            continue;
          }
          if (inCode) {
            output.push(line);
            continue;
          }
          let next = line
            .replace(/^#{1,6}\s+/, "")
            .replace(/^\s*>\s?/, "")
            .replace(/^\s*[-*]\s+/, "- ")
            .replace(/^\s*(\d+)\.\s+/, "$1. ");
          next = next
            .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
            .replace(/`([^`]+)`/g, "$1")
            .replace(/\*\*([^*]+)\*\*/g, "$1")
            .replace(/\*([^*]+)\*/g, "$1")
            .replace(/~~([^~]+)~~/g, "$1");
          output.push(next);
        }
        return output.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      }

      function reasoningBlock(text, streaming = false) {
        if (thinkingMode === "hidden" || thinkingMode === "final") return null;
        const card = document.createElement("details");
        card.className = "reasoning-card";
        // 流式思考先完整展开；这一段结束后再交给“折叠”状态。
        card.open = streaming || thinkingMode === "full";
        const head = document.createElement("summary");
        head.textContent = ctx.t("thinking");
        const pre = document.createElement("pre");
        pre.textContent = text;
        card.append(head, pre);
        const translate = document.createElement("button");
        translate.type = "button";
        translate.className = "bubble-edit";
        translate.textContent = ctx.t("translateThinking");
        translate.addEventListener("click", async () => {
          translate.disabled = true;
          try {
            const result = await ctx.api.postJson("/api/translate", { text });
            const translated = document.createElement("pre");
            translated.className = "reasoning-translated";
            translated.textContent = result.text ?? "";
            card.append(translated);
          } catch (error) {
            status.textContent = String(error);
          } finally {
            translate.disabled = false;
          }
        });
        card.append(translate);
        return card;
      }

      function toolBlock(entry) {
        const card = document.createElement("details");
        card.className = "tool-card";
        const isApproval = entry.result !== undefined && approvalIdsIn(entry.result).length > 0;
        if (entry.result !== undefined && !isApproval) {
          const ok = !/^(\[ERR\]|\[Error\])/.test(entry.result.trim());
          card.className += ok ? " ok" : " err";
          if (!ok) card.open = true;
        }
        const head = document.createElement("summary");
        head.textContent = ctx.t("toolCallLabel", undefined, { name: entry.name });
        if (entry.time) {
          const stamp = document.createElement("span");
          stamp.className = "card-time";
          stamp.textContent = entry.time;
          head.append(stamp);
        }
        const args = document.createElement("pre");
        args.className = "tool-args";
        args.textContent = formatToolArgs(entry.args);
        card.append(head, args);
        if (entry.result !== undefined) {
          const result = document.createElement("pre");
          result.className = "tool-result";
          result.textContent = entry.result;
          if (String(entry.name ?? "").startsWith("spawn_subagent")) {
            // 子代理结果嵌一层，和父工具卡区分开。
            const nested = document.createElement("details");
            nested.className = "tool-card nested";
            const nestedHead = document.createElement("summary");
            nestedHead.textContent = ctx.t("subagentResult");
            nested.append(nestedHead, result);
            card.append(nested);
          } else {
            card.append(result);
          }
        }
        return card;
      }

      function crossBlock(entry) {
        const line = document.createElement("div");
        line.className = "cross-line";
        const tool = document.createElement("div");
        tool.className = "cross-tool";
        tool.textContent = ctx.t("toolCallLabel", undefined, { name: "send_to_character" });
        if (entry.time) {
          const stamp = document.createElement("span");
          stamp.className = "card-time";
          stamp.textContent = entry.time;
          tool.append(stamp);
        }
        const head = document.createElement("div");
        head.className = "cross-head";
        head.textContent = ctx.t("toCharacter", undefined, { name: entry.target });
        const body = document.createElement("p");
        body.textContent = entry.message;
        line.append(tool, head, body);
        return line;
      }

      // ── 行内审批卡片 ──────────────────────────────────────────
      // 审批就在它对应的工具调用下面解决：要做什么、为什么、涉及哪些目录、
      // 范围预估、批准/驳回，以及一段会回传给角色的文字。
      const APPROVAL_ID_PATTERN = /approval-\d+/g;
      let approvalCache = null;
      let approvalCacheAt = 0;
      let floatingApprovalCard = null;

      function approvalIdsIn(text) {
        return String(text ?? "").match(APPROVAL_ID_PATTERN) ?? [];
      }

      async function approvalsSnapshot(force = false) {
        if (!force && approvalCache && Date.now() - approvalCacheAt < 1500) return approvalCache;
        try {
          const payload = await ctx.api.fetchJson("/api/approvals");
          approvalCache = Array.isArray(payload.approvals) ? payload.approvals : [];
          approvalCacheAt = Date.now();
        } catch {
          approvalCache = approvalCache ?? [];
        }
        return approvalCache;
      }

      function approvalActionKey(toolName) {
        const name = String(toolName ?? "");
    if (/^(write_file|patch_file|format_file|restore_file)$/.test(name)) return "actionWrite";
        if (/^git_/.test(name)) return "actionGit";
    if (/^(execute_command|job_start|typecheck|run_tests)$/.test(name)) return "actionExec";
        if (/^plugin_/.test(name)) return "actionPlugin";
        if (/^(image_|video_|voice_|tts|asr)/.test(name)) return "actionMedia";
        if (name === "request_escalation") return "actionEscalate";
        return "actionOther";
      }

      function summaryFromResult(text, id) {
        const match = new RegExp(`${id}[：:]\\s*([^\\n]+)`).exec(String(text ?? ""));
        return match ? match[1].trim() : "";
      }

      /**
       * 审批 id 每次重启都从 1 重排，旧历史里的 approval-1 不能去认领新进程里的 approval-1。
       * 用提交时间和工具调用时间对一下，差太远就当旧记录不存在（卡片显示"状态未知"）。
       */
      function sameApprovalSession(record, entry) {
        if (!record) return false;
        const submitted = Date.parse(String(record.createdAt ?? "").replace(" ", "T"));
        const called = Date.parse(String(entry?.time ?? "").replace(" ", "T"));
        if (!Number.isFinite(submitted) || !Number.isFinite(called)) return true;
        return Math.abs(submitted - called) <= 120_000;
      }

      /** 只是"审批卡已弹出/已提交，等你批准"这类回执：审批卡已经说明一切，不再占一条消息。 */
      function isApprovalAcknowledgement(text) {
        const value = String(text ?? "").trim();
        if (value.length === 0) return false;
        if (!/approval-\d+|审批|批准/.test(value)) return false;
        return /(审批卡|审批请求|审批项).{0,16}(弹出|提交|排队)|已(经)?提交.{0,12}审批|等待.{0,8}(批准|审批)|本轮.{0,8}(停在|结束)|等你.{0,10}(选择|批准)/.test(value);
      }

      function dirsOf(paths) {
        const dirs = new Set();
        for (const raw of paths) {
          const path = raw.replace(/[。，,;）)\]}]+$/, "");
          const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
          if (cut > 2) dirs.add(path.slice(0, cut));
        }
        return [...dirs];
      }

      function pathsFrom(entry, summary) {
        const source = `${summary ?? ""}\n${entry?.args ?? ""}`;
        const matches = source.match(/[A-Za-z]:\\[^\s"'，,；;）)\]}]+/g) ?? [];
        try {
          const parsed = JSON.parse(String(entry?.args ?? "{}"));
          for (const [key, value] of Object.entries(parsed)) {
            if (typeof value !== "string") continue;
            if (key === "_why") continue;
            if (/^(path|file|module|dir|directory|target)$/i.test(key) || value.includes("/") || value.includes("\\")) {
              matches.push(value);
            }
          }
        } catch {
          // 参数不是 JSON 就用摘要里的绝对路径。
        }
        const filtered = matches
          .map((item) => item.replace(/[。，,;）)\]}]+$/, ""))
          .filter((item) => item.length > 3 && !item.startsWith("\\\\"));
        return [...new Set(filtered)];
      }

      function approvalCard(ids, entries) {
        const card = document.createElement("section");
        card.className = "approval-card";
        card.dataset.approvalIds = ids.join(",");

        const entryById = new Map();
        for (const entry of entries) {
          if (entry.approvalId) entryById.set(entry.approvalId, entry);
          for (const id of approvalIdsIn(entry.result)) {
            if (!entryById.has(id)) entryById.set(id, entry);
          }
        }

        const header = document.createElement("div");
        header.className = "approval-card-head";
        const title = document.createElement("strong");
        title.textContent = ctx.t("approvalInlineTitle");
        const approvalCharacter = entries.find((entry) => entry.characterName)?.characterName;
        if (approvalCharacter && approvalCharacter !== ctx.state.current) {
          title.textContent += ` · ${approvalCharacter}`;
        }
        const state = document.createElement("span");
        state.className = "approval-card-state";
        state.textContent = ctx.t("approvalInlinePending");
        header.append(title, state);

        const why = document.createElement("p");
        why.className = "approval-card-why";
        // 优先用工具参数里的 `_why`（模型只发工具调用时也有解释）；旧回合退回正文。
        const whyFromArgs = (entry) => {
          try {
            const parsed = typeof entry?.args === "object" && entry.args !== null
              ? entry.args
              : JSON.parse(String(entry?.args ?? "{}"));
            return typeof parsed?._why === "string" ? parsed._why.trim() : "";
          } catch {
            return "";
          }
        };
        const explicitWhy = [...entries]
          .reverse()
          .map(whyFromArgs)
          .find((text) => text.length > 0) ?? "";
        const fallbackReason = [...entries]
          .reverse()
          .map((entry) => String(entry.approvalRecord?.reason ?? entry.reason ?? "").trim())
          .find((text) => text.length > 0) ?? "";
        const reason = explicitWhy || fallbackReason;
        // 审批卡是纯文本渲染，把模型的 Markdown 标记去掉，读起来干净一点。
        const cleanReason = reason.replace(/\*\*/g, "").replace(/`/g, "").slice(0, 400);
        why.textContent = `${ctx.t("approvalWhy")}：${cleanReason.length > 0 ? cleanReason : ctx.t("approvalReasonNone")}`;

        const scope = document.createElement("p");
        scope.className = "approval-card-scope";
        const ops = document.createElement("ul");
        ops.className = "approval-card-ops";
        const dirsLine = document.createElement("p");
        dirsLine.className = "approval-card-dirs";

        const reply = document.createElement("textarea");
        reply.rows = 2;
        reply.className = "approval-card-reply";
        reply.placeholder = ctx.t("approvalReplyPlaceholder");

        const actions = document.createElement("div");
        actions.className = "approval-card-actions";
        const approve = document.createElement("button");
        approve.type = "button";
        approve.className = "approval-card-approve";
        approve.textContent = ctx.t("approveAll");
        const reject = document.createElement("button");
        reject.type = "button";
        reject.className = "approval-card-reject";
        reject.textContent = ctx.t("rejectAll");
        actions.append(approve, reject);

        const resultLine = document.createElement("p");
        resultLine.className = "approval-card-result";

        card.append(header, why, scope, ops, dirsLine, reply, actions, resultLine);

        let current = ids.map((id) => ({
          id,
          entry: entryById.get(id),
          summary: summaryFromResult(entryById.get(id)?.result, id)
            || entryById.get(id)?.approvalRecord?.summary
            || "",
          record: null,
        }));

        function paint() {
          ops.textContent = "";
          const dirs = new Set();
          let commands = 0;
          for (const item of current) {
            const toolName = item.record?.toolName ?? item.entry?.name ?? ctx.t("toolFallback");
            const summary = item.record?.summary ?? item.summary ?? "";
            if (/^(execute_command|job_start)$/.test(toolName)) commands += 1;
            for (const dir of dirsOf(pathsFrom(item.entry, summary))) dirs.add(dir);
            const li = document.createElement("li");
            const tag = document.createElement("span");
            tag.className = "approval-op-tag";
            tag.textContent = ctx.t(approvalActionKey(toolName));
            const text = document.createElement("span");
            text.textContent = summary || toolName;
            li.append(tag, text);
            ops.append(li);
          }
          const scopeParts = [
            ctx.t("approvalOpsCount", undefined, { n: current.length }),
            ...(dirs.size > 0 ? [ctx.t("approvalDirsCount", undefined, { n: dirs.size })] : []),
            ...(commands > 0 ? [ctx.t("approvalCommandsCount", undefined, { n: commands })] : []),
          ];
          scope.textContent = `${ctx.t("approvalScope")}：${scopeParts.join(" · ")}`;
          dirsLine.textContent = dirs.size > 0 ? `${ctx.t("approvalDirsLabel")}：${[...dirs].join("、")}` : "";
          dirsLine.hidden = dirs.size === 0;
        }

        async function hydrate() {
          paint();
          const snapshot = await approvalsSnapshot();
          const records = new Map(snapshot.map((record) => [record.id, record]));
          current = current.map((item) => {
            const record = records.get(item.id);
            return { ...item, record: record && sameApprovalSession(record, item.entry) ? record : null };
          });
          paint();
          // 历史里引用的审批在服务重启后就不存在了；这种卡片没有可执行动作，不渲染。
          if (!current.some((item) => item.record)) {
            card.remove?.();
            return;
          }
          const pendingIds = current.filter((item) => item.record?.status === "pending").map((item) => item.id);
          const statuses = new Set(current.map((item) => item.record?.status).filter(Boolean));
          if (pendingIds.length > 0) {
            state.textContent = ctx.t("approvalInlinePending");
            card.className = "approval-card pending";
            if (card.dataset?.floating !== "true") {
              // live 卡已经接管这个 pending，全局兜底卡必须让位。
              if (floatingApprovalCard && floatingApprovalCard !== card) {
                floatingApprovalCard.remove?.();
                floatingApprovalCard = null;
              }
              for (const node of conversation.querySelectorAll?.('.approval-card[data-floating="true"]') ?? []) {
                if (node !== card) node.remove?.();
              }
            }
            approve.hidden = false;
            reject.hidden = false;
            reply.hidden = false;
            actions.hidden = false;
          } else {
            card.className = "approval-card";
            approve.hidden = true;
            reject.hidden = true;
            reply.hidden = true;
            actions.hidden = true;
            state.textContent = statuses.has("approved")
              ? ctx.t("approvalInlineApproved")
              : statuses.has("rejected")
                ? ctx.t("approvalInlineRejected")
                : statuses.has("cancelled")
                  ? ctx.t("approvalInlineCancelled") ?? "已取消"
                : ctx.t("approvalInlineUnknown");
            const resultText = current
              .map((item) => item.record?.result?.text)
              .filter((text) => typeof text === "string" && text.trim().length > 0)
              .join("\n");
            resultLine.textContent = resultText
              ? `审批结果：${resultText.slice(0, 500)}`
              : "";
          }

          async function decide(action) {
            const idsToDecide = current.filter((item) => item.record?.status === "pending").map((item) => item.id);
            if (idsToDecide.length === 0) return;
            const note = reply.value.trim();
            approve.disabled = true;
            reject.disabled = true;
            state.textContent = ctx.t("approvalInlineWorking");
            try {
              await ctx.api.postJson("/api/approvals/bulk", {
                ids: idsToDecide,
                action,
                approver: "user",
                note,
              });
              approvalCache = null;
              state.textContent = action === "approve" ? ctx.t("approvalInlineApproved") : ctx.t("approvalInlineRejected");
              state.className = `approval-card-state ${action === "approve" ? "approved" : "rejected"}`;
              card.className = "approval-card";
              actions.hidden = true;
              reply.hidden = true;
              resultLine.textContent = note.length > 0 ? `${ctx.t("approvalNoteSent")}：${note}` : "";
              ctx.emit("approvals:refresh");
            } catch (error) {
              state.textContent = String(error);
              approve.disabled = false;
              reject.disabled = false;
            }
          }

          approve.addEventListener("click", () => void decide("approve"));
          reject.addEventListener("click", () => void decide("reject"));
        }

        card.__hydrate = hydrate;
        void hydrate();
        return card;
      }

      function usageLine(usage) {
        const line = document.createElement("div");
        line.className = "process-usage";
        line.textContent = ctx.t("processUsage", undefined, {
          input: usage.inputIcp,
          reasoning: usage.reasoningIcp,
          answer: usage.answerIcp,
          total: usage.totalIcp,
        });
        return line;
      }

      function systemBlock(entry) {
        const line = document.createElement("div");
        line.className = "system-line";
        const firstLine = String(entry.text ?? "").split("\n")[0];
        const title = document.createElement("span");
        title.className = "system-line-title";
        title.textContent = firstLine.length > 120 ? `${firstLine.slice(0, 120)}…` : firstLine;
        line.append(title);
        if (String(entry.text ?? "").length > firstLine.length) {
          const details = document.createElement("details");
          details.className = "system-line-details";
          const head = document.createElement("summary");
        head.textContent = ctx.t("details");
          const pre = document.createElement("pre");
          pre.textContent = entry.text;
          details.append(head, pre);
          line.append(details);
        }
        return line;
      }

      /** 服务端搜索：检索词 + 结果链接；模型在供应商侧完成检索，这里只展示。 */
      function searchBlock(entry) {
        const details = document.createElement("details");
        details.className = "tool-block search-block";
        details.open = true;
        const summary = document.createElement("summary");
        summary.textContent = ctx.t("searchCardTitle");
        const body = document.createElement("div");
        body.className = "tool-block-body";
        for (const search of entry.searches ?? []) {
          const line = document.createElement("p");
          line.textContent = `${ctx.t("searchQuery")}：${search.query || "（未提供检索词）"}`;
          body.append(line);
          const list = document.createElement("ul");
          for (const result of search.results ?? []) {
            const item = document.createElement("li");
            if (result.url) {
              const link = document.createElement("a");
              link.href = result.url;
              link.textContent = result.title ?? result.url;
              link.target = "_blank";
              link.rel = "noopener noreferrer";
              item.append(link);
            } else {
              item.textContent = result.title ?? "（无链接）";
            }
            list.append(item);
          }
          if (list.children.length > 0) body.append(list);
        }
        details.append(summary, body);
        return details;
      }

      function findAskEntry(id) {
        if (!liveTurn) return null;
        for (const part of liveTurn.parts) {
          if (part.type !== "process") continue;
          for (const entry of part.entries) {
            if (entry.type === "ask" && entry.id === id) return entry;
          }
        }

        return null;
      }

      /** 提问卡：选项按钮 / 多选 / 自由输入，回答回 POST /api/questions/:id。 */
      function askBlock(entry) {
        const box = document.createElement("div");
        box.className = "ask-block";
        const title = document.createElement("p");
        title.className = "ask-question";
        title.textContent = entry.question;
        box.append(title);
        const status = document.createElement("p");
        status.className = "stats";
        const selected = new Set();
        let input = null;
        function submit(answer) {
          if (entry.answered) return;
          entry.answered = true;
          void fetch(`/api/questions/${encodeURIComponent(entry.id)}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ answer }),
          }).then(async (response) => {
            if (!response.ok) {
              entry.answered = false;
              status.textContent = `${ctx.t("askExpired")}（HTTP ${response.status}）`;
              return;
            }
            entry.answer = answer;
            status.textContent = `${ctx.t("askAnswered")}：${answer}`;
          }).catch((error) => {
            entry.answered = false;
            status.textContent = String(error);
          });
        }
        if (Array.isArray(entry.options) && entry.options.length > 0) {
          const list = document.createElement("div");
          list.className = "ask-options";
          for (const option of entry.options) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = option;
            button.addEventListener("click", () => {
              if (entry.multiple) {
                if (selected.has(option)) selected.delete(option);
                else selected.add(option);
                button.classList.toggle("selected", selected.has(option));
                status.textContent = `${ctx.t("askSelected")}：${[...selected].join("、")}`;
                return;
              }
              submit(option);
            });
            list.append(button);
          }
          box.append(list);
          if (entry.multiple) {
            const confirm = document.createElement("button");
            confirm.type = "button";
            confirm.textContent = ctx.t("askSubmit");
            confirm.addEventListener("click", () => {
              const answer = [...selected].join("、");
              if (answer.length > 0) submit(answer);
            });
            box.append(confirm);
          }
        }
        input = document.createElement("input");
        input.type = "text";
        input.placeholder = ctx.t("askPlaceholder");
        const send = document.createElement("button");
        send.type = "button";
        send.textContent = ctx.t("askSubmit");
        send.addEventListener("click", () => {
          const answer = input.value.trim();
          if (answer.length > 0) submit(answer);
        });
        box.append(input, send);
        if (entry.answer) status.textContent = `${ctx.t("askAnswered")}：${entry.answer}`;
        box.append(status);
        return box;
      }

      /** 交付物卡：标题 + 类型 + 下载。 */
      function deliverableBlock(entry) {
        const box = document.createElement("div");
        box.className = "deliverable-block";
        const title = document.createElement("p");
        title.className = "deliverable-title";
        title.textContent = `${ctx.t("deliverableTitle")}：${entry.title}`;
        const link = document.createElement("a");
        link.href = `/api/deliverables/${encodeURIComponent(entry.id)}/download`;
        link.textContent = ctx.t("downloadFile");
        const meta = document.createElement("p");
        meta.className = "stats";
        meta.textContent = `${entry.deliverableKind ?? entry.kind} · ${entry.path ?? entry.libraryId ?? ""}`;
        box.append(title, meta, link);
        return box;
      }

      function processBlock(entries) {
        if (entries.length === 0) return null;
        // 审批工具由独立审批卡呈现，不能计入“工具 N 次”，否则会出现空过程卡。
        const visibleEntries = entries.filter((entry) =>
          !(entry.type === "tool" &&
            (entry.approvalId || (entry.result !== undefined && approvalIdsIn(entry.result).length > 0)))
        );
        if (visibleEntries.length === 0) return null;
        // "只看最终答案"时过程整体隐藏；审批卡由调用方在过程之后单独挂出来。
        if (thinkingMode === "final") return null;
        const details = document.createElement("details");
        details.className = "turn-process";
        details.open = true;
        const reasoningCount = visibleEntries.filter((entry) => entry.type === "reasoning").length;
        const toolCount = visibleEntries.filter((entry) => entry.type === "tool" || entry.type === "cross").length;
        const searchCount = visibleEntries.filter((entry) => entry.type === "search").length;
        const head = document.createElement("summary");
        const parts = [];
        if (reasoningCount > 0) parts.push(ctx.t("reasoningCount", undefined, { n: reasoningCount }));
        if (toolCount > 0) parts.push(ctx.t("toolCount", undefined, { n: toolCount }));
        if (searchCount > 0) parts.push(ctx.t("searchCount", undefined, { n: searchCount }));
        head.textContent = ctx.t("processTitle", undefined, { parts: parts.join("，") });
        const body = document.createElement("div");
        body.className = "turn-process-body";
        for (const entry of visibleEntries) {
          if (entry.type === "reasoning") {
            const block = reasoningBlock(entry.text, entry.streaming === true);
            if (block) body.append(block);
          }
          else if (entry.type === "tool") {
            // 审批项由下面的审批卡完整呈现，不再重复一张工具卡。
            if (entry.approvalId || (entry.result !== undefined && approvalIdsIn(entry.result).length > 0)) continue;
            body.append(toolBlock(entry));
          }
          else if (entry.type === "cross") body.append(crossBlock(entry));
          else if (entry.type === "search") body.append(searchBlock(entry));
          else if (entry.type === "ask") body.append(askBlock(entry));
          else if (entry.type === "deliverable") body.append(deliverableBlock(entry));
          else if (entry.type === "system") body.append(systemBlock(entry));
        }
        const total = visibleEntries.reduce(
          (sum, entry) => {
            const usage = entry.usage ?? { inputIcp: 0, reasoningIcp: 0, answerIcp: 0, totalIcp: 0 };
            return {
              inputIcp: sum.inputIcp + usage.inputIcp,
              reasoningIcp: sum.reasoningIcp + usage.reasoningIcp,
              answerIcp: sum.answerIcp + usage.answerIcp,
              totalIcp: sum.totalIcp + usage.totalIcp,
            };
          },
          { inputIcp: 0, reasoningIcp: 0, answerIcp: 0, totalIcp: 0 },
        );
        if (body.children.length === 0 && total.totalIcp === 0) return null;
        if (total.totalIcp > 0) body.append(usageLine(total));
        details.append(head, body);
        return details;
      }

      function processRow(process, withAvatar = true, time = "", extras = []) {
        const row = document.createElement("article");
        row.className = "msg role-assistant msg-left process-msg";
        if (!withAvatar) row.className += " msg-no-avatar";
        const content = document.createElement("div");
        content.className = "msg-content";
        if (withAvatar) {
          const meta = document.createElement("div");
          meta.className = "msg-meta";
          const name = document.createElement("span");
          name.className = "msg-name";
          name.textContent = assistantName();
          const stamp = document.createElement("span");
          stamp.className = "msg-time";
          stamp.textContent = time || new Date().toLocaleString("zh-CN");
          meta.append(name, stamp);
          content.append(meta);
        }
        content.append(process, ...extras);
        if (withAvatar) {
          const avatar = document.createElement("div");
          avatar.className = "msg-avatar";
          avatar.textContent = initialOf(assistantName());
          row.append(avatar, content);
        } else {
          row.append(content);
        }
        return row;
      }

      function renderTurn(turn) {
        const section = document.createElement("section");
        section.className = "turn";
        section.dataset.turnKey = turn.key;
        // 顺序就是 parts 的顺序：前面已经渲染过的内容决定后面怎么显示，不做全量预扫描。
        const suppressedTexts = new Set();
        let sawApproval = false;
        let assistantAvatarShown = false;
        for (const message of turn.user) {
          section.append(messageRow("user", message.text, {
            id: message.id,
            time: message.time,
            attachments: message.attachments,
            images: message.images,
            videos: message.videos,
            source: message.source,
          }));
        }
        for (const part of turn.parts) {
          if (part.type === "process") {
            const process = processBlock(part.entries);
            let processRowNode = null;
            if (process) {
              const processTime = part.entries.find((entry) => entry.time)?.time ?? "";
              processRowNode = processRow(process, !assistantAvatarShown, processTime);
              section.append(processRowNode);
              assistantAvatarShown = true;
            }
            // 这一批工具调用产生的审批，紧跟在它自己的过程块后面（按实际批次顺序）。
            const partApprovalIds = [];
            for (const entry of part.entries) {
              if (entry.type !== "tool" || !entry.result) continue;
              for (const id of approvalIdsIn(entry.result)) {
                if (!partApprovalIds.includes(id)) partApprovalIds.push(id);
              }
            }
            for (const entry of part.entries) {
              if (entry.type === "tool" && entry.approvalId && !partApprovalIds.includes(entry.approvalId)) {
                partApprovalIds.push(entry.approvalId);
              }
            }
            if (partApprovalIds.length > 0) {
              sawApproval = true;
              const card = approvalCard(partApprovalIds, part.entries);
              const processContent = processRowNode?.querySelector?.(".msg-content");
              if (processContent) processContent.append(card);
              else section.append(card);
              for (const entry of part.entries) {
                if (entry.result === undefined || approvalIdsIn(entry.result).length === 0) continue;
                const reason = String(entry.reason ?? "").trim();
                if (reason.length > 0) suppressedTexts.add(reason);
              }
            }
          } else if (part.type === "response") {
            const entry = part.entry;
            if (entry.type === "assistant") {
              const row = messageRow("assistant", entry.text, {
                id: entry.id,
                time: entry.time,
                usage: entry.usage,
                attachments: entry.attachments,
                metrics: entry.metrics,
                avatar: !assistantAvatarShown,
                meta: assistantAvatarShown ? false : undefined,
                markdownState: entry.markdownState,
              });
              const text = String(entry.text ?? "").trim();
              if (text.startsWith("[审批结果]")) {
                // 审批结果已经显示在行内审批卡里，不再重复一条无头像气泡。
                continue;
              }
              if (suppressedTexts.has(text)) {
                // 这段说明已经在审批卡里，不再重复。
                continue;
              }
              if (sawApproval && isApprovalAcknowledgement(text)) {
                // "审批卡已弹出，等你批准"这类回执没有信息量，卡片本身就是回执。
                continue;
              }
              section.append(row);
              assistantAvatarShown = true;
            } else if (entry.type === "other") {
              section.append(messageRow("other", entry.text, { name: entry.name, id: entry.id, time: entry.time, attachments: entry.attachments }));
            }
          }
        }
        return section;
      }
      function conversationNearBottom() {
        return conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight <= FOLLOW_THRESHOLD;
      }

      function onConversationScroll() {
        followConversation = conversationNearBottom();
      }

      function scrollBottom() {
        if (!followConversation) return;
        conversation.scrollTop = conversation.scrollHeight;
        if (typeof setTimeout === "function") {
          setTimeout(() => {
            if (!followConversation) return;
            conversation.scrollTop = conversation.scrollHeight;
          }, 30);
        }
      }

      function renderConversation(messages) {
        const sameCharacter = lastRenderedCharacter === ctx.state.current;
        const previousScrollTop = conversation.scrollTop;
        const shouldFollow = !sameCharacter || followConversation;
        lastRenderedCharacter = ctx.state.current;
        allMessages = messages;
        const preservedFloating = floatingApprovalCard?.dataset?.character === ctx.state.current
          ? floatingApprovalCard
          : null;
        conversation.textContent = "";
        renderedIds.clear();
        const visible = messages.slice(-visibleCount);
        if (messages.length > visibleCount) {
          const more = document.createElement("button");
          more.type = "button";
          more.className = "show-earlier";
          more.textContent = ctx.t("showEarlier", undefined, { n: messages.length - visibleCount });
          more.addEventListener("click", () => {
            visibleCount += 200;
            renderConversation(allMessages);
          });
          conversation.append(more);
        }
        turns = buildTurns(visible);
        if (turns.length === 0) {
          const empty = document.createElement("p");
          empty.className = "empty";
          empty.textContent = ctx.t("noHistory");
          conversation.append(empty);
        }
        for (const turn of turns) conversation.append(renderTurn(turn));
        const lastAssistant = [...visible]
          .reverse()
          .find((message) => message.role === "assistant" && (message.usage?.contextTokens ?? message.usage?.inputTokens));
        if (lastAssistant) {
          let used = lastAssistant.usage.contextTokens;
          let cached = lastAssistant.usage.cachedContextTokens;
          if (used === undefined) {
            // 旧历史没有 contextTokens：最终消息的 inputTokens 是一回合多次调用的累计值，
            // 退回最后一个工具轮的输入 token，那才接近真实上下文规模。
            const lastToolRound = [...visible]
              .reverse()
              .find((message) => message.role === "assistant" && Array.isArray(message.toolCalls) && message.toolCalls.length > 0 && message.usage?.inputTokens);
            used = lastToolRound?.usage?.inputTokens ?? lastAssistant.usage.inputTokens;
            cached = lastToolRound?.usage?.cachedInputTokens;
          }
          updateContextUsage(used, cached);
        } else {
          // 没有带用量的历史（新建角色、空历史、切换角色）时，顶栏不能继续显示上一个角色的占用。
          updateContextUsage(0, 0);
        }
        clearAllApprovalWatchers();
        liveTurn = null;
        liveTurnElement = null;
        // 二次渲染不能把已经挂出的兜底审批卡清掉；否则会短暂消失，等 3 秒轮询才回来。
        if (preservedFloating) conversation.append(preservedFloating);
        void syncPendingApprovals();
        if (shouldFollow) {
          followConversation = true;
          scrollBottom();
        } else {
          followConversation = false;
          conversation.scrollTop = previousScrollTop;
        }
        // 插话队列：本轮结束后按顺序发出。
        if (steerQueue.length > 0 && ctx.state.current) {
          const next = steerQueue.shift();
          input.value = next;
          resizeInput();
          void sendMessage();
        }
      }

      function appendMissing(messages) {
        // 自己正在流式时不要用轮询快照覆盖 liveTurn；回合结束会统一重建。
        if (liveTurn) return;
        const unseenAssistant = messages.filter(
          (message) => message.role === "assistant" && message.id !== undefined && !renderedIds.has(message.id),
        );
        if (unseenAssistant.length > 0) {
          ctx.emit("assistant:finished", { name: ctx.state.current, count: unseenAssistant.length });
        }
        if (messages.some((message) => message.id !== undefined && !renderedIds.has(message.id))) {
          renderConversation(messages);
        }
      }

      function renderLiveTurn() {
        if (!liveTurn) return;
        const section = renderTurn(liveTurn);
        if (liveTurnElement && liveTurnElement.parentNode) liveTurnElement.replaceWith(section);
        else {
          clearEmpty();
          conversation.append(section);
        }
        liveTurnElement = section;
        scrollBottom();
      }

      /** 流式 delta 每帧最多重绘一次；否则长思考会每个 token 重建整轮 DOM。 */
      function scheduleLiveRender() {
        if (liveRenderPending !== null) return;
        const run = () => {
          liveRenderPending = null;
          renderLiveTurn();
        };
        liveRenderPending = typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame(run)
          : setTimeout(run, 16);
      }

      /** 流式思考只更新最后一张思考卡的内容，不重建整轮 DOM——否则滚动位置会被重置、翻译按钮会闪。 */
      function updateStreamingReasoning(text) {
        const cards = liveTurnElement?.querySelectorAll?.(".reasoning-card pre") ?? [];
        const last = cards[cards.length - 1];
        if (!last) return false;
        last.textContent = text;
        return true;
      }

      function formatToolArgs(value) {
        if (value === undefined || value === null) return "";
        if (typeof value === "string") {
          try {
            return JSON.stringify(JSON.parse(value), null, 2);
          } catch {
            return value;
          }
        }
        try {
          return JSON.stringify(value, null, 2);
        } catch {
          return String(value);
        }
      }

      function loadEarlier() {
        visibleCount += 200;
        renderConversation(allMessages);
      }

      // ── 流式：改同一份 liveTurn，不直接拼历史结构 ─────────────
      function livePushProcess(entry) {
        const last = liveTurn.parts[liveTurn.parts.length - 1];
        if (last && last.type === "process") last.entries.push(entry);
        else liveTurn.parts.push({ type: "process", entries: [entry] });
      }

      function clearApprovalWatcher(entry) {
        const timer = approvalWatchers.get(entry);
        if (timer !== undefined) {
          clearInterval(timer);
          approvalWatchers.delete(entry);
        }
      }

      function clearAllApprovalWatchers() {
        for (const timer of approvalWatchers.values()) clearInterval(timer);
        approvalWatchers.clear();
      }

      /**
       * blocking 审批发生时，发起回合的页面可能已经刷新/切换角色，或者回合是外部触发的。
       * 这时 live card 不存在；从 /api/approvals 拉当前角色的待批项，挂一张全局审批卡。
       */
      let approvalSyncInFlight = false;
      async function syncPendingApprovals() {
        if (approvalSyncInFlight) return;
        approvalSyncInFlight = true;
        const current = ctx.state.current;
        if (!current) {
          approvalSyncInFlight = false;
          return;
        }
        try {
          const payload = await ctx.api.fetchJson("/api/approvals");
          // 审批可能属于后台角色；只按当前角色过滤会让用户看到“卡住但没卡”。
          const pending = (Array.isArray(payload.approvals) ? payload.approvals : [])
            .filter((item) => item.status === "pending");
          const floatingCards = [...(conversation.querySelectorAll?.('.approval-card[data-floating="true"]') ?? [])];
          // live 回合里已经有 pending 卡时，全局 floating 卡必须撤掉，否则同一动作会显示两张。
          const hasLiveApprovalCard = [...(conversation.querySelectorAll?.(".approval-card.pending") ?? [])]
            .some((node) => {
              if (node.dataset?.floating === "true") return false;
              const ids = String(node.dataset?.approvalIds ?? "").split(",").filter(Boolean);
              return pending.some((record) => ids.includes(record.id));
            });
          if (hasLiveApprovalCard) {
            for (const node of floatingCards) node.remove?.();
            floatingApprovalCard?.remove?.();
            floatingApprovalCard = null;
            return;
          }
          if (pending.length === 0) {
            for (const node of floatingCards) node.remove?.();
            floatingApprovalCard?.remove?.();
            floatingApprovalCard = null;
            return;
          }
          if (floatingCards.length > 0) {
            for (const node of floatingCards) node.__hydrate?.();
            return;
          }
          // 让当前渲染栈先完成：live 卡通常在本函数之后才挂进 DOM。
          await new Promise((resolve) => setTimeout(resolve, 0));
          const liveAfterRender = [...(conversation.querySelectorAll?.(".approval-card.pending") ?? [])]
            .some((node) => {
              if (node.dataset?.floating === "true") return false;
              const ids = String(node.dataset?.approvalIds ?? "").split(",").filter(Boolean);
              return pending.some((record) => ids.includes(record.id));
            });
          if (liveAfterRender) return;
          const idsKey = pending.map((record) => record.id).join(",");
          const existingFloating = [...(conversation.querySelectorAll?.('.approval-card[data-floating="true"]') ?? [])]
            .find((node) => String(node.dataset?.approvalIds ?? "") === idsKey);
          if (existingFloating) {
            floatingApprovalCard = existingFloating;
            existingFloating.__hydrate?.();
            return;
          }
          const entries = pending.map((record) => ({
            type: "tool",
            name: record.toolName,
            args: "{}",
            time: record.createdAt,
            approvalId: record.id,
            approvalRecord: record,
            characterName: record.characterName,
          }));
          const card = approvalCard(pending.map((record) => record.id), entries);
          card.dataset.floating = "true";
          card.dataset.character = current;
          card.className += " approval-card-floating";
          floatingApprovalCard = card;
          conversation.append(card);
          scrollBottom();
        } catch {
          // 审批接口不可用时不阻塞聊天。
        } finally {
          approvalSyncInFlight = false;
        }
      }

      /**
       * blocking 审批期间工具不会返回（DSH 语义），所以不能等 tool/result 才画审批卡。
       * 轮询待批列表，把匹配的审批挂到当前 live tool entry 上，由 renderTurn 内联呈现。
       */
      function watchApproval(entry, toolName) {
        if (approvalWatchers.has(entry)) return;
        let attempts = 0;
        const timer = setInterval(async () => {
          if (!liveTurn || entry.result !== undefined || entry.approvalId) {
            clearApprovalWatcher(entry);
            return;
          }
          attempts += 1;
          if (attempts > 120) {
            clearApprovalWatcher(entry);
            return;
          }
          try {
            const payload = await ctx.api.fetchJson("/api/approvals");
            const record = (Array.isArray(payload.approvals) ? payload.approvals : [])
              .filter((item) => item.status === "pending"
                && item.characterName === ctx.state.current
                && item.toolName === toolName)
              .sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)))
              .at(-1);
            if (record) {
              entry.approvalId = record.id;
              entry.approvalRecord = record;
              clearApprovalWatcher(entry);
              renderLiveTurn();
            }
          } catch {
            // 审批接口暂时不可用就等下一轮；不影响工具本身的 blocking 等待。
          }
        }, 700);
        approvalWatchers.set(entry, timer);
      }

      function finishLiveReasoning() {
        for (let partIndex = liveTurn.parts.length - 1; partIndex >= 0; partIndex -= 1) {
          const part = liveTurn.parts[partIndex];
          if (part.type !== "process") continue;
          for (let entryIndex = part.entries.length - 1; entryIndex >= 0; entryIndex -= 1) {
            const entry = part.entries[entryIndex];
            if (entry.type !== "reasoning") continue;
            entry.streaming = false;
            return;
          }
        }
      }

      function livePushResponse(entry) {
        liveTurn.parts.push({ type: "response", entry });
      }

      function dropPending() {
        liveTurn.parts = liveTurn.parts.filter((part) => !(part.type === "response" && part.entry.pending));
      }

      function ensureLiveAssistant() {
        dropPending();
        const last = liveTurn.parts[liveTurn.parts.length - 1];
        if (last && last.type === "response" && last.entry.type === "assistant" && !last.entry.finished) return last.entry;
        const entry = { type: "assistant", text: "", time: new Date().toLocaleString("zh-CN") };
        if (typeof window.JardiasMarkdown?.createStreamingRenderer === "function") {
          entry.markdownState = window.JardiasMarkdown.createStreamingRenderer();
        }
        livePushResponse(entry);
        return entry;
      }

      function handleStreamChunk(chunk, onReply) {
        const eventMatch = /^event: (.+)$/m.exec(chunk);
        const dataMatch = /^data: (.+)$/m.exec(chunk);
        if (!eventMatch || !dataMatch) return;
        let payload;
        try {
          payload = JSON.parse(dataMatch[1]);
        } catch {
          return;
        }
        const kind = eventMatch[1].trim();
        if (!liveTurn) return;
        if (kind !== "turn/reasoning") finishLiveReasoning();
        if (kind === "turn/delta") {
          const assistant = ensureLiveAssistant();
          assistant.text += payload.text;
          scheduleLiveRender();
        } else if (kind === "turn/reasoning") {
          dropPending();
          const last = liveTurn.parts[liveTurn.parts.length - 1];
          const lastEntry = last && last.type === "process" ? last.entries[last.entries.length - 1] : null;
          if (lastEntry && lastEntry.type === "reasoning") {
            lastEntry.text += payload.text;
            lastEntry.streaming = true;
            if (updateStreamingReasoning(lastEntry.text)) return;
            scheduleLiveRender();
          } else {
            livePushProcess({ type: "reasoning", text: payload.text, streaming: true });
            renderLiveTurn();
          }
        } else if (kind === "tool/call") {
          dropPending();
          // 调用工具前刚流式输出的那段话，就是这条工具调用的"为什么做"。
          const lastResponse = [...liveTurn.parts]
            .reverse()
            .find((part) => part.type === "response" && part.entry.type === "assistant");
          const reasonText = String(lastResponse?.entry.text ?? "").trim();
          let toolEntry;
          if (payload.name === "send_to_character" && payload.arguments?.target) {
            toolEntry = { type: "cross", target: String(payload.arguments.target), message: String(payload.arguments.message ?? ""), time: new Date().toLocaleString("zh-CN"), reason: reasonText };
          } else {
            toolEntry = { type: "tool", name: payload.name ?? ctx.t("toolFallback"), args: payload.arguments ?? "", time: new Date().toLocaleString("zh-CN"), reason: reasonText };
          }
          livePushProcess(toolEntry);
          if (toolEntry.type === "tool") watchApproval(toolEntry, payload.name ?? "");
          renderLiveTurn();
        } else if (kind === "search/results") {
          dropPending();
          livePushProcess({ type: "search", searches: Array.isArray(payload.searches) ? payload.searches : [] });
          renderLiveTurn();
        } else if (kind === "ask/user") {
          dropPending();
          livePushProcess({
            type: "ask",
            id: String(payload.id ?? ""),
            question: String(payload.question ?? ""),
            ...(Array.isArray(payload.options) ? { options: payload.options.map(String) } : {}),
            ...(payload.multiple === true ? { multiple: true } : {}),
            answered: false,
          });
          renderLiveTurn();
        } else if (kind === "ask/resolved") {
          const entry = findAskEntry(String(payload.id ?? ""));
          if (entry) entry.answer = String(payload.answer ?? "");
          renderLiveTurn();
        } else if (kind === "deliverable") {
          livePushProcess({ type: "deliverable", ...payload });
          renderLiveTurn();
        } else if (kind === "tool/result") {
          dropPending();
          if (payload.name === "send_to_character") {
            const reply = parseSendReply(payload.text ?? "");
            if (reply) livePushResponse({ type: "other", name: reply.name, text: reply.text, time: new Date().toLocaleString("zh-CN") });
            else livePushProcess({ type: "tool", name: "send_to_character", args: "", result: payload.text ?? "" });
          } else {
            let target = null;
            for (let index = liveTurn.parts.length - 1; index >= 0 && !target; index -= 1) {
              const part = liveTurn.parts[index];
              if (part.type !== "process") continue;
              for (let entryIndex = part.entries.length - 1; entryIndex >= 0; entryIndex -= 1) {
                const entry = part.entries[entryIndex];
                if (entry.type === "tool" && !entry.result) {
                  target = entry;
                  break;
                }
              }
            }
            if (target) {
              target.result = payload.text ?? "";
              clearApprovalWatcher(target);
            }
          else livePushProcess({ type: "tool", name: payload.name ?? ctx.t("toolFallback"), args: "", result: payload.text ?? "" });
          }
          renderLiveTurn();
        } else if (kind === "turn/metrics") {
          const assistant = ensureLiveAssistant();
          assistant.metrics = payload;
          updateContextUsage(payload.contextTokens ?? payload.inputTokens, payload.cachedContextTokens ?? payload.cachedInputTokens);
          renderLiveTurn();
        } else if (kind === "turn/usage") {
          const assistant = ensureLiveAssistant();
          assistant.usage = payload.usage;
          renderLiveTurn();
        } else if (kind === "turn/end") {
          const assistant = ensureLiveAssistant();
          if (typeof payload.reply === "string" && payload.reply.length > 0) assistant.text = payload.reply;
          assistant.finished = true;
          renderLiveTurn();
          onReply(payload.reply);
        } else if (kind === "turn/error") {
          dropPending();
          livePushProcess({ type: "system", text: ctx.t("turnFailed", undefined, { message: payload.message }) });
          renderLiveTurn();
        }
      }
      // ── 发送 ───────────────────────────────────────────────────
      function resizeInput() {
        if (!input.style) return;
        input.style.height = "auto";
        input.style.height = `${Math.min(input.scrollHeight || 24, 140)}px`;
      }

      function renderPendingImages() {
        if (!attachmentPreview) return;
        attachmentPreview.textContent = "";
        attachmentPreview.hidden = pendingImages.length === 0 && pendingFiles.length === 0 && pendingVideos.length === 0;
        pendingImages.forEach((image, index) => {
          const item = document.createElement("span");
          item.className = "composer-attachment";
          const thumb = document.createElement("img");
          thumb.src = image.dataUrl;
          thumb.alt = image.name ?? ctx.t("pendingImage");
          const remove = document.createElement("button");
          remove.type = "button";
          remove.textContent = "×";
          remove.setAttribute("aria-label", ctx.t("removeImage"));
          remove.addEventListener("click", () => {
            pendingImages.splice(index, 1);
            renderPendingImages();
          });
          item.append(thumb, remove);
          attachmentPreview.append(item);
        });
        pendingFiles.forEach((file, index) => {
          const item = document.createElement("span");
          item.className = "composer-attachment composer-file";
          const label = document.createElement("span");
          label.textContent = file.name || file.mime;
          const remove = document.createElement("button");
          remove.type = "button";
          remove.textContent = "×";
          remove.setAttribute("aria-label", ctx.t("removeImage"));
          remove.addEventListener("click", () => {
            pendingFiles.splice(index, 1);
            renderPendingImages();
          });
          item.append(label, remove);
          attachmentPreview.append(item);
        });
        pendingVideos.forEach((video, index) => {
          const item = document.createElement("span");
          item.className = "composer-attachment composer-video";
          const clip = document.createElement("video");
          clip.src = video.dataUrl;
          clip.muted = true;
          clip.preload = "metadata";
          const remove = document.createElement("button");
          remove.type = "button";
          remove.textContent = "×";
          remove.setAttribute("aria-label", ctx.t("removeImage"));
          remove.addEventListener("click", () => {
            pendingVideos.splice(index, 1);
            renderPendingImages();
          });
          item.append(clip, remove);
          attachmentPreview.append(item);
        });
      }

      function addImageFiles(files) {
        if (typeof FileReader === "undefined") return;
        for (const file of files) {
          if (!file.type.startsWith("image/") || pendingImages.length >= 4) continue;
          const reader = new FileReader();
          reader.addEventListener("load", () => {
            if (typeof reader.result !== "string") return;
            pendingImages.push({ dataUrl: reader.result, mime: file.type, name: file.name });
            renderPendingImages();
          });
          reader.readAsDataURL(file);
        }
      }

      function addDocumentFiles(files) {
        if (typeof FileReader === "undefined") return;
        for (const file of files) {
          if (pendingFiles.length >= 4) continue;
          const reader = new FileReader();
          reader.addEventListener("load", () => {
            if (typeof reader.result !== "string") return;
            pendingFiles.push({ dataUrl: reader.result, mime: file.type || "application/octet-stream", name: file.name });
            renderPendingImages();
          });
          reader.readAsDataURL(file);
        }
      }

      function addVideoFiles(files) {
        if (typeof FileReader === "undefined") return;
        for (const file of files) {
          if (pendingVideos.length >= 2) continue;
          const reader = new FileReader();
          reader.addEventListener("load", () => {
            if (typeof reader.result !== "string") return;
            pendingVideos.push({ dataUrl: reader.result, mime: file.type, name: file.name });
            renderPendingImages();
          });
          reader.readAsDataURL(file);
        }
      }

      async function sendMessage() {
        if (isRecording) return;
        const text = input.value.trim();
        // 发送中插话：本轮未结束时排队，结束后自动发出，避免和服务端角色锁打架。
        if (liveTurn !== null && !parseCommandText(text)) {
          if (text.length > 0) {
            steerQueue.push(text);
            input.value = "";
            resizeInput();
            status.textContent = ctx.t("steerQueued", undefined, { n: steerQueue.length });
          }
          return;
        }
        const command = parseCommandText(text);
        if (command) {
          await runCommand(command);
          return;
        }
        if ((text.length === 0 && pendingImages.length === 0 && pendingFiles.length === 0 && pendingVideos.length === 0) || ctx.state.current === null) return;
        const images = pendingImages.map((image) => image.dataUrl);
        // 没在界面上手动选过就不传，交给服务端偏好（全局/角色）决定清晰度。
        const imageDetail = window.localStorage.getItem("jardias3_image_detail");
        const videos = pendingVideos.map((video) => video.dataUrl);
        const files = pendingFiles.map((file) => ({ dataUrl: file.dataUrl, name: file.name }));
        const attachments = [
          ...pendingImages.map((image) => ({ mime: image.mime, kind: "image", ...(image.name ? { name: image.name } : {}) })),
          ...pendingFiles.map((file) => ({ mime: file.mime, kind: "file", name: file.name })),
          ...pendingVideos.map((video) => ({ mime: video.mime, kind: "video", ...(video.name ? { name: video.name } : {}) })),
        ];
        input.value = "";
        pendingImages = [];
        pendingFiles = [];
        pendingVideos = [];
        renderPendingImages();
        resizeInput();
        sendButton.disabled = true;
        if (stopButton) stopButton.hidden = false;
        activeController = new AbortController();
        syncStopButton();
        status.textContent = ctx.t("running");

        const now = new Date().toLocaleString("zh-CN");
        followConversation = true;
        liveTurn = {
          key: "live",
          user: [{
            text,
            time: now,
            ...(images.length > 0 ? { images } : {}),
            ...(videos.length > 0 ? { videos } : {}),
            ...(attachments.length > 0 ? { attachments } : {}),
          }],
          parts: [{ type: "response", entry: { type: "assistant", text: ctx.t("replying"), time: now, pending: true } }],
        };
        clearEmpty();
        liveTurnElement = renderTurn(liveTurn);
        conversation.append(liveTurnElement);
        scrollBottom();

        let reply = null;
        try {
          const response = await fetch(`/api/characters/${encodeURIComponent(ctx.state.current)}/messages/stream`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              text,
              ...(images.length > 0 ? { images } : {}),
              ...(images.length > 0 ? { imageDetail } : {}),
              ...(videos.length > 0 ? { videos } : {}),
              ...(files.length > 0 ? { files } : {}),
            }),
            signal: activeController.signal,
          });
          if (!response.ok) {
            const payload = await response.json();
            throw new Error(payload.error ?? ctx.t("sendFailed", undefined, { message: response.status }));
          }
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let boundary = buffer.indexOf("\n\n");
            while (boundary !== -1) {
              const chunk = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              handleStreamChunk(chunk, (streamedReply) => {
                reply = streamedReply;
              });
              boundary = buffer.indexOf("\n\n");
            }
          }
          status.textContent = ctx.t("replied");
          await ctx.selectCharacter(ctx.state.current);
          ctx.emit("approvals:refresh");
          ctx.emit("turn:finished", { name: ctx.state.current });
        } catch (error) {
          status.textContent = error?.name === "AbortError" ? ctx.t("stopStatus") : String(error);
          if (error?.name !== "AbortError") {
            if (liveTurn) livePushProcess({ type: "system", text: ctx.t("sendFailed", undefined, { message: String(error) }) });
            renderLiveTurn();
          }
          try {
            await ctx.selectCharacter(ctx.state.current);
          } catch {
            // 拉不到历史就保留现状
          }
        } finally {
          sendButton.disabled = false;
          activeController = null;
          syncStopButton();
        }
      }

      function stopGeneration() {
        // 先让服务端真的中止在途回合，再断开本地流：只 abort 浏览器 fetch 的话，
        // 服务端可能还在继续跑（长命令甚至会卡住后续消息）。
        const name = ctx.state.current;
        if (name) {
          void fetch(`/api/characters/${encodeURIComponent(name)}/cancel`, {
            method: "POST",
            keepalive: true,
          }).catch(() => {});
        }
        if (activeController) activeController.abort();
      }

      async function editMessage(id, currentText) {
        if (ctx.state.current === null) return;
        const next = window.prompt(ctx.t("editPrompt"), currentText);
        if (next === null || next === currentText) return;
        try {
          await fetch(`/api/characters/${encodeURIComponent(ctx.state.current)}/messages/${id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text: next }),
          });
          await ctx.selectCharacter(ctx.state.current);
        } catch (error) {
          ctx.setStatus(String(error));
        }
      }

      function jumpToMessage(id) {
        const target = conversation.querySelector(`[data-message-id="${id}"]`);
        if (target && typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "center" });
      }

      function onKeydown(event) {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          void sendMessage();
        }
      }

      function closeMenu() {
        const existing = document.getElementById("chat-menu");
        if (existing) existing.remove();
      }

      function onContextMenu(event) {
        const bubble = event.target?.closest?.(".msg");
        if (!bubble) return;
        event.preventDefault();
        closeMenu();
        const menu = document.createElement("div");
        menu.id = "chat-menu";
        menu.className = "context-menu";
        menu.style.left = `${event.clientX}px`;
        menu.style.top = `${event.clientY}px`;
        const text = bubble.querySelector(".bubble-body")?.textContent ?? "";
        const copy = document.createElement("button");
        copy.type = "button";
        copy.textContent = ctx.t("copy");
        copy.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(text);
          } catch {
            // 复制失败静默
          }
          closeMenu();
        });
        const edit = document.createElement("button");
        edit.type = "button";
        edit.textContent = ctx.t("edit");
        edit.addEventListener("click", () => {
          const id = Number(bubble.getAttribute("data-message-id"));
          if (Number.isFinite(id)) void editMessage(id, text);
          closeMenu();
        });
        const quote = document.createElement("button");
        quote.type = "button";
        quote.textContent = ctx.t("quote");
        quote.addEventListener("click", () => {
          input.value = `> ${text.replace(/\n/g, "\n> ")}\n\n${input.value}`;
          resizeInput();
          input.focus?.();
          closeMenu();
        });
        const fork = document.createElement("button");
        fork.type = "button";
        fork.textContent = ctx.t("forkCharacter");
        fork.addEventListener("click", async () => {
          closeMenu();
          const messageId = Number(bubble.getAttribute("data-message-id"));
          if (!ctx.state.current || !Number.isFinite(messageId)) return;
          const newName = window.prompt?.(ctx.t("forkPrompt"), `${ctx.state.current}-分支`) ?? "";
          if (newName.trim().length === 0) return;
          try {
            await ctx.api.postJson(`/api/characters/${encodeURIComponent(ctx.state.current)}/fork`, {
              newName: newName.trim(),
              messageId,
            });
            status.textContent = ctx.t("forkDone", undefined, { name: newName.trim() });
            ctx.emit("characters:refresh");
          } catch (error) {
            status.textContent = String(error);
          }
        });
        menu.append(copy, edit, quote, fork);
        document.body.append(menu);
      }

      const offJump = ctx.on("chat:jump", ({ id }) => jumpToMessage(id));
      const offContext = ctx.on("ui:escape", closeMenu);
      const offSend = ctx.on("ui:send", () => void sendMessage());
      const offEscape = ctx.on("ui:escape", () => {
        closeImage();
        input.blur();
      });
      const offLoaded = ctx.on("history:loaded", ({ messages }) => {
        renderConversation(messages);
        void syncPendingApprovals();
      });
      const offUpdated = ctx.on("history:updated", ({ messages }) => appendMissing(messages));
      const offRuntime = ctx.on("runtime:updated", ({ running }) => {
        remoteRunning = running === true;
        syncStopButton();
      });
      const offApprovals = ctx.on("approvals:refresh", () => {
        // 从右上角弹窗做了决定时，行内卡片也要跟着变成"已批准/已驳回"。
        approvalCache = null;
        for (const card of conversation.querySelectorAll?.(".approval-card") ?? []) {
          card.__hydrate?.();
        }
        void syncPendingApprovals();
      });
      const offFailed = ctx.on("history:failed", () => {
        conversation.textContent = "";
      });
      sendButton.addEventListener("click", sendMessage);
      input.addEventListener("keydown", onKeydown);
      input.addEventListener("input", onInputChange);
      attachButton?.addEventListener("click", onAttachButtonClick);
      attachMenu?.addEventListener("click", closeAttachMenu);
      document.addEventListener("click", onDocumentClick);
      document.addEventListener("keydown", onDocumentKeydown);
      imageButton?.addEventListener("click", onImagePick);
      fileButton?.addEventListener("click", onFilePick);
      videoButton?.addEventListener("click", onVideoPick);

      // 录音转写：MediaRecorder → data URL → /api/asr → 写回输入框。
      let mediaRecorder = null;
      let recordedChunks = [];
      let recordingTimer = null;
      let recordingStartedAt = 0;

      function setRecordingUi(active) {
        isRecording = active;
        if (recordButton) {
          recordButton.classList.toggle("recording", active);
          recordButton.setAttribute("aria-pressed", active ? "true" : "false");
          recordButton.title = ctx.t(active ? "recordStop" : "recordStart");
          recordButton.setAttribute("aria-label", recordButton.title);
        }
        if (sendButton) sendButton.disabled = active || Boolean(activeController);
        if (recordingTimer) {
          clearInterval(recordingTimer);
          recordingTimer = null;
        }
        if (active) {
          recordingStartedAt = Date.now();
          const tick = () => {
            const elapsed = Math.max(0, Math.floor((Date.now() - recordingStartedAt) / 1000));
            const time = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
            status.textContent = ctx.t("recordingStatus", undefined, { time });
          };
          tick();
          recordingTimer = setInterval(tick, 1000);
        } else if (activeController) {
          status.textContent = ctx.t("running");
        } else {
          status.textContent = "";
        }
      }

      async function toggleRecording() {
        if (mediaRecorder) {
          mediaRecorder.stop();
          return;
        }
        if (!navigator?.mediaDevices?.getUserMedia || typeof MediaRecorder !== "function") {
          status.textContent = ctx.t("recordUnsupported");
          return;
        }
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          mediaRecorder = new MediaRecorder(stream);
          recordedChunks = [];
          mediaRecorder.addEventListener("dataavailable", (event) => {
            if (event.data && event.data.size > 0) recordedChunks.push(event.data);
          });
          mediaRecorder.addEventListener("stop", () => {
            stream.getTracks().forEach((track) => track.stop());
            const type = mediaRecorder?.mimeType || "audio/webm";
            const blob = new Blob(recordedChunks, { type });
            const reader = new FileReader();
            reader.addEventListener("load", async () => {
              try {
                const result = await ctx.api.postJson("/api/asr", { dataUrl: String(reader.result) });
                if (result.text) {
                  input.value = `${input.value}${input.value.length > 0 ? " " : ""}${result.text}`;
                  resizeInput();
                }
              } catch (error) {
                status.textContent = String(error);
              }
            });
            reader.readAsDataURL(blob);
            mediaRecorder = null;
            setRecordingUi(false);
          });
          mediaRecorder.start();
          setRecordingUi(true);
        } catch (error) {
          setRecordingUi(false);
          status.textContent = String(error);
        }
      }
      function onImagePick() {
        imageInput?.click();
      }
      function onFilePick() {
        fileInput?.click();
      }
      function onVideoPick() {
        videoInput?.click();
      }
      function onRecordClick() {
        void toggleRecording();
      }

      function setAttachMenu(open) {
        if (!attachMenu || !attachButton) return;
        attachMenu.hidden = !open;
        attachButton.setAttribute("aria-expanded", String(open));
        if (open) {
          const first = attachMenu.querySelector?.("button");
          first?.focus?.({ preventScroll: true });
        }
      }

      function closeAttachMenu() {
        setAttachMenu(false);
      }

      function onAttachButtonClick(event) {
        event?.stopPropagation?.();
        setAttachMenu(Boolean(attachMenu?.hidden));
      }

      function onDocumentClick(event) {
        if (!attachMenu || attachMenu.hidden) return;
        const target = event.target;
        if (attachButton?.contains?.(target) || attachMenu.contains?.(target)) return;
        setAttachMenu(false);
      }

      function onDocumentKeydown(event) {
        if (event.key !== "Escape" || !attachMenu || attachMenu.hidden) return;
        setAttachMenu(false);
        attachButton?.focus?.({ preventScroll: true });
      }

      function onImageInputChange() {
        if (imageInput.files) addImageFiles([...imageInput.files]);
        imageInput.value = "";
      }
      function onFileInputChange() {
        if (fileInput.files) addDocumentFiles([...fileInput.files]);
        fileInput.value = "";
      }
      function onVideoInputChange() {
        if (videoInput.files) addVideoFiles([...videoInput.files]);
        videoInput.value = "";
      }
      function onPaste(event) {
        const files = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith("image/"));
        const videos = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith("video/"));
        const documents = [...(event.clipboardData?.files ?? [])].filter((file) => !file.type.startsWith("image/") && !file.type.startsWith("video/"));
        if (files.length === 0 && videos.length === 0 && documents.length === 0) return;
        event.preventDefault();
        addImageFiles(files);
        addVideoFiles(videos);
        addDocumentFiles(documents);
      }
      function onDragOver(event) {
        if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
      }
      function onDrop(event) {
        const allFiles = [...(event.dataTransfer?.files ?? [])];
        const files = allFiles.filter((file) => file.type.startsWith("image/"));
        const videos = allFiles.filter((file) => file.type.startsWith("video/"));
        const documents = allFiles.filter((file) => !file.type.startsWith("image/") && !file.type.startsWith("video/"));
        if (files.length === 0 && videos.length === 0 && documents.length === 0) return;
        event.preventDefault();
        // 由最近的处理点接管，避免 document 兜底再收一次。
        event.stopPropagation();
        addImageFiles(files);
        addVideoFiles(videos);
        addDocumentFiles(documents);
      }
      function onLightboxClick(event) {
        if (event.target === lightbox) closeImage();
      }
      function onInputChange() {
        resizeInput();
        const value = input.value.trim();
        if (value.startsWith("/") && !value.includes(" ")) renderCommandMenu(value.slice(1));
        else hideCommandMenu();
        void refreshReferenceMenu();
      }
      recordButton?.addEventListener("click", onRecordClick);
      imageInput?.addEventListener("change", onImageInputChange);
      fileInput?.addEventListener("change", onFileInputChange);
      videoInput?.addEventListener("change", onVideoInputChange);
      input.addEventListener("paste", onPaste);
      composer?.addEventListener("dragover", onDragOver);
      composer?.addEventListener("drop", onDrop);
      conversation.addEventListener("dragover", onDragOver);
      conversation.addEventListener("drop", onDrop);
      document.addEventListener("dragover", onDragOver);
      document.addEventListener("drop", onDrop);
      conversation.addEventListener("contextmenu", onContextMenu);
      conversation.addEventListener("scroll", onConversationScroll, { passive: true });
      if (stopButton) stopButton.addEventListener("click", stopGeneration);
      lightboxClose?.addEventListener("click", closeImage);
      lightbox?.addEventListener("click", onLightboxClick);
      function cycleThinkingMode() {
        const index = THINKING_MODES.indexOf(thinkingMode);
        thinkingMode = THINKING_MODES[(index + 1) % THINKING_MODES.length];
        window.localStorage.setItem("jardias3_thinking_mode", thinkingMode);
        thinkingLabel();
        if (liveTurn) renderLiveTurn();
        else if (allMessages.length > 0) renderConversation(allMessages);
      }
      thinkingButton?.addEventListener("click", cycleThinkingMode);
      thinkingLabel();
      const offSelected = ctx.on("character:selected", () => {
        remoteRunning = false;
        syncStopButton();
        void refreshRuntimeLimit();
      });
      pendingApprovalTimer = setInterval(() => void syncPendingApprovals(), 3000);
      if (ctx.state.current) void refreshRuntimeLimit();

  return {
    openImage,
    closeImage,
    commands: () => commands.map((command) => command.name),
        previewCommands: (prefix) => renderCommandMenu(prefix).map((command) => command.name),
        previewReferences,
    runCommand,
    renderSearch: (searches) => searchBlock({ searches }),
    renderAsk: (payload) => askBlock({ ...payload, answered: false }),
    renderDeliverable: (payload) => deliverableBlock(payload),
    setThinkingMode: (mode) => {
      if (!THINKING_MODES.includes(mode)) return false;
      thinkingMode = mode;
      window.localStorage.setItem("jardias3_thinking_mode", mode);
      thinkingLabel();
      if (liveTurn) renderLiveTurn();
      return true;
    },
    thinkingMode: () => thinkingMode,
        unmount() {
      stopGeneration();
      closeMenu();
      closeImage();
      if (pendingApprovalTimer !== null) clearInterval(pendingApprovalTimer);
      clearAllApprovalWatchers();
          offLoaded();
          offUpdated();
          offRuntime();
          offApprovals();
      offFailed();
      offJump();
      offSend();
      offEscape();
      offContext();
      offSelected();
      sendButton.removeEventListener("click", sendMessage);
      input.removeEventListener("keydown", onKeydown);
      input.removeEventListener("input", onInputChange);
      input.removeEventListener("paste", onPaste);
      attachButton?.removeEventListener("click", onAttachButtonClick);
      attachMenu?.removeEventListener("click", closeAttachMenu);
      document.removeEventListener("click", onDocumentClick);
      document.removeEventListener("keydown", onDocumentKeydown);
      imageButton?.removeEventListener("click", onImagePick);
      fileButton?.removeEventListener("click", onFilePick);
      videoButton?.removeEventListener("click", onVideoPick);
      recordButton?.removeEventListener("click", onRecordClick);
      imageInput?.removeEventListener("change", onImageInputChange);
      fileInput?.removeEventListener("change", onFileInputChange);
      videoInput?.removeEventListener("change", onVideoInputChange);
      conversation.removeEventListener("contextmenu", onContextMenu);
      conversation.removeEventListener("scroll", onConversationScroll);
      composer?.removeEventListener("dragover", onDragOver);
      composer?.removeEventListener("drop", onDrop);
      conversation.removeEventListener("dragover", onDragOver);
      conversation.removeEventListener("drop", onDrop);
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("drop", onDrop);
      lightboxClose?.removeEventListener("click", closeImage);
      lightbox?.removeEventListener("click", onLightboxClick);
      thinkingButton?.removeEventListener("click", cycleThinkingMode);
      if (stopButton) stopButton.removeEventListener("click", stopGeneration);
      if (recordingTimer) {
        clearInterval(recordingTimer);
        recordingTimer = null;
      }
      if (mediaRecorder) {
        try {
          mediaRecorder.stop();
        } catch {
          // 已经停了。
        }
        mediaRecorder = null;
      }
      conversation.textContent = "";
    },
        renderConversation,
        describeMessage: (message) => message.text ?? "",
        plainText: markdownToPlain,
        loadEarlier,
        editMessage,
        stopGeneration,
      };
    },
  });
})();
