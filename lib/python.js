// Python für Apps (Codia, Skriva): Python finden oder einmalig herunterladen, eine Umgebung (.venv) im Ordner der App
// anlegen, Pakete mit pip verwalten und Skripte starten. Ohne Electron-Abhängigkeit, damit es sich mit Node testen lässt.
"use strict";
const fs = require("fs"), path = require("path"), zlib = require("zlib");
const { spawn, execFile } = require("child_process");
const fsp = fs.promises;

const WIN = process.platform === "win32";
// Python von python-build-standalone (enthält pip, venv und tkinter), fest auf eine geprüfte Version
const PBS = {
  win32: "https://github.com/astral-sh/python-build-standalone/releases/download/20251014/cpython-3.12.12%2B20251014-x86_64-pc-windows-msvc-install_only_stripped.tar.gz",
  linux: "https://github.com/astral-sh/python-build-standalone/releases/download/20251014/cpython-3.12.12%2B20251014-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz"
};
const ENV = ".venv";

function run(exe, args, opts = {}) {
  return new Promise(res => {
    execFile(exe, args, Object.assign({ windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024, encoding: "utf8" }, opts), (err, out, errOut) =>
      res({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, out: String(out || ""), err: String(errOut || ""), error: err }));
  });
}
const verOf = s => { const m = /Python (\d+)\.(\d+)\.(\d+)/.exec(s || ""); return m ? m.slice(1, 4).join(".") : null; };
const okVer = v => { if (!v) return false; const [a, b] = v.split(".").map(Number); return a === 3 && b >= 8; };

/* ---------- tar.gz entpacken (ustar, pax und GNU-Langnamen) ---------- */
function untar(buf, dest, strip = 0) {
  const tar = zlib.gunzipSync(buf);
  let off = 0, longName = null, pax = {};
  const str = (b, s, n) => { const x = b.subarray(s, s + n); const z = x.indexOf(0); return x.subarray(0, z < 0 ? n : z).toString("utf8"); };
  const oct = (b, s, n) => parseInt(str(b, s, n).trim() || "0", 8) || 0;
  const root = path.resolve(dest);
  const links = [];
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every(x => x === 0)) break;
    let name = str(h, 0, 100);
    const size = oct(h, 124, 12), type = String.fromCharCode(h[156] || 48), prefix = str(h, 345, 155);
    const mode = oct(h, 100, 8), linkName = str(h, 157, 100);
    if (prefix) name = prefix + "/" + name;
    const body = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") { longName = body.toString("utf8").replace(/\0+$/, ""); continue; }
    if (type === "x") { for (const line of body.toString("utf8").split("\n")) { const m = /^\d+ ([^=]+)=(.*)$/.exec(line); if (m) pax[m[1]] = m[2]; } continue; }
    if (type === "g") continue;
    if (longName) { name = longName; longName = null; }
    if (pax.path) name = pax.path;
    const link = pax.linkpath || linkName;
    pax = {};
    const parts = name.split("/").filter(p => p && p !== ".");
    if (parts.length <= strip || parts.includes("..")) continue;
    const full = path.join(root, ...parts.slice(strip));
    if (!full.startsWith(root)) continue;
    if (type === "5") { fs.mkdirSync(full, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    if (type === "0" || type === "\0" || type === "7") { fs.writeFileSync(full, body); if (!WIN && mode) try { fs.chmodSync(full, mode & 0o777); } catch (e) {} }
    else if (type === "2" || type === "1") links.push({ full, link, hard: type === "1" });
  }
  for (const l of links) {
    try {
      if (l.hard) fs.copyFileSync(path.join(root, ...l.link.split("/").slice(strip)), l.full);
      else if (WIN) { const t = path.resolve(path.dirname(l.full), l.link); if (fs.existsSync(t) && fs.statSync(t).isFile()) fs.copyFileSync(t, l.full); }
      else fs.symlinkSync(l.link, l.full);
    } catch (e) {}
  }
}

class PyEnv {
  /**
   * @param {object} o
   * @param {string} o.base   Ordner für das heruntergeladene Python (z. B. %LOCALAPPDATA%\HUB\python)
   * @param {(url: string, onChunk: (done: number, total: number) => void) => Promise<Buffer>} o.download
   */
  constructor(o) { Object.assign(this, o); this._found = null; }

