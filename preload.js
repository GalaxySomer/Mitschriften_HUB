const { contextBridge, ipcRenderer, webFrame } = require("electron");
contextBridge.exposeInMainWorld("mitschriftenNative", {
  prompt: (m, d) => ipcRenderer.sendSync("prompt", m, d),
  alert: m => ipcRenderer.sendSync("alert", m),
  confirm: m => ipcRenderer.sendSync("confirm", m),
  printPdf: title => ipcRenderer.invoke("print-pdf", title),
  fullscreen: () => ipcRenderer.send("toggle-fullscreen"),
  avrPorts: () => ipcRenderer.invoke("avr-ports"),
  avrFlash: o => ipcRenderer.invoke("avr-flash", o),
  getDesign: () => ipcRenderer.sendSync("design-get"),
  setDesign: d => ipcRenderer.send("design-set", d),
  onAvrLog: fn => { const h = (e, t) => fn(String(t)); ipcRenderer.on("avr-log", h); return () => ipcRenderer.removeListener("avr-log", h); }
});
// Verbindung zwischen den Apps über den HUB (z. B. Skriva ↔ Diaplot)
const appId = (process.argv.find(a => a.startsWith("--hub-app=")) || "").slice(10);
contextBridge.exposeInMainWorld("hubLink", {
  app: appId,
  // Block in einer anderen App bearbeiten lassen; Ergebnis kommt über onResult
  edit: (target, payload) => ipcRenderer.invoke("link:edit", target, payload),
  onResult: fn => ipcRenderer.on("link:result", (e, r) => fn(r)),
  // Ziel-App: Aufträge empfangen und beantworten
  onEdit: fn => ipcRenderer.on("link:edit", (e, job) => fn(job)),
  onSourceClosed: fn => ipcRenderer.on("link:source-closed", (e, ids) => fn(ids)),
  ready: () => ipcRenderer.send("link:ready"),
  reply: (job, block, error) => ipcRenderer.invoke("link:reply", job, block, error || null),
  // Quelle → Ziel: Block hat sich in der Quelle geändert (Live in beide Richtungen, ab HUB 2.5.0)
  update: (job, payload) => ipcRenderer.invoke("link:update", job, payload),
  onUpdate: fn => ipcRenderer.on("link:update", (e, u) => fn(u)),
  // Drag & Drop zwischen den App-Fenstern (Ersatzweg, falls das Betriebssystem Daten unterwegs verliert)
  dragging: json => ipcRenderer.send("link:drag", json),
  takeDrag: () => ipcRenderer.sendSync("link:take-drag"),
  installed: id => ipcRenderer.sendSync("link:installed", id),
  running: () => ipcRenderer.sendSync("link:running")
});
// Ordnerzugriff über den HUB: der gewählte Ordner bleibt je App gespeichert (siehe main.js „Ordnerzugriff“)
const fsc = (ch, ...a) => ipcRenderer.invoke(ch, ...a).then(r => { if (r && r.ok) return r.v; const er = new Error((r && r.error) || "Fehler"); er.name = (r && r.name) || "Error"; throw er; });
contextBridge.exposeInMainWorld("hubFs", {
  root: () => fsc("fs:root"),
  pick: () => fsc("fs:pick"),
  list: parts => fsc("fs:list", parts),
  stat: parts => fsc("fs:stat", parts),
  read: parts => fsc("fs:read", parts),
  write: (parts, data) => fsc("fs:write", parts, data),
  touch: parts => fsc("fs:touch", parts),
  mkdir: parts => fsc("fs:mkdir", parts),
  remove: parts => fsc("fs:remove", parts),
  move: (from, to) => fsc("fs:move", from, to),
  reveal: parts => fsc("fs:reveal", parts)
});
// Python lokal (ab HUB 2.5.0): Umgebung .venv im Ordner der App, pip, Skripte starten. Siehe main.js „Python für Apps“
const pyc = (ch, ...a) => ipcRenderer.invoke(ch, ...a).then(r => { if (r && r.ok) return r.v; throw new Error((r && r.error) || "Fehler"); });
contextBridge.exposeInMainWorld("hubPy", {
  status: () => pyc("py:status"),
  setup: () => pyc("py:setup"),
  pip: (cmd, names, opts) => pyc("py:pip", cmd, names, opts || null),
  packages: () => pyc("py:packages"),
  pureFiles: skip => pyc("py:pureFiles", skip || []),
  run: o => pyc("py:run", o),
  input: (id, text) => ipcRenderer.invoke("py:input", id, text),
  stop: id => ipcRenderer.invoke("py:stop", id),
  revealEnv: () => pyc("py:revealEnv"),
  onEvent: fn => { const h = (e, v) => fn(v); ipcRenderer.on("py:event", h); return () => ipcRenderer.removeListener("py:event", h); },
  onLog: fn => { const h = (e, v) => fn(String(v)); ipcRenderer.on("py:log", h); return () => ipcRenderer.removeListener("py:log", h); },
  onProgress: fn => { const h = (e, v) => fn(v); ipcRenderer.on("py:progress", h); return () => ipcRenderer.removeListener("py:progress", h); }
});
// Arduino (ab HUB 2.6.0, für Assemblix): Anschlüsse, Board prüfen, Hochladen mit avrdude, serielle Verbindung. Siehe main.js „Arduino für Apps“
const ardc = (ch, ...a) => ipcRenderer.invoke(ch, ...a).then(r => { if (r && r.ok) return r.v; throw new Error((r && r.error) || "Fehler"); });
contextBridge.exposeInMainWorld("hubArduino", {
  ports: () => ardc("ard:ports"),
  check: o => ardc("ard:check", o),
  flash: o => ardc("ard:flash", o),
  tool: () => ardc("ard:tool"),
  onLog: fn => { const h = (e, t) => fn(String(t)); ipcRenderer.on("ard:log", h); return () => ipcRenderer.removeListener("ard:log", h); },
  serialOpen: o => ardc("serial:open", o),
  serialWrite: (id, text) => ipcRenderer.invoke("serial:write", id, String(text)),
  serialClose: id => ipcRenderer.invoke("serial:close", id),
  onSerial: fn => { const h = (e, v) => fn(v); ipcRenderer.on("serial:event", h); return () => ipcRenderer.removeListener("serial:event", h); }
});
// Eigene Einstellungen der App aus den App-Einstellungen im HUB (ab 2.5.1)
contextBridge.exposeInMainWorld("hubApp", {
  options: () => ipcRenderer.sendSync("app:options"),
  onOptions: fn => ipcRenderer.on("app:options", (e, o) => fn(o)),
  openSettings: () => ipcRenderer.send("app:openSettings"),
  // eigene Einstellung ändern (ab 2.8.0) → { ok, options }
  setOption: (key, val) => ipcRenderer.invoke("app:setOption", String(key), String(val))
});
// App-Umschalter: installierte Apps anzeigen und zu einer anderen App oder zum HUB wechseln, ohne diese App zu schließen.
// Eine App setzt dafür nur einen leeren Platzhalter <span id="hub-switcher"></span> in ihre Kopfzeile, den Rest macht der HUB.
// Dateien mit der passenden App öffnen (ab 2.6.1): target(name) → {id, name} oder null; file(parts) gibt die Datei weiter
contextBridge.exposeInMainWorld("hubFile", {
  target: name => ipcRenderer.sendSync("open:target", String(name || "")),
  file: parts => ipcRenderer.invoke("open:file", parts),
  // Ziel-App: weitergereichte Datei empfangen ({parts, name, source, data?}); data nur, wenn die Ziel-App keinen Ordner hat. Danach hubLink.ready() aufrufen
  onFile: fn => ipcRenderer.on("open:file", (e, f) => fn(f))
});
// Allgemeiner Kanal zwischen den Apps (ab 2.7.0): beliebige Themen, ohne dass der HUB sie kennen muss
contextBridge.exposeInMainWorld("hubBus", {
  version: 1,
  // Nachricht an eine App; opts: { launch: true (starten, falls sie nicht läuft), focus: true (Fenster nach vorne) }
  send: (app, topic, data, opts) => ipcRenderer.invoke("bus:send", String(app), String(topic), data, opts || {}),
  // Anfrage mit Antwort: → { ok, data } oder { ok: false, error, timeout?, closed? }; opts wie send, dazu timeout (ms)
  request: (app, topic, data, opts) => ipcRenderer.invoke("bus:request", String(app), String(topic), data, opts || {}),
  // an alle anderen laufenden Apps
  broadcast: (topic, data) => ipcRenderer.invoke("bus:broadcast", String(topic), data),
  // Nachrichten empfangen: fn({ topic, data, from, fromName, request? }); bei request mit reply(...) antworten. Gibt eine Abmelde-Funktion zurück
  on: fn => { const h = (e, m) => fn(m); ipcRenderer.on("bus:msg", h); return () => ipcRenderer.removeListener("bus:msg", h); },
  reply: (request, data, error) => ipcRenderer.invoke("bus:reply", String(request), data, error || null),
  // eigenes Fenster (ohne app) oder das einer anderen App nach vorne holen
  focus: app => ipcRenderer.invoke("bus:focus", app || null),
  // alle Apps mit { id, name, installed, running, ready }
  apps: () => ipcRenderer.sendSync("bus:apps")
});
// Browser-Apps (ab 2.8.0, Librario): Webseiten in <webview>, neue Fenster als Tabs, Tastenkürzel und Downloads über den HUB. Siehe main.js „Browser-Apps“
contextBridge.exposeInMainWorld("hubWeb", {
  version: 1,
  // Seite will ein neues Fenster öffnen: fn({ url, disposition, from })
  onOpen: fn => { const h = (e, v) => fn(v); ipcRenderer.on("web:open", h); return () => ipcRenderer.removeListener("web:open", h); },
  // Tastenkürzel, während eine Webseite den Fokus hat: fn({ key, code, ctrl, shift, alt, from })
  onKey: fn => { const h = (e, v) => fn(v); ipcRenderer.on("web:key", h); return () => ipcRenderer.removeListener("web:key", h); },
  // Downloads: fn({ id, name, url, total, received, state: progressing|done|cancelled|failed, paused, target, saved, parts, error })
  onDownload: fn => { const h = (e, v) => fn(v); ipcRenderer.on("web:dl", h); return () => ipcRenderer.removeListener("web:dl", h); },
  downloads: () => fsc("web:downloads"),
  // where: { parts, name } im Ordner der App · { pick: true, name, dir? } mit Dialog · { downloads: true, name } in „Downloads“
  save: (id, where) => fsc("web:save", String(id), where || {}),
  cancel: id => fsc("web:dl", String(id), "cancel"),
  pause: id => fsc("web:dl", String(id), "pause"),
  resume: id => fsc("web:dl", String(id), "resume"),
  open: id => fsc("web:dl", String(id), "open"),
  reveal: id => fsc("web:dl", String(id), "reveal"),
  forget: id => fsc("web:dl", String(id), "forget"),
  folders: () => fsc("web:folders"),
  clear: what => fsc("web:clear", what || []),
  // Suchvorschläge der Suchmaschine (ab 2.9.0): engine = duckduckgo|google|ecosia|startpage|bing → [Text, …]
  suggest: (engine, q) => fsc("web:suggest", String(engine), String(q))
});
// Passwörter über KeePassXC (ab 2.9.0, nur Browser-Apps). Fehler haben name = Code (NOT_FOUND, LOCKED, NOT_ASSOCIATED, DENIED, TIMEOUT …)
const kpc = (ch, ...a) => ipcRenderer.invoke(ch, ...a).then(r => { if (r && r.ok) return r.v; const m = String((r && r.error) || "Fehler"), i = m.indexOf("|"); const er = new Error(i > 0 ? m.slice(i + 1) : m); er.name = i > 0 ? m.slice(0, i) : "Error"; throw er; });
contextBridge.exposeInMainWorld("hubPass", {
  version: 1,
  status: () => kpc("pass:status"),
  associate: () => kpc("pass:associate"),
  logins: (url, submitUrl, unlock) => kpc("pass:logins", String(url), submitUrl ? String(submitUrl) : null, !!unlock),
  totp: uuid => kpc("pass:totp", String(uuid)),
  save: o => kpc("pass:save", o || {}),
  generate: () => kpc("pass:generate"),
  locate: () => kpc("pass:locate"),
  onState: fn => { const h = (e, v) => fn(v); ipcRenderer.on("pass:state", h); return () => ipcRenderer.removeListener("pass:state", h); }
});
// KI-Assistent (ab 2.11.0): Anbieter, Modell und Schlüssel stellt man im HUB ein; die App schickt nur den Inhalt der Anfrage.
// request(id, provider, body) → { status, json, model }; body im Format des Anbieters (Anthropic Messages oder OpenAI Chat Completions), ohne model
contextBridge.exposeInMainWorld("hubAI", {
  version: 1,
  status: () => { try { return ipcRenderer.sendSync("ai:status"); } catch (e) { return null; } },
  request: (id, provider, body) => ipcRenderer.invoke("ai:request", String(id), String(provider), body).then(r => { if (r && r.ok) return r.v; const er = new Error((r && r.error) || "Fehler"); er.name = (r && r.name) || "Error"; throw er; }),
  abort: id => ipcRenderer.send("ai:abort", String(id)),
  openSettings: () => ipcRenderer.send("ai:openSettings"),
  onChange: fn => { const h = (e, s) => fn(s); ipcRenderer.on("ai:changed", h); return () => ipcRenderer.removeListener("ai:changed", h); }
});
contextBridge.exposeInMainWorld("hubNav", {
  list: () => ipcRenderer.sendSync("nav:list"),
  open: id => ipcRenderer.send("nav:open", String(id))
});
/* Librario daneben (ab 2.10.0): Browser-App als Spalte rechts im Fenster jeder anderen App.
   Die App selbst rückt zusammen (siehe side:layout unten) und bekommt das Ereignis „hub-side“ (detail "open"/"closed"),
   damit sie eine eigene Daneben-Spalte solange ausblenden kann. */
