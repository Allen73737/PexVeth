import type { FastifyInstance } from "fastify";

const COMPANION_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<title>PexVeth Companion</title>
<style>
  :root{--bg:#0b0b0b;--s1:#121412;--s2:#1a1d1a;--b:#262a27;--bs:#363b37;--t:#f5f5f0;--t2:#a4a9a2;--t3:#8b9188;--a:#c5f36b;--on:#0b0b0b;--d:#f06a6a;--w:#e6c15a}
  *{box-sizing:border-box}
  body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--t);min-height:100dvh;display:flex;flex-direction:column}
  header{position:sticky;top:0;z-index:10;display:flex;align-items:center;justify-content:space-between;padding:12px 16px;background:var(--s1);border-bottom:1px solid var(--b)}
  header h1{margin:0;font-size:16px;font-weight:600;display:flex;align-items:center;gap:8px}
  .dot{width:8px;height:8px;border-radius:50%;background:var(--a)}
  main{flex:1;padding:16px;padding-bottom:84px;max-width:900px;width:100%;margin:0 auto}
  .card{background:var(--s1);border:1px solid var(--b);border-radius:12px;padding:14px;margin-bottom:12px}
  .muted{color:var(--t2);font-size:13px}
  .small{color:var(--t3);font-size:12px}
  input,textarea,select{width:100%;padding:10px 12px;border:1px solid var(--bs);border-radius:8px;background:var(--bg);color:var(--t);font:inherit;font-size:14px;margin-top:6px}
  textarea.code{font-family:ui-monospace,Cascadia Mono,Consolas,monospace;font-size:12px;min-height:220px;line-height:1.5}
  button{padding:9px 14px;border:1px solid var(--bs);border-radius:8px;background:var(--s2);color:var(--t);font:inherit;font-size:14px;cursor:pointer}
  button.primary{background:var(--a);color:var(--on);border-color:var(--a);font-weight:600}
  button:disabled{opacity:.5;cursor:default}
  .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}
  .badge{display:inline-block;padding:2px 8px;border-radius:999px;background:rgba(197,243,107,.12);color:var(--a);font-size:12px}
  .err{color:var(--d);font-size:13px;margin-top:8px}
  .ok{color:var(--a);font-size:13px;margin-top:8px}
  .msg{padding:10px 12px;border-radius:10px;margin-bottom:8px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;line-height:1.5}
  .msg.user{background:var(--s2);margin-left:20%}
  .msg.assistant{background:var(--s1);border:1px solid var(--b)}
  pre{margin:8px 0 0;padding:10px;border-radius:8px;background:var(--bg);border:1px solid var(--b);overflow:auto;font-family:ui-monospace,Consolas,monospace;font-size:12px;white-space:pre-wrap}
  .tabs-bar{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;margin-bottom:8px}
  .tab-chip{white-space:nowrap;font-size:12px;padding:5px 10px;border-radius:999px}
  .tab-chip.active{border-color:var(--a);color:var(--a)}
  nav.bottom{position:fixed;bottom:0;left:0;right:0;display:flex;background:var(--s1);border-top:1px solid var(--b);padding:8px 12px calc(8px + env(safe-area-inset-bottom));gap:8px;justify-content:center}
  nav.bottom button{flex:1;max-width:220px;border:0;background:none;color:var(--t2);padding:8px}
  nav.bottom button.active{color:var(--a);background:rgba(197,243,107,.08)}
</style>
</head>
<body>
<header>
  <h1><span class="dot"></span>PexVeth Companion</h1>
  <button id="logoutBtn" hidden>Sign out</button>
</header>
<main id="app"></main>
<nav class="bottom" id="nav" hidden>
  <button data-tab="devices" class="active">Devices</button>
  <button data-tab="chats">Chats</button>
  <button data-tab="coding">Coding</button>
