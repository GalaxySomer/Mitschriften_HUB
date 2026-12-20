// HUB: installiert, aktualisiert und startet Apps aus GitHub (Skriva, Diaplot).
// Jede App läuft nur über den HUB: Er setzt die installierten Features zusammen und öffnet sie in einem eigenen Fenster.
// Der HUB merkt sich, welche Apps laufen (kein Doppelstart), läuft wie ein Spiele-Launcher im Infobereich weiter
// und vermittelt zwischen den Apps (z. B. Grafik aus Skriva in Diaplot bearbeiten).
"use strict";
// Selbst-Update, zweiter Teil: diese (neue) exe ersetzt die alte und startet sie, sonst nichts
if (process.argv.some(a => a.startsWith("--finish-update="))) { require("./update-helper"); return; }
const { app, BrowserWindow, protocol, net, session, shell, dialog, ipcMain, Menu, Tray, nativeImage, webContents, Notification, safeStorage, WebContentsView } = require("electron");
const path = require("path"), fs = require("fs"), os = require("os");
const { pathToFileURL } = require("url");
const { spawn, execFile } = require("child_process");
const { Installer, cmpVer } = require("./lib/installer");
const { withDeps, dependents } = require("./lib/assemble");
const selfUpdate = require("./lib/selfupdate");
const Catalog = require("./lib/catalog");
const Req = require("./lib/requires");
const { Shortcuts, fromArgv } = require("./lib/shortcuts");

const HUB_VERSION = require("./package.json").version;
const BUNDLED = require("./apps.json");       // mitgelieferter App-Katalog (Ersatz ohne Internet)
let APPS = Catalog.merge(BUNDLED, []);        // Apps, die der HUB kennt (nach dem Start aus GitHub ergänzt, siehe refreshCatalog)
const appById = id => APPS.find(a => a.id === id);
const hostOf = a => a.host || a.id;            // Adresse app://<host>/ (Skriva behält „mitschriften“, damit gespeicherte Daten bleiben)
const startHidden = process.argv.includes("--hidden");   // Autostart mit Windows: nur im Infobereich
const openArg = fromArgv(process.argv);                 // Verknüpfung einer App (Startmenü/Desktop): HUB unsichtbar, nur die App öffnen

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
// Datenordner wie beim bisherigen Programm: Einstellungen und „im Browser“ gespeicherte Mitschriften bleiben erhalten
app.setPath("userData", process.env.MITSCHRIFTEN_HUB_USERDATA || path.join(app.getPath("appData"), "Mitschriften"));
app.setAppUserModelId("de.hub.launcher");
const catalogFile = () => path.join(app.getPath("userData"), "catalog.json");
try { APPS = Catalog.merge(BUNDLED, JSON.parse(fs.readFileSync(catalogFile(), "utf8"))); } catch (e) {}
if (!app.requestSingleInstanceLock()) app.quit();

/* ---------- Einstellungen des HUB ---------- */
const cfgFile = () => path.join(app.getPath("userData"), "hub.json");
function cfg() { try { return JSON.parse(fs.readFileSync(cfgFile(), "utf8")); } catch (e) { return {}; } }
function setCfg(c) { fs.mkdirSync(path.dirname(cfgFile()), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(Object.assign(cfg(), c), null, 1)); }
const localBase = () => process.env.LOCALAPPDATA || path.join(app.getPath("userData"), "..");
function defaultDir(id) {
  if (process.env.MITSCHRIFTEN_HUB_DIR) return path.join(process.env.MITSCHRIFTEN_HUB_DIR, id);
  return path.join(localBase(), "HUB", "apps", id);
}
const installDir = id => (cfg().dirs || {})[id] || defaultDir(id);
// frühere Installation (Mitschriften HUB 1.0) übernehmen
function migrate() {
  const old = (cfg().dir) || path.join(localBase(), "Mitschriften", "app"), neu = installDir("skriva");
  if (process.env.MITSCHRIFTEN_HUB_DIR || old === neu || !fs.existsSync(path.join(old, "installed.json")) || fs.existsSync(path.join(neu, "installed.json"))) return;
  try { fs.mkdirSync(path.dirname(neu), { recursive: true }); fs.renameSync(old, neu); }
  catch (e) { setCfg({ dirs: Object.assign({}, cfg().dirs, { skriva: old }) }); }   // anderes Laufwerk o. ä.: am alten Ort weiterbenutzen
}

// GitHub-API mit ETag: unveränderte Antworten (304) zählen nicht gegen das Limit von 60 Anfragen pro Stunde,
// so kann der HUB oft nach Updates suchen
const etags = new Map();   // URL → { etag, buffer }
async function httpGet(url, opts = {}) {
  const api = /^https:\/\/api\.github\.com\//.test(url), key = url + "\n" + JSON.stringify(opts.headers || {}), old = api ? etags.get(key) : null;
  const headers = Object.assign({ "User-Agent": "HUB-Launcher" }, opts.headers || {}, old ? { "If-None-Match": old.etag } : {});
  const r = await net.fetch(url, { headers, cache: "no-store" });
  if (r.status === 304 && old) { const buffer = old.buffer; return { ok: true, status: 200, buffer, get text() { return buffer.toString("utf8"); } }; }
  const buffer = Buffer.from(await r.arrayBuffer());
  if (api && r.ok && r.headers.get("etag")) etags.set(key, { etag: r.headers.get("etag"), buffer });
  return { ok: r.ok, status: r.status, buffer, get text() { return buffer.toString("utf8"); } };
}
// Download mit Fortschritt (für die neue HUB.exe)
async function httpStream(url, onChunk) {
  const r = await net.fetch(url, { headers: { "User-Agent": "HUB-Launcher" }, cache: "no-store" });
  if (!r.ok) throw new Error("Download fehlgeschlagen (HTTP " + r.status + ").");
  const total = Number(r.headers.get("content-length")) || 0, parts = [];
  let done = 0, last = 0;
  const rd = r.body.getReader();
  for (;;) {
    const { done: end, value } = await rd.read();
    if (end) break;
    parts.push(Buffer.from(value)); done += value.length;
    if (Date.now() - last > 100) { last = Date.now(); onChunk(done, total); }
  }
  onChunk(done, total);
  return Buffer.concat(parts);
}
const inst = id => { const a = appById(id); return new Installer({ dir: installDir(id), repo: a.repo, branch: a.branch, fetch: httpGet, source: (process.env.MITSCHRIFTEN_HUB_SOURCE || "").replace("{id}", id) }); };

/* ---------- Fenster ---------- */
let hubWin = null, tray = null, quitting = false;
let UPD = { hub: false, apps: [] };   // gefundene Updates, meldet die HUB-Oberfläche
const runs = new Map();     // laufende Apps: id → { app, win, ready }
const wcApp = new Map();    // webContents-ID → App-ID (auch Unterfenster einer App)
const icon = path.join(__dirname, "icon.png");
// Symbol einer App: mitgeliefert, sonst aus dem App-Repository geladen (userData/icons), sonst das HUB-Symbol
function iconFile(a, ext) {
  for (const f of [path.join(__dirname, "assets", a.id + "." + ext), path.join(app.getPath("userData"), "icons", a.id + "." + ext)]) if (fs.existsSync(f)) return f;
  return ext === "svg" ? path.join(__dirname, "assets", "hub.svg") : icon;
}
const appIcon = a => iconFile(a, "png");
const iconUrl = a => { try { const f = iconFile(a, "svg"); return "data:image/svg+xml;base64," + fs.readFileSync(f).toString("base64"); } catch (e) { return ""; } };
const bg = () => cfg().background !== false;              // im Infobereich weiterlaufen
const hideOnLaunch = () => cfg().hideOnLaunch !== false;  // HUB nach dem Start einer App ausblenden
function focusWin(w) { if (!w || w.isDestroyed()) return; if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
function createHub(show = true) {
  hubWin = new BrowserWindow({ width: 1120, height: 740, minWidth: 820, minHeight: 560, title: "HUB", icon, backgroundColor: "#f4f5f8", show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "hub-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  hubWin.setMenu(null);
  hubWin.once("ready-to-show", () => { if (show) hubWin.show(); });
  // Schließen = in den Infobereich (wie bei Steam); Beenden über das Symbol im Infobereich
  hubWin.on("close", e => {
    if (quitting || !bg()) return;
    e.preventDefault();
    hubWin.hide();
    if (!cfg().trayHint && tray && process.platform === "win32") {
      setCfg({ trayHint: true });
      try { tray.displayBalloon({ iconType: "info", title: "Der HUB läuft weiter", content: "Du findest ihn unten rechts im Infobereich. Dort kannst du Apps starten oder den HUB beenden." }); } catch (er) {}
    }
  });
  hubWin.on("closed", () => { hubWin = null; maybeQuit(); });
  hubWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/i.test(url)) shell.openExternal(url); return { action: "deny" }; });
  hubWin.webContents.on("will-navigate", e => e.preventDefault());
  hubWin.loadFile(path.join(__dirname, "hub.html"));
}
function showHub(goto) {
  if (!hubWin) createHub(true); else focusWin(hubWin);
  if (goto) { const go = () => send("hub:goto", goto); if (hubWin.webContents.isLoading()) hubWin.webContents.once("did-finish-load", go); else go(); }
}
// ohne Hintergrundbetrieb: beenden, sobald kein Fenster mehr offen ist
function maybeQuit() { if (!bg() && (!hubWin || !hubWin.isVisible()) && !runs.size) app.quit(); }

/* ---------- Infobereich (Tray) ---------- */
function autostart() { try { return app.getLoginItemSettings({ path: hubExe() || process.execPath, args: ["--hidden"] }).openAtLogin; } catch (e) { return false; } }
function setAutostart(on) { try { app.setLoginItemSettings({ openAtLogin: !!on, path: hubExe() || process.execPath, args: ["--hidden"] }); } catch (e) {} }
function createTray() {
  const img = nativeImage.createFromPath(icon).resize({ width: 16, height: 16, quality: "best" });
  tray = new Tray(img);
  tray.on("click", () => showHub());
  tray.on("double-click", () => showHub());
  updateTray();
}
function updateTray() {
  if (!tray) return;
  const inst = APPS.filter(a => inst2(a.id));
  const nUpd = (UPD.hub ? 1 : 0) + UPD.apps.length;
  const items = [{ label: "HUB öffnen", click: () => showHub() }, ...(nUpd ? [{ label: nUpd === 1 ? "1 Update verfügbar" : nUpd + " Updates verfügbar", click: () => showHub({ view: "updates" }) }] : []), { type: "separator" }];
  if (inst.length) inst.forEach(a => {
    const on = runs.has(a.id);
    items.push({ label: on ? "● " + a.name + " anzeigen" : a.name + " starten", icon: nativeImage.createFromPath(appIcon(a)).resize({ width: 16, height: 16 }), click: () => trayOpen(a.id) });
    if (on) items.push({ label: "     " + a.name + " beenden", click: () => quitApp(a.id) });
  });
  else items.push({ label: "Noch keine Apps installiert", enabled: false });
  items.push({ type: "separator" },
    { label: "Im Hintergrund weiterlaufen", type: "checkbox", checked: bg(), click: m => { setCfg({ background: m.checked }); sendPrefs(); } },
    { label: "Mit Windows starten", type: "checkbox", checked: autostart(), click: m => { setAutostart(m.checked); sendPrefs(); } },
    ...(canLink() ? [{ label: "Verknüpfung auf dem Desktop", type: "checkbox", checked: hasDesktopLink(), click: m => { setDesktopLink(m.checked); sendPrefs(); updateTray(); } }] : []),
    { type: "separator" },
    { label: "HUB beenden", click: () => quitAll() });
  tray.setContextMenu(Menu.buildFromTemplate(items));
  const names = [...runs.values()].map(r => r.app.name);
  tray.setToolTip("HUB" + (names.length ? " – läuft: " + names.join(", ") : ""));
}
const inst2 = id => { try { return !!inst(id).state(); } catch (e) { return false; } };
function trayOpen(id) {
  const r = runs.get(id);
  if (r) return focusWin(r.win);
  const a = appById(id), st = inst(id).state();
  if (!st) return showHub({ view: "app", id });
  if (appCfg(id).pw || !inst(id).verify(st).ok) return showHub({ view: "app", id, lock: !!appCfg(id).pw });
  launch(a, st);
}
function quitApp(id) { const r = runs.get(id); if (r && !r.win.isDestroyed()) r.win.close(); }
function quitAll() { quitting = true; app.quit(); }
const navChanged = () => { for (const r of runs.values()) if (r.win && !r.win.isDestroyed()) r.win.webContents.send("nav:changed"); };
function broadcastRunning() { send("hub:running", [...runs.keys()]); updateTray(); navChanged(); }
const prefsNow = () => ({ background: bg(), hideOnLaunch: hideOnLaunch(), autostart: autostart(), canAutostart: process.platform === "win32", desktopLink: hasDesktopLink(), canLink: canLink(), startMenu: startMenu() });
const sendPrefs = () => send("hub:prefs", prefsNow());

/* ---------- Schnittstelle für die HUB-Oberfläche ---------- */
const remoteCache = {};
let busy = false;
const send = (ch, v) => { if (hubWin && !hubWin.isDestroyed()) hubWin.webContents.send(ch, v); };
function localInfo(id) {
  const I = inst(id), st = I.state();
  return { dir: installDir(id), installed: st ? { version: st.version, ref: st.ref, date: st.date, features: st.features, manifest: st.manifest, check: I.verify(st) } : null };
}
ipcMain.handle("hub:apps", () => ({ hubVersion: HUB_VERSION, apps: APPS.map(a => Object.assign({}, a, localInfo(a.id), { iconUrl: iconUrl(a) })) }));
ipcMain.handle("hub:catalog", () => refreshCatalog());

