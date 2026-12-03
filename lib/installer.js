// Installation der Mitschriften-App: Dateien aus GitHub laden, prüfen, Features hinzufügen/entfernen, Updates.
// Ohne Electron-Abhängigkeit, damit es sich auch mit Node testen lässt (fetch wird hereingereicht).
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { assemble, withDeps, dependents } = require("./assemble");

const sha256 = buf => crypto.createHash("sha256").update(buf).digest("hex");
const cmpVer = (a, b) => {
  const x = String(a || "0").split(".").map(Number), y = String(b || "0").split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};

class Installer {
  /**
   * @param {object} o
   * @param {string} o.dir       Installationsordner
   * @param {string} o.repo      "Besitzer/Repository" auf GitHub
   * @param {string} o.branch    Zweig, aus dem installiert wird
   * @param {(url: string, opts?: object) => Promise<{ok: boolean, status: number, buffer: Buffer, text: string}>} o.fetch
   * @param {string} [o.source]  nur für Tests: feste Adresse statt GitHub, z. B. "http://127.0.0.1:8123/app/"
   */
  constructor(o) { Object.assign(this, o); }

  file(rel) { return path.join(this.dir, ...rel.split("/")); }

  /* ---------- lokaler Stand ---------- */
  state() {
    try {
      const st = JSON.parse(fs.readFileSync(this.file("installed.json"), "utf8"));
      const man = JSON.parse(fs.readFileSync(this.file("manifest.json"), "utf8"));
      return Object.assign(st, { manifest: man });
    } catch (e) { return null; }
  }
  // fehlende oder veränderte Dateien der Installation
  verify(st = this.state()) {
    if (!st) return { ok: false, broken: [] };
    const broken = [];
    for (const f of st.manifest.files) {
      if (!st.features.includes(f.feature)) continue;
      try { const st2 = fs.statSync(this.file(f.path)); if (st2.size !== f.size) broken.push(f.path); } catch (e) { broken.push(f.path); }
    }
    if (!fs.existsSync(this.file("index.html"))) broken.push("index.html");
    return { ok: !broken.length, broken };
  }

  /* ---------- GitHub ---------- */
  async latestRef() {
    if (this.source) return "lokal";
    try {
      const r = await this.fetch("https://api.github.com/repos/" + this.repo + "/commits/" + encodeURIComponent(this.branch), { headers: { Accept: "application/vnd.github.sha" } });
      const t = r.ok ? r.text.trim() : "";
      if (/^[0-9a-f]{40}$/.test(t)) return t;
    } catch (e) {}
    return this.branch;   // Ersatz: Zweig direkt (kann ein paar Minuten hinterherhinken)
  }
  base(ref) { return this.source || "https://raw.githubusercontent.com/" + this.repo + "/" + ref + "/app/"; }
  async remote() {
    const ref = await this.latestRef();
    const r = await this.fetch(this.base(ref) + "manifest.json?t=" + Date.now());
    if (!r.ok) throw new Error("Die Versionsliste auf GitHub ist nicht erreichbar (HTTP " + r.status + ").");
    const manifest = JSON.parse(r.text);
    if (!manifest || manifest.schema !== 1 || !Array.isArray(manifest.files)) throw new Error("Die Versionsliste auf GitHub hat ein unbekanntes Format.");
    return { ref, manifest };
  }

  /* ---------- Vergleich lokal ↔ GitHub ---------- */
  updateInfo(st, remote) {
    if (!st || !remote) return null;
    const m = remote.manifest, old = st.manifest;
    const changed = m.features.filter(f => st.features.includes(f.id)).filter(f => {
      const o = old.features.find(x => x.id === f.id);
      return !o || o.hash !== f.hash;
    });
    const fresh = m.features.filter(f => !old.features.some(x => x.id === f.id));
    const newer = cmpVer(m.version, old.version) > 0 || changed.length > 0;
    return { available: newer, version: m.version, changed: changed.map(f => ({ id: f.id, name: f.name, version: f.version })),
      newFeatures: fresh.map(f => ({ id: f.id, name: f.name })) };
  }