</nav>
<script>
(() => {
  const STORE = "pexveth.companion.tokens";
  const app = document.getElementById("app");
  const nav = document.getElementById("nav");
  const logoutBtn = document.getElementById("logoutBtn");
  const state = {
    tab: "devices",
    tokens: JSON.parse(localStorage.getItem(STORE) || "null"),
    sync: null,
    chats: [],
    activeChatId: null,
    activeChat: null,
    selectedDeviceId: null,
    selectedTabPath: null,
    status: "",
    err: "",
  };

  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v;
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null) n.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of kids) if (c !== null && c !== undefined) n.append(typeof c === "string" ? document.createTextNode(c) : c);
    return n;
  };

  // Phone access through a tunnel (D-035): each request is sealed with the key from the QR code, which
  // came in the #fragment and so never reached a server. Without a key (on this PC) requests go as they are.
  const E2E_STORE = "pexveth.companion.e2e:" + location.host;
  const frag = new URLSearchParams(location.hash.slice(1));
  const fragKey = frag.get("k");
  if (fragKey) {
    localStorage.setItem(E2E_STORE, fragKey);
    // The key leaves the address bar; a pairing code beside it stays.
    frag.delete("k");
    history.replaceState(null, "", location.pathname + location.search + (frag.toString() ? "#" + frag.toString() : ""));
  }
  const e2eKey = localStorage.getItem(E2E_STORE);
  const AAD = new TextEncoder().encode("pexveth-tunnel-v1");
  const toB64 = (buf) => { const b = new Uint8Array(buf); let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return btoa(s).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, ""); };
  const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
  let cryptoKey = null;
  const keyObj = async () => (cryptoKey ??= await crypto.subtle.importKey("raw", fromB64(e2eKey), "AES-GCM", false, ["encrypt", "decrypt"]));
  const sealObj = async (v) => { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, await keyObj(), new TextEncoder().encode(JSON.stringify(v))); return { iv: toB64(iv), ct: toB64(ct) }; };
  const openObj = async (o) => JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(o.iv), additionalData: AAD }, await keyObj(), fromB64(o.ct))));
  async function call(path, opts = {}) {
    if (!e2eKey) return fetch(path, opts);
    const headers = opts.headers || {};
    const env = { method: opts.method || "GET", path, auth: headers.authorization, body: opts.body, ts: Date.now(), nonce: toB64(crypto.getRandomValues(new Uint8Array(16))) };
    const res = await fetch("/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(await sealObj(env)) });
    if (!res.ok) return new Response(JSON.stringify({ error: { message: await res.text() } }), { status: res.status, headers: { "content-type": "application/json" } });
    const r = await openObj(await res.json());
    return new Response(r.status === 204 ? null : r.body, { status: r.status, headers: { "content-type": r.type } });
  }

  const saveTokens = (t) => { state.tokens = t; if (t) localStorage.setItem(STORE, JSON.stringify(t)); else localStorage.removeItem(STORE); };

  async function api(path, opts = {}) {
    const headers = { "content-type": "application/json", ...(opts.headers || {}) };
    if (state.tokens?.accessToken) headers.authorization = "Bearer " + state.tokens.accessToken;
    let res = await call(path, { ...opts, headers });
    if (res.status === 401 && state.tokens?.refreshToken && path !== "/v1/auth/refresh") {
      const rr = await call("/v1/auth/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: state.tokens.refreshToken }) });
      if (rr.ok) { const d = await rr.json(); saveTokens(d.tokens); headers.authorization = "Bearer " + d.tokens.accessToken; res = await call(path, { ...opts, headers }); }
      else { saveTokens(null); render(); throw new Error("Session expired"); }
    }
    if (!res.ok) {
      const d = await res.json().catch(() => null);
      throw new Error(d?.error?.message || ("HTTP " + res.status));
    }
    return res.status === 204 ? null : res.json();
  }

  async function refreshAll() {
    if (!state.tokens) return;
    try {
      const [sync, convos] = await Promise.all([api("/v1/device-sync/state"), api("/v1/conversations")]);
      state.sync = sync;
      state.chats = convos.conversations || [];
      if (!state.selectedDeviceId && sync.devices?.length) state.selectedDeviceId = sync.devices[0].id;
      if (state.activeChatId) state.activeChat = await api("/v1/conversations/" + encodeURIComponent(state.activeChatId));
      state.err = "";
    } catch (e) { state.err = e.message; }
    render();
  }

  function renderAuth() {
    nav.hidden = true; logoutBtn.hidden = true;
    const hashCode = new URLSearchParams(location.hash.slice(1)).get("code") || "";
    const codeInput = el("input", { placeholder: "PV-XXXX-XXXX", value: hashCode, autocomplete: "off" });
    const nameInput = el("input", { placeholder: "Device name (e.g. My Phone)", value: /Mobi|Android|iPhone/i.test(navigator.userAgent) ? "My Phone" : "Web Browser" });
    const emailInput = el("input", { type: "email", placeholder: "you@example.com" });
    const passInput = el("input", { type: "password", placeholder: "Password" });
    const msg = el("p", { class: "err" }, state.err);

    const pairBtn = el("button", { class: "primary", onclick: async () => {
      try {
        const res = await call("/v1/device-sync/pair", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: codeInput.value.trim(), device: { name: nameInput.value.trim() || "Companion", platform: /Android/i.test(navigator.userAgent) ? "android" : "web" } }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || "Pairing failed");
        saveTokens(data.tokens);
        history.replaceState(null, "", location.pathname);
        state.err = "";
        await refreshAll();
      } catch (e) { msg.textContent = e.message; }
    }}, "Pair & Continue");

    const loginBtn = el("button", { onclick: async () => {
      try {
        const res = await call("/v1/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: emailInput.value.trim(), password: passInput.value, device: { name: nameInput.value.trim() || "Companion", platform: /Android/i.test(navigator.userAgent) ? "android" : "web" } }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || "Sign-in failed");
        saveTokens(data.tokens);
        state.err = "";
        await refreshAll();
      } catch (e) { msg.textContent = e.message; }
    }}, "Sign in");

    app.replaceChildren(
      el("div", { class: "card" },
        el("h2", { style: "margin:0 0 6px;font-size:18px" }, "Pair your phone or browser"),
        el("p", { class: "muted" }, "Generate a pairing code in PexVeth Desktop (Settings → Sync) and enter it below."),
        el("label", { class: "small" }, "Pairing code"), codeInput,
        el("label", { class: "small", style: "display:block;margin-top:8px" }, "This device name"), nameInput,
        el("div", { class: "row" }, pairBtn),
      ),
      e2eKey
        ? el("div", { class: "card" }, el("p", { class: "muted" }, "Connected through an encrypted tunnel. Sign-in with a password works only on your PC; use a pairing code."), msg)
        : el("div", { class: "card" },
            el("h2", { style: "margin:0 0 6px;font-size:16px" }, "Or sign in with your account"),
            emailInput, passInput,
            el("div", { class: "row" }, loginBtn),
            msg,
          ),
    );
  }

  function renderDevices() {
    const devs = state.sync?.devices || [];
    const cmds = state.sync?.commands || [];
    const nodes = [
      el("div", { class: "row", style: "justify-content:space-between;margin:0 0 12px" },
        el("h2", { style: "margin:0;font-size:18px" }, "Synced Devices"),
        el("button", { onclick: refreshAll }, "Refresh"),
      ),
    ];
    if (!devs.length) nodes.push(el("div", { class: "card muted" }, "No devices have checked in yet. Open PexVeth Desktop to sync live."));
    for (const d of devs) {
      const studio = d.studioSnapshot;
      nodes.push(el("div", { class: "card" },
        el("div", { class: "row", style: "justify-content:space-between;margin:0" },
          el("strong", {}, d.deviceName),
          el("span", { class: "badge" }, d.platform),
        ),
        el("p", { class: "small", style: "margin:6px 0" }, "Workspace: " + d.activeWorkspace + " · Seen " + new Date(d.lastSeenAt).toLocaleTimeString()),
        studio?.projectName ? el("p", { class: "muted", style: "margin:4px 0" }, "Coding: " + studio.projectName + (studio.activePath ? " (" + studio.activePath + ")" : "")) : null,
        el("div", { class: "row" },
          d.activeConversationId ? el("button", { class: "primary", onclick: async () => { state.activeChatId = d.activeConversationId; state.tab = "chats"; await refreshAll(); } }, "Continue Chat") : null,
          studio ? el("button", { onclick: () => { state.selectedDeviceId = d.id; state.selectedTabPath = studio.activePath || studio.tabs[0]?.path || null; state.tab = "coding"; render(); } }, "Continue Coding") : null,
        ),
      ));
    }
    if (cmds.length) {
      nodes.push(el("h3", { style: "font-size:15px;margin:16px 0 8px" }, "Pending Commands (" + cmds.length + ")"));
      for (const c of cmds) {
        nodes.push(el("div", { class: "card" },
          el("span", { class: "badge" }, c.kind),
          el("p", { class: "muted", style: "margin:6px 0 0" }, c.payload.prompt || c.payload.path || c.payload.conversationId || ""),
        ));
      }
    }
    app.replaceChildren(...nodes);
  }

  function renderChats() {
    if (state.activeChatId && state.activeChat) {
      const c = state.activeChat;
      const input = el("textarea", { rows: 2, placeholder: "Continue this chat from here…" });
      const sendBtn = el("button", { class: "primary", onclick: async () => {
        const text = input.value.trim();
        if (!text) return;
        sendBtn.disabled = true;
        try {
          const res = await call("/v1/conversations/" + encodeURIComponent(state.activeChatId) + "/reply", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer " + state.tokens.accessToken },
            body: JSON.stringify({ model: "auto", content: text }),
          });
          if (!res.ok) throw new Error("Failed: " + res.status);
          await res.text();
          input.value = "";
          await refreshAll();
        } catch (e) { state.err = e.message; render(); }
      }}, "Send");
      const msgs = (c.messages || []).filter((m) => m.role === "user" || m.role === "assistant").map((m) =>
        el("div", { class: "msg " + m.role }, m.content || (m.status === "error" ? "(error)" : "")),
      );
      app.replaceChildren(
        el("div", { class: "row", style: "margin:0 0 12px" },
          el("button", { onclick: () => { state.activeChatId = null; state.activeChat = null; render(); } }, "← Back"),
          el("strong", { style: "flex:1" }, c.conversation?.title || "Chat"),
        ),
        ...msgs,
        el("div", { class: "card" }, input, el("div", { class: "row" }, sendBtn)),
      );
      return;
    }
    const items = state.chats.map((c) => el("div", { class: "card", style: "cursor:pointer", onclick: async () => { state.activeChatId = c.id; await refreshAll(); } },
      el("strong", {}, c.title),
      el("p", { class: "small", style: "margin:4px 0 0" }, new Date(c.updatedAt).toLocaleString()),
    ));
    app.replaceChildren(
      el("h2", { style: "margin:0 0 12px;font-size:18px" }, "Conversations"),
      ...(items.length ? items : [el("div", { class: "card muted" }, "No conversations yet.")]),
    );
  }

  function renderCoding() {
    const devs = (state.sync?.devices || []).filter((d) => d.studioSnapshot);
    const dev = devs.find((d) => d.id === state.selectedDeviceId) || devs[0];
    if (!dev) {
      app.replaceChildren(el("div", { class: "card muted" }, "No live Studio coding session synced yet. Open a project in PexVeth Studio on your PC."));
      return;
    }
    const snap = dev.studioSnapshot;
    const activeTab = snap.tabs.find((t) => t.path === state.selectedTabPath) || snap.tabs[0];
    const editor = el("textarea", { class: "code", value: activeTab ? activeTab.content : "" });
    const promptInput = el("textarea", { rows: 2, placeholder: "Send a coding prompt to Studio Assistant on " + dev.deviceName + "…" });
    const feedback = el("p", { class: state.err ? "err" : "ok" }, state.err || state.status);

    const tabsBar = el("div", { class: "tabs-bar" },
      ...snap.tabs.map((t) => el("button", {
        class: "tab-chip" + (activeTab?.path === t.path ? " active" : ""),
        onclick: () => { state.selectedTabPath = t.path; render(); },
      }, t.path.split("/").pop() + (t.modified ? " *" : ""))),
    );

    const pushEditBtn = el("button", { class: "primary", disabled: !activeTab, onclick: async () => {
      try {
        await api("/v1/device-sync/commands", { method: "POST", body: JSON.stringify({ targetDeviceId: dev.id, kind: "studio_edit", payload: { path: activeTab.path, content: editor.value }, fromDevice: "Companion Web" }) });
        state.status = "Queued edit for " + activeTab.path + " on " + dev.deviceName;
        state.err = "";
        await refreshAll();
      } catch (e) { state.err = e.message; render(); }
    }}, "Send Edit to PC");

    const sendPromptBtn = el("button", { class: "primary", onclick: async () => {
      const p = promptInput.value.trim();
      if (!p) return;
      try {
        await api("/v1/device-sync/commands", { method: "POST", body: JSON.stringify({ targetDeviceId: dev.id, kind: "studio_prompt", payload: { prompt: p }, fromDevice: "Companion Web" }) });
        state.status = "Queued coding prompt for " + dev.deviceName;
        state.err = "";
        promptInput.value = "";
        await refreshAll();
      } catch (e) { state.err = e.message; render(); }
    }}, "Send Coding Prompt");

    app.replaceChildren(
      el("div", { class: "card" },
        el("div", { class: "row", style: "justify-content:space-between;margin:0" },
          el("strong", {}, (snap.projectName || "Studio") + " · " + dev.deviceName),
          el("button", { onclick: refreshAll }, "Refresh"),
        ),
        tabsBar,
        activeTab ? el("p", { class: "small", style: "margin:0 0 4px" }, activeTab.path) : null,
        activeTab ? editor : el("p", { class: "muted" }, "No open text files."),
        el("div", { class: "row" }, pushEditBtn),
      ),
      el("div", { class: "card" },
        el("strong", {}, "Continue with Studio Assistant"),
        promptInput,
        el("div", { class: "row" }, sendPromptBtn),
        feedback,
        ...(snap.assistantMessages || []).slice(-4).map((m) => el("div", { class: "msg " + m.role, style: "margin-top:8px" }, m.content)),
      ),
      snap.lastRun ? el("div", { class: "card" },
        el("strong", {}, "Last command: " + snap.lastRun.command),
        el("span", { class: "badge", style: "margin-left:8px" }, snap.lastRun.running ? "running" : "exit " + snap.lastRun.exitCode),
        el("pre", {}, snap.lastRun.output || "(no output)"),
      ) : null,
    );
  }

  function render() {
    if (!state.tokens) return renderAuth();
    nav.hidden = false; logoutBtn.hidden = false;
    for (const b of nav.querySelectorAll("button")) b.classList.toggle("active", b.dataset.tab === state.tab);
    if (state.tab === "devices") renderDevices();
    else if (state.tab === "chats") renderChats();
    else renderCoding();
  }

  for (const b of nav.querySelectorAll("button")) b.addEventListener("click", () => { state.tab = b.dataset.tab; state.status = ""; render(); });
  logoutBtn.addEventListener("click", () => { saveTokens(null); state.sync = null; state.chats = []; state.activeChat = null; render(); });

  if (state.tokens) refreshAll();
  else render();
})();
</script>
</body>
</html>`;

/** Serves the mobile-friendly zero-dependency Companion web app at `/companion` and `/sync`. */
export function registerCompanionWebRoutes(app: FastifyInstance): void {
  const send = (_req: unknown, reply: { header: (k: string, v: string) => unknown; type: (t: string) => { send: (b: string) => unknown } }) => {
    reply.header("content-security-policy", "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'");
    reply.header("cache-control", "no-store");
    return reply.type("text/html; charset=utf-8").send(COMPANION_HTML);
  };
  app.get("/companion", send);
  app.get("/sync", send);
}