/* ---------- App-Katalog von GitHub ---------- */
// neue Apps erscheinen ohne neue HUB-Version: apps.json aus dem HUB-Repository, Symbole aus dem jeweiligen App-Repository
const CATALOG_URL = () => process.env.MITSCHRIFTEN_HUB_CATALOG || "https://raw.githubusercontent.com/" + HUB_REPO + "/main/apps.json";
let catalogRun = null;
function refreshCatalog() {
  if (catalogRun) return catalogRun;
  catalogRun = (async () => {
    try {
      const list = await Catalog.load({ fetch: httpGet, url: CATALOG_URL() });
      const dir = path.join(app.getPath("userData"), "icons");
      for (const a of list) {
        if (!a.icon || fs.existsSync(path.join(__dirname, "assets", a.id + ".svg"))) continue;
        for (const ext of ["svg", "png"]) {
          if (!a.icon[ext]) continue;
          try {
            const r = await httpGet("https://raw.githubusercontent.com/" + a.repo + "/" + a.branch + "/" + a.icon[ext]);
            if (r.ok && r.buffer.length < 512 * 1024) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, a.id + "." + ext), r.buffer); }
          } catch (e) {}
        }
      }
      const before = JSON.stringify(APPS);
      APPS = Catalog.merge(BUNDLED, list);
      fs.mkdirSync(path.dirname(catalogFile()), { recursive: true });
      fs.writeFileSync(catalogFile(), JSON.stringify(list, null, 1));
      const changed = before !== JSON.stringify(APPS);
      if (changed) { updateTray(); syncLinks(); }
      return { ok: true, changed };
    } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
    finally { catalogRun = null; }
  })();
  return catalogRun;
}
ipcMain.handle("hub:local", (e, id) => localInfo(id));
ipcMain.handle("hub:remote", async (e, id) => {
  try {
    const I = inst(id), r = await I.remote();
    remoteCache[id] = r;
    return { ok: true, manifest: r.manifest, ref: r.ref, update: I.updateInfo(I.state(), r),
      hubUpdate: r.manifest.hub && cmpVer(r.manifest.hub.latest, HUB_VERSION) > 0 ? r.manifest.hub : null };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});
/* ---------- Abhängigkeiten zwischen Apps und zum HUB ---------- */
const appName = id => (appById(id) || { name: id }).name;
const versionOf = id => { const a = appById(id); if (!a) return null; const st = inst(id).state(); return st ? st.version : null; };
const unmetFor = (id, manifest, feats) => Req.unmet(Req.needs(manifest, feats), { hub: HUB_VERSION, version: versionOf, self: id });
const needText = u => [u.hub ? "HUB " + u.hub : "", ...u.apps.map(x => appName(x.id) + " " + x.need + (x.have ? " (installiert: " + x.have + ")" : " (nicht installiert)"))].filter(Boolean).join(", ");
class Stop extends Error { constructor(msg, extra) { super(msg); Object.assign(this, extra); } }

// Welche Version und welche Features: mode "install" (neueste, gewählte Features), "update" (neueste, installierte Features),
// "features" (Features ändern, beim installierten Stand bleiben)
async function plan(id, mode, features) {
  const I = inst(id), st = I.state();
  let manifest, ref;
  const pinned = st && /^[0-9a-f]{40}$|^lokal$/.test(st.ref);
  if (mode === "features" && st && pinned) { manifest = st.manifest; ref = st.ref; }
  else { const r = remoteCache[id] || await I.remote(); manifest = r.manifest; ref = r.ref; }
  const wanted = mode === "update" ? [...st.features, ...manifest.features.filter(f => f.required).map(f => f.id)].filter(x => manifest.features.some(f => f.id === x))
    : features || manifest.features.map(f => f.id);
  return { I, manifest, ref, wanted, feats: withDeps(manifest, wanted) };
}
// Abhängigkeiten zuerst einrichten (rekursiv), dann die App selbst. chain: Kette, um Kreise zu erkennen
async function applyApp(id, mode, features, withApps, chain = []) {
  if (chain.includes(id)) throw new Stop("Die Apps hängen im Kreis voneinander ab: " + [...chain, id].map(appName).join(" → ") + ".");
  if (!appById(id)) throw new Stop("Die App „" + id + "“ ist im HUB nicht bekannt. Vielleicht hilft ein neuerer HUB.", { needHub: true });
  const p = await plan(id, mode, features);
  const u = unmetFor(id, p.manifest, p.feats);
  if (u.hub) throw new Stop(appName(id) + " " + p.manifest.version + " braucht HUB " + u.hub + " (du hast " + HUB_VERSION + "). Bitte zuerst den HUB aktualisieren.", { needHub: u.hub });
  if (u.apps.length && !withApps) throw new Stop(appName(id) + " braucht zuerst: " + needText(u) + ".", { needs: u.apps.map(x => Object.assign({ name: appName(x.id) }, x)) });
  for (const x of u.apps) {
    if (!appById(x.id)) throw new Stop(appName(id) + " braucht die App „" + x.id + "“, die dieser HUB noch nicht kennt. Bitte den HUB aktualisieren.", { needHub: true });
    const r = remoteCache[x.id] = remoteCache[x.id] || await inst(x.id).remote();
    if (cmpVer(r.manifest.version, x.need) < 0) throw new Stop(appName(id) + " braucht " + appName(x.id) + " " + x.need + ", auf GitHub gibt es aber erst " + r.manifest.version + ".");
    send("hub:progress", { phase: "dep", id: x.id, name: appName(x.id), install: !x.have });
    await applyApp(x.id, x.have ? "update" : "install", null, true, [...chain, id]);
  }
  if (runs.has(id)) throw new Stop(appName(id) + " ist gerade geöffnet.", { running: true, runId: id });
  if (chain.length) send("hub:progress", { phase: "dep", id, name: appName(id), install: !p.I.state() });
  const res = await p.I.apply({ manifest: p.manifest, ref: p.ref, wanted: p.wanted, onProgress: pr => send("hub:progress", Object.assign({ id }, pr)) });
  delete remoteCache[id];
  return res;
}
ipcMain.handle("hub:apply", async (e, { id, mode, features, withApps }) => {
  if (busy) return { ok: false, error: "Es läuft schon eine Installation." };
  if (runs.has(id)) return { ok: false, running: true, runId: id, error: appById(id).name + " ist gerade geöffnet." };
  busy = true;
  try {
    const res = await applyApp(id, mode, features, !!withApps);
    return { ok: true, result: res, local: localInfo(id) };
  } catch (err) {
    const extra = err instanceof Stop ? { needHub: err.needHub, needs: err.needs, running: err.running, runId: err.runId } : {};
    return Object.assign({ ok: false, error: String(err && err.message || err), local: localInfo(id) }, extra);
  } finally { busy = false; updateTray(); syncLinks(); }
});
ipcMain.handle("hub:uninstall", async (e, id) => {
  const a = appById(id);
  if (runs.has(id)) return { ok: false, running: true, error: a.name + " ist gerade geöffnet." };
  // andere installierte Apps, die diese App brauchen
  const users = APPS.filter(x => x.id !== id).filter(x => { const st = inst(x.id).state(); return st && Req.needs(st.manifest, st.features).apps[id]; }).map(x => x.name);
  const r = dialog.showMessageBoxSync(hubWin, { type: "warning", title: "HUB", buttons: ["Deinstallieren", "Abbrechen"], defaultId: 1, cancelId: 1, noLink: true,
    message: a.name + " wirklich deinstallieren?", detail: (users.length ? users.join(" und ") + " " + (users.length > 1 ? "brauchen" : "braucht") + " " + a.name + ". Ohne " + a.name + " funktioniert dort nicht mehr alles.\n\n" : "") +
      "Entfernt werden nur die Programmdateien. Deine Mitschriften, Ordner und Einstellungen bleiben erhalten." });
  if (r !== 0) return { ok: false, cancelled: true };
  inst(id).uninstallAll();
  links.setDesk(a, appIcon(a), false);
  updateTray(); syncLinks();
  return { ok: true, local: localInfo(id) };
});
ipcMain.handle("hub:chooseDir", async (e, id) => {
  if (inst(id).state()) return { ok: false, error: "Der Ordner lässt sich nur ändern, solange die App nicht installiert ist." };
  const r = await dialog.showOpenDialog(hubWin, { title: "Installationsordner wählen", defaultPath: installDir(id), properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
  setCfg({ dirs: Object.assign({}, cfg().dirs, { [id]: path.join(r.filePaths[0], appById(id).name) }) });
  return { ok: true, local: localInfo(id) };
});
ipcMain.handle("hub:openDir", (e, id) => { const d = installDir(id); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); });
ipcMain.handle("hub:openUrl", (e, url) => { if (/^https:\/\/github\.com\//.test(url) || Object.values(AI_PROVIDERS).some(p => p.keyUrl === url)) shell.openExternal(url); });
// laufende Apps und Einstellungen des HUB
ipcMain.handle("hub:running", () => [...runs.keys()]);
ipcMain.handle("hub:focus", (e, id) => { const r = runs.get(id); if (r) focusWin(r.win); });
ipcMain.handle("hub:quitApp", (e, id) => new Promise(res => {
  const r = runs.get(id);
  if (!r || r.win.isDestroyed()) return res(true);
  r.win.once("closed", () => res(true));
  r.win.close();
  setTimeout(() => res(!runs.has(id)), 8000);   // falls die App das Schließen abbricht
}));
ipcMain.handle("hub:prefs", () => prefsNow());
ipcMain.handle("hub:setPrefs", (e, p) => {
  if ("background" in p) setCfg({ background: !!p.background });
  if ("hideOnLaunch" in p) setCfg({ hideOnLaunch: !!p.hideOnLaunch });
  if ("autostart" in p) setAutostart(p.autostart);
  if ("desktopLink" in p) setDesktopLink(p.desktopLink);
  if ("startMenu" in p) { setCfg({ startMenu: !!p.startMenu }); syncLinks(); }
  updateTray();
  return prefsNow();
});
ipcMain.handle("hub:launch", (e, id, password) => {
  const a = appById(id), I = inst(id), st = I.state();
  // läuft schon: kein zweites Fenster, nur nach vorne holen
  if (runs.has(id)) { focusWin(runs.get(id).win); return { ok: true, already: true }; }
  if (!st) return { ok: false, error: a.name + " ist noch nicht installiert." };
  const chk = I.verify(st);
  if (!chk.ok) return { ok: false, error: "Die Installation ist unvollständig (" + chk.broken.length + " Dateien fehlen). Bitte „Reparieren“ wählen.", broken: true };
  if (appCfg(id).pw) {
    if (password == null) return { ok: false, locked: true };
    const v = checkPw(id, password);
    if (!v.ok) return Object.assign({ ok: false, locked: true }, v);
  }
  launch(a, st);
  updateTray();
  return { ok: true };
});

/* ---------- Selbst-Update des HUB ---------- */
// Pfad der gestarteten HUB.exe (bei der portablen exe steht er in PORTABLE_EXECUTABLE_FILE)
const hubExe = () => process.env.MITSCHRIFTEN_HUB_EXE || process.env.PORTABLE_EXECUTABLE_FILE || (app.isPackaged ? process.execPath : null);
/* ---------- Verknüpfung auf dem Desktop ----------
   Zeigt auf HUB.exe. Das Selbst-Update ersetzt die Datei an derselben Stelle, die Verknüpfung bleibt also gültig.
   Zusätzlich frischt der HUB sie bei jedem Start auf (falls HUB.exe verschoben wurde). Ein Doppelklick startet
   HUB.exe; läuft der HUB schon, holt das den laufenden HUB nach vorne (Single-Instance). */
const desktopLink = () => { try { return path.join(app.getPath("desktop"), "HUB.lnk"); } catch (e) { return null; } };
const canLink = () => process.platform === "win32" && !!hubExe();
function writeDesktopLink() {
  const lnk = desktopLink(), exe = hubExe();
  if (!lnk || !exe || process.platform !== "win32") return false;
  try {
    return shell.writeShortcutLink(lnk, "create", { target: exe, cwd: path.dirname(exe), description: "HUB – deine Apps", icon: exe, iconIndex: 0, appUserModelId: "de.hub.launcher" });
  } catch (e) { return false; }
}
function setDesktopLink(on) {
  setCfg({ desktopLink: !!on });
  if (on) return writeDesktopLink();
  try { const lnk = desktopLink(); if (lnk && fs.existsSync(lnk)) fs.unlinkSync(lnk); } catch (e) {}
  return true;
}
const hasDesktopLink = () => { const lnk = desktopLink(); return !!lnk && fs.existsSync(lnk); };
/* ---------- Apps einzeln starten (ab 2.12.0) ----------
   Jede installierte App bekommt eine eigene Verknüpfung im Startmenü (findet man über die Windows-Suche) und auf Wunsch
   auf dem Desktop. Sie startet HUB.exe mit --hub-open=<id>: Läuft der HUB schon, öffnet er nur die App (second-instance),
   sonst startet er unsichtbar im Infobereich und öffnet sie. Passwortschutz, Reparieren usw. laufen wie beim Öffnen im HUB.
   Die App-Fenster bekommen eine eigene AppUserModelID, damit sie in der Taskleiste als eigene App erscheinen und
   „An Taskleiste anheften“ die App startet. */
const startMenu = () => cfg().startMenu !== false;
const startMenuDir = () => path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
const links = new Shortcuts({ shell, nativeImage, startMenuDir: startMenuDir(), desktopDir: (() => { try { return app.getPath("desktop"); } catch (e) { return null; } })(),
  iconDir: path.join(localBase(), "HUB", "icons"), exe: hubExe });
// HUB selbst steht auch im Startmenü
function syncHubStart() {
  const lnk = path.join(startMenuDir(), "HUB.lnk"), exe = hubExe();
  try {
    if (!startMenu()) { if (fs.existsSync(lnk) && /HUB/i.test(path.basename(shell.readShortcutLink(lnk).target || "")) && !shell.readShortcutLink(lnk).args) fs.unlinkSync(lnk); return; }
    fs.mkdirSync(path.dirname(lnk), { recursive: true });
    shell.writeShortcutLink(lnk, "create", { target: exe, cwd: path.dirname(exe), description: "HUB – deine Apps", icon: exe, iconIndex: 0, appUserModelId: "de.hub.launcher" });
  } catch (e) {}
}
function syncLinks() {
  if (!links.ok) return;
  syncHubStart();
  links.sync(APPS.map(a => ({ app: a, installed: inst2(a.id), png: appIcon(a), desktop: !!appCfg(a.id).desktopLink })), startMenu());
}
// Fenster einer App als eigene App in der Taskleiste (Symbol, Anheften, Neustart über die Verknüpfung)
function setWinApp(w, a) { if (links.ok && w && !w.isDestroyed()) try { w.setAppDetails(links.details(a, appIcon(a))); } catch (e) {} }
// App über ihre Verknüpfung öffnen
function openApp(id) {
  if (!appById(id)) return showHub();
  const go = () => trayOpen(id);
  if (app.isReady()) go(); else app.whenReady().then(go);
}
const HUB_REPO = require("./package.json").hubRepo;
let selfInfo = null;
ipcMain.handle("hub:selfCheck", async () => {
  try {
    selfInfo = await selfUpdate.check({ repo: HUB_REPO, current: HUB_VERSION, fetch: httpGet, api: process.env.MITSCHRIFTEN_HUB_RELEASES });
    return Object.assign({ ok: true, canInstall: !!hubExe() }, selfInfo, { asset: undefined, size: selfInfo.asset && selfInfo.asset.size });
  } catch (err) { return { ok: false, current: HUB_VERSION, error: String(err && err.message || err) }; }
});
ipcMain.handle("hub:selfInstall", async () => {
  if (busy) return { ok: false, error: "Es läuft gerade eine Installation." };
  if (!selfInfo || !selfInfo.available) return { ok: false, error: "Kein HUB-Update gefunden." };
  const exe = hubExe();
  if (!exe) { shell.openExternal(selfInfo.page); return { ok: false, error: "Diese HUB-Version kann sich nicht selbst austauschen. Die Release-Seite wurde geöffnet." }; }
  busy = true;
  let tmp;
  try {
    tmp = await selfUpdate.download({ asset: selfInfo.asset, exe, stream: httpStream, onProgress: p => send("hub:progress", p) });
    send("hub:progress", { phase: "finish" });
    if (process.platform !== "win32") selfUpdate.swap(exe);
  } catch (err) {
    busy = false;
    const msg = String(err && err.message || err);
    if (/EPERM|EACCES|EBUSY/.test(msg)) { shell.openExternal(selfInfo.page); return { ok: false, error: "Der HUB darf seine Datei hier nicht ersetzen (" + path.dirname(exe) + "). Bitte die neue HUB.exe von der Release-Seite laden, sie ist geöffnet." }; }
    return { ok: false, error: msg };
  }
  // Windows: austauschen erst, wenn der HUB beendet ist (die portable exe ist bis dahin gesperrt), dann neu starten
  // Die neue exe (HUB-update.exe) übernimmt: wartet, bis diese hier beendet ist, kopiert sich an ihren Platz, startet sie
  try {
    await new Promise((res, rej) => {
      const ch = process.platform === "win32" ? spawn(tmp, ["--finish-update=" + exe], { detached: true, stdio: "ignore", cwd: path.dirname(tmp) }) : spawn(exe, [], { detached: true, stdio: "ignore" });
      ch.once("spawn", () => { ch.unref(); res(); });
      ch.once("error", rej);
    });
  } catch (err) {
    busy = false;
    shell.openExternal(selfInfo.page);
    return { ok: false, error: "Die neue HUB.exe ließ sich nicht starten (" + (err && err.message || err) + "). Bitte die neue HUB.exe von der Release-Seite laden, sie ist geöffnet." };
  }
  quitting = true;
  for (const w of BrowserWindow.getAllWindows()) { try { w.destroy(); } catch (e) {} }
  setTimeout(() => app.exit(0), 300);
  return { ok: true };
});

/* ---------- App-Einstellungen: Design und Passwortschutz ---------- */
const crypto = require("crypto");
const appCfg = id => (cfg().apps || {})[id] || {};
function setAppCfg(id, patch) {
  const apps = Object.assign({}, cfg().apps);
  apps[id] = Object.assign({}, apps[id], patch);
  for (const k of Object.keys(apps[id])) if (apps[id][k] == null) delete apps[id][k];
  setCfg({ apps });
}
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), Buffer.from(salt, "hex"), 32, { N: 16384, r: 8, p: 1 }).toString("hex");
const tries = {};   // Fehlversuche je App: nach 5 falschen Eingaben kurz warten
function checkPw(id, pw) {
  const t = tries[id] || (tries[id] = { n: 0, until: 0 });
  if (Date.now() < t.until) return { ok: false, wait: Math.ceil((t.until - Date.now()) / 1000) };
  const p = appCfg(id).pw;
  if (!p) return { ok: true };
  const ok = crypto.timingSafeEqual(Buffer.from(hashPw(pw, p.salt), "hex"), Buffer.from(p.hash, "hex"));
  if (ok) { t.n = 0; return { ok: true }; }
  t.n++;
  if (t.n >= 5) { t.until = Date.now() + 30000; t.n = 0; return { ok: false, wrong: true, wait: 30 }; }
  return { ok: false, wrong: true };
}
ipcMain.handle("hub:settings", (e, id) => { const c = appCfg(id); return { design: c.design === "modern" ? "modern" : "classic", password: !!c.pw, options: appOptions(id), desktopLink: !!appById(id) && links.hasDesk(appById(id)), canLink: links.ok }; });
// Verknüpfung dieser App auf dem Desktop (ab 2.12.0)
ipcMain.handle("hub:setAppLink", (e, id, on) => {
  if (!appById(id)) return { ok: false };
  const a = appById(id);
  setAppCfg(id, { desktopLink: on ? true : null });
  links.setDesk(a, appIcon(a), !!on);
  return { ok: true, desktopLink: links.hasDesk(a) };
});
/* ---------- Eigene Einstellungen einer App (ab 2.5.1) ----------
   Eine App beschreibt sie in features.json unter "settings" (→ Manifest): [{ id, title, desc, default, choices: [{ id, name, desc, preview }] }].
   Der HUB zeigt sie unter Einstellungen, speichert die Wahl in hub.json (apps.<id>.options) und gibt sie der App über hubApp. */
function appSettings(id) { try { const st = inst(id).state(); return st && Array.isArray(st.manifest.settings) ? st.manifest.settings : []; } catch (e) { return []; } }
function appOptions(id) {
  const saved = appCfg(id).options || {}, out = {};
  for (const s of appSettings(id)) { const ok = (s.choices || []).some(c => c.id === saved[s.id]); out[s.id] = ok ? saved[s.id] : s.default; }
  return out;
}
ipcMain.handle("hub:setOption", (e, id, key, val) => {
  const s = appSettings(id).find(x => x.id === key);
  if (!s || !(s.choices || []).some(c => c.id === val)) return { ok: false, error: "Unbekannte Einstellung." };
  setAppCfg(id, { options: Object.assign({}, appCfg(id).options, { [key]: val }) });
  const r = runs.get(id);
  if (r && !r.win.isDestroyed()) r.win.webContents.send("app:options", appOptions(id));   // läuft die App, sofort umschalten
  return { ok: true, options: appOptions(id) };
});
ipcMain.on("app:options", e => { const a = appOf(e.sender); e.returnValue = a ? appOptions(a.id) : {}; });
// eine App ändert eine eigene Einstellung selbst (ab 2.8.0), z. B. Librario „Downloads: nicht mehr fragen“
ipcMain.handle("app:setOption", (e, key, val) => {
  const a = appOf(e.sender); if (!a) return { ok: false, error: "Unbekannte App." };
  const s = appSettings(a.id).find(x => x.id === key);
  if (!s || !(s.choices || []).some(c => c.id === val)) return { ok: false, error: "Unbekannte Einstellung." };
  setAppCfg(a.id, { options: Object.assign({}, appCfg(a.id).options, { [key]: val }) });
  return { ok: true, options: appOptions(a.id) };
});
ipcMain.on("app:openSettings", e => { const a = appOf(e.sender); if (a) showHub({ view: "app", id: a.id, tab: "settings" }); });
ipcMain.handle("hub:setDesign", (e, id, design) => { setAppCfg(id, { design: design === "modern" ? "modern" : "classic" }); return { ok: true }; });
ipcMain.handle("hub:setPassword", (e, id, oldPw, newPw) => {
  if (appCfg(id).pw) { const v = checkPw(id, oldPw || ""); if (!v.ok) return { ok: false, error: v.wait ? "Zu viele Fehlversuche. Bitte " + v.wait + " Sekunden warten." : "Das aktuelle Passwort stimmt nicht." }; }
  if (newPw == null || newPw === "") { setAppCfg(id, { pw: null }); return { ok: true }; }
  if (String(newPw).length < 4) return { ok: false, error: "Das Passwort muss mindestens 4 Zeichen lang sein." };
  const salt = crypto.randomBytes(16).toString("hex");
  setAppCfg(id, { pw: { salt, hash: hashPw(newPw, salt) } });
  return { ok: true };
});
// Design für die laufende App (Skriva fragt beim Start danach und meldet Änderungen über 🎨 zurück)
const appOf = wc => appById(wcApp.get(wc.id)) || null;
/* ---------- Ordnerzugriff für Apps ----------
   Eine App (z. B. Skriva) speichert ihre Dateien in einem Ordner, den der Nutzer einmal auswählt. Der HUB merkt sich
   den Pfad je App, beim nächsten Start ist der Ordner sofort wieder offen. Zugriff nur innerhalb dieses Ordners. */
const fsp = fs.promises;
// Ordner einer App; Apps mit folderFrom im Katalog (z. B. Codia) nehmen den Ordner der anderen App, solange sie keinen eigenen haben
function rootPath(id) {
  const a = appById(id); if (!a) return null;
  const own = appCfg(id).root;
  if (own) return own;
  const o = a.folderFrom && appCfg(a.folderFrom).root;
  return o && fs.existsSync(o) ? o : null;
}
function rootOf(e) {
  const a = appOf(e.sender), r = a && rootPath(a.id);
  if (!r) throw new Error("Es ist noch kein Ordner ausgewählt.");
  return r;
}
function inRoot(e, parts) {
  const root = rootOf(e);
  if (!Array.isArray(parts) || parts.some(p => typeof p !== "string" || !p || p === "." || p === ".." || /[\\/]/.test(p) || p.includes("\0"))) throw new Error("Ungültiger Pfad.");
  const full = path.resolve(root, ...parts);
  const rel = path.relative(root, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("Ungültiger Pfad.");
  return full;
}
const fsErr = er => { const err = new Error(er.message); err.name = er.code === "ENOENT" ? "NotFoundError" : er.code === "ENOTDIR" || er.code === "EISDIR" ? "TypeMismatchError" : er.name || "Error"; return err; };
const fsCall = fn => async (e, ...args) => { try { return { ok: true, v: await fn(e, ...args) }; } catch (er) { return { ok: false, name: fsErr(er).name, error: er.message }; } };
const rootInfo = r => r ? { path: r, name: path.basename(r) || r } : null;
ipcMain.handle("fs:root", fsCall(e => { const a = appOf(e.sender), r = a && rootPath(a.id); return r && fs.existsSync(r) ? Object.assign(rootInfo(r), { shared: !appCfg(a.id).root && a.folderFrom ? appName(a.folderFrom) : null }) : null; }));
ipcMain.handle("fs:pick", fsCall(async e => {
  const a = appOf(e.sender); if (!a) throw new Error("Unbekannte App.");
  const w = BrowserWindow.fromWebContents(e.sender);
  const old = rootPath(a.id);
  const r = await dialog.showOpenDialog(w, { title: "Ordner für " + a.name + " auswählen", defaultPath: old || app.getPath("documents"), properties: ["openDirectory", "createDirectory", "promptToCreate"], buttonLabel: "Ordner auswählen" });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = r.filePaths[0];
  await fsp.mkdir(dir, { recursive: true });
  setAppCfg(a.id, { root: dir });
  return rootInfo(dir);
}));
ipcMain.handle("fs:list", fsCall(async (e, parts) => (await fsp.readdir(inRoot(e, parts), { withFileTypes: true }))
  .filter(d => d.isDirectory() || d.isFile()).map(d => ({ name: d.name, kind: d.isDirectory() ? "dir" : "file" }))));
ipcMain.handle("fs:stat", fsCall(async (e, parts) => { try { const st = await fsp.stat(inRoot(e, parts)); return { kind: st.isDirectory() ? "dir" : "file", size: st.size, mtime: st.mtimeMs }; } catch (er) { if (er.code === "ENOENT") return null; throw er; } }));
ipcMain.handle("fs:read", fsCall(async (e, parts) => { const f = inRoot(e, parts); const st = await fsp.stat(f); if (st.isDirectory()) { const er = new Error("Ist ein Ordner"); er.code = "EISDIR"; throw er; } return { data: await fsp.readFile(f), mtime: st.mtimeMs }; }));
ipcMain.handle("fs:write", fsCall(async (e, parts, data) => {
  const f = inRoot(e, parts), tmp = f + ".hub-tmp";
  await fsp.writeFile(tmp, Buffer.from(data));
  try { await fsp.rename(tmp, f); } catch (er) { await fsp.copyFile(tmp, f); await fsp.unlink(tmp).catch(() => {}); }   // Windows: Ziel gesperrt o. ä.
  return true;
}));
ipcMain.handle("fs:touch", fsCall(async (e, parts) => { const f = inRoot(e, parts); if (!fs.existsSync(f)) await fsp.writeFile(f, ""); return true; }));
ipcMain.handle("fs:mkdir", fsCall(async (e, parts) => { await fsp.mkdir(inRoot(e, parts), { recursive: true }); return true; }));
ipcMain.handle("fs:remove", fsCall(async (e, parts) => { if (!parts.length) throw new Error("Der Ordner selbst kann nicht gelöscht werden."); await fsp.rm(inRoot(e, parts), { recursive: true, force: false }); return true; }));
ipcMain.handle("fs:move", fsCall(async (e, from, to) => { if (!from.length || !to.length) throw new Error("Ungültiger Pfad."); await fsp.rename(inRoot(e, from), inRoot(e, to)); return true; }));
ipcMain.handle("fs:reveal", fsCall(async (e, parts) => { shell.showItemInFolder(inRoot(e, parts)); return true; }));

/* ---------- Browser-Apps (ab 2.8.0, für Librario) ----------
   Eine App mit "browser": true im Katalog darf Webseiten in <webview> zeigen. Die Seiten laufen ohne Zugriff auf den HUB
   (kein preload, Sandbox, eigene Sitzung je App). Neue Fenster aus einer Seite werden Tabs der App, Tastenkürzel
   gehen an die App. Downloads landen zuerst in einem Zwischenordner; die App sagt, wohin sie sollen (Ordner der App,
   eigener Ort per Dialog oder Downloads), der HUB verschiebt die Datei dann dorthin, auch wenn sie noch lädt. */
const webSessions = new Set();
const dls = new Map();   // Download-ID → { id, item, host, app, tmp, target, state, … }
// (ab 2.9.0 auch: Suchvorschläge, „Im Internet suchen“ in allen Apps, Passwörter über KeePassXC – siehe unten)
const isWebUrl = u => /^(https?:|about:blank$|data:)/i.test(String(u || ""));
const dlTmpDir = id => path.join(app.getPath("userData"), "web-downloads", id);
const cleanName = n => (String(n || "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 180)) || "download";
function uniquePath(full) {
  if (!fs.existsSync(full)) return full;
  const dir = path.dirname(full), ext = path.extname(full), base = path.basename(full, ext);
  for (let i = 2; i < 10000; i++) { const p = path.join(dir, base + " (" + i + ")" + ext); if (!fs.existsSync(p)) return p; }
  return path.join(dir, base + " " + Date.now() + ext);
}
function dlInfo(d) {
  const root = rootPath(d.app), saved = d.saved || null;
  let parts = null;
  if (saved && root) { const rel = path.relative(root, saved); if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) parts = rel.split(path.sep); }
  return { id: d.id, name: d.name, url: d.url, mime: d.mime, total: d.total, received: d.received, state: d.state, paused: d.paused,
    target: d.target ? { path: d.target, name: path.basename(d.target) } : null, saved, parts, error: d.error || null, started: d.started };
}
function dlSend(d) { if (d.host && !d.host.isDestroyed()) d.host.send("web:dl", dlInfo(d)); }
async function dlFinish(d) {
  if (d.state !== "done" || !d.target || d.saved) return;
  try {
    await fsp.mkdir(path.dirname(d.target), { recursive: true });
    const to = uniquePath(d.target);
    try { await fsp.rename(d.tmp, to); } catch (er) { await fsp.copyFile(d.tmp, to); await fsp.unlink(d.tmp).catch(() => {}); }   // anderes Laufwerk
    d.saved = to;
  } catch (er) { d.error = "Speichern fehlgeschlagen: " + er.message; }
  dlSend(d);
}
function webSession(a) {
  const s = session.fromPartition("persist:web-" + a.id);
  if (webSessions.has(s)) return s;
  webSessions.add(s);
  // wie ein normaler Chrome: ohne „Electron“ und Programmname im User-Agent (sonst sperren manche Seiten, z. B. Anmeldungen)
  s.setUserAgent(s.getUserAgent().replace(/\s(Electron|hub-launcher|HUB)\/\S+/g, ""));
  const allow = new Set(["fullscreen", "clipboard-sanitized-write", "pointerLock", "notifications"]);
  s.setPermissionRequestHandler((wc, perm, cb) => cb(allow.has(perm)));
  s.setPermissionCheckHandler((wc, perm) => allow.has(perm));
  // alte Reste im Zwischenordner (abgebrochene Downloads früherer Sitzungen) entfernen
  fsp.rm(dlTmpDir(a.id), { recursive: true, force: true }).catch(() => {});
  s.on("will-download", (e, item, wc) => {
    const host = wc && wc.hostWebContents ? wc.hostWebContents : wc;
    const id = crypto.randomBytes(8).toString("hex");
    fs.mkdirSync(dlTmpDir(a.id), { recursive: true });
    const d = { id, item, host, app: a.id, tmp: path.join(dlTmpDir(a.id), id + ".part"), target: null, saved: null, name: cleanName(item.getFilename()),
      url: item.getURL(), mime: item.getMimeType(), total: item.getTotalBytes(), received: 0, state: "progressing", paused: false, started: Date.now() };
    item.setSavePath(d.tmp);
    dls.set(id, d);
    let last = 0;
    item.on("updated", (ev, st) => {
      d.received = item.getReceivedBytes(); d.total = item.getTotalBytes(); d.paused = item.isPaused();
      if (st === "interrupted") d.state = "interrupted";
      else d.state = "progressing";
      if (Date.now() - last > 250) { last = Date.now(); dlSend(d); }
    });
    item.once("done", (ev, st) => {
      d.item = null; d.received = item.getReceivedBytes();
      d.state = st === "completed" ? "done" : st === "cancelled" ? "cancelled" : "failed";
      if (d.state !== "done") fsp.unlink(d.tmp).catch(() => {});
      dlSend(d);
      dlFinish(d);
    });
    dlSend(d);
  });
  return s;
}
const webApp = e => { const a = appOf(e.sender); return a && a.browser ? a : null; };
function webHost(hostWc, a) {
  webSession(a);
  hostWc.on("will-attach-webview", (e, prefs, params) => {
    // Seiten bekommen keinerlei Zugriff auf den HUB
    delete prefs.preload; delete prefs.preloadURL;
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, spellcheck: true });
    prefs.partition = params.partition = "persist:web-" + a.id;
    if (params.src && !isWebUrl(params.src)) e.preventDefault();
  });
  hostWc.on("did-attach-webview", (e, guest) => {
    guest.setWindowOpenHandler(({ url, disposition }) => {
      if (isWebUrl(url) && !hostWc.isDestroyed()) hostWc.send("web:open", { url, disposition, from: guest.id });
      return { action: "deny" };
    });
    guest.on("will-navigate", (ev, url) => { if (/^(mailto|tel|callto|sms):/i.test(url)) { ev.preventDefault(); shell.openExternal(url); } });
    // Tastenkürzel des Browsers auch, wenn die Webseite den Fokus hat
    guest.on("before-input-event", (ev, input) => {
      if (input.type !== "keyDown") return;
      const k = input.key, c = input.control || input.meta;
      const hit = (c && /^(t|w|l|n|r|f|d|j|h|k|p|o|s|e|Tab|PageUp|PageDown|\+|-|=|0|[1-9])$/i.test(k)) || (input.alt && !c && /^(ArrowLeft|ArrowRight|Home|d)$/.test(k))
        || /^(F5|F6|F11|F12|BrowserBack|BrowserForward)$/.test(k) || (k === "Escape" && !c && !input.alt);
      if (!hit) return;
      if (k !== "Escape") ev.preventDefault();
      if (!hostWc.isDestroyed()) hostWc.send("web:key", { key: k, code: input.code, ctrl: !!c, shift: !!input.shift, alt: !!input.alt, from: guest.id });
    });
  });
  hostWc.once("destroyed", () => {
    // Downloads ohne Ziel abbrechen (die Datei läge sonst nur im Zwischenordner)
    for (const d of dls.values()) if (d.host === hostWc) { if (!d.target && d.item) d.item.cancel(); if (!d.target) fsp.unlink(d.tmp).catch(() => {}); d.host = null; }
  });
}
// Links aus anderen Apps im Browser des HUB öffnen (Einstellung der Browser-App „links“), sonst im normalen Browser
function openWeb(url, from, win) {
  const sd = win && sides.get(win.id);
  if (sd && appOptions(sd.app.id).links !== "extern") return sideSend(sd, { topic: "web/open", data: { url, from: from ? from.name : "" }, from: from ? from.id : "hub", fromName: from ? from.name : "HUB" });
  const b = APPS.find(x => x.browser && (!from || x.id !== from.id) && inst2(x.id) && appOptions(x.id).links !== "extern");
  if (!b) return shell.openExternal(url);
  const r = busDeliver(null, b.id, { topic: "web/open", data: { url, from: from ? from.name : "" }, from: from ? from.id : "hub", fromName: from ? from.name : "HUB" }, { launch: true, focus: true });
  if (!r.ok) shell.openExternal(url);
}
const dlOf = (e, id) => { const d = dls.get(String(id)); if (!d || !webApp(e) || d.app !== webApp(e).id) throw new Error("Download nicht gefunden."); return d; };
ipcMain.handle("web:downloads", fsCall(e => { const a = webApp(e); return a ? [...dls.values()].filter(d => d.app === a.id).map(dlInfo) : []; }));
// Ziel festlegen: { parts: [Ordner …], name } im Ordner der App, { pick: true, name } mit Dialog, { downloads: true, name } in „Downloads“
ipcMain.handle("web:save", fsCall(async (e, id, where) => {
  const d = dlOf(e, id), w = where || {};
  if (d.saved) throw new Error("Die Datei ist schon gespeichert.");
  const name = cleanName(w.name || d.name);
  let target;
  if (w.pick) {
    const win = BrowserWindow.fromWebContents(e.sender), root = rootPath(d.app);
    const r = await dialog.showSaveDialog(win, { title: "Download speichern unter", defaultPath: path.join(w.dir || root || app.getPath("downloads"), name), buttonLabel: "Speichern" });
    if (r.canceled || !r.filePath) return null;
    target = r.filePath;
    if (fs.existsSync(target)) await fsp.unlink(target).catch(() => {});   // Überschreiben hat der Dialog schon bestätigt
  } else if (w.downloads) target = uniquePath(path.join(app.getPath("downloads"), name));
  else target = uniquePath(inRoot(e, [...(Array.isArray(w.parts) ? w.parts : []), name]));
  d.target = target; d.error = null;
  dlSend(d);
  await dlFinish(d);
  return dlInfo(d);
}));
ipcMain.handle("web:dl", fsCall(async (e, id, act) => {
  const d = dlOf(e, id), it = d.item;
  if (act === "cancel") { if (it) it.cancel(); else if (!d.saved) { d.state = "cancelled"; fsp.unlink(d.tmp).catch(() => {}); dlSend(d); } }
  else if (act === "pause") { if (it && !it.isPaused()) it.pause(); d.paused = true; dlSend(d); }
  else if (act === "resume") { if (it && it.canResume()) it.resume(); d.paused = false; dlSend(d); }
  else if (act === "open") { if (!d.saved) throw new Error("Die Datei ist noch nicht gespeichert."); const er = await shell.openPath(d.saved); if (er) throw new Error(er); }
  else if (act === "reveal") { if (!d.saved) throw new Error("Die Datei ist noch nicht gespeichert."); shell.showItemInFolder(d.saved); }
  else if (act === "forget") { if (it) throw new Error("Der Download läuft noch."); if (!d.saved && !d.target) fsp.unlink(d.tmp).catch(() => {}); dls.delete(d.id); }
  else throw new Error("Unbekannte Aktion.");
  return true;
}));
ipcMain.handle("web:folders", fsCall(e => ({ downloads: app.getPath("downloads"), root: (webApp(e) && rootPath(webApp(e).id)) || null })));
// Browserdaten löschen: what = ["cache", "cookies", "storage"]
ipcMain.handle("web:clear", fsCall(async (e, what) => {
  const a = webApp(e); if (!a) throw new Error("Keine Browser-App.");
  const s = webSession(a), w = Array.isArray(what) ? what : [];
  if (w.includes("cache")) await s.clearCache();
  const st = [];
  if (w.includes("cookies")) st.push("cookies");
  if (w.includes("storage")) st.push("localstorage", "indexdb", "websql", "serviceworkers", "cachestorage", "filesystem", "shadercache");
  if (st.length) await s.clearStorageData({ storages: st });
  return true;
}));

// Suchvorschläge der Suchmaschine (ab 2.9.0): holt der HUB, weil die Seiten der Suchmaschinen fremde Adressen nicht lesen lassen
const SUGGEST = {
  duckduckgo: q => "https://duckduckgo.com/ac/?type=list&kl=de-de&q=" + q,
  google: q => "https://suggestqueries.google.com/complete/search?client=firefox&hl=de&ie=utf-8&oe=utf-8&q=" + q,
  ecosia: q => "https://ac.ecosia.org/autocomplete?type=list&q=" + q,
  startpage: q => "https://duckduckgo.com/ac/?type=list&kl=de-de&q=" + q,
  bing: q => "https://api.bing.com/osjson.aspx?market=de-DE&query=" + q
};
ipcMain.handle("web:suggest", fsCall(async (e, engine, q) => {
  if (!webApp(e)) throw new Error("Keine Browser-App.");
  q = String(q || "").trim().slice(0, 200);
  if (!q) return [];
  const url = (SUGGEST[engine] || SUGGEST.duckduckgo)(encodeURIComponent(q));
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 2500);
  try {
    const r = await net.fetch(url, { signal: ac.signal, credentials: "omit", headers: { "Accept": "application/json" } });
    if (!r.ok) return [];
    const d = JSON.parse(await r.text());
    const list = Array.isArray(d) && Array.isArray(d[1]) ? d[1] : Array.isArray(d) ? d.map(x => x && x.phrase) : [];
    return list.filter(x => typeof x === "string" && x.length < 200).slice(0, 8);
  } catch (er) { return []; } finally { clearTimeout(t); }
}));
/* „Im Internet suchen“ beim Markieren in den anderen Apps (ab 2.9.0): Knopf kommt aus preload.js, Suche öffnet die Browser-App */
const browserFor = from => APPS.find(x => x.browser && (!from || x.id !== from.id) && inst2(x.id)) || null;
ipcMain.on("web:searchInfo", e => {
  const a = appOf(e.sender), b = !a || a.browser ? null : browserFor(a);
  e.returnValue = { on: !!b && appOptions(b.id).markieren !== "aus", name: b ? b.name : "" };
});
ipcMain.on("web:search", (e, q) => {
  q = String(q || "").replace(/\s+/g, " ").trim().slice(0, 500);
  const a = appOf(e.sender), b = browserFor(a);
  if (!q) return;
  if (!b) return shell.openExternal("https://duckduckgo.com/?q=" + encodeURIComponent(q));
  const sd = sideOf(e.sender);
  if (sd) return sideSend(sd, { topic: "web/search", data: { q, from: a ? a.name : "" }, from: a ? a.id : "hub", fromName: a ? a.name : "HUB" });
  const r = busDeliver(null, b.id, { topic: "web/search", data: { q, from: a ? a.name : "" }, from: a ? a.id : "hub", fromName: a ? a.name : "HUB" }, { launch: true, focus: true });
  if (!r.ok) shell.openExternal("https://duckduckgo.com/?q=" + encodeURIComponent(q));
});
/* ---------- KI für Apps (ab 2.11.0) ----------
   Jede App kann das Feature „KI-Assistent“ installieren. Anbieter, Modell und API-Schlüssel stellt man einmal hier im HUB ein
   (Über den HUB → KI-Assistent), der Schlüssel liegt verschlüsselt (safeStorage) in hub.json und verlässt den Hauptprozess nie:
   Die App schickt nur den Inhalt der Anfrage, der HUB setzt Modell und Schlüssel ein und ruft den Anbieter auf. */
const AI_PROVIDERS = {
  claude: { name: "Claude (Anthropic)", short: "Claude", url: "https://api.anthropic.com/v1/messages", model: "claude-opus-5-5",
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"], keyUrl: "https://console.anthropic.com/settings/keys", keyHint: "sk-ant-…" },
  openai: { name: "ChatGPT (OpenAI)", short: "ChatGPT", url: "https://api.openai.com/v1/responses", model: "gpt-5",
    models: ["gpt-5", "gpt-5-mini"], keyUrl: "https://platform.openai.com/api-keys", keyHint: "sk-…" }
};
// Modelle, die bei einer Ablehnung serverseitig auf ein anderes Modell ausweichen können
const AI_FALLBACK = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);
function aiCfg() { const c = cfg().ai || {}; return { provider: AI_PROVIDERS[c.provider] ? c.provider : "claude", models: c.models || {}, keys: c.keys || {} }; }
function aiKey(p) {
  const k = aiCfg().keys[p]; if (!k) return "";
  try { return k.enc ? safeStorage.decryptString(Buffer.from(k.enc, "base64")) : String(k.plain || ""); } catch (e) { return ""; }
}
function aiModel(p) { return String(aiCfg().models[p] || AI_PROVIDERS[p].model).trim(); }
function aiStatus(withProviders) {
  const c = aiCfg(), P = AI_PROVIDERS[c.provider], key = aiKey(c.provider);
  const s = { provider: c.provider, name: P.name, short: P.short, model: aiModel(c.provider), ready: !!key, openaiApi: "responses" };
  if (withProviders) s.providers = Object.entries(AI_PROVIDERS).map(([id, p]) => ({ id, name: p.name, model: aiModel(id), models: p.models, keyUrl: p.keyUrl, keyHint: p.keyHint,
    hasKey: !!aiKey(id), keyEnd: aiKey(id) ? aiKey(id).slice(-4) : "" }));
  return s;
}
function aiNotify() {
  const s = aiStatus();
  for (const r of runs.values()) if (!r.win.isDestroyed()) r.win.webContents.send("ai:changed", s);
  for (const sd of sides.values()) if (!sd.view.webContents.isDestroyed()) sd.view.webContents.send("ai:changed", s);
}
const aiJobs = new Map();   // laufende Anfragen: id → AbortController
async function aiFetch(provider, body, signal) {
  const P = AI_PROVIDERS[provider], key = aiKey(provider);
  if (!key) { const er = new Error("Im HUB ist noch kein API-Schlüssel für " + P.name + " eingetragen."); er.code = "NOKEY"; throw er; }
  const b = Object.assign({}, body, { model: aiModel(provider) });
  let headers;
  if (provider === "claude") {
    headers = { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2026-10-21" };
    delete b.temperature; delete b.top_p; delete b.top_k;
    if (AI_FALLBACK.has(b.model)) { b.fallbacks = "default"; headers["anthropic-beta"] = "server-side-fallback-2026-07-01"; }
  } else headers = { "content-type": "application/json", authorization: "Bearer " + key };
  // OpenAI: Apps ab Version mit „openaiApi“ schicken Responses-Anfragen (input), ältere noch chat/completions (messages)
  const url = provider === "openai" && !("input" in b) ? "https://api.openai.com/v1/chat/completions" : P.url;
  const r = await net.fetch(url, { method: "POST", headers, body: JSON.stringify(b), signal, credentials: "omit", cache: "no-store" });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json, model: b.model };
}
const aiCaller = e => appOf(e.sender) || (sideOf(e.sender) ? { id: "side" } : null);
ipcMain.on("ai:status", e => { e.returnValue = aiCaller(e) ? aiStatus() : null; });
ipcMain.handle("ai:request", fsCall(async (e, id, provider, body) => {
  if (!aiCaller(e)) throw new Error("Unbekannte App.");
  if (!AI_PROVIDERS[provider]) throw new Error("Unbekannter Anbieter.");
  if (provider !== aiCfg().provider) { const er = new Error("Der Anbieter wurde im HUB gewechselt. Bitte neu senden."); er.code = "PROVIDER"; throw er; }
  if (!body || typeof body !== "object") throw new Error("Ungültige Anfrage.");
  const ac = new AbortController(); id = String(id);
  aiJobs.set(id, ac);
  try { return await aiFetch(provider, body, ac.signal); }
  catch (er) { if (er.name === "AbortError") er.message = "Abgebrochen."; throw er; }
  finally { aiJobs.delete(id); }
}));
ipcMain.on("ai:abort", (e, id) => { const ac = aiJobs.get(String(id)); if (ac) ac.abort(); });
ipcMain.on("ai:openSettings", () => showHub({ view: "about", section: "ai" }));
// HUB-Oberfläche: Einstellungen
ipcMain.handle("hub:ai", () => aiStatus(true));
ipcMain.handle("hub:setAi", (e, p) => {
  const c = aiCfg(), ai = { provider: c.provider, models: Object.assign({}, c.models), keys: Object.assign({}, c.keys) };
  if (p.provider && AI_PROVIDERS[p.provider]) ai.provider = p.provider;
  const prov = AI_PROVIDERS[p.for] ? p.for : ai.provider;
  if (typeof p.model === "string") { const m = p.model.trim().slice(0, 100); if (m && m !== AI_PROVIDERS[prov].model) ai.models[prov] = m; else delete ai.models[prov]; }
  if (typeof p.key === "string") {
    const k = p.key.trim();
    if (!k) delete ai.keys[prov];
    else if (safeStorage.isEncryptionAvailable()) ai.keys[prov] = { enc: safeStorage.encryptString(k).toString("base64") };
    else ai.keys[prov] = { plain: k };
  }
  setCfg({ ai });
  aiNotify();
  return aiStatus(true);
});
// kurze Probe-Anfrage, ob Schlüssel und Modell stimmen
ipcMain.handle("hub:testAi", async () => {
  const p = aiCfg().provider;
  try {
    const body = p === "claude" ? { max_tokens: 200, messages: [{ role: "user", content: "Antworte nur mit: OK" }], output_config: { effort: "low" } }
      : { input: "Antworte nur mit: OK", store: false, max_output_tokens: 200, reasoning: { effort: "low" } };
    const r = await aiFetch(p, body);
    if (r.status >= 200 && r.status < 300) return { ok: true, model: r.model };
    return { ok: false, error: "Fehler " + r.status + (r.json && r.json.error && r.json.error.message ? ": " + r.json.error.message : "") };
  } catch (er) { return { ok: false, error: er.message }; }
});

/* ---------- Passwörter über KeePassXC (ab 2.9.0) ----------
   Der HUB speichert keine Passwörter: KeePassXC (Open Source) verwaltet sie, der HUB vermittelt nur für Browser-Apps (lib/keepassxc.js). */
let kpx = null;
function keepass() {
  if (kpx) return kpx;
  const { KeePassXC, candidates } = require("./lib/keepassxc");
  const protect = safeStorage.isEncryptionAvailable() ? { enc: s => safeStorage.encryptString(s), dec: b => safeStorage.decryptString(b) } : null;
  kpx = new KeePassXC({ store: path.join(app.getPath("userData"), "keepassxc.json"), protect, candidates });
  kpx.on("state", s => { for (const r of runs.values()) if (r.app.browser && !r.win.isDestroyed()) r.win.webContents.send("pass:state", s); for (const sd of sides.values()) if (!sd.view.webContents.isDestroyed()) sd.view.webContents.send("pass:state", s); });
  return kpx;
}
const passCall = fn => fsCall(async (e, ...a) => { if (!webApp(e)) throw new Error("Keine Browser-App."); try { return await fn(e, ...a); } catch (er) { if (er.code) er.message = er.code + "|" + er.message; throw er; } });
const webUrl = u => { const s = String(u || ""); if (!/^https?:\/\//i.test(s) || s.length > 2000) throw new Error("Ungültige Adresse."); return s; };
ipcMain.handle("pass:status", passCall(() => keepass().status()));
ipcMain.handle("pass:associate", passCall(() => keepass().associate()));
ipcMain.handle("pass:logins", passCall((e, url, submitUrl, unlock) => keepass().logins(webUrl(url), submitUrl ? webUrl(submitUrl) : null, !!unlock)));
ipcMain.handle("pass:totp", passCall((e, uuid) => keepass().totp(String(uuid || ""))));
ipcMain.handle("pass:save", passCall((e, o) => keepass().saveLogin({ url: webUrl(o && o.url), submitUrl: o && o.submitUrl ? webUrl(o.submitUrl) : null, login: String((o && o.login) || ""), password: String((o && o.password) || ""), uuid: o && o.uuid ? String(o.uuid) : null })));
ipcMain.handle("pass:generate", passCall(() => keepass().generate()));
// keepassxc-proxy.exe selbst suchen, falls KeePassXC woanders installiert ist
ipcMain.handle("pass:locate", passCall(async e => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: "keepassxc-proxy im Ordner von KeePassXC wählen", properties: ["openFile"], filters: process.platform === "win32" ? [{ name: "keepassxc-proxy", extensions: ["exe"] }] : [] });
  if (r.canceled || !r.filePaths[0]) return null;
  if (!/keepassxc-proxy/i.test(path.basename(r.filePaths[0]))) throw new Error("Das ist nicht keepassxc-proxy.");
  keepass().setProxy(r.filePaths[0]);
  return keepass().status();
}));

/* ---------- Librario daneben (ab 2.10.0) ----------
   Wie eine PDF oder Mitschrift daneben: Die Browser-App läuft als Spalte rechts im Fenster jeder anderen App.
   Die App rückt dafür zusammen (preload.js), eine eigene Daneben-Spalte der App weicht und kommt beim Schließen zurück. */
const sides = new Map();   // Fenster-ID → { win, host, app, view, w, ready, queue }
const sideOf = wc => { if (!wc) return null; for (const sd of sides.values()) if (sd.wcId === wc.id || !sd.win.isDestroyed() && sd.win.webContents.id === wc.id) return sd; return null; };
const sideKey = i => i.type === "keyDown" && (i.control || i.meta) && i.shift && !i.alt && /^l$/i.test(i.key);
function sideSend(sd, msg) {
  if (sd.view.webContents.isDestroyed()) return;
  if (sd.ready) sd.view.webContents.send("bus:msg", msg); else sd.queue.push(msg);
  if (!sd.win.isDestroyed()) { focusWin(sd.win); sd.view.webContents.focus(); }
}
function sideLayout(sd) {
  if (sd.win.isDestroyed()) return;
  const [cw, ch] = sd.win.getContentSize();
  const w = Math.round(Math.max(300, Math.min(sd.w, cw - 380)));
  sd.cur = w;
  sd.view.setBounds({ x: cw - w, y: 0, width: w, height: ch });
  sd.win.webContents.send("side:layout", { open: true, w, name: sd.app.name });
}
function sideClose(win) {
  const sd = sides.get(win.id);
  if (!sd) return;
  sides.delete(win.id);
  wcApp.delete(sd.wcId);
  if (!win.isDestroyed()) {
    try { win.contentView.removeChildView(sd.view); } catch (er) {}
    win.webContents.send("side:layout", { open: false, w: 0, name: sd.app.name });
    win.webContents.focus();
  }
  if (!sd.view.webContents.isDestroyed()) sd.view.webContents.close();
}
function sideOpen(win, host, first) {
  const b = browserFor(host);
  if (!b) return { ok: false, error: "Dafür muss Librario im HUB installiert sein." };
  const st = inst(b.id).state();
  if (!st) { showHub({ view: "app", id: b.id }); return { ok: false, error: b.name + " ist noch nicht installiert." }; }
  if (appCfg(b.id).pw) { showHub({ view: "app", id: b.id, lock: true }); return { ok: false, error: b.name + " ist mit einem Passwort geschützt. Öffne es zuerst im HUB." }; }
  if (!inst(b.id).verify(st).ok) { showHub({ view: "app", id: b.id }); return { ok: false, error: "Die Installation von " + b.name + " ist unvollständig. Bitte im HUB „Reparieren“ wählen." }; }
  const view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: true,
    additionalArguments: ["--hub-app=" + b.id, "--hub-side=" + host.id], webviewTag: true } });
  const wc = view.webContents;
  const sd = { win, host, app: b, view, wcId: wc.id, w: +cfg().sideW || 520, ready: false, queue: first ? [first] : [] };
  sides.set(win.id, sd);
  wcApp.set(wc.id, b.id);
  webHost(wc, b);
  view.setBackgroundColor("#ffffff");
  win.contentView.addChildView(view);
  sideLayout(sd);
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) wc.send("web:open", { url }); else if (/^mailto:/i.test(url)) shell.openExternal(url); return { action: "deny" }; });
  wc.on("will-navigate", (e, url) => { if (!url.startsWith("app://")) e.preventDefault(); });
  wc.on("before-input-event", (e, input) => { if (sideKey(input)) { e.preventDefault(); sideClose(win); } });
  wc.on("did-finish-load", () => { sd.ready = true; sd.queue.splice(0).forEach(m => wc.send("bus:msg", m)); });
  wc.on("render-process-gone", () => sideClose(win));
  wc.loadURL("app://" + hostOf(b) + "/index.html?side=" + encodeURIComponent(host.name));
  wc.focus();
  return { ok: true, open: true };
}
function sideToggle(win, host, first) {
  if (sides.has(win.id)) { sideClose(win); return { ok: true, open: false }; }
  return sideOpen(win, host, first);
}
function sideWire(win) {
  const lay = () => { const sd = sides.get(win.id); if (sd) sideLayout(sd); };
  win.on("resize", lay); win.on("maximize", lay); win.on("unmaximize", lay); win.on("enter-full-screen", lay); win.on("leave-full-screen", lay);
  win.on("closed", () => { const sd = sides.get(win.id); if (sd) { sides.delete(win.id); wcApp.delete(sd.wcId); if (!sd.view.webContents.isDestroyed()) sd.view.webContents.close(); } });
}
// aus der App: öffnen/schließen/Zustand
ipcMain.handle("side:toggle", (e, o) => {
  const win = BrowserWindow.fromWebContents(e.sender), a = appOf(e.sender);
  if (!win || !a || a.browser || win.webContents.id !== e.sender.id) return { ok: false };
  const want = o && typeof o.open === "boolean" ? o.open : !sides.has(win.id);
  if (!want) { sideClose(win); return { ok: true, open: false }; }
  if (sides.has(win.id)) { const sd = sides.get(win.id); sd.view.webContents.focus(); return { ok: true, open: true }; }
  const url = o && typeof o.url === "string" && /^https?:\/\//i.test(o.url) ? o.url : null;
  return sideOpen(win, a, url ? { topic: "web/open", data: { url, from: a.name }, from: a.id, fromName: a.name } : null);
});
// Apps, deren eigener Daneben-Knopf Librario schon anbietet: dort zeigt der HUB keinen eigenen Knopf neben dem App-Umschalter (ab 2.13.0)
const SIDE_IN_APP = new Set(["skriva", "codia"]);
ipcMain.on("side:info", e => {
  const win = BrowserWindow.fromWebContents(e.sender), a = appOf(e.sender), sd = win && win.webContents.id === e.sender.id ? sides.get(win.id) : null;
  const b = a && !a.browser ? browserFor(a) : null;
  e.returnValue = { can: !!b, name: b ? b.name : "", open: !!sd && sd.wcId !== e.sender.id, w: sd ? sd.cur : 0, inApp: !!a && SIDE_IN_APP.has(a.id) };
});
// aus Librario daneben: schließen, Breite, in eigenem Fenster weiter
const sideSelf = e => { const sd = sideOf(e.sender); return sd && sd.wcId === e.sender.id ? sd : null; };
ipcMain.on("side:close", e => { const sd = sideSelf(e); if (sd) sideClose(sd.win); });
ipcMain.on("side:width", (e, screenX, done) => {
  const sd = sideSelf(e); if (!sd || sd.win.isDestroyed()) return;
  const b = sd.win.getContentBounds();
  sd.w = Math.max(300, Math.min(b.width - 380, b.x + b.width - Number(screenX)));
  sideLayout(sd);
  if (done) setCfg({ sideW: Math.round(sd.w) });
});
ipcMain.on("side:popout", (e, url) => {
  const sd = sideSelf(e); if (!sd) return;
  const b = sd.app, win = sd.win;
  sideClose(win);
  if (typeof url === "string" && /^https?:\/\//i.test(url)) busDeliver(null, b.id, { topic: "web/open", data: { url, from: sd.host.name }, from: sd.host.id, fromName: sd.host.name }, { launch: true, focus: true });
  else trayOpen(b.id);
});

/* ---------- Zwischen Apps wechseln (App-Umschalter in den App-Fenstern) ---------- */
ipcMain.on("nav:list", e => {
  const cur = appOf(e.sender);
  e.returnValue = { hubUpdate: !!UPD.hub, apps: APPS.filter(a => inst2(a.id)).map(a => ({ id: a.id, name: a.name, icon: iconUrl(a), running: runs.has(a.id), current: !!cur && cur.id === a.id, update: UPD.apps.includes(a.id) })) };
});
ipcMain.on("nav:open", (e, id) => { if (id === "hub") showHub(); else if (id === "updates") showHub({ view: "updates" }); else if (appById(id)) trayOpen(id); });
// neue Updates: merken und einmal als Windows-Benachrichtigung zeigen (nur wenn der HUB nicht vorne ist)
const told = new Set();
ipcMain.handle("hub:updates", (e, u) => {
  UPD = { hub: u && u.hub ? String(u.hub) : false, apps: (u && Array.isArray(u.apps) ? u.apps : []).map(x => String(x.id)) };
  const fresh = [...(UPD.hub ? [{ key: "hub@" + UPD.hub, name: "HUB " + UPD.hub }] : []), ...((u && u.apps) || []).map(x => ({ key: x.id + "@" + x.version, name: (appById(x.id) || { name: x.id }).name + " " + x.version }))].filter(x => !told.has(x.key));
  fresh.forEach(x => told.add(x.key));
  updateTray(); navChanged();
  if (!fresh.length || (hubWin && hubWin.isVisible() && hubWin.isFocused()) || !Notification.isSupported()) return;
  const n = new Notification({ title: fresh.length === 1 ? "Update verfügbar: " + fresh[0].name : fresh.length + " Updates verfügbar", body: fresh.length === 1 ? "Klicke hier, um es im HUB zu installieren." : fresh.map(x => x.name).join(", "), icon });
  n.on("click", () => showHub({ view: "updates" }));
  n.show();
});
ipcMain.on("design-get", e => { const a = appOf(e.sender); e.returnValue = a ? (appCfg(a.id).design || null) : null; });
ipcMain.on("design-set", (e, d) => { const a = appOf(e.sender); if (a && (d === "modern" || d === "classic")) setAppCfg(a.id, { design: d }); });

/* ================= Startbildschirm und App-Fenster ================= */
function showSplash(a, st) {
  const w = 520, h = 330;
  const sp = new BrowserWindow({ width: w, height: h, frame: false, resizable: false, movable: true, show: false, transparent: true, skipTaskbar: false,
    title: a.name, icon: appIcon(a), alwaysOnTop: true, center: true, backgroundColor: "#00000000",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const logo = iconUrl(a);
  sp.loadFile(path.join(__dirname, "splash.html"), { query: { name: a.name, tag: a.tagline, v: st.version, repo: a.repo, logo, hub: HUB_VERSION, color: a.color || "", color2: a.color2 || "" } });
  setWinApp(sp, a);
  sp.once("ready-to-show", () => sp.show());
  return sp;
}
function launch(a, st) {
  if (runs.has(a.id)) return focusWin(runs.get(a.id).win);
  const splash = showSplash(a, st);
  const t0 = Date.now();
  const win = createAppWindow(a, show => {
    // Startbildschirm mindestens 2 Sekunden zeigen
    setTimeout(() => {
      if (!win.isDestroyed()) show();
      if (!splash.isDestroyed()) splash.close();
    }, Math.max(0, 2000 - (Date.now() - t0)));
  });
  win.on("closed", () => { if (!splash.isDestroyed()) splash.close(); });
  runs.set(a.id, { app: a, win, ready: false });
  broadcastRunning();
  if (hubWin && hideOnLaunch()) { if (bg()) hubWin.hide(); else hubWin.minimize(); }
}

// Fenstergröße je App (Skriva behält die bisherige Datei fenster.json)
const winState = a => path.join(app.getPath("userData"), a.id === "skriva" ? "fenster.json" : "fenster-" + a.id + ".json");
function loadWinState(a) { try { return JSON.parse(fs.readFileSync(winState(a), "utf8")); } catch (e) { return { width: 1400, height: 900, maximized: true }; } }
function saveWinState(a, w) {
  if (!w || w.isDestroyed()) return;
  try { fs.writeFileSync(winState(a), JSON.stringify(Object.assign({}, w.isMaximized() ? loadWinState(a) : w.getBounds(), { maximized: w.isMaximized() }))); } catch (e) {}
}
let protocolReady = false;
function createAppWindow(a, onReady) {
  if (!protocolReady) {
    protocolReady = true;
    // app://<host>/… → Installationsordner der passenden App
    protocol.handle("app", req => {
      const u = new URL(req.url);
      const owner = APPS.find(x => hostOf(x) === u.host);
      if (!owner) return new Response("", { status: 404 });
      const root = installDir(owner.id);
      const file = path.normalize(path.join(root, decodeURIComponent(u.pathname)));
      if (!file.startsWith(path.normalize(root))) return new Response("", { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
  }
  const st = loadWinState(a);
  const win = new BrowserWindow({
    x: st.x, y: st.y, width: st.width || 1400, height: st.height || 900, minWidth: 640, minHeight: 480,
    title: a.name, icon: appIcon(a), backgroundColor: "#eef1f5", show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: true, additionalArguments: ["--hub-app=" + a.id],
      webviewTag: !!a.browser }
  });
  setWinApp(win, a);
  if (a.browser) webHost(win.webContents, a);
  else sideWire(win);
  const wcId = win.webContents.id;
  wcApp.set(wcId, a.id);
  // erst zeigen, wenn der Startbildschirm fertig ist (maximize() würde das Fenster sofort zeigen)
  win.once("ready-to-show", () => onReady(() => { if (st.maximized) win.maximize(); win.show(); }));
  win.on("close", () => saveWinState(a, win));
  win.on("focus", () => send("hub:poke"));   // HUB sucht ggf. nach Updates
  win.on("closed", () => {
    wcApp.delete(wcId);
    runs.delete(a.id);
    linkClosed(wcId, a.id);
    broadcastRunning();
    maybeQuit();
  });
  win.webContents.on("did-create-window", child => { const cid = child.webContents.id; wcApp.set(cid, a.id); setWinApp(child, a); child.on("closed", () => wcApp.delete(cid)); });
  // nur ein Neuladen der Seite selbst (nicht ein iframe darin) macht die App wieder „nicht bereit“
  win.webContents.on("did-start-navigation", (e, url, inPlace, isMain) => {
    const main = e && typeof e.isMainFrame === "boolean" ? e.isMainFrame : isMain, same = e && typeof e.isSameDocument === "boolean" ? e.isSameDocument : inPlace;
    if (!main || same) return;
    const r = runs.get(a.id); if (r) r.ready = false;
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) { openWeb(url, a, win); return { action: "deny" }; }
    if (/^mailto:/i.test(url)) { shell.openExternal(url); return { action: "deny" }; }
    return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: appIcon(a) } };
  });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("app://")) { e.preventDefault(); if (/^https?:/i.test(url)) openWeb(url, a, win); } });
  // F10/F11 gehören im AVR-Simulator zum Schrittbetrieb (wie Microchip Studio)
  win.webContents.on("before-input-event", (e, input) => {
    if (sideKey(input)) { e.preventDefault(); if (!a.browser) sideToggle(win, a); return; }
    if (input.type === "keyDown" && (input.key === "F10" || input.key === "F11") && !input.control && !input.alt && !input.meta) {
      e.preventDefault();
      win.webContents.send("fkey", input.key + "|" + (input.shift ? 1 : 0));
    }
  });
  win.loadURL("app://" + hostOf(a) + "/index.html");   // Skriva: Adresse bleibt gleich, damit gespeicherte Daten erhalten bleiben
  return win;
}