  ownExe() { return WIN ? path.join(this.base, "python", "python.exe") : path.join(this.base, "python", "bin", "python3"); }
  envDir(root) { return path.join(root, ENV); }
  envExe(root) { return WIN ? path.join(this.envDir(root), "Scripts", "python.exe") : path.join(this.envDir(root), "bin", "python"); }

  /** Python suchen: zuerst das vom HUB geladene, dann ein installiertes (py-Launcher, python, python3) */
  async find(force) {
    if (this._found && !force) return this._found;
    const cands = [{ exe: this.ownExe(), args: [], source: "hub" }];
    if (process.env.HUB_PYTHON) cands.unshift({ exe: process.env.HUB_PYTHON, args: [], source: "system" });
    if (WIN) cands.push({ exe: "py", args: ["-3"], source: "system" }, { exe: "python", args: [], source: "system" }, { exe: "python3", args: [], source: "system" });
    else cands.push({ exe: "python3", args: [], source: "system" }, { exe: "python", args: [], source: "system" });
    for (const c of cands) {
      if (path.isAbsolute(c.exe) && !fs.existsSync(c.exe)) continue;
      // Platzhalter aus dem Microsoft Store (WindowsApps) öffnet nur den Store: über sys.executable erkennen
      const r = await run(c.exe, [...c.args, "-c", "import sys, venv, ensurepip; print('Python ' + sys.version.split()[0]); print(sys.executable)"], { timeout: 15000 });
      const lines = r.out.trim().split(/\r?\n/), v = verOf(lines[0]);
      if (r.code !== 0 || !okVer(v)) continue;
      const exe = (lines[1] || "").trim();
      if (!exe || /WindowsApps/i.test(exe) && !fs.existsSync(exe)) continue;
      this._found = { exe, version: v, source: c.source };
      return this._found;
    }
    return null;
  }

