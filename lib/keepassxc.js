// Passwörter für Browser-Apps (Librario) aus KeePassXC – einem freien Open-Source-Passwortmanager.
// Der HUB speichert selbst keine Passwörter. Er spricht mit KeePassXC über dessen Browser-Schnittstelle, genau wie die
// offizielle Erweiterung keepassxc-browser: keepassxc-proxy starten, Nachrichten mit Länge davor über stdin/stdout,
// Inhalt verschlüsselt mit NaCl box (tweetnacl). Protokoll: github.com/keepassxreboot/keepassxc-browser/blob/develop/keepassxc-protocol.md
"use strict";
const nacl = require("tweetnacl");
const { spawn } = require("child_process");
const { EventEmitter } = require("events");
const fs = require("fs"), path = require("path");

const b64 = u => Buffer.from(u).toString("base64");
const ub64 = s => new Uint8Array(Buffer.from(String(s || ""), "base64"));
// Antwort-Nonce = Anfrage-Nonce + 1 (little endian, wie sodium_increment)
function incNonce(n) { const r = new Uint8Array(n); for (let i = 0; i < r.length; i++) { r[i] = (r[i] + 1) & 255; if (r[i] !== 0) break; } return r; }
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Fehlercodes von KeePassXC (BrowserAction) → verständlich
const ERR = {
  1: "Die Datenbank in KeePassXC ist gesperrt. Entsperre sie in KeePassXC.",
  2: "KeePassXC hat keine geöffnete Datenbank.", 3: "KeePassXC hat den Schlüssel nicht erhalten.", 4: "Die Nachricht ließ sich nicht entschlüsseln.",
  5: "KeePassXC antwortet nicht.", 6: "In KeePassXC abgelehnt oder abgebrochen.", 7: "Librario ist mit dieser Datenbank nicht verbunden.",
  8: "Der Schlüssel wurde nicht erkannt.", 9: "KeePassXC konnte nicht verbunden werden.", 10: "Librario ist mit KeePassXC nicht verbunden.",
  11: "Der Schlüssel ist ungültig.", 12: "Die Nachricht war leer.", 13: "Keine Adresse angegeben.", 14: "Keine Anmeldedaten angegeben.", 15: "Keine Anmeldedaten gefunden.",
  16: "Keine Gruppe gefunden.", 17: "Die Gruppe ließ sich nicht anlegen.", 18: "Kein gültiger Ort für Anmeldedaten.", 19: "Die Datenbank ist gesperrt.", 20: "Die Datenbank wurde nicht geöffnet."
};
const LOCKED = new Set([1, 19, 20]);