/* ================= Verbindung zwischen den Apps =================
   Skriva → „In Diaplot bearbeiten“: Der HUB startet Diaplot (falls nötig), reicht den Block weiter
   und bringt Änderungen aus Diaplot zurück in das Skriva-Fenster, aus dem der Auftrag kam. */
const jobs = new Map();      // Auftrag → { from: webContents-ID der Quelle, to: App-ID }
const waiting = new Map();   // App-ID → Aufträge, bis die App bereit ist
let lastDrag = null;         // zuletzt aus einer App gezogener Block (Ersatzweg für Drag & Drop)
ipcMain.handle("link:edit", (e, target, payload) => {
  const t = appById(target), src = appOf(e.sender);
  if (!t || !payload || !payload.block) return { ok: false, error: "Unbekannter Auftrag." };
  const I = inst(target), st = I.state();
  if (!st) { showHub({ view: "app", id: target }); return { ok: false, notInstalled: true, error: t.name + " ist noch nicht installiert. Der HUB ist jetzt geöffnet – dort kannst du " + t.name + " mit einem Klick installieren." }; }
  if (!runs.has(target) && !I.verify(st).ok) { showHub({ view: "app", id: target }); return { ok: false, error: "Die Installation von " + t.name + " ist unvollständig. Bitte im HUB „Reparieren“ wählen." }; }
  const job = { id: crypto.randomBytes(8).toString("hex"), block: payload.block, name: String(payload.name || ""), note: String(payload.note || ""), source: src ? src.name : "HUB", sourceId: src ? src.id : null,
    data: payload.data && typeof payload.data === "object" ? payload.data : null };
  jobs.set(job.id, { from: e.sender.id, to: target });
  const r = runs.get(target);
  if (r && r.ready) { r.win.webContents.send("link:edit", job); focusWin(r.win); return { ok: true, job: job.id }; }
  if (!waiting.has(target)) waiting.set(target, []);
  waiting.get(target).push(job);
  if (r) focusWin(r.win);
  else if (appCfg(target).pw) showHub({ view: "app", id: target, lock: true });   // nach der Passworteingabe holt die App den Auftrag ab
  else launch(t, st);
  return { ok: true, job: job.id };
});
ipcMain.on("link:ready", e => {
  const id = wcApp.get(e.sender.id), r = runs.get(id);
  if (!r || r.win.webContents.id !== e.sender.id) return;
  r.ready = true;
  (waiting.get(id) || []).splice(0).forEach(j => e.sender.send("link:edit", j));
  (opening.get(id) || []).splice(0).forEach(f => e.sender.send("open:file", f));
  (busWait.get(id) || []).splice(0).forEach(m => e.sender.send("bus:msg", m));
});
/* ---------- Allgemeiner Kanal zwischen den Apps (ab 2.7.0) ----------
   Apps schicken sich beliebige Nachrichten (Thema + Daten) und Anfragen mit Antwort, ohne dass der HUB das Thema kennen muss.
   Neue Verbindungen zwischen den Apps brauchen so kein neues HUB-Release. Der HUB startet die Ziel-App bei Bedarf
   (mit Passwortabfrage), stellt Nachrichten zu, sobald sie bereit ist (hubLink.ready()), und holt Fenster nach vorne. */
