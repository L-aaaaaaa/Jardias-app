/**
 * 提示音：回复完成 / 新的权限卡片。
 *
 * 默认用 Web Audio 生成两种短音，不依赖音频文件；也可以分别上传自定义音频。
 * 浏览器在用户交互前可能拦截自动播放，首次点击页面后会自动恢复。
 */
(function () {
  window.Jardias.register({
    id: "notifications",
    order: 45,
    mount(ctx) {
      const panel = document.getElementById("notifications-panel");
      const toggleButton = document.getElementById("notifications-toggle");
      if (!panel || !toggleButton) return {};

      const STORAGE_KEY = "jardias.sound.v1";
      let open = false;
      let audioContext = null;
      let statusLine = null;
      const state = readState();

      function readState() {
        try {
          const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}");
          return {
            reply: parsed.reply !== false,
            approval: parsed.approval !== false,
            volume: typeof parsed.volume === "number" ? parsed.volume : 0.6,
            replySound: typeof parsed.replySound === "string" ? parsed.replySound : "",
            approvalSound: typeof parsed.approvalSound === "string" ? parsed.approvalSound : "",
          };
        } catch {
          return { reply: true, approval: true, volume: 0.6, replySound: "", approvalSound: "" };
        }
      }

      function saveState() {
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch {
          setStatus(ctx.t("soundSaveFailed"));
        }
      }

      function setStatus(text) {
        if (statusLine) statusLine.textContent = text;
        ctx.setStatus?.(text);
      }

      function ensureAudioContext() {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return null;
        if (!audioContext) audioContext = new AudioContextClass();
        if (audioContext.state === "suspended") void audioContext.resume();
        return audioContext;
      }

      function playTone(kind) {
        const context = ensureAudioContext();
        if (!context) {
          setStatus(ctx.t("soundUnsupported"));
          return;
        }
        const now = context.currentTime;
        const notes = kind === "approval"
          ? [[660, 0], [880, 0.12], [660, 0.24]]
          : [[880, 0], [1174.66, 0.16]];
        for (const [frequency, offset] of notes) {
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          oscillator.type = kind === "approval" ? "triangle" : "sine";
          oscillator.frequency.value = frequency;
          gain.gain.setValueAtTime(0.0001, now + offset);
          gain.gain.exponentialRampToValueAtTime(Math.max(0.01, state.volume * 0.18), now + offset + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.18);
          oscillator.connect(gain).connect(context.destination);
          oscillator.start(now + offset);
          oscillator.stop(now + offset + 0.2);
        }
      }

      function playCustom(dataUrl) {
        if (typeof Audio === "undefined") return false;
        try {
          const audio = new Audio(dataUrl);
          audio.volume = Math.max(0, Math.min(1, state.volume));
          void audio.play().catch(() => setStatus(ctx.t("soundBlocked")));
          return true;
        } catch {
          return false;
        }
      }

      function play(kind) {
        const custom = kind === "approval" ? state.approvalSound : state.replySound;
        if (custom && playCustom(custom)) return;
        playTone(kind);
      }

      function onFinished() {
        if (state.reply) play("reply");
      }

      function onApproval() {
        if (state.approval) play("approval");
      }

      function field(labelText, input) {
        const wrapper = document.createElement("label");
        wrapper.textContent = labelText;
        wrapper.append(input);
        return wrapper;
      }

      function soundPicker(kind) {
        const wrapper = document.createElement("div");
        wrapper.className = "sound-picker";
        const file = document.createElement("input");
        file.type = "file";
        file.accept = "audio/*";
        file.addEventListener("change", () => {
          const chosen = file.files?.[0];
          if (!chosen || typeof FileReader === "undefined") return;
          const reader = new FileReader();
          reader.addEventListener("load", () => {
            const dataUrl = typeof reader.result === "string" ? reader.result : "";
            if (!dataUrl) return;
            if (kind === "approval") state.approvalSound = dataUrl;
            else state.replySound = dataUrl;
            saveState();
            setStatus(ctx.t("soundSaved", undefined, {
              kind: kind === "approval" ? ctx.t("soundApproval") : ctx.t("soundReply"),
            }));
          });
          reader.readAsDataURL(chosen);
        });
        const clear = document.createElement("button");
        clear.type = "button";
          clear.textContent = ctx.t("clearCustom");
        clear.addEventListener("click", () => {
          if (kind === "approval") state.approvalSound = "";
          else state.replySound = "";
          saveState();
          setStatus(ctx.t("soundCleared"));
        });
        const preview = document.createElement("button");
        preview.type = "button";
        preview.textContent = ctx.t("previewSound");
        preview.addEventListener("click", () => play(kind));
        wrapper.append(file, preview, clear);
        return wrapper;
      }

      /** 设置面板里的“提示音”分区：开关 + 音量 + 试听，和独立面板共用同一份状态。 */
      function buildSettingsSection() {
        const box = document.createElement("div");
        box.className = "settings-plugin-block";
        const replyToggle = document.createElement("input");
        replyToggle.type = "checkbox";
        replyToggle.checked = state.reply;
        replyToggle.addEventListener("change", () => {
          state.reply = replyToggle.checked;
          saveState();
        });
        const approvalToggle = document.createElement("input");
        approvalToggle.type = "checkbox";
        approvalToggle.checked = state.approval;
        approvalToggle.addEventListener("change", () => {
          state.approval = approvalToggle.checked;
          saveState();
        });
        const volume = document.createElement("input");
        volume.type = "range";
        volume.min = "0";
        volume.max = "1";
        volume.step = "0.05";
        volume.value = String(state.volume);
        const volumeLabel = document.createElement("span");
        volumeLabel.className = "field-hint";
        volumeLabel.textContent = `${Math.round(state.volume * 100)}%`;
        volume.addEventListener("input", () => {
          state.volume = Number(volume.value);
          volumeLabel.textContent = `${Math.round(state.volume * 100)}%`;
          saveState();
        });
        const previewReply = document.createElement("button");
        previewReply.type = "button";
        previewReply.className = "ghost";
        previewReply.textContent = ctx.t("previewSound");
        previewReply.addEventListener("click", () => play("reply"));
        const previewApproval = document.createElement("button");
        previewApproval.type = "button";
        previewApproval.className = "ghost";
        previewApproval.textContent = ctx.t("previewSound");
        previewApproval.addEventListener("click", () => play("approval"));
        const replyLine = document.createElement("div");
        replyLine.className = "settings-inline";
        replyLine.append(replyToggle, previewReply);
        const approvalLine = document.createElement("div");
        approvalLine.className = "settings-inline";
        approvalLine.append(approvalToggle, previewApproval);
        box.append(
          field(ctx.t("soundReply"), replyLine),
          field(ctx.t("soundApproval"), approvalLine),
          field(ctx.t("volume"), volume),
          volumeLabel,
        );
        return box;
      }

      function renderPanel() {
        panel.textContent = "";
        const head = document.createElement("div");
        head.className = "panel-head";
        const title = document.createElement("h3");
        title.textContent = ctx.t("soundTitle");
        const close = document.createElement("button");
        close.type = "button";
        close.className = "panel-close";
        close.textContent = "×";
        close.setAttribute("aria-label", ctx.t("close"));
        close.addEventListener("click", () => {
          panel.hidden = true;
          open = false;
          panel.textContent = "";
        });
        head.append(title, close);
        panel.append(head);

        const replyToggle = document.createElement("input");
        replyToggle.type = "checkbox";
        replyToggle.checked = state.reply;
        replyToggle.addEventListener("change", () => {
          state.reply = replyToggle.checked;
          saveState();
        });
        const approvalToggle = document.createElement("input");
        approvalToggle.type = "checkbox";
        approvalToggle.checked = state.approval;
        approvalToggle.addEventListener("change", () => {
          state.approval = approvalToggle.checked;
          saveState();
        });
        const volume = document.createElement("input");
        volume.type = "range";
        volume.min = "0";
        volume.max = "1";
        volume.step = "0.05";
        volume.value = String(state.volume);
        volume.addEventListener("input", () => {
          state.volume = Number(volume.value);
          saveState();
        });

        statusLine = document.createElement("p");
        statusLine.className = "stats";
        statusLine.textContent = ctx.t("soundHint");
        panel.append(
          field(ctx.t("soundReply"), replyToggle),
          soundPicker("reply"),
          field(ctx.t("soundApproval"), approvalToggle),
          soundPicker("approval"),
          field(ctx.t("volume"), volume),
          statusLine,
        );
      }

      function toggle() {
        if (open) {
          panel.hidden = true;
          open = false;
          panel.textContent = "";
          return;
        }
        renderPanel();
        panel.hidden = false;
        open = true;
      }

      const offFinished = ctx.on("turn:finished", onFinished);
      const offAssistant = ctx.on("assistant:finished", onFinished);
      const offApproval = ctx.on("approvals:new", onApproval);
      const offEscape = ctx.on("ui:escape", () => {
        if (open) {
          panel.hidden = true;
          open = false;
          panel.textContent = "";
        }
      });
      // 后台任务完成通知：轮询 /api/jobs，状态从 running 变为结束音就响一次。
      const jobStates = new Map();
      let jobTimer = null;
      async function pollJobs() {
        try {
          const payload = await ctx.api.fetchJson("/api/jobs");
          for (const job of payload.jobs ?? []) {
            const previous = jobStates.get(job.id);
            jobStates.set(job.id, job.status);
            if (previous === "running" && (job.status === "succeeded" || job.status === "failed")) {
              if (state.reply) play("reply");
              ctx.setStatus(`${ctx.t("jobFinished")}：${job.label}（${job.status}）`);
              ctx.emit("job:finished", { job });
            }
          }
        } catch {
          // 任务接口不可用就跳过。
        }
      }
      void pollJobs();
      jobTimer = setInterval(() => void pollJobs(), 30_000);
      toggleButton.addEventListener("click", toggle);
      const unregisterSettings = ctx.registerSettingsSection("notifications", buildSettingsSection);
      document.addEventListener("pointerdown", () => {
        ensureAudioContext();
      }, { once: true });

      return {
        toggle,
        preview: play,
        unmount() {
          offFinished();
          offAssistant();
          offApproval();
          offEscape();
          if (jobTimer !== null) clearInterval(jobTimer);
          unregisterSettings();
          toggleButton.removeEventListener("click", toggle);
          if (audioContext) {
            void audioContext.close();
            audioContext = null;
          }
          panel.textContent = "";
          panel.hidden = true;
        },
      };
    },
  });
})();
