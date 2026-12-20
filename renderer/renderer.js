/* Nova Chat renderer: chat UI that talks to the local Python backend. */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  const ICON = {
    star: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 2l2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4z"/></svg>',
    copy: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M16 1H4a2 2 0 00-2 2v14h2V3h12V1zm3 4H8a2 2 0 00-2 2v14a2 2 0 002 2h11a2 2 0 002-2V7a2 2 0 00-2-2zm0 16H8V7h11v14z"/></svg>',
    edit: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zM20.7 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>',
    regen: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M17.65 6.35A7.96 7.96 0 0012 4a8 8 0 108 8h-2a6 6 0 11-1.76-4.24L13 11h7V4l-2.35 2.35z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M6 19a2 2 0 002 2h8a2 2 0 002-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>',
    pen: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zM20.7 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>',
  };

  const SUGGESTIONS = [
    ["Explain a concept", "Explain how neural networks learn, in simple terms"],
    ["Write code", "Write a Python script that renames all files in a folder by date"],
    ["Plan something", "Plan a 3-day trip to Tokyo on a moderate budget"],
    ["Improve writing", "Make this email sound more professional: "],
  ];

  // ---------- Settings (stored locally) ----------
  const DEFAULTS = {
    name: "You", color: "#e67e22", model: "claude-opus-5-5", effort: "medium",
    showThinking: true, systemPrompt: "", theme: "dark", fontSize: 16, compact: false,
  };
  const settings = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem("nova.settings") || "{}"));
  const saveSettings = () => localStorage.setItem("nova.settings", JSON.stringify(settings));

  // ---------- State ----------
  const state = {
    api: null,            // { url, token }
    meta: null,           // /api/health
    conversations: [],
    currentId: null,
    messages: [],
    stream: null,         // AbortController while a reply is streaming
  };

  // ---------- Backend calls ----------
  async function api(path, opts = {}) {
    const res = await fetch(state.api.url + path, {
      ...opts,
      headers: { "Content-Type": "application/json", "X-Nova-Token": state.api.token, ...(opts.headers || {}) },
    });
    if (!res.ok) {
      let detail = res.statusText;
      try { detail = (await res.json()).detail || detail; } catch (_) { /* not JSON */ }
      throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    }
    return res.json();
  }

  // ---------- Markdown ----------
  marked.setOptions({ gfm: true, breaks: true });
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") { node.setAttribute("target", "_blank"); node.setAttribute("rel", "noopener noreferrer"); }
  });

  function renderMarkdown(target, text, final) {
    target.innerHTML = DOMPurify.sanitize(marked.parse(text || ""));
    target.querySelectorAll("pre > code").forEach((code) => {
      const pre = code.parentElement;
      const lang = (code.className.match(/language-([\w+#-]+)/) || [])[1] || "text";
      const wrap = el("div", "code-block");
      const head = el("div", "code-head");
      head.append(el("span", null, lang));
      const btn = el("button", null, "Copy");
      btn.addEventListener("click", () => {
        navigator.clipboard.writeText(code.textContent);
        btn.textContent = "Copied!";
        setTimeout(() => (btn.textContent = "Copy"), 1200);
      });
      head.append(btn);
      pre.replaceWith(wrap);
      wrap.append(head, pre);
      if (final && window.hljs) {
        try { hljs.highlightElement(code); } catch (_) { /* unknown language */ }
      }
    });
  }

  // ---------- Formatting helpers ----------
  function fmtTime(ts, withDay = true) {
    const d = new Date(ts * 1000);
    const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (!withDay) return time;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const day = new Date(d); day.setHours(0, 0, 0, 0);
    const diff = (today - day) / 86400000;
    if (diff === 0) return "Today at " + time;
    if (diff === 1) return "Yesterday at " + time;
    return d.toLocaleDateString() + " " + time;
  }
  const initials = (name) => (name.trim()[0] || "?").toUpperCase();
  const modelLabel = (id) => {
    const m = state.meta && state.meta.models.find((x) => x.id === id);
    return m ? m.label : id;
  };

  function toast(text, isError = false) {
    const t = el("div", "toast" + (isError ? " error" : ""), text);
    $("toasts").append(t);
    setTimeout(() => t.remove(), isError ? 6000 : 2500);
  }

  // ---------- Modal ----------
  function dialog({ title, text = "", value = null, ok = "OK", danger = false }) {
    return new Promise((resolve) => {
      $("modalTitle").textContent = title;
      $("modalText").textContent = text;
      $("modalText").hidden = !text;
      const input = $("modalInput");
      input.hidden = value === null;
      input.value = value || "";
      $("modalOk").textContent = ok;
      $("modalOk").className = "btn " + (danger ? "danger" : "primary");
      $("modal").hidden = false;
      (value === null ? $("modalOk") : input).focus();
      input.select();
      const done = (result) => {
        $("modal").hidden = true;
        $("modalOk").onclick = $("modalCancel").onclick = input.onkeydown = null;
        resolve(result);
      };
      $("modalOk").onclick = () => done(value === null ? true : input.value.trim());
      $("modalCancel").onclick = () => done(null);
      input.onkeydown = (e) => { if (e.key === "Enter") $("modalOk").click(); };
      $("modal").dataset.cancel = "1";
      $("modal")._cancel = () => done(null);
    });
  }

  // ---------- Conversations sidebar ----------
  function renderConversations() {
    const q = $("search").value.trim().toLowerCase();
    const list = $("convList");
    list.innerHTML = "";
    const items = state.conversations.filter((c) => !q || c.title.toLowerCase().includes(q));
    if (!items.length) {
      list.append(el("li", "conv-empty", q ? "No matching conversations" : "No conversations yet"));
      return;
    }
    for (const c of items) {
      const li = el("li", "conv" + (c.id === state.currentId ? " active" : ""));
      li.append(el("span", "hash", "#"), el("span", "name", c.title));
      const acts = el("span", "acts");
      const ren = el("button"); ren.title = "Rename"; ren.innerHTML = ICON.pen;
      const del = el("button"); del.title = "Delete"; del.innerHTML = ICON.trash;
      ren.addEventListener("click", (e) => { e.stopPropagation(); renameConversation(c); });
      del.addEventListener("click", (e) => { e.stopPropagation(); deleteConversation(c); });
      acts.append(ren, del);
      li.append(acts);
      li.addEventListener("click", () => selectConversation(c.id));
      list.append(li);
    }
  }

  function currentConv() { return state.conversations.find((c) => c.id === state.currentId); }

  function updateHeader() {
    const c = currentConv();
    const title = c ? c.title : "new-chat";
    $("chatTitle").textContent = title;
    $("input").placeholder = `Message #${title}`;
    $("chatTopic").textContent = `Chat with Nova · ${modelLabel(settings.model)} · ${settings.effort} effort`;
    document.title = `#${title} · Nova Chat`;
  }

  async function loadConversations() {
    state.conversations = await api("/api/conversations");
    renderConversations();
  }

  async function newConversation() {
    const cur = currentConv();
    if (cur && cur.title === "new-chat" && state.messages.length === 0) { $("input").focus(); return; }
    const c = await api("/api/conversations", { method: "POST", body: JSON.stringify({}) });
    state.conversations.unshift(c);
    await selectConversation(c.id);
  }

  async function selectConversation(id) {
    if (state.stream) state.stream.abort();
    state.currentId = id;
    localStorage.setItem("nova.current", id);
    renderConversations();
    updateHeader();
    state.messages = await api(`/api/conversations/${id}/messages`);
    renderMessages();
    $("input").focus();
  }

  async function renameConversation(c) {
    const title = await dialog({ title: "Rename conversation", value: c.title, ok: "Save" });
    if (!title) return;
    const clean = title.toLowerCase().replace(/\s+/g, "-").slice(0, 100);
    const updated = await api(`/api/conversations/${c.id}`, { method: "PATCH", body: JSON.stringify({ title: clean }) });
    Object.assign(c, updated);
    renderConversations();
    updateHeader();
  }

  async function deleteConversation(c) {
    const ok = await dialog({ title: "Delete conversation", text: `Delete #${c.title}? This cannot be undone.`, ok: "Delete", danger: true });
    if (!ok) return;
    await api(`/api/conversations/${c.id}`, { method: "DELETE" });
    state.conversations = state.conversations.filter((x) => x.id !== c.id);
    if (c.id === state.currentId) {
      if (state.conversations.length) await selectConversation(state.conversations[0].id);
      else { state.currentId = null; await newConversation(); }
    } else renderConversations();
  }

  // ---------- Messages ----------
  function avatarFor(role) {
    const a = el("div", "avatar" + (role === "assistant" ? " bot" : ""));
    if (role === "assistant") a.innerHTML = ICON.star;
    else { a.style.background = settings.color; a.textContent = initials(settings.name); }
    return a;
  }

  function startsGroup(prev, m) {
    return !prev || prev.role !== m.role || (m.created_at - prev.created_at) > 420;
  }

  function buildMessage(m, first, isLast) {
    const row = el("div", "msg" + (first ? " first" : ""));
    row.dataset.id = m.id ?? "";
    if (first) {
      row.append(avatarFor(m.role));
      const head = el("div", "msg-head");
      const author = el("span", "msg-author", m.role === "assistant" ? "Nova" : settings.name);
      if (m.role === "user") author.style.color = settings.color;
      head.append(author);
      if (m.role === "assistant") head.append(el("span", "tag", "AI"));
      head.append(el("span", "msg-time", fmtTime(m.created_at)));
      row.append(head);
    } else {
      row.append(el("span", "side-time", fmtTime(m.created_at, false)));
    }

    if (m.role === "assistant" && m.thinking && settings.showThinking) {
      row.append(buildThinking(m.thinking, false));
    }
    const body = el("div", "msg-body");
    if (m.role === "user") { body.classList.add("user-text"); body.textContent = m.text; }
    else renderMarkdown(body, m.text, true);
    row.append(body);

    // Hover toolbar
    if (m.id != null) {
      const tools = el("div", "msg-tools");
      const add = (icon, title, fn) => { const b = el("button"); b.innerHTML = icon; b.title = title; b.addEventListener("click", fn); tools.append(b); };
      add(ICON.copy, "Copy", () => { navigator.clipboard.writeText(m.text); toast("Copied to clipboard"); });
      if (m.role === "user") add(ICON.edit, "Edit and resend", () => startEdit(row, m));
      if (m.role === "assistant" && isLast) add(ICON.regen, "Regenerate", () => sendChat({ text: "", replaceFrom: m.id }));
      row.append(tools);
    }
    return row;
  }

  function buildThinking(text, open) {
    const d = el("details", "thinking-box");
    d.open = open;
    const s = el("summary", null, "Thought process");
    const t = el("div", "thinking-text", text);
    d.append(s, t);
    return d;
  }

  function buildWelcome() {
    const c = currentConv();
    const w = el("div", "welcome");
    w.append(el("div", "welcome-icon", "#"));
    w.append(el("h1", null, `Welcome to #${c ? c.title : "new-chat"}!`));
    w.append(el("p", null, "This is the start of your conversation with Nova. Ask anything, or try one of these:"));
    const grid = el("div", "suggestions");
    for (const [title, prompt] of SUGGESTIONS) {
      const b = el("button", "suggestion");
      b.append(el("b", null, title), document.createTextNode(prompt));
      b.addEventListener("click", () => {
        if (prompt.endsWith(": ")) { $("input").value = prompt; autosize(); $("input").focus(); }
        else sendChat({ text: prompt });
      });
      grid.append(b);
    }
    w.append(grid);
    return w;
  }

  function renderMessages() {
    const box = $("messages");
    box.innerHTML = "";
    if (!state.messages.length) {
      box.style.display = "flex"; box.style.flexDirection = "column";
      box.append(buildWelcome());
      return;
    }
    box.style.display = ""; box.style.flexDirection = "";
    const lastIdx = state.messages.length - 1;
    state.messages.forEach((m, i) => box.append(buildMessage(m, startsGroup(state.messages[i - 1], m), i === lastIdx)));
    scrollToBottom(true);
  }

  function nearBottom() {
    const b = $("messages");
    return b.scrollHeight - b.scrollTop - b.clientHeight < 120;
  }
  function scrollToBottom(force) {
    const b = $("messages");
    if (force || nearBottom()) b.scrollTop = b.scrollHeight;
  }

  function startEdit(row, m) {
    if (state.stream) return;
    const body = row.querySelector(".msg-body");
    const box = el("div", "edit-box");
    const ta = el("textarea");
    ta.value = m.text;
    const hint = el("div", "edit-hint");
    hint.innerHTML = 'escape to <a data-a="cancel">cancel</a> • enter to <a data-a="save">save and resend</a>';
    box.append(ta, hint);
    body.replaceWith(box);
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    const cancel = () => box.replaceWith(body);
    const save = () => {
      const text = ta.value.trim();
      if (!text) return;
      if (text === m.text) { cancel(); return; }
      sendChat({ text, replaceFrom: m.id });
    };
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.stopPropagation(); cancel(); }
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); }
    });
    hint.querySelector('[data-a="cancel"]').onclick = cancel;
    hint.querySelector('[data-a="save"]').onclick = save;
  }

  // ---------- Sending + streaming ----------
  function setStreaming(on) {
    $("typing").classList.toggle("on", on);
    $("sendBtn").disabled = on;
    $("rail").style.pointerEvents = "";
  }

  async function sendChat({ text, replaceFrom = null }) {
    if (state.stream || !state.currentId) return;
    const convId = state.currentId;

    if (replaceFrom != null) {
      state.messages = state.messages.filter((m) => m.id == null || m.id < replaceFrom);
    }
    if (text) {
      state.messages.push({ id: null, role: "user", text, thinking: "", created_at: Date.now() / 1000 });
    }
    renderMessages();

    // Placeholder for the streaming reply
    const live = { role: "assistant", text: "", thinking: "", created_at: Date.now() / 1000 };
    const prev = state.messages[state.messages.length - 1];
    const row = buildMessage({ ...live, id: null }, startsGroup(prev, live), true);
    const body = row.querySelector(".msg-body");
    body.classList.add("cursor");
    $("messages").append(row);
    scrollToBottom(true);

    let thinkingBox = null;
    let pending = false;
    const paint = () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        const stick = nearBottom();
        renderMarkdown(body, live.text, false);
        if (thinkingBox) thinkingBox.querySelector(".thinking-text").textContent = live.thinking;
        if (stick) scrollToBottom(true);
      });
    };

    const ctrl = new AbortController();
    state.stream = ctrl;
    setStreaming(true);
    $("typingText").innerHTML = "<b>Nova</b> is typing…";

    let finished = false;
    try {
      const res = await fetch(`${state.api.url}/api/conversations/${convId}/chat`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json", "X-Nova-Token": state.api.token },
        body: JSON.stringify({
          text,
          model: settings.model,
          effort: settings.effort,
          system_prompt: settings.systemPrompt,
          show_thinking: settings.showThinking,
          replace_from: replaceFrom,
        }),
      });
      if (!res.ok) {
        let detail = res.statusText;
        try { detail = (await res.json()).detail || detail; } catch (_) { /* ignore */ }
        throw new Error(detail);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (!chunk.startsWith("data: ")) continue;
          const ev = JSON.parse(chunk.slice(6));
          switch (ev.type) {
            case "user_message": {
              const i = state.messages.findIndex((m) => m.id == null && m.role === "user");
              if (i >= 0) state.messages[i] = ev.message;
              break;
            }
            case "title": {
              const c = state.conversations.find((x) => x.id === convId);
              if (c) { c.title = ev.title; renderConversations(); updateHeader(); }
              break;
            }
            case "thinking_start":
              $("typingText").innerHTML = "<b>Nova</b> is thinking…";
              if (settings.showThinking && !thinkingBox) {
                thinkingBox = buildThinking("", true);
                body.before(thinkingBox);
              }
              break;
            case "thinking":
              live.thinking += ev.text;
              paint();
              break;
            case "text":
              if (!live.text) $("typingText").innerHTML = "<b>Nova</b> is typing…";
              live.text += ev.text;
              paint();
              break;
            case "notice":
              row.insertBefore(el("div", "notice", ev.text), body);
              break;
            case "error":
              throw new Error(ev.error);
            case "done":
              finished = true;
              state.messages.push(ev.message);
              break;
          }
        }
      }
      if (!finished) throw new Error("The connection to the backend closed before the reply finished.");
      // Move conversation to the top of the list
      const c = state.conversations.find((x) => x.id === convId);
      if (c) { c.updated_at = Date.now() / 1000; state.conversations.sort((a, b) => b.updated_at - a.updated_at); renderConversations(); }
      if (state.currentId === convId) renderMessages();
    } catch (err) {
      if (err.name === "AbortError") {
        // The backend keeps the partial reply; reload after it has saved it.
        setTimeout(async () => {
          if (state.currentId === convId) {
            state.messages = await api(`/api/conversations/${convId}/messages`);
            renderMessages();
          }
        }, 400);
      } else {
        body.classList.remove("cursor");
        if (!live.text) body.remove();
        const box = el("div", "msg-error");
        box.append(el("span", null, "⚠ " + err.message));
        const retry = el("button", null, "Retry");
        retry.addEventListener("click", async () => {
          state.messages = await api(`/api/conversations/${convId}/messages`);
          const last = state.messages[state.messages.length - 1];
          if (last && last.role === "user") { renderMessages(); sendChat({ text: "" }); }
          else renderMessages();
        });
        box.append(retry);
        row.append(box);
        // Sync the stored user message id
        try { state.messages = await api(`/api/conversations/${convId}/messages`); } catch (_) { /* ignore */ }
      }
    } finally {
      state.stream = null;
      setStreaming(false);
      if (state.currentId === convId) $("input").focus();
    }
  }

  function submitInput() {
    const ta = $("input");
    const text = ta.value.trim();
    if (!text || state.stream) return;
    ta.value = "";
    autosize();
    sendChat({ text });
  }

  function autosize() {
    const ta = $("input");
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.5) + "px";
  }

  // ---------- Settings UI ----------
  function applySettings() {
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.style.setProperty("--font-msg", settings.fontSize + "px");
    document.body.classList.toggle("compact", settings.compact);
    const av = $("userAvatar");
    av.style.background = settings.color;
    av.textContent = initials(settings.name);
    $("userName").textContent = settings.name;
    const pv = $("previewAvatar");
    pv.style.background = settings.color;
    pv.textContent = initials(settings.name);
    $("previewName").textContent = settings.name;
    $("fontSizeVal").textContent = `(${settings.fontSize}px)`;
    if (state.meta) $("userStatus").textContent = `Online · ${modelLabel(settings.model)}`;
    $("modelQuick").value = settings.model;
    $("setModel").value = settings.model;
    updateHeader();
  }

  function fillSettingsForm() {
    $("setName").value = settings.name;
    $("setColor").value = settings.color;
    $("setModel").value = settings.model;
    $("setEffort").value = settings.effort;
    $("setThinking").checked = settings.showThinking;
    $("setSystem").value = settings.systemPrompt || (state.meta ? state.meta.default_system : "");
    $("setTheme").value = settings.theme;
    $("setFont").value = settings.fontSize;
    $("setCompact").checked = settings.compact;
  }

  function openSettings() { fillSettingsForm(); $("settings").hidden = false; }
  function closeSettings() { $("settings").hidden = true; renderMessages(); $("input").focus(); }

  function bindSettings() {
    const bind = (id, key, ev, conv = (v) => v) => $(id).addEventListener(ev, (e) => {
      settings[key] = conv(e.target.type === "checkbox" ? e.target.checked : e.target.value);
      saveSettings(); applySettings();
    });
    bind("setName", "name", "input", (v) => v.trim() || "You");
    bind("setColor", "color", "input");
    bind("setModel", "model", "change");
    bind("setEffort", "effort", "change");
    bind("setThinking", "showThinking", "change");
    bind("setTheme", "theme", "change");
    bind("setFont", "fontSize", "input", Number);
    bind("setCompact", "compact", "change");
    $("setSystem").addEventListener("input", (e) => {
      const v = e.target.value.trim();
      settings.systemPrompt = state.meta && v === state.meta.default_system.trim() ? "" : v;
      saveSettings();
    });
    $("resetSystem").addEventListener("click", () => {
      settings.systemPrompt = ""; saveSettings();
      $("setSystem").value = state.meta ? state.meta.default_system : "";
      toast("Personality reset to default");
    });
    $("modelQuick").addEventListener("change", (e) => { settings.model = e.target.value; saveSettings(); applySettings(); });
    $("restartBackend").addEventListener("click", async () => {
      toast("Restarting backend…");
      try { state.api = await window.nova.restartBackend(); toast("Backend restarted"); }
      catch (e) { toast("Backend failed to start: " + e.message, true); }
    });
    $("clearAll").addEventListener("click", async () => {
      const ok = await dialog({ title: "Delete all chats", text: "Delete every conversation? This cannot be undone.", ok: "Delete all", danger: true });
      if (!ok) return;
      for (const c of state.conversations) await api(`/api/conversations/${c.id}`, { method: "DELETE" });
      state.conversations = [];
      state.currentId = null;
      closeSettings();
      await newConversation();
      toast("All chats deleted");
    });
    document.querySelectorAll(".st-tab[data-tab]").forEach((tab) => tab.addEventListener("click", () => {
      document.querySelectorAll(".st-tab").forEach((t) => t.classList.toggle("active", t === tab));
      document.querySelectorAll(".st-page").forEach((p) => (p.hidden = p.dataset.page !== tab.dataset.tab));
    }));
    $("openSettings").addEventListener("click", openSettings);
    $("railSettings").addEventListener("click", openSettings);
    $("closeSettings").addEventListener("click", closeSettings);
  }

  // ---------- Wiring ----------
  function bindUI() {
    $("tbMin").onclick = () => window.nova.minimize();
    $("tbMax").onclick = () => window.nova.maximize();
    $("tbClose").onclick = () => window.nova.close();

    $("newChatBtn").addEventListener("click", newConversation);
    $("railNew").addEventListener("click", newConversation);
    $("railHome").addEventListener("click", () => $("input").focus());
    $("search").addEventListener("input", renderConversations);
    $("sendBtn").addEventListener("click", submitInput);
    $("stopBtn").addEventListener("click", () => state.stream && state.stream.abort());

    const input = $("input");
    input.addEventListener("input", autosize);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitInput(); }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!$("modal").hidden) { $("modal")._cancel(); return; }
        if (!$("settings").hidden) { closeSettings(); return; }
        if (state.stream) state.stream.abort();
      }
      if (e.ctrlKey && e.key.toLowerCase() === "n") { e.preventDefault(); newConversation(); }
      if (e.ctrlKey && e.key === ",") { e.preventDefault(); openSettings(); }
    });
  }

  // ---------- Boot ----------
  async function boot() {
    $("boot").classList.remove("hidden");
    $("bootText").textContent = "Starting Nova…";
    $("bootError").classList.remove("on");
    $("bootRetry").hidden = true;
    try {
      state.api = await window.nova.backend();
      state.meta = await api("/api/health");
      for (const sel of [$("modelQuick"), $("setModel")]) {
        sel.innerHTML = "";
        state.meta.models.forEach((m) => sel.append(new Option(m.label, m.id)));
      }
      if (!state.meta.models.some((m) => m.id === settings.model)) settings.model = state.meta.default_model;
      $("userAvatar").classList.add("online");
      applySettings();
      await loadConversations();
      const remembered = localStorage.getItem("nova.current");
      if (state.conversations.some((c) => c.id === remembered)) await selectConversation(remembered);
      else if (state.conversations.length) await selectConversation(state.conversations[0].id);
      else await newConversation();
      $("boot").classList.add("hidden");
    } catch (err) {
      $("bootText").textContent = "Could not start the Python backend.\nRun setup.ps1 (or pip install -r backend/requirements.txt), then retry.";
      $("bootError").textContent = String(err && err.message ? err.message : err).replace(/^Error invoking remote method 'backend:info': (Error: )?/, "");
      $("bootError").classList.add("on");
      $("bootRetry").hidden = false;
    }
  }
  $("bootRetry").addEventListener("click", async () => {
    try { await window.nova.restartBackend(); } catch (_) { /* shown by boot() */ }
    boot();
  });

  applySettings();
  bindUI();
  bindSettings();
  boot();
})();