const busWait = new Map();   // App-ID → Nachrichten, bis die App bereit ist
const busReq = new Map();    // Anfrage-ID → { from: webContents-ID, to: App-ID, timer }
const busOk = t => typeof t === "string" && t.length > 0 && t.length <= 100;
function busDeliver(e, target, msg, o) {
  const t = appById(target);
  if (!t) return { ok: false, error: "Unbekannte App „" + target + "“." };
  const r = runs.get(target);
  if (r && r.ready && !r.win.isDestroyed()) { r.win.webContents.send("bus:msg", msg); if (o.focus) focusWin(r.win); return { ok: true, delivered: true }; }
  if (!o.launch && !r) return { ok: false, notRunning: true, error: t.name + " läuft nicht." };
  const I = inst(target), st = I.state();
  if (!st) return { ok: false, notInstalled: true, error: t.name + " ist nicht installiert." };
  if (!busWait.has(target)) busWait.set(target, []);
  const q = busWait.get(target); if (q.length > 200) q.shift(); q.push(msg);
  if (r) { if (o.focus) focusWin(r.win); }
  else if (!I.verify(st).ok) { showHub({ view: "app", id: target }); return { ok: false, error: "Die Installation von " + t.name + " ist unvollständig. Bitte im HUB „Reparieren“ wählen." }; }
  else if (appCfg(target).pw) showHub({ view: "app", id: target, lock: true });
  else launch(t, st);
  return { ok: true, queued: true };
}
ipcMain.handle("bus:send", (e, target, topic, data, opts) => {
  if (!busOk(topic)) return { ok: false, error: "Ungültiges Thema." };
  const src = appOf(e.sender), o = opts || {};
  return busDeliver(e, String(target), { topic, data: data === undefined ? null : data, from: src ? src.id : "hub", fromName: src ? src.name : "HUB" }, o);
});
ipcMain.handle("bus:request", (e, target, topic, data, opts) => {
  if (!busOk(topic)) return Promise.resolve({ ok: false, error: "Ungültiges Thema." });
  const src = appOf(e.sender), o = opts || {}, id = crypto.randomBytes(8).toString("hex");
  return new Promise(res => {
    const timer = setTimeout(() => { busReq.delete(id); res({ ok: false, timeout: true, error: "Keine Antwort von " + (appName(target) || target) + "." }); }, Math.max(1000, Math.min(600000, +o.timeout || 30000)));
    busReq.set(id, { to: String(target), res, timer });
    const r = busDeliver(e, String(target), { topic, data: data === undefined ? null : data, from: src ? src.id : "hub", fromName: src ? src.name : "HUB", request: id }, o);
    if (!r.ok) { clearTimeout(timer); busReq.delete(id); res(r); }
  });
});
ipcMain.handle("bus:reply", (e, id, data, error) => {
  const q = busReq.get(id);
  if (!q || q.to !== wcApp.get(e.sender.id)) return { ok: false };
  clearTimeout(q.timer); busReq.delete(id);
  q.res(error ? { ok: false, error: String(error) } : { ok: true, data: data === undefined ? null : data });
  return { ok: true };
});
ipcMain.handle("bus:broadcast", (e, topic, data) => {
  if (!busOk(topic)) return { ok: false };
  const src = appOf(e.sender), msg = { topic, data: data === undefined ? null : data, from: src ? src.id : "hub", fromName: src ? src.name : "HUB" };
  let n = 0;
  for (const [id, r] of runs) if (r.ready && !r.win.isDestroyed() && (!src || id !== src.id)) { r.win.webContents.send("bus:msg", msg); n++; }
  return { ok: true, count: n };
});
ipcMain.handle("bus:focus", (e, target) => {
  const id = target ? String(target) : wcApp.get(e.sender.id), r = runs.get(id);
  if (r && !r.win.isDestroyed()) { focusWin(r.win); return { ok: true }; }
  return { ok: false };
});
ipcMain.on("bus:apps", e => { e.returnValue = APPS.map(a => ({ id: a.id, name: a.name, installed: inst2(a.id), running: runs.has(a.id), ready: !!(runs.get(a.id) || {}).ready })); });
/* ---------- Dateien mit der passenden App öffnen (ab 2.6.1) ----------
   Klickt man im Explorer einer App eine Datei an, die eine andere App öffnet (z. B. .py in Skriva → Codia),
   reicht die App sie hierher weiter. Welche App welche Endung öffnet, steht als „opens“ im Katalog. */