const sideHost = (process.argv.find(a => a.startsWith("--hub-side=")) || "").slice(11);
contextBridge.exposeInMainWorld("hubSide", {
  host: sideHost || null,                       // in Librario daneben: ID der App, in der es steckt
  info: () => { try { return ipcRenderer.sendSync("side:info"); } catch (e) { return { can: false, open: false }; } },
  toggle: () => ipcRenderer.invoke("side:toggle", {}),
  open: url => ipcRenderer.invoke("side:toggle", { open: true, url: typeof url === "string" ? url : undefined }),
  close: () => sideHost ? ipcRenderer.send("side:close") : ipcRenderer.invoke("side:toggle", { open: false }),
  width: (screenX, done) => ipcRenderer.send("side:width", Number(screenX), !!done),
  popout: url => ipcRenderer.send("side:popout", typeof url === "string" ? url : ""),
  onChange: fn => { const h = (e, st) => fn({ open: !!st.open, name: String(st.name || "") }); ipcRenderer.on("side:layout", h); return () => ipcRenderer.removeListener("side:layout", h); }
});
let sideOpenNow = false;
ipcRenderer.on("side:layout", (e, st) => {
  const w = st.open ? Math.round(st.w / (webFrame.getZoomFactor() || 1)) : 0;
  let el = document.getElementById("__hub-side-css");
  if (w) {
    if (!el) { el = document.createElement("style"); el.id = "__hub-side-css"; document.documentElement.appendChild(el); }
    // die ganze Seite wird schmaler; transform macht body zum Bezugsrahmen auch für position: fixed (Menüs, Dialoge)
    el.textContent = "html { overflow: hidden !important; } body { position: fixed !important; left: 0 !important; top: 0 !important; bottom: 0 !important; right: " + w + "px !important;" +
      " width: auto !important; height: auto !important; min-width: 0 !important; max-width: none !important; margin: 0 !important; transform: translateZ(0); }";
  } else if (el) el.remove();
  webFrame.executeJavaScript("window.__hubSideW = " + w + ";");
  document.documentElement.classList.toggle("hub-side-open", !!w);
  if (sideOpenNow !== !!st.open) { sideOpenNow = !!st.open; window.dispatchEvent(new CustomEvent("hub-side", { detail: sideOpenNow ? "open" : "closed" })); }
  window.dispatchEvent(new Event("resize"));
});
const SWITCHER_CSS = `
:host { display: inline-flex; position: relative; vertical-align: middle; font: 13.5px "Segoe UI", system-ui, -apple-system, sans-serif; }
button { font: inherit; cursor: pointer; }
.btn { width: 34px; height: 34px; display: grid; place-items: center; border: 0; border-radius: 9px; background: transparent; color: inherit; padding: 0; position: relative; }
.btn:hover, .btn.open { background: rgba(120, 130, 160, .16); }
.btn.web { margin-left: 2px; } .btn.web.on { background: rgba(14, 165, 233, .16); color: #0284c7; } .btn[hidden] { display: none; }
.btn svg { width: 18px; height: 18px; opacity: .8; }
.btn .dot { position: absolute; top: 5px; right: 5px; width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; box-shadow: 0 0 0 2px #fff; }
.pop { position: absolute; top: calc(100% + 8px); left: 0; z-index: 2147483000; width: 270px; padding: 6px; background: #fff; color: #1d2433; border-radius: 14px;
  box-shadow: 0 12px 40px rgba(15, 23, 42, .22), 0 0 0 1px rgba(15, 23, 42, .06); animation: in .14s ease-out; }
@keyframes in { from { opacity: 0; transform: translateY(-4px); } }
.head { padding: 6px 10px 4px; font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: #8a93a6; }
.it { width: 100%; display: flex; align-items: center; gap: 10px; padding: 8px 10px; border: 0; border-radius: 9px; background: none; color: inherit; text-align: left; }
.it:hover:not([disabled]) { background: #f1f3f8; }
.it[disabled] { cursor: default; }
.it img, .it .hubic { width: 28px; height: 28px; border-radius: 7px; flex: none; }
.it .hubic { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; padding: 6px; box-sizing: border-box; background: #1d2433; }
.it .hubic i { border-radius: 2px; } .it .hubic i:nth-child(1) { background: #7c8cff; } .it .hubic i:nth-child(2) { background: #2dd4bf; } .it .hubic i:nth-child(3) { background: #f472b6; } .it .hubic i:nth-child(4) { background: #fbbf24; }
.it b { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tag { font-size: 11.5px; color: #8a93a6; white-space: nowrap; }
.tag.run::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #22c55e; margin-right: 5px; vertical-align: 1px; }
.tag.upd { color: #b45309; background: #fef3c7; padding: 2px 7px; border-radius: 99px; font-weight: 600; }
.sep { height: 1px; background: #eceef3; margin: 5px 6px; }
`;
function mountSwitcher() {
  const host = document.getElementById("hub-switcher");
  if (!host || host.shadowRoot) return;
  const root = host.attachShadow({ mode: "open" });
  host.classList.add("on");
  root.innerHTML = '<style>' + SWITCHER_CSS + '</style><button class="btn" title="Zu einer anderen App wechseln" aria-haspopup="true">' +
    '<svg viewBox="0 0 18 18" fill="currentColor"><rect x="1" y="1" width="6.5" height="6.5" rx="2"/><rect x="10.5" y="1" width="6.5" height="6.5" rx="2"/><rect x="1" y="10.5" width="6.5" height="6.5" rx="2"/><rect x="10.5" y="10.5" width="6.5" height="6.5" rx="2"/></svg></button>';
  const btn = root.querySelector(".btn");
  // Librario daneben öffnen/schließen (ab 2.10.0)
  const web = document.createElement("button");
  web.className = "btn web"; web.hidden = true;
  web.innerHTML = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.5" y="2.5" width="15" height="13" rx="2.5"/><path d="M10.5 2.5v13"/><circle cx="13.5" cy="7" r=".9" fill="currentColor" stroke="none"/><path d="M12 10h3M12 12h3"/></svg>';
  root.appendChild(web);
  const webSync = () => { let i = { can: false, open: false }; try { i = ipcRenderer.sendSync("side:info"); } catch (e) {} web.hidden = !i.can || !!i.inApp; web.classList.toggle("on", !!i.open);
    web.title = (i.open ? i.name + " daneben schließen" : (i.name || "Librario") + " daneben öffnen") + " (Strg+Umschalt+L)"; };
  web.onclick = e => { e.stopPropagation(); ipcRenderer.invoke("side:toggle", {}).then(r => { if (r && r.error) alertBox(r.error); webSync(); }); };
  const alertBox = m => { try { ipcRenderer.sendSync("alert", m); } catch (e) {} };
  ipcRenderer.on("side:layout", webSync);
  ipcRenderer.on("nav:changed", webSync);
  webSync();
  let pop = null;
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const close = () => { if (pop) { pop.remove(); pop = null; btn.classList.remove("open"); } };
  const dot = () => { let d = { apps: [] }; try { d = ipcRenderer.sendSync("nav:list"); } catch (e) {} const on = d.hubUpdate || d.apps.some(a => a.update); let el = btn.querySelector(".dot"); if (on && !el) btn.insertAdjacentHTML("beforeend", '<span class="dot"></span>'); else if (!on && el) el.remove(); };
  btn.onclick = e => {
    e.stopPropagation();
    if (pop) return close();
    const d = ipcRenderer.sendSync("nav:list");
    const upd = d.apps.filter(a => a.update).length + (d.hubUpdate ? 1 : 0);
    pop = document.createElement("div");
    pop.className = "pop";
    pop.innerHTML = '<div class="head">Apps</div>' + d.apps.map(a =>
      '<button class="it" data-id="' + esc(a.id) + '"' + (a.current ? " disabled" : "") + '><img src="' + esc(a.icon) + '" alt=""><b>' + esc(a.name) + "</b>" +
      (a.update ? '<span class="tag upd">Update</span>' : a.current ? '<span class="tag">Geöffnet</span>' : a.running ? '<span class="tag run">Läuft</span>' : "") + "</button>").join("") +
      '<div class="sep"></div><button class="it" data-id="' + (upd ? "updates" : "hub") + '"><span class="hubic"><i></i><i></i><i></i><i></i></span><b>HUB öffnen</b>' +
      (upd ? '<span class="tag upd">' + (upd === 1 ? "1 Update" : upd + " Updates") + "</span>" : "") + "</button>";
    pop.onclick = ev => { const it = ev.target.closest(".it"); if (!it || it.disabled) return; close(); ipcRenderer.send("nav:open", it.dataset.id); };
    root.appendChild(pop);
    btn.classList.add("open");
    // nicht über den rechten Fensterrand hinaus
    const r = pop.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) pop.style.left = (window.innerWidth - 8 - r.right) + "px";
  };
  document.addEventListener("mousedown", e => { if (pop && !e.composedPath().includes(host)) close(); }, true);
  document.addEventListener("keydown", e => { if (e.key === "Escape") close(); }, true);
  window.addEventListener("blur", close);
  ipcRenderer.on("nav:changed", dot);
  dot();
}
/* „Im Internet suchen“ (ab 2.9.0): Markiert man in einer App Text, erscheint darunter ein Knopf, der die Suche im Browser des HUB (Librario) öffnet.
   Nur, wenn eine Browser-App installiert ist und ihre Einstellung „markieren“ an ist. */
