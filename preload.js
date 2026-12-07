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
  clear: what => fsc("web:clear", what || [])
});
contextBridge.exposeInMainWorld("hubNav", {
  list: () => ipcRenderer.sendSync("nav:list"),
  open: id => ipcRenderer.send("nav:open", String(id))
});
const SWITCHER_CSS = `
:host { display: inline-flex; position: relative; vertical-align: middle; font: 13.5px "Segoe UI", system-ui, -apple-system, sans-serif; }
button { font: inherit; cursor: pointer; }
.btn { width: 34px; height: 34px; display: grid; place-items: center; border: 0; border-radius: 9px; background: transparent; color: inherit; padding: 0; position: relative; }
.btn:hover, .btn.open { background: rgba(120, 130, 160, .16); }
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
window.addEventListener("DOMContentLoaded", () => {
  mountSwitcher();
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
})();`);