  /** Python von python-build-standalone laden und entpacken (einmalig, für alle Apps) */
  async install(onProgress = () => {}) {
    const url = PBS[process.platform];
    if (!url) throw new Error("Für dieses Betriebssystem gibt es kein mitgeliefertes Python. Bitte Python 3 installieren.");
    onProgress({ phase: "download", done: 0, total: 0 });
    const buf = await this.download(url, (done, total) => onProgress({ phase: "download", done, total }));
    onProgress({ phase: "unpack" });
    const tmp = path.join(this.base, "python.part");
    await fsp.rm(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    untar(buf, tmp, 1);
    const dst = path.join(this.base, "python");
    await fsp.rm(dst, { recursive: true, force: true });
    await fsp.rename(tmp, dst);
    this._found = null;
    const f = await this.find(true);
    if (!f || f.source !== "hub") throw new Error("Python ließ sich nicht einrichten.");
    return f;
  }

  envVersion(root) {
    try { const m = /^version(?:_info)?\s*=\s*(\S+)/m.exec(fs.readFileSync(path.join(this.envDir(root), "pyvenv.cfg"), "utf8")); return m ? m[1] : "?"; } catch (e) { return null; }
  }
  async status(root) {
    const py = await this.find();
    const env = root && fs.existsSync(this.envExe(root)) ? { path: this.envDir(root), version: this.envVersion(root) } : null;
    return { python: py, env, root: root || null, canInstall: !!PBS[process.platform] };
  }

  /** Umgebung im Ordner anlegen; lädt Python, wenn keines gefunden wird */
  async createEnv(root, log = () => {}, onProgress = () => {}) {
    let py = await this.find();
    if (!py) { log("Kein Python gefunden – Python 3.12 wird einmalig heruntergeladen (ca. 25 MB) …\n"); py = await this.install(onProgress); }
    log("Python " + py.version + (py.source === "hub" ? " (vom HUB)" : " (" + py.exe + ")") + "\n");
    log("Umgebung wird angelegt: " + this.envDir(root) + "\n");
    onProgress({ phase: "venv" });
    const r = await run(py.exe, ["-m", "venv", "--upgrade-deps", this.envDir(root)], { timeout: 300000 });
    if (r.code !== 0) {
      // ohne Internet: --upgrade-deps scheitert, dann ohne
      const r2 = await run(py.exe, ["-m", "venv", this.envDir(root)], { timeout: 300000 });
      if (r2.code !== 0) throw new Error("Die Umgebung ließ sich nicht anlegen:\n" + (r2.err || r.err).trim());
    }
    try { fs.writeFileSync(path.join(this.envDir(root), ".gitignore"), "*\n"); } catch (e) {}
    log("Fertig.\n");
    return this.status(root);
  }

  /** pip in der Umgebung ausführen; Ausgabe läuft über log */
  pip(root, args, log = () => {}) {
    return new Promise((res, rej) => {
      const exe = this.envExe(root);
      if (!fs.existsSync(exe)) return rej(new Error("Es gibt noch keine Python-Umgebung in diesem Ordner."));
      const ch = spawn(exe, ["-m", "pip", ...args, "--disable-pip-version-check", "--no-input"], { windowsHide: true, cwd: root, env: Object.assign({}, process.env, { PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", PIP_NO_COLOR: "1" }) });
      ch.stdout.on("data", d => log(d.toString("utf8")));
      ch.stderr.on("data", d => log(d.toString("utf8")));
      ch.on("error", e => rej(e));
      ch.on("close", code => res(code == null ? -1 : code));
    });
  }

  sitePackages(root) {
    const env = this.envDir(root);
    if (WIN) return path.join(env, "Lib", "site-packages");
    try { const lib = path.join(env, "lib"); const d = fs.readdirSync(lib).find(n => /^python3/.test(n)); return d ? path.join(lib, d, "site-packages") : null; } catch (e) { return null; }
  }

  /** installierte Pakete aus den *.dist-info-Ordnern (schneller als pip list) */
  async packages(root) {
    const sp = this.sitePackages(root);
    if (!sp || !fs.existsSync(sp)) return [];
    const out = [];
    for (const n of await fsp.readdir(sp)) {
      if (!n.endsWith(".dist-info")) continue;
      const dir = path.join(sp, n);
      let meta = "", wheel = "", top = "";
      try { meta = await fsp.readFile(path.join(dir, "METADATA"), "utf8"); } catch (e) { continue; }
      try { wheel = await fsp.readFile(path.join(dir, "WHEEL"), "utf8"); } catch (e) {}
      try { top = await fsp.readFile(path.join(dir, "top_level.txt"), "utf8"); } catch (e) {}
      const name = (/^Name:\s*(.+)$/m.exec(meta) || [])[1], version = (/^Version:\s*(.+)$/m.exec(meta) || [])[1];
      const summary = (/^Summary:\s*(.+)$/m.exec(meta) || [])[1] || "";
      if (!name) continue;
      out.push({ name: name.trim(), version: (version || "").trim(), summary: summary.trim(), pure: /^Root-Is-Purelib:\s*true/mi.test(wheel), top: top.split(/\s+/).filter(Boolean), dist: n });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Dateien der reinen Python-Pakete (ohne kompilierte Teile), damit Skriva sie in Pyodide nutzen kann */
  async pureFiles(root, skip = [], limit = 40 * 1024 * 1024) {
    const sp = this.sitePackages(root), files = {}, used = [];
    let total = 0;
    const skipSet = new Set(skip.map(s => s.toLowerCase().replace(/[-_.]+/g, "-")));
    for (const p of await this.packages(root)) {
      const norm = p.name.toLowerCase().replace(/[-_.]+/g, "-");
      if (!p.pure || skipSet.has(norm) || /^(pip|setuptools|wheel)$/.test(norm)) continue;
      let rec = "";
      try { rec = await fsp.readFile(path.join(sp, p.dist, "RECORD"), "utf8"); } catch (e) { continue; }
      const list = rec.split(/\r?\n/).map(l => l.split(",")[0]).filter(f => f && !f.startsWith("..") && !/__pycache__|\.pyc$/.test(f) && !/^[^/]+\.dist-info\/(RECORD|INSTALLER|REQUESTED|direct_url\.json)$/.test(f));
      const mine = {};
      let size = 0, bad = false;
      for (const f of list) {
        if (/\.(pyd|so|dll|dylib|exe)$/i.test(f)) { bad = true; break; }
        try { const b = await fsp.readFile(path.join(sp, ...f.split("/"))); mine[f] = b; size += b.length; } catch (e) {}
      }
      if (bad || total + size > limit) continue;
      total += size;
      Object.assign(files, mine);
      used.push(p.name + " " + p.version);
    }
    return { files, used, size: total };
  }
}

module.exports = { PyEnv, untar, ENV };
