// HUB: installiert, aktualisiert und startet Apps aus GitHub (zurzeit Skriva).
// Jede App läuft nur über den HUB: Er setzt die installierten Features zusammen und öffnet sie in einem eigenen Fenster.
"use strict";
const { app, BrowserWindow, protocol, net, session, shell, dialog, ipcMain, Menu, screen } = require("electron");
const path = require("path"), fs = require("fs"), os = require("os");
const { pathToFileURL } = require("url");
const { spawn, execFile } = require("child_process");
const { Installer, cmpVer } = require("./lib/installer");
const { withDeps, dependents } = require("./lib/assemble");
const selfUpdate = require("./lib/selfupdate");

const HUB_VERSION = require("./package.json").version;
const APPS = require("./apps.json");          // Apps, die der HUB kennt
const appById = id => APPS.find(a => a.id === id);

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
// Datenordner wie beim bisherigen Programm: Einstellungen und „im Browser“ gespeicherte Mitschriften bleiben erhalten
app.setPath("userData", process.env.MITSCHRIFTEN_HUB_USERDATA || path.join(app.getPath("appData"), "Mitschriften"));
app.setAppUserModelId("de.hub.launcher");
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

async function httpGet(url, opts = {}) {
  const r = await net.fetch(url, { headers: Object.assign({ "User-Agent": "HUB-Launcher" }, opts.headers || {}), cache: "no-store" });
  const buffer = Buffer.from(await r.arrayBuffer());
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
const inst = id => { const a = appById(id); return new Installer({ dir: installDir(id), repo: a.repo, branch: a.branch, fetch: httpGet, source: process.env.MITSCHRIFTEN_HUB_SOURCE || "" }); };

/* ---------- Fenster ---------- */
let hubWin = null, appWin = null, splashWin = null, runningApp = null;
const icon = path.join(__dirname, "icon.png");
const appIcon = a => path.join(__dirname, "assets", a.id + ".png");
function createHub() {
  hubWin = new BrowserWindow({ width: 1120, height: 740, minWidth: 820, minHeight: 560, title: "HUB", icon, backgroundColor: "#f4f5f8", show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "hub-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  hubWin.setMenu(null);
  hubWin.once("ready-to-show", () => hubWin.show());
  hubWin.on("closed", () => { hubWin = null; if (!appWin && !splashWin) app.quit(); });
  hubWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/i.test(url)) shell.openExternal(url); return { action: "deny" }; });
  hubWin.webContents.on("will-navigate", e => e.preventDefault());
  hubWin.loadFile(path.join(__dirname, "hub.html"));
}