const SEARCH_CSS = `
:host { all: initial; position: fixed; z-index: 2147483600; font: 600 12.5px "Segoe UI", system-ui, -apple-system, sans-serif; }
:host([hidden]) { display: none !important; }   /* „all: initial“ hebt sonst das hidden-Attribut auf, der Knopf bliebe sichtbar */
button { display: inline-flex; align-items: center; gap: 6px; border: 0; cursor: pointer; padding: 6px 12px 6px 9px; border-radius: 99px; color: #fff; font: inherit; white-space: nowrap;
  background: linear-gradient(135deg, #0ea5e9, #a855f7); box-shadow: 0 6px 18px rgba(15, 23, 42, .25), 0 0 0 1px rgba(255, 255, 255, .25) inset; animation: in .12s ease-out; }
button:hover { filter: brightness(1.08); }
svg { width: 14px; height: 14px; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; }
@keyframes in { from { opacity: 0; transform: translateY(-3px); } }
`;
function mountSearch() {
  if (document.getElementById("__hub-search")) return;
  const host = document.createElement("div");
  host.id = "__hub-search"; host.hidden = true; host.style.display = "none";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = "<style>" + SEARCH_CSS + '</style><button title="Markierten Text im Internet suchen"><svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><span>Im Internet suchen</span></button>';
  document.documentElement.appendChild(host);
  const btn = root.querySelector("button");
  let text = "", timer = 0;
  const hide = () => { host.hidden = true; host.style.display = "none"; text = ""; };
  // markierter Text und Stelle: normale Markierung oder Markierung in einem Eingabefeld
  const current = () => {
    const a = document.activeElement;
    // Eingabefeld: nur sichtbare, echte Felder (versteckte Textfelder von Editoren behalten sonst ihre alte Markierung)
    const field = a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT" && /^(text|search|url|email|)$/i.test(a.type)) && a.type !== "password";
    if (field) {
      const r = a.getBoundingClientRect(), cs = getComputedStyle(a);
      if (a.selectionStart === a.selectionEnd || r.width < 24 || r.height < 12 || cs.opacity === "0" || cs.visibility === "hidden" || a.closest("[aria-hidden=true]")) return null;
      return { t: a.value.slice(a.selectionStart, a.selectionEnd), rect: { left: r.left + 8, bottom: Math.min(r.bottom, r.top + 40) } };
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const rg = sel.getRangeAt(0), rs = rg.getClientRects(), last = rs.length ? rs[rs.length - 1] : rg.getBoundingClientRect();
    if (!last || !last.width && !last.height || last.bottom < 0 || last.top > innerHeight) return null;
    const first = rs.length ? rs[0] : last;
    return { t: sel.toString(), rect: { left: Math.min(first.left, last.left), bottom: last.bottom } };
  };
  const check = () => {
    const c = current(), t = c ? c.t.replace(/\s+/g, " ").trim() : "";
    if (!t || t.length < 2 || t.length > 300) return hide();
    let info = null; try { info = ipcRenderer.sendSync("web:searchInfo"); } catch (e) {}
    if (!info || !info.on) return hide();
    text = t;
    btn.querySelector("span").textContent = "Im Internet suchen";
    btn.title = "„" + (t.length > 60 ? t.slice(0, 58) + "…" : t) + "“ in " + info.name + " suchen";
    host.hidden = false; host.style.display = "";
    const w = host.offsetWidth || 150;
    host.style.left = Math.max(6, Math.min(innerWidth - w - 6, c.rect.left)) + "px";
    host.style.top = Math.max(6, Math.min(innerHeight - 40, c.rect.bottom + 8)) + "px";
  };
  btn.addEventListener("mousedown", e => e.preventDefault());   // Markierung bleibt bestehen
  btn.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); const t = text; hide(); if (t) ipcRenderer.send("web:search", t); });
  document.addEventListener("selectionchange", () => { clearTimeout(timer); timer = setTimeout(check, 250); });
  // Klick woanders oder Tippen: Knopf sofort weg, nach dem Loslassen neu prüfen (sonst bleibt er stehen, wenn eine App die Markierung selbst entfernt)
  document.addEventListener("mousedown", e => { if (!e.composedPath().includes(host)) { clearTimeout(timer); hide(); } }, true);
  document.addEventListener("mouseup", e => { if (e.composedPath().includes(host)) return; clearTimeout(timer); timer = setTimeout(check, 120); }, true);
  document.addEventListener("keydown", e => { if (e.key === "Shift" || e.ctrlKey || e.metaKey) return; clearTimeout(timer); hide(); }, true);
  document.addEventListener("keyup", e => { if (e.shiftKey || e.key === "Shift") { clearTimeout(timer); timer = setTimeout(check, 150); } }, true);
  document.addEventListener("input", () => { clearTimeout(timer); hide(); }, true);
  // Sicherheitsnetz: Markierung weg, ohne dass ein Ereignis kam
  setInterval(() => { if (!host.hidden) { const c = current(); if (!c || c.t.replace(/\s+/g, " ").trim() !== text) hide(); } }, 700);
  document.addEventListener("scroll", hide, true);
  window.addEventListener("blur", hide);
}
window.addEventListener("DOMContentLoaded", () => {
  mountSwitcher();
  mountSearch();   // zeigt sich nur, wenn der HUB es erlaubt (nicht in der Browser-App selbst)
  // falls die App ihre Kopfzeile erst später baut
  if (!document.getElementById("hub-switcher")) { const mo = new MutationObserver(() => { if (document.getElementById("hub-switcher")) { mo.disconnect(); mountSwitcher(); } }); mo.observe(document.documentElement, { childList: true, subtree: true }); setTimeout(() => mo.disconnect(), 15000); }
});
ipcRenderer.on("fkey", (e, k) => window.dispatchEvent(new CustomEvent("app-fkey", { detail: String(k) })));
// window.prompt und window.print im Programm ersetzen, alles andere bleibt wie im Browser
webFrame.executeJavaScript(`(() => {
  window.prompt = (m, d) => window.mitschriftenNative.prompt(m, d);
  window.alert = m => { window.mitschriftenNative.alert(m); };
  window.confirm = m => window.mitschriftenNative.confirm(m);
  window.print = () => { window.dispatchEvent(new Event("beforeprint")); window.mitschriftenNative.printPdf(document.title).finally(() => window.dispatchEvent(new Event("afterprint"))); };
  window.__desktop = true;
  // Librario daneben: innerWidth ist nur der Teil, der der App bleibt (Menüs und Hinweise rechnen damit)
  const iw = Object.getOwnPropertyDescriptor(window, "innerWidth");
  if (iw && iw.get && iw.configurable) Object.defineProperty(window, "innerWidth", { configurable: true, enumerable: true, get() { return iw.get.call(window) - (window.__hubSideW || 0); } });
})();`);