const opening = new Map();   // App-ID → Dateien, bis die App bereit ist
const extOf = name => { const m = /\.([^.\\/]+)$/.exec(String(name || "")); return m ? m[1].toLowerCase() : ""; };
function opener(name, except) {
  const x = extOf(name); if (!x) return null;
  return APPS.find(a => a.id !== except && Array.isArray(a.opens) && a.opens.includes(x) && inst2(a.id)) || null;
}
ipcMain.on("open:target", (e, name) => { const src = appOf(e.sender), t = opener(name, src && src.id); e.returnValue = t ? { id: t.id, name: t.name } : null; });
ipcMain.handle("open:file", (e, parts) => {
  try {
    const src = appOf(e.sender), full = inRoot(e, parts), name = path.basename(full);
    const t = opener(name, src && src.id);
    if (!t) return { ok: false, error: "Keine andere App öffnet „" + name + "“." };
    if (!fs.existsSync(full)) return { ok: false, error: "„" + name + "“ gibt es nicht mehr." };
    // Ziel mit Ordner: Datei dort öffnen (Speichern landet in derselben Datei). Ziel ohne Ordner (z. B. Diaplot): Inhalt mitschicken.
    const troot = rootPath(t.id);
    const rel = troot ? path.relative(troot, full) : null;
    if (troot && (!rel || rel.startsWith("..") || path.isAbsolute(rel))) return { ok: false, outside: true, error: t.name + " benutzt einen anderen Ordner. Wähle in " + t.name + " denselben Ordner wie in " + (src ? src.name : "dieser App") + ", dann geht es." };
    const I = inst(t.id), st = I.state();
    if (!st) return { ok: false, notInstalled: true };
    if (!runs.has(t.id) && !I.verify(st).ok) { showHub({ view: "app", id: t.id }); return { ok: false, error: "Die Installation von " + t.name + " ist unvollständig. Bitte im HUB „Reparieren“ wählen." }; }
    const f = { parts: troot ? rel.split(path.sep) : null, name, source: src ? src.name : "HUB", sourceId: src ? src.id : null };
    if (!troot) {
      if (fs.statSync(full).size > 50 * 1024 * 1024) return { ok: false, error: "„" + name + "“ ist zu groß zum Weitergeben." };
      f.data = new Uint8Array(fs.readFileSync(full));
    }
    const r = runs.get(t.id);
    if (r && r.ready) { r.win.webContents.send("open:file", f); focusWin(r.win); return { ok: true, app: t.name }; }
    if (!opening.has(t.id)) opening.set(t.id, []);
    opening.get(t.id).push(f);
    if (r) focusWin(r.win);
    else if (appCfg(t.id).pw) showHub({ view: "app", id: t.id, lock: true });
    else launch(t, st);
    return { ok: true, app: t.name };
  } catch (er) { return { ok: false, error: er.message }; }
});
ipcMain.handle("link:reply", (e, jobId, block, error) => {
  const j = jobs.get(jobId);
  const wc = j && webContents.fromId(j.from);
  if (!j || !wc || wc.isDestroyed()) return { ok: false, error: "Die Mitschrift ist nicht mehr geöffnet. Die Grafik bleibt in " + (appOf(e.sender) || { name: "der App" }).name + " gespeichert." };
  wc.send("link:result", { job: jobId, block: block || null, error: error || null });
  return { ok: true };
});
// Quelle → Ziel: Änderungen am Block in der Quelle (z. B. Code in Skriva) an die Ziel-App weitergeben (Live in beide Richtungen)
ipcMain.handle("link:update", (e, jobId, payload) => {
  const j = jobs.get(jobId);
  if (!j || j.from !== e.sender.id) return { ok: false, error: "Unbekannter Auftrag." };
  const r = runs.get(j.to);
  if (!r || r.win.isDestroyed()) return { ok: false, closed: true };
  r.win.webContents.send("link:update", Object.assign({}, payload || {}, { job: jobId }));
  if (payload && payload.run) focusWin(r.win);   // Skriva lässt Code in Codia laufen: Codia nach vorne (für input())
  return { ok: true };
});
ipcMain.on("link:installed", (e, id) => { e.returnValue = inst2(id); });
ipcMain.on("link:running", e => { e.returnValue = [...runs.keys()]; });
ipcMain.on("link:drag", (e, json) => { lastDrag = { json: String(json || ""), t: Date.now() }; });
ipcMain.on("link:take-drag", e => { e.returnValue = lastDrag && Date.now() - lastDrag.t < 60000 ? lastDrag.json : null; lastDrag = null; });
// Quelle oder Ziel geschlossen: Aufträge aufräumen und Diaplot Bescheid geben
function linkClosed(wcId, appId) {
  const gone = {};
  for (const [id, j] of jobs) {
    if (j.from === wcId) { (gone[j.to] = gone[j.to] || []).push(id); jobs.delete(id); }
    else if (j.to === appId) jobs.delete(id);
  }
  waiting.delete(appId); opening.delete(appId); busWait.delete(appId);
  for (const [id, q] of busReq) if (q.to === appId) { clearTimeout(q.timer); busReq.delete(id); q.res({ ok: false, closed: true, error: (appName(appId) || appId) + " wurde geschlossen." }); }
  for (const to in gone) { const r = runs.get(to); if (r && !r.win.isDestroyed()) r.win.webContents.send("link:source-closed", gone[to]); }
}