/* ---------- Schnittstelle für die HUB-Oberfläche ---------- */
const remoteCache = {};
let busy = false;
const send = (ch, v) => { if (hubWin && !hubWin.isDestroyed()) hubWin.webContents.send(ch, v); };
function localInfo(id) {
  const I = inst(id), st = I.state();
  return { dir: installDir(id), installed: st ? { version: st.version, ref: st.ref, date: st.date, features: st.features, manifest: st.manifest, check: I.verify(st) } : null };
}
ipcMain.handle("hub:apps", () => ({ hubVersion: HUB_VERSION, apps: APPS.map(a => Object.assign({}, a, localInfo(a.id))) }));
ipcMain.handle("hub:local", (e, id) => localInfo(id));
ipcMain.handle("hub:remote", async (e, id) => {
  try {
    const I = inst(id), r = await I.remote();
    remoteCache[id] = r;
    return { ok: true, manifest: r.manifest, ref: r.ref, update: I.updateInfo(I.state(), r),
      hubUpdate: r.manifest.hub && cmpVer(r.manifest.hub.latest, HUB_VERSION) > 0 ? r.manifest.hub : null };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});
// mode: "install" (neu, neueste Version), "update" (installierte Features auf neueste Version), "features" (Features ändern)
ipcMain.handle("hub:apply", async (e, { id, mode, features }) => {
  if (busy) return { ok: false, error: "Es läuft schon eine Installation." };
  busy = true;
  try {
    const I = inst(id), st = I.state();
    let manifest, ref;
    const pinned = st && /^[0-9a-f]{40}$|^lokal$/.test(st.ref);
    if (mode === "features" && st && pinned) { manifest = st.manifest; ref = st.ref; }
    else { const r = remoteCache[id] || await I.remote(); manifest = r.manifest; ref = r.ref; }
    const wanted = mode === "update" ? [...st.features, ...manifest.features.filter(f => f.required).map(f => f.id)].filter(x => manifest.features.some(f => f.id === x)) : features;
    const res = await I.apply({ manifest, ref, wanted, onProgress: p => send("hub:progress", Object.assign({ id }, p)) });
    delete remoteCache[id];
    return { ok: true, result: res, local: localInfo(id) };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err), local: localInfo(id) };
  } finally { busy = false; }
});
ipcMain.handle("hub:uninstall", async (e, id) => {
  const a = appById(id);
  const r = dialog.showMessageBoxSync(hubWin, { type: "warning", title: "HUB", buttons: ["Deinstallieren", "Abbrechen"], defaultId: 1, cancelId: 1, noLink: true,
    message: a.name + " wirklich deinstallieren?", detail: "Entfernt werden nur die Programmdateien. Deine Mitschriften, Ordner und Einstellungen bleiben erhalten." });
  if (r !== 0) return { ok: false, cancelled: true };
  inst(id).uninstallAll();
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
ipcMain.handle("hub:openUrl", (e, url) => { if (/^https:\/\/github\.com\//.test(url)) shell.openExternal(url); });
ipcMain.handle("hub:launch", (e, id, password) => {
  const a = appById(id), I = inst(id), st = I.state();
  if (!st) return { ok: false, error: a.name + " ist noch nicht installiert." };
  const chk = I.verify(st);
  if (!chk.ok) return { ok: false, error: "Die Installation ist unvollständig (" + chk.broken.length + " Dateien fehlen). Bitte „Reparieren“ wählen.", broken: true };
  if (appCfg(id).pw) {
    if (password == null) return { ok: false, locked: true };
    const v = checkPw(id, password);
    if (!v.ok) return Object.assign({ ok: false, locked: true }, v);
  }
  launch(a, st);
  return { ok: true };
});

/* ---------- Selbst-Update des HUB ---------- */
// Pfad der gestarteten HUB.exe (bei der portablen exe steht er in PORTABLE_EXECUTABLE_FILE)
const hubExe = () => process.env.MITSCHRIFTEN_HUB_EXE || process.env.PORTABLE_EXECUTABLE_FILE || (app.isPackaged ? process.execPath : null);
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
  try {
    await selfUpdate.download({ asset: selfInfo.asset, exe, stream: httpStream, onProgress: p => send("hub:progress", p) });
    send("hub:progress", { phase: "finish" });
    selfUpdate.swap(exe);
  } catch (err) {
    busy = false;
    const msg = String(err && err.message || err);
    if (/EPERM|EACCES|EBUSY/.test(msg)) { shell.openExternal(selfInfo.page); return { ok: false, error: "Der HUB darf seine Datei hier nicht ersetzen (" + path.dirname(exe) + "). Bitte die neue HUB.exe von der Release-Seite laden, sie ist geöffnet." }; }
    return { ok: false, error: msg };
  }
  // neu starten: kurz warten, damit die alte portable exe ihren Entpack-Ordner aufräumen kann
  if (process.platform === "win32") spawn("cmd.exe", ["/d", "/c", "ping -n 3 127.0.0.1 >nul & start \"\" \"" + exe + "\""], { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref();
  else spawn(exe, [], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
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
ipcMain.handle("hub:settings", (e, id) => { const c = appCfg(id); return { design: c.design === "modern" ? "modern" : "classic", password: !!c.pw }; });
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
ipcMain.on("design-get", e => { e.returnValue = runningApp ? (appCfg(runningApp.id).design || null) : null; });
ipcMain.on("design-set", (e, d) => { if (runningApp && (d === "modern" || d === "classic")) setAppCfg(runningApp.id, { design: d }); });

/* ================= Startbildschirm und App-Fenster ================= */
function showSplash(a, st) {
  const w = 520, h = 330;
  splashWin = new BrowserWindow({ width: w, height: h, frame: false, resizable: false, movable: true, show: false, transparent: true, skipTaskbar: false,
    title: a.name, icon: appIcon(a), alwaysOnTop: true, center: true, backgroundColor: "#00000000",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const logo = "data:image/svg+xml;base64," + fs.readFileSync(path.join(__dirname, "assets", a.id + ".svg")).toString("base64");
  splashWin.loadFile(path.join(__dirname, "splash.html"), { query: { name: a.name, tag: a.tagline, v: st.version, repo: a.repo, logo, hub: HUB_VERSION } });
  splashWin.once("ready-to-show", () => splashWin.show());
  splashWin.on("closed", () => { splashWin = null; });
}
function launch(a, st) {
  runningApp = a;
  showSplash(a, st);
  const t0 = Date.now();
  createAppWindow(a, show => {
    // Startbildschirm mindestens 2 Sekunden zeigen
    setTimeout(() => {
      if (appWin) show();
      if (splashWin) splashWin.close();
    }, Math.max(0, 2000 - (Date.now() - t0)));
  });
  if (hubWin) hubWin.close();
}

const winState = () => path.join(app.getPath("userData"), "fenster.json");
function loadWinState() { try { return JSON.parse(fs.readFileSync(winState(), "utf8")); } catch (e) { return { width: 1400, height: 900, maximized: true }; } }
function saveWinState() {
  if (!appWin) return;
  try { fs.writeFileSync(winState(), JSON.stringify(Object.assign({}, appWin.isMaximized() ? loadWinState() : appWin.getBounds(), { maximized: appWin.isMaximized() }))); } catch (e) {}
}
let protocolReady = false;
function createAppWindow(a, onReady) {
  if (!protocolReady) {
    protocolReady = true;
    protocol.handle("app", req => {
      const root = installDir(runningApp.id);
      const u = new URL(req.url);
      const file = path.normalize(path.join(root, decodeURIComponent(u.pathname)));
      if (!file.startsWith(path.normalize(root))) return new Response("", { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
  }
  const st = loadWinState();
  appWin = new BrowserWindow({
    x: st.x, y: st.y, width: st.width || 1400, height: st.height || 900, minWidth: 640, minHeight: 480,
    title: a.name, icon: appIcon(a), backgroundColor: "#eef1f5", show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: true }
  });
  // erst zeigen, wenn der Startbildschirm fertig ist (maximize() würde das Fenster sofort zeigen)
  appWin.once("ready-to-show", () => onReady(() => { if (st.maximized) appWin.maximize(); appWin.show(); }));
  appWin.on("close", saveWinState);
  appWin.on("closed", () => { appWin = null; if (splashWin) splashWin.close(); if (!hubWin) app.quit(); });
  appWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/i.test(url)) { shell.openExternal(url); return { action: "deny" }; }
    return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: appIcon(a) } };
  });
  appWin.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("app://")) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  // F10/F11 gehören im AVR-Simulator zum Schrittbetrieb (wie Microchip Studio)
  appWin.webContents.on("before-input-event", (e, input) => {
    if (input.type === "keyDown" && (input.key === "F10" || input.key === "F11") && !input.control && !input.alt && !input.meta) {
      e.preventDefault();
      appWin.webContents.send("fkey", input.key + "|" + (input.shift ? 1 : 0));
    }
  });
  appWin.loadURL("app://mitschriften/index.html");   // Adresse bleibt gleich, damit gespeicherte Daten erhalten bleiben
}

// Eingabedialog für window.prompt (gibt es in Electron sonst nicht)
const pending = new Map();
ipcMain.on("prompt-done", (e, v) => { const f = pending.get(e.sender.id); if (f) { pending.delete(e.sender.id); f(v); } });
ipcMain.on("prompt", (event, message, def) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  const p = new BrowserWindow({ parent, modal: true, width: 440, height: 190, resizable: false, minimizable: false, maximizable: false, show: false,
    title: runningApp ? runningApp.name : "HUB", autoHideMenuBar: true, icon, backgroundColor: "#ffffff",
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
  dialog.showMessageBoxSync(w, { type: "none", title: runningApp ? runningApp.name : "HUB", message: String(message == null ? "" : message), buttons: ["OK"], noLink: true });
  event.returnValue = true; refocus(w);
});
ipcMain.on("toggle-fullscreen", event => { const w = BrowserWindow.fromWebContents(event.sender); if (w) w.setFullScreen(!w.isFullScreen()); });
ipcMain.on("confirm", (event, message) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  const r = dialog.showMessageBoxSync(w, { type: "question", title: runningApp ? runningApp.name : "HUB", message: String(message == null ? "" : message), buttons: ["OK", "Abbrechen"], defaultId: 0, cancelId: 1, noLink: true });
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

// Flashen auf den echten Arduino mit avrdude aus dem Feature „AVR-Assembler & Arduino“
const avrDir = () => path.join(installDir(runningApp ? runningApp.id : "skriva"), "features", "avr", "tools");
ipcMain.handle("avr-ports", () => new Promise(res => {
  if (process.platform !== "win32") return res([]);
  const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\\(COM\\d+\\)' } | ForEach-Object { $_.Name }";
  execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, timeout: 10000 }, (err, out) => {
    const list = String(out || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean)
      .map(n => ({ port: ((/\((COM\d+)\)/i.exec(n) || [])[1] || "").toUpperCase(), name: n })).filter(x => x.port);
    if (list.length) return res(list);
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[System.IO.Ports.SerialPort]::GetPortNames()"], { windowsHide: true, timeout: 8000 }, (e2, o2) =>
      res(String(o2 || "").split(/\r?\n/).map(x => x.trim().toUpperCase()).filter(x => /^COM\d+$/.test(x)).map(p => ({ port: p, name: p }))));
  });
}));
ipcMain.handle("avr-flash", (event, o) => new Promise(res => {
  const wc = event.sender;
  o = o || {};
  const port = String(o.port || ""), baud = parseInt(o.baud, 10), prog = String(o.prog || "arduino"), part = String(o.part || "m328p");
  if (!/^COM\d{1,3}$/i.test(port) || !(baud > 0 && baud <= 2000000) || !/^[\w-]{1,30}$/.test(prog) || !/^[\w]{1,20}$/.test(part)) return res({ code: -1, log: "Ungültige Einstellungen.\n" });
  const hex = String(o.hex || "");
  if (!/^:[0-9A-F]/i.test(hex)) return res({ code: -1, log: "Keine gültige HEX-Datei.\n" });
  const exe = path.join(avrDir(), "avrdude.exe"), conf = path.join(avrDir(), "avrdude.conf");
  if (!fs.existsSync(exe)) return res({ code: -1, log: "avrdude.exe fehlt (" + exe + ")\n" });
  const dir = path.join(os.tmpdir(), "mitschriften-avr");
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "programm.hex"), hex); } catch (e) { return res({ code: -1, log: "HEX-Datei konnte nicht geschrieben werden: " + e.message + "\n" }); }
  const args = ["-C", conf, "-p", part, "-c", prog, "-P", port, "-b", String(baud), "-U", "flash:w:programm.hex:i"];
  let log = "", done = false;
  const send = t => { log += t; if (!wc.isDestroyed()) wc.send("avr-log", t); };
  let ch;
  try { ch = spawn(exe, args, { cwd: dir, windowsHide: true }); } catch (e) { return res({ code: -1, log: "avrdude ließ sich nicht starten: " + e.message + "\n" }); }
  const timer = setTimeout(() => { send("\nAbgebrochen: keine Antwort nach 90 Sekunden.\n"); try { ch.kill(); } catch (e) {} }, 90000);
  ch.stdout.on("data", d => send(d.toString("latin1")));
  ch.stderr.on("data", d => send(d.toString("latin1")));
  const fin = code => {
    if (done) return; done = true; clearTimeout(timer);
    try { fs.writeFileSync(path.join(dir, "logfile.txt"), log); } catch (e) {}
    res({ code, log: "" });
  };
  ch.on("error", e => { send("avrdude ließ sich nicht starten: " + e.message + "\n"); fin(-1); });
  ch.on("close", code => fin(code == null ? -1 : code));
}));

app.on("second-instance", () => { const w = appWin || hubWin; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });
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
  createHub();
});
app.on("window-all-closed", () => app.quit());