class KeePassXC extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.store    Datei für die Verbindungen (je Datenbank: id und öffentlicher Erkennungsschlüssel, nie Passwörter)
   * @param {{ enc: (s: string) => Buffer, dec: (b: Buffer) => string }} [o.protect] Verschlüsselung der Datei (Electron safeStorage)
   * @param {() => string[]} [o.candidates] mögliche Orte von keepassxc-proxy
   */
  constructor(o) { super(); this.o = o; this.proc = null; this.buf = Buffer.alloc(0); this.queue = Promise.resolve(); this.wait = null; }

  /* ---------- gespeicherte Verbindungen ---------- */
  load() {
    try {
      const raw = fs.readFileSync(this.o.store);
      const txt = this.o.protect && raw[0] !== 0x7b ? this.o.protect.dec(raw) : raw.toString("utf8");
      const d = JSON.parse(txt); return d && typeof d === "object" ? d : {};
    } catch (e) { return {}; }
  }
  save(d) {
    const txt = JSON.stringify(d);
    fs.mkdirSync(path.dirname(this.o.store), { recursive: true });
    fs.writeFileSync(this.o.store, this.o.protect ? this.o.protect.enc(txt) : txt);
  }
  keys() { const a = this.load().assoc || {}; return Object.values(a).map(x => ({ id: x.id, key: x.idKey })); }

  /* ---------- keepassxc-proxy finden und starten ---------- */
  proxyPath() {
    const own = this.load().proxy;
    for (const p of [own, ...(this.o.candidates ? this.o.candidates() : [])]) if (p && fs.existsSync(p)) return p;
    return null;
  }
  setProxy(p) { const d = this.load(); d.proxy = p || undefined; this.save(d); this.stop(); }
  stop() { if (this.proc) { try { this.proc.kill(); } catch (e) {} } this.proc = null; this.serverKey = null; }
  start() {
    if (this.proc) return;
    const exe = this.proxyPath();
    if (!exe) { const er = new Error("KeePassXC ist nicht installiert."); er.code = "NOT_FOUND"; throw er; }
    const p = spawn(exe, [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    this.proc = p; this.buf = Buffer.alloc(0); this.serverKey = null;
    p.stdout.on("data", d => this.onData(d));
    p.on("error", () => { if (this.proc === p) this.proc = null; });
    p.on("exit", () => { if (this.proc === p) { this.proc = null; this.serverKey = null; if (this.wait) this.wait.fail(new Error("KeePassXC läuft nicht. Starte KeePassXC und aktiviere unter Einstellungen → Browser-Integration die Integration.")); } });
    p.stdin.on("error", () => {});
  }
  // Nachrichten: 4 Byte Länge (little endian), dann JSON
  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 4) {
      const n = this.buf.readUInt32LE(0);
      if (this.buf.length < 4 + n) break;
      const json = this.buf.subarray(4, 4 + n).toString("utf8");
      this.buf = this.buf.subarray(4 + n);
      let m; try { m = JSON.parse(json); } catch (e) { continue; }
      // gesperrt/entsperrt meldet KeePassXC auch ungefragt
      if ((m.action === "database-locked" || m.action === "database-unlocked") && !m.message) { this.emit("state", m.action === "database-locked" ? "locked" : "unlocked"); continue; }
      if (this.wait) this.wait.done(m);
    }
  }
  // eine Anfrage nach der anderen (KeePassXC antwortet der Reihe nach)
  raw(msg, timeout) {
    const run = () => new Promise((res, rej) => {
      this.start();
      const t = setTimeout(() => { this.wait = null; rej(Object.assign(new Error("KeePassXC antwortet nicht. Läuft KeePassXC und ist die Browser-Integration eingeschaltet?"), { code: "TIMEOUT" })); }, timeout || 8000);
      this.wait = { action: msg.action, done: m => { clearTimeout(t); this.wait = null; res(m); }, fail: er => { clearTimeout(t); this.wait = null; rej(er); } };
      const body = Buffer.from(JSON.stringify(msg), "utf8"), head = Buffer.alloc(4);
      head.writeUInt32LE(body.length, 0);
      this.proc.stdin.write(Buffer.concat([head, body]));
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
  async keysExchange() {
    if (this.serverKey && this.proc) return;
    this.kp = nacl.box.keyPair();
    this.clientID = b64(nacl.randomBytes(24));
    const r = await this.raw({ action: "change-public-keys", publicKey: b64(this.kp.publicKey), nonce: b64(nacl.randomBytes(24)), clientID: this.clientID }, 4000);
    if (!r.publicKey) throw this.err(r, "KeePassXC hat die Verbindung abgelehnt.");
    this.serverKey = ub64(r.publicKey);
    this.version = r.version || "";
  }
  err(r, fallback) {
    const code = Number(r && r.errorCode);
    const er = new Error(ERR[code] || (r && r.error) || fallback || "Fehler in KeePassXC.");
    er.code = LOCKED.has(code) ? "LOCKED" : code === 15 ? "NO_LOGINS" : code === 6 ? "DENIED" : "KP_" + (code || 0);
    return er;
  }
  // verschlüsselte Anfrage; extra = unverschlüsselte Felder (z. B. triggerUnlock, requestID)
  async call(action, inner, timeout, extra) {
    await this.keysExchange();
    const nonce = nacl.randomBytes(24);
    const plain = Buffer.from(JSON.stringify(Object.assign({ action }, inner)), "utf8");
    const box = nacl.box(new Uint8Array(plain), nonce, this.serverKey, this.kp.secretKey);
    const r = await this.raw(Object.assign({ action, message: b64(box), nonce: b64(nonce), clientID: this.clientID }, extra || {}), timeout);
    if (!r.message) { if (Number(r.errorCode) === 3 || Number(r.errorCode) === 8) this.serverKey = null; throw this.err(r); }
    const rn = ub64(r.nonce);
    if (!same(rn, incNonce(nonce))) throw new Error("Antwort von KeePassXC passt nicht zur Anfrage.");
    const open = nacl.box.open(ub64(r.message), rn, this.serverKey, this.kp.secretKey);
    if (!open) throw new Error("Antwort von KeePassXC ließ sich nicht entschlüsseln.");
    const m = JSON.parse(Buffer.from(open).toString("utf8"));
    if (m.error && m.success !== "true") throw this.err(m);
    return m;
  }

  /* ---------- was die Browser-App braucht ---------- */
  // Zustand: installiert? läuft? verbunden mit der geöffneten Datenbank? gesperrt?
  async status() {
    if (!this.proxyPath()) return { installed: false };
    try { await this.keysExchange(); } catch (e) { this.stop(); return { installed: true, running: false, error: e.message }; }
    let hash;
    try { hash = (await this.call("get-databasehash", {}, 5000)).hash; }
    catch (e) { return { installed: true, running: true, locked: e.code === "LOCKED", error: e.code === "LOCKED" ? null : e.message, version: this.version }; }
    const a = (this.load().assoc || {})[hash];
    if (!a) return { installed: true, running: true, associated: false, version: this.version };
    try { await this.call("test-associate", { id: a.id, key: a.idKey }, 5000); return { installed: true, running: true, associated: true, name: a.id, version: this.version }; }
    catch (e) { return { installed: true, running: true, associated: false, locked: e.code === "LOCKED", version: this.version }; }
  }
  // Librario mit der geöffneten Datenbank verbinden (KeePassXC fragt nach einem Namen und bestätigt)
  async associate() {
    await this.keysExchange();
    const id = nacl.box.keyPair();
    const r = await this.call("associate", { key: b64(this.kp.publicKey), idKey: b64(id.publicKey) }, 180000);
    if (!r.id || !r.hash) throw new Error("KeePassXC hat die Verbindung nicht bestätigt.");
    const d = this.load(); d.assoc = Object.assign({}, d.assoc, { [r.hash]: { id: r.id, idKey: b64(id.publicKey), time: Date.now() } }); this.save(d);
    return { name: r.id };
  }
  async logins(url, submitUrl, unlock) {
    const keys = this.keys();
    if (!keys.length) { const er = new Error("Librario ist noch nicht mit KeePassXC verbunden."); er.code = "NOT_ASSOCIATED"; throw er; }
    try {
      const r = await this.call("get-logins", Object.assign({ url, keys }, submitUrl ? { submitUrl } : {}), 120000, unlock ? { triggerUnlock: "true" } : null);
      return (r.entries || []).map(e => ({ login: String(e.login || ""), name: String(e.name || ""), password: String(e.password || ""), uuid: String(e.uuid || ""), expired: e.expired === "true", totp: !!e.totp }));
    } catch (e) { if (e.code === "NO_LOGINS") return []; throw e; }
  }
  async totp(uuid) { const r = await this.call("get-totp", { uuid }, 10000); return String(r.totp || ""); }
  async saveLogin({ url, submitUrl, login, password, uuid }) {
    const hash = (await this.call("get-databasehash", {}, 5000)).hash, a = (this.load().assoc || {})[hash];
    if (!a) { const er = new Error("Librario ist mit dieser Datenbank nicht verbunden."); er.code = "NOT_ASSOCIATED"; throw er; }
    const inner = { url, submitUrl: submitUrl || url, id: a.id, login, password, group: "Librario" };
    if (uuid) inner.uuid = uuid;
    await this.call("set-login", inner, 120000);
    return true;
  }
  async generate() {
    const requestID = Math.random().toString(36).slice(2, 10);
    const r = await this.call("generate-password", { requestID }, 180000, { requestID });
    const pw = r.password || (r.entries && r.entries[0] && r.entries[0].password);
    if (!pw) throw new Error("KeePassXC hat kein Passwort erzeugt.");
    return String(pw);
  }
}

// übliche Orte von keepassxc-proxy
function candidates() {
  const env = process.env, out = [];
  if (process.platform === "win32") {
    for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs")]) if (base) out.push(path.join(base, "KeePassXC", "keepassxc-proxy.exe"));
    if (env.SCOOP) out.push(path.join(env.SCOOP, "apps", "keepassxc", "current", "keepassxc-proxy.exe"));
    if (env.USERPROFILE) out.push(path.join(env.USERPROFILE, "scoop", "apps", "keepassxc", "current", "keepassxc-proxy.exe"));
  } else if (process.platform === "darwin") out.push("/Applications/KeePassXC.app/Contents/MacOS/keepassxc-proxy");
  else out.push("/usr/bin/keepassxc-proxy", "/usr/local/bin/keepassxc-proxy", "/snap/bin/keepassxc.proxy");
  return out;
}

module.exports = { KeePassXC, candidates, incNonce };