// Eingabedialog für window.prompt (gibt es in Electron sonst nicht)
const pending = new Map();
ipcMain.on("prompt-done", (e, v) => { const f = pending.get(e.sender.id); if (f) { pending.delete(e.sender.id); f(v); } });
ipcMain.on("prompt", (event, message, def) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  const p = new BrowserWindow({ parent, modal: true, width: 440, height: 190, resizable: false, minimizable: false, maximizable: false, show: false,
    title: (appOf(event.sender) || { name: "HUB" }).name, autoHideMenuBar: true, icon, backgroundColor: "#ffffff",
    webPreferences: { preload: path.join(__dirname, "prompt-preload.js"), contextIsolation: true, nodeIntegration: false } });
  let answered = false;
  const done = v => { if (answered) return; answered = true; event.returnValue = v; if (!p.isDestroyed()) p.destroy(); refocus(parent); };
  pending.set(p.webContents.id, done);
  p.on("closed", () => done(null));
  p.loadFile(path.join(__dirname, "prompt.html"), { query: { m: String(message == null ? "" : message), d: String(def == null ? "" : def) } });
  p.once("ready-to-show", () => p.show());
});
// alert/confirm als eigene Dialoge (die eingebauten lassen unter Windows danach keine Eingabe mehr zu)
function refocus(w) { if (!w || w.isDestroyed()) return; w.blur(); w.focus(); w.webContents.focus(); setTimeout(() => { if (!w.isDestroyed()) w.webContents.focus(); }, 50); }
ipcMain.on("alert", (event, message) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  dialog.showMessageBoxSync(w, { type: "none", title: (appOf(event.sender) || { name: "HUB" }).name, message: String(message == null ? "" : message), buttons: ["OK"], noLink: true });
  event.returnValue = true; refocus(w);
});
ipcMain.on("toggle-fullscreen", event => { const w = BrowserWindow.fromWebContents(event.sender); if (w) w.setFullScreen(!w.isFullScreen()); });
ipcMain.on("confirm", (event, message) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  const r = dialog.showMessageBoxSync(w, { type: "question", title: (appOf(event.sender) || { name: "HUB" }).name, message: String(message == null ? "" : message), buttons: ["OK", "Abbrechen"], defaultId: 0, cancelId: 1, noLink: true });
  event.returnValue = r === 0; refocus(w);
});
// „Drucken“ = als PDF speichern
ipcMain.handle("print-pdf", async (event, title) => {
  const wc = event.sender, w = BrowserWindow.fromWebContents(wc);
  const name = (String(title || "Mitschrift").replace(/[\\/:*?"<>|]+/g, "-").trim() || "Mitschrift") + ".pdf";
  const r = await dialog.showSaveDialog(w, { title: "Als PDF speichern", defaultPath: path.join(app.getPath("documents"), name), filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (r.canceled || !r.filePath) { refocus(w); return false; }
  const data = await wc.printToPDF({ preferCSSPageSize: true, printBackground: true });
  fs.writeFileSync(r.filePath, data);
  refocus(w);
  shell.openPath(r.filePath);
  return true;
});

/* ================= Python für Apps (Codia, Skriva) =================
   Python läuft lokal in einer Umgebung (.venv) im Ordner der App, ohne Internet. Fehlt Python auf dem PC,
   lädt der HUB einmalig ein eigenes (python-build-standalone) nach %LOCALAPPDATA%\HUB\python. */
const { PyEnv } = require("./lib/python");
const pyEnv = new PyEnv({ base: path.join(localBase(), "HUB"), download: (url, on) => httpStream(url, on) });
const pyRuns = new Map();   // Lauf-ID → { ch, wc, tmp, sandbox }
const pyRoot = e => { const a = appOf(e.sender); const r = a && rootPath(a.id); if (!r) throw new Error("Es ist noch kein Ordner ausgewählt."); return r; };
const pyCall = fn => async (e, ...a) => { try { return { ok: true, v: await fn(e, ...a) }; } catch (er) { return { ok: false, error: String(er && er.message || er) }; } };
const pySend = (wc, ch, v) => { if (wc && !wc.isDestroyed()) wc.send(ch, v); };
let pySetup = null;
ipcMain.handle("py:status", pyCall(async e => { const a = appOf(e.sender); return pyEnv.status(a && rootPath(a.id)); }));
ipcMain.handle("py:setup", pyCall(async e => {
  const root = pyRoot(e), wc = e.sender;
  if (pySetup) throw new Error("Die Umgebung wird gerade schon eingerichtet.");
  pySetup = pyEnv.createEnv(root, t => pySend(wc, "py:log", t), p => pySend(wc, "py:progress", p));
  try { return await pySetup; } finally { pySetup = null; }
}));
// nur diese pip-Befehle; Paketnamen mit Versionsangabe, keine Optionen von außen
const PKG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}(\[[A-Za-z0-9,._-]{1,80}\])?((==|>=|<=|~=|!=|>|<)[A-Za-z0-9.*+!-]{1,40})?$/;
ipcMain.handle("py:pip", pyCall(async (e, cmd, names, opts) => {
  const root = pyRoot(e), wc = e.sender;
  names = (Array.isArray(names) ? names : []).map(String);
  // Programmierer-Modus von Codia: pip freeze, veraltete Pakete, Installation aus einer requirements-Datei im Ordner
  if (cmd === "freeze" || cmd === "outdated") {
    let out = "";
    const args = cmd === "freeze" ? ["freeze", "--exclude-editable"] : ["list", "--outdated", "--format=json"];
    if (cmd === "outdated") pySend(wc, "py:log", "> pip " + args.join(" ") + "\n");
    const code = await pyEnv.pip(root, args, t => { out += t; if (cmd === "outdated" && !/^\s*\[/.test(t)) pySend(wc, "py:log", t); });
    if (cmd === "freeze") return { code, text: out.split(/\r?\n/).filter(l => /^[A-Za-z0-9][^\s]*(==| @ )/.test(l)).join("\n") + "\n" };
    const line = out.split(/\r?\n/).find(l => /^\s*\[/.test(l));
    let list = []; try { list = JSON.parse(line || "[]"); } catch (er) { }
    return { code, list: list.map(p => ({ name: String(p.name), version: String(p.version), latest: String(p.latest_version) })) };
  }
  if (cmd === "requirements") {
    const rel = names[0] || "requirements.txt", f = path.resolve(root, rel);
    if (!/\.(txt|in)$/i.test(f) || path.relative(root, f).startsWith("..") || path.isAbsolute(path.relative(root, f)) || !fs.existsSync(f)) throw new Error("Die Datei " + rel + " gibt es im Ordner nicht.");
    const args = ["install", "-r", f];
    pySend(wc, "py:log", "> pip install -r " + rel + "\n");
    return { code: await pyEnv.pip(root, args, t => pySend(wc, "py:log", t)) };
  }
  if (!names.length || names.some(n => !PKG.test(n))) throw new Error("Ungültiger Paketname.");
  let args;
  if (cmd === "install") args = ["install", ...(opts && opts.upgrade ? ["--upgrade"] : []), ...(opts && opts.force ? ["--force-reinstall"] : []), ...names];
  else if (cmd === "uninstall") args = ["uninstall", "-y", ...names];
  else throw new Error("Unbekannter pip-Befehl.");
  pySend(wc, "py:log", "> pip " + args.join(" ") + "\n");
  const code = await pyEnv.pip(root, args, t => pySend(wc, "py:log", t));
  return { code };
}));
ipcMain.handle("py:packages", pyCall(async e => pyEnv.packages(pyRoot(e))));
ipcMain.handle("py:pureFiles", pyCall(async (e, skip) => pyEnv.pureFiles(pyRoot(e), Array.isArray(skip) ? skip.map(String) : [])));
const textFiles = (dir, pre = "", out = {}, n = { c: 0 }) => {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (n.c > 200) break;
    const f = path.join(dir, d.name);
    if (d.isDirectory()) { if (d.name !== "__pycache__") textFiles(f, pre + d.name + "/", out, n); continue; }
    const st = fs.statSync(f);
    if (st.size > 2000000) continue;
    const b = fs.readFileSync(f);
    if (b.includes(0)) continue;   // keine Textdatei
    out[pre + d.name] = b.toString("utf8"); n.c++;
  }
  return out;
};
const cleanRel = n => String(n || "").replace(/\\/g, "/").split("/").filter(x => x && x !== "." && x !== "..").map(x => x.replace(/[<>:"|?*\u0000-\u001f]/g, "_"));
ipcMain.handle("py:run", pyCall(async (e, o) => {
  o = o || {};
  const wc = e.sender, a = appOf(wc), root = a && rootPath(a.id);
  const st = await pyEnv.status(root);
  const exe = st.env ? pyEnv.envExe(root) : st.python && st.python.exe;
  if (!exe) throw new Error("Python ist noch nicht eingerichtet.");
  const id = crypto.randomBytes(6).toString("hex");
  const tmp = path.join(os.tmpdir(), "hub-py-" + id);
  fs.mkdirSync(tmp, { recursive: true });
  let cwd = root || tmp, sandbox = null;
  // Sandbox: Dateien (z. B. Datei-Blöcke aus Skriva) in einen eigenen Ordner schreiben, nach dem Lauf zurückmelden
  if (o.files && typeof o.files === "object") {
    sandbox = path.join(tmp, "dateien"); fs.mkdirSync(sandbox, { recursive: true });
    for (const [n, t] of Object.entries(o.files)) { const p = cleanRel(n); if (!p.length) continue; const f = path.join(sandbox, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(t)); }
    cwd = sandbox;
  } else if (Array.isArray(o.cwd) && root) cwd = inRoot(e, o.cwd);
  const args = [];
  if (o.script && o.script.src != null) {
    const f = path.join(tmp, cleanRel(o.script.name || "skript.py").pop() || "skript.py");
    fs.writeFileSync(f, String(o.script.src));
    args.push(f);
  } else if (Array.isArray(o.file)) args.push(inRoot(e, o.file));
  else throw new Error("Kein Skript angegeben.");
  // weitere Dateien neben dem Skript (z. B. das zu simulierende Programm)
  if (o.extra && typeof o.extra === "object") for (const [n, t] of Object.entries(o.extra)) { const p = cleanRel(n).pop(); if (p) fs.writeFileSync(path.join(tmp, p), String(t)); }
  for (const x of (Array.isArray(o.args) ? o.args : [])) args.push(String(x).replace(/^\$TMP\//, tmp + path.sep));
  const env = Object.assign({}, process.env, { PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", PYTHONUNBUFFERED: "1", PYTHONDONTWRITEBYTECODE: "1" });
  if (root) env.PYTHONPATH = root + (Array.isArray(o.file) && o.file.length > 1 ? path.delimiter + path.dirname(inRoot(e, o.file)) : "");
  if (Array.isArray(o.file) && root && !Array.isArray(o.cwd)) cwd = path.dirname(inRoot(e, o.file));
  const ch = spawn(exe, ["-u", ...args], { cwd, env, windowsHide: true });
  pyRuns.set(id, { ch, wc, wcId: wc.id, tmp, sandbox });
  ch.stdout.on("data", d => pySend(wc, "py:event", { id, kind: "out", text: d.toString("utf8") }));
  ch.stderr.on("data", d => pySend(wc, "py:event", { id, kind: "err", text: d.toString("utf8") }));
  let ended = false;
  const end = code => {
    if (ended) return; ended = true;
    const r = pyRuns.get(id); pyRuns.delete(id);
    let files = null;
    try { if (sandbox) files = textFiles(sandbox); } catch (er) {}
    pySend(wc, "py:event", { id, kind: "exit", code, files });
    setTimeout(() => fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {}), 2000);
  };
  ch.on("error", er => { pySend(wc, "py:event", { id, kind: "err", text: "Python ließ sich nicht starten: " + er.message + "\n" }); end(-1); });
  ch.on("close", code => end(code == null ? -1 : code));
  return { id, python: st.env ? "env" : "base" };
}));
ipcMain.handle("py:input", (e, id, text) => { const r = pyRuns.get(id); if (!r || r.wcId !== e.sender.id) return false; try { r.ch.stdin.write(String(text)); return true; } catch (er) { return false; } });
function pyKill(r) {
  if (!r || r.ch.exitCode != null) return;
  if (process.platform === "win32") execFile("taskkill", ["/pid", String(r.ch.pid), "/T", "/F"], { windowsHide: true }, () => {});
  else try { r.ch.kill("SIGKILL"); } catch (er) {}
}
ipcMain.handle("py:stop", (e, id) => { const r = pyRuns.get(id); if (!r || r.wcId !== e.sender.id) return false; pyKill(r); return true; });
ipcMain.handle("py:revealEnv", pyCall(async e => { const d = pyEnv.envDir(pyRoot(e)); shell.openPath(fs.existsSync(d) ? d : pyRoot(e)); return true; }));
app.on("web-contents-created", (ev, wc) => { const wid = wc.id; wc.once("destroyed", () => { for (const r of pyRuns.values()) if (r.wcId === wid) pyKill(r); }); });
app.on("will-quit", () => { for (const r of pyRuns.values()) pyKill(r); });

/* ================= Arduino für Apps (Assemblix, ältere Skriva-Versionen) =================
   Anschlüsse finden, Board prüfen, hochladen (avrdude aus dem Werkzeugordner der App) und serielle Verbindung. Siehe lib/arduino.js */
const Ard = require("./lib/arduino");
// avrdude: zuerst aus der App selbst (features/*/tools), dann aus Assemblix, dann aus Skriva (Feature „avr“ bis Skriva 2.6)
function avrTool(wc) {
  const dirs = [], add = id => { const d = path.join(installDir(id), "features"); try { for (const f of fs.readdirSync(d)) dirs.push(path.join(d, f, "tools")); } catch (e) {} };
  const a = appOf(wc);
  if (a) add(a.id);
  ["assemblix", "skriva"].forEach(id => { if (!a || a.id !== id) add(id); });
  return Ard.avrdude(dirs);
}
const ardSend = (wc, ch, v) => { if (wc && !wc.isDestroyed()) wc.send(ch, v); };
const ardCall = fn => async (e, ...a) => { try { return { ok: true, v: await fn(e, ...a) }; } catch (er) { return { ok: false, error: String(er && er.message || er) }; } };
let ardBusy = null;   // avrdude läuft (nur einmal gleichzeitig)
const ardOnce = async (what, fn) => { if (ardBusy) throw new Error("Der Arduino ist gerade beschäftigt (" + ardBusy + ")."); ardBusy = what; try { return await fn(); } finally { ardBusy = null; } };
const serials = new Map();   // Verbindungs-ID → { s, wcId, port }
const portBusy = port => [...serials.values()].some(x => x.port.toUpperCase() === String(port).toUpperCase());
ipcMain.handle("ard:ports", ardCall(() => Ard.ports()));
ipcMain.handle("ard:check", ardCall((e, o) => { if (portBusy(o && o.port)) throw new Error("Der Anschluss ist gerade offen (serieller Monitor)."); return ardOnce("Prüfen", () => Ard.check(o, avrTool(e.sender), t => ardSend(e.sender, "ard:log", t))); }));
ipcMain.handle("ard:flash", ardCall((e, o) => { if (portBusy(o && o.port)) throw new Error("Der Anschluss ist gerade offen (serieller Monitor). Bitte zuerst trennen."); return ardOnce("Hochladen", () => Ard.flash(o, avrTool(e.sender), t => ardSend(e.sender, "ard:log", t))); }));
ipcMain.handle("ard:tool", ardCall(e => { const t = avrTool(e.sender); return t ? { exe: t.exe } : null; }));
ipcMain.handle("serial:open", ardCall((e, o) => {
  const wc = e.sender, id = crypto.randomBytes(6).toString("hex");
  if (portBusy(o && o.port)) throw new Error("Der Anschluss ist schon offen.");
  if (ardBusy) throw new Error("Der Arduino ist gerade beschäftigt (" + ardBusy + ").");
  const s = Ard.openSerial(o, ev => {
    if (ev.kind === "close") serials.delete(id);
    ardSend(wc, "serial:event", { id, kind: ev.kind, data: ev.data ? ev.data.toString("latin1") : undefined, text: ev.text });
  });
  serials.set(id, { s, wcId: wc.id, port: String(o.port) });
  return id;
}));
ipcMain.handle("serial:write", (e, id, text) => { const r = serials.get(id); if (!r || r.wcId !== e.sender.id) return false; r.s.write(Buffer.from(String(text), "latin1")); return true; });
ipcMain.handle("serial:close", (e, id) => { const r = serials.get(id); if (!r || r.wcId !== e.sender.id) return false; serials.delete(id); r.s.close(); return true; });
app.on("web-contents-created", (ev, wc) => { const wid = wc.id; wc.once("destroyed", () => { for (const [id, r] of serials) if (r.wcId === wid) { serials.delete(id); r.s.close(); } }); });
app.on("will-quit", () => { for (const r of serials.values()) r.s.close(); });
// ältere Skriva-Versionen (Feature „avr“ bis 2.6.1) benutzen noch diese beiden Aufrufe
ipcMain.handle("avr-ports", async () => { try { return (await Ard.ports()).map(p => ({ port: p.port, name: p.name })); } catch (e) { return []; } });
ipcMain.handle("avr-flash", async (event, o) => {
  try { return await ardOnce("Flashen", () => Ard.flash(o, avrTool(event.sender), t => ardSend(event.sender, "avr-log", t))).then(r => ({ code: r.code, log: "" })); }
  catch (e) { return { code: -1, log: String(e.message || e) + "\n" }; }
});

// HUB.exe erneut gestartet: den laufenden HUB zeigen statt einen zweiten zu öffnen
// Mit --hub-open=<id> (Verknüpfung einer App im Startmenü oder auf dem Desktop) nur diese App öffnen
app.on("second-instance", (e, argv) => { const id = fromArgv(argv); if (id) openApp(id); else showHub(); });
app.on("before-quit", () => { quitting = true; if (kpx) kpx.stop(); });
app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: "Ansicht", submenu: [
    { role: "reload", label: "Neu laden" }, { role: "toggleDevTools", label: "Entwicklertools" }, { type: "separator" },
    { role: "resetZoom", label: "Originalgröße" }, { role: "zoomIn", label: "Vergrößern" }, { role: "zoomOut", label: "Verkleinern" }, { type: "separator" },
    { role: "togglefullscreen", label: "Vollbild" }] }, { label: "Bearbeiten", submenu: [
    { role: "undo", label: "Rückgängig" }, { role: "redo", label: "Wiederholen" }, { type: "separator" },
    { role: "cut", label: "Ausschneiden" }, { role: "copy", label: "Kopieren" }, { role: "paste", label: "Einfügen" }, { role: "selectAll", label: "Alles markieren" }] }]));
  // Ordnerzugriff, Zwischenablage, Benachrichtigungen usw. wie in Chrome erlauben
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(true));
  session.defaultSession.setPermissionCheckHandler(() => true);
  migrate();
  selfUpdate.cleanup(hubExe());
  setTimeout(() => selfUpdate.cleanup(hubExe()), 8000);   // falls die alte exe beim ersten Versuch noch lief
  // Verknüpfung auf den aktuellen Ort von HUB.exe zeigen lassen
  if (cfg().desktopLink && canLink() && hasDesktopLink()) writeDesktopLink();
  createTray();
  createHub(!startHidden && !openArg);
  syncLinks();
  if (openArg) openApp(openArg);
  if (process.argv.includes("--after-update=failed")) setTimeout(() => { const o = { type: "warning", title: "HUB", message: "Das HUB-Update ließ sich nicht einspielen.", detail: "Die HUB.exe in " + path.dirname(hubExe() || "") + " war gesperrt. Unter „Updates“ kannst du es noch einmal versuchen oder die neue HUB.exe von der Release-Seite laden." }; (hubWin && !hubWin.isDestroyed() ? dialog.showMessageBox(hubWin, o) : dialog.showMessageBox(o)).catch(() => {}); }, 1500);
});
// Fenster zu: im Hintergrund weiterlaufen (Infobereich), sonst beenden
app.on("window-all-closed", () => { if (!bg() || quitting) app.quit(); });