  /* ---------- Installieren / Ändern / Aktualisieren ---------- */
  // wanted: gewünschte Features; manifest/ref: welche Version (bei Feature-Änderungen die installierte, beim Update die neueste)
  async apply({ manifest, ref, wanted, onProgress = () => {} }) {
    const feats = withDeps(manifest, wanted);
    const need = manifest.files.filter(f => feats.includes(f.feature));
    const st = this.state();
    fs.mkdirSync(this.dir, { recursive: true });
    // 1) was muss geladen werden?
    const todo = [];
    for (const f of need) {
      let ok = false;
      try { const buf = fs.readFileSync(this.file(f.path)); ok = buf.length === f.size && sha256(buf) === f.sha256; } catch (e) {}
      if (!ok) todo.push(f);
    }
    const total = todo.reduce((a, f) => a + f.size, 0);
    let done = 0;
    onProgress({ phase: "download", done, total, files: todo.length });
    // 2) laden (4 gleichzeitig), prüfen, erst als .part speichern
    const base = this.base(ref);
    const queue = todo.slice();
    const worker = async () => {
      while (queue.length) {
        const f = queue.shift();
        let buf = null, err = null;
        for (let tries = 0; tries < 3 && !buf; tries++) {
          try {
            const r = await this.fetch(base + f.path.split("/").map(encodeURIComponent).join("/"));
            if (!r.ok) throw new Error("HTTP " + r.status);
            if (sha256(r.buffer) !== f.sha256) throw new Error("Prüfsumme stimmt nicht");
            buf = r.buffer;
          } catch (e) { err = e; }
        }
        if (!buf) throw new Error(f.path + " konnte nicht geladen werden: " + (err && err.message));
        const p = this.file(f.path);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p + ".part", buf);
        done += f.size;
        onProgress({ phase: "download", done, total, file: f.path });
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    // 3) alles da: übernehmen
    for (const f of todo) { const p = this.file(f.path); fs.renameSync(p + ".part", p); }
    // 4) Dateien entfernen, die nicht mehr gebraucht werden
    const keep = new Set(need.map(f => f.path));
    const removed = [];
    if (st) for (const f of st.manifest.files) {
      if (keep.has(f.path)) continue;
      try { fs.unlinkSync(this.file(f.path)); removed.push(f.path); } catch (e) {}
    }
    this.prune(this.dir);
    // 5) Startseite für die gewählten Features zusammensetzen, Stand speichern
    onProgress({ phase: "finish" });
    const html = assemble(manifest, feats, rel => fs.readFileSync(this.file(rel), "utf8"), { inline: false });
    fs.writeFileSync(this.file("index.html"), html);
    fs.writeFileSync(this.file("manifest.json"), JSON.stringify(manifest));
    const state = { version: manifest.version, ref, features: feats, date: new Date().toISOString() };
    fs.writeFileSync(this.file("installed.json"), JSON.stringify(state, null, 1));
    return { downloaded: todo.length, removed: removed.length, features: feats };
  }

  // leere Unterordner löschen
  prune(dir) {
    for (const n of fs.readdirSync(dir)) {
      const p = path.join(dir, n);
      if (fs.statSync(p).isDirectory()) { this.prune(p); try { if (!fs.readdirSync(p).length) fs.rmdirSync(p); } catch (e) {} }
    }
  }

  // alles entfernen (nur die Programmdateien – Mitschriften und Einstellungen bleiben, die liegen woanders)
  uninstallAll() {
    const st = this.state();
    if (st) for (const f of st.manifest.files) { try { fs.unlinkSync(this.file(f.path)); } catch (e) {} }
    for (const n of ["index.html", "manifest.json", "installed.json"]) { try { fs.unlinkSync(this.file(n)); } catch (e) {} }
    if (fs.existsSync(this.dir)) this.prune(this.dir);
    try { if (!fs.readdirSync(this.dir).length) fs.rmdirSync(this.dir); } catch (e) {}
  }

  dependents(id, installed) { return dependents(this.state().manifest, id, installed); }
}

module.exports = { Installer, cmpVer, sha256 };
