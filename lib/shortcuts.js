// Verknüpfungen für jede App: Startmenü (Windows-Suche) und auf Wunsch Desktop.
// Jede Verknüpfung startet HUB.exe mit --hub-open=<id>. Läuft der HUB schon, öffnet er nur die App,
// sonst startet er unsichtbar im Infobereich und öffnet die App (siehe main.js, „Apps einzeln starten“).
"use strict";
const path = require("path"), fs = require("fs");

const ARG = "--hub-open=";
const appId = id => "de.hub.app." + id;            // eigene Taskleisten-Gruppe je App (Anheften startet die App, nicht den HUB)
const fileName = name => String(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "").trim() || "App";
// gewünschte App aus der Befehlszeile
const fromArgv = argv => { const a = (argv || []).find(x => typeof x === "string" && x.startsWith(ARG)); return a ? a.slice(ARG.length).replace(/[^a-z0-9_-]/gi, "") : null; };

// ICO aus einem PNG (mehrere Größen, PNG-Einträge wie ab Windows Vista üblich)
function pngToIco(nativeImage, pngFile) {
  const img = nativeImage.createFromPath(pngFile);
  if (img.isEmpty()) return null;
  const pngs = [16, 24, 32, 48, 64, 256].map(s => ({ s, d: img.resize({ width: s, height: s, quality: "best" }).toPNG() }));
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let off = head.length;
  pngs.forEach((p, i) => {
    const o = 6 + 16 * i;
    head.writeUInt8(p.s >= 256 ? 0 : p.s, o); head.writeUInt8(p.s >= 256 ? 0 : p.s, o + 1);
    head.writeUInt8(0, o + 2); head.writeUInt8(0, o + 3);
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(p.d.length, o + 8); head.writeUInt32LE(off, o + 12);
    off += p.d.length;
  });
  return Buffer.concat([head, ...pngs.map(p => p.d)]);
}

class Shortcuts {
  // o: { shell, nativeImage, startMenuDir, desktopDir, iconDir, exe: () => Pfad von HUB.exe oder null, platform }
  constructor(o) { this.o = o; }
  get ok() { return (this.o.platform || process.platform) === "win32" && !!this.o.exe(); }
  iconFor(a, png) {
    const f = path.join(this.o.iconDir, a.id + ".ico");
    try {
      const ico = pngToIco(this.o.nativeImage, png);
      if (ico && !(fs.existsSync(f) && fs.readFileSync(f).equals(ico))) { fs.mkdirSync(this.o.iconDir, { recursive: true }); fs.writeFileSync(f, ico); }
    } catch (e) {}
    return fs.existsSync(f) ? f : this.o.exe();
  }
  details(a, png) {
    const exe = this.o.exe();
    return { appId: appId(a.id), appIconPath: this.iconFor(a, png), relaunchCommand: '"' + exe + '" ' + ARG + a.id, relaunchDisplayName: a.name };
  }
  // gehört die Verknüpfung uns (zeigt auf den HUB mit --hub-open=<id>)? Fremde Verknüpfungen gleichen Namens bleiben unangetastet
  idOf(lnk) { try { return fromArgv(String(this.o.shell.readShortcutLink(lnk).args || "").split(/\s+/)); } catch (e) { return null; } }
  ours(lnk, id) { return this.idOf(lnk) === id; }
  write(lnk, a, png) {
    const exe = this.o.exe();
    if (fs.existsSync(lnk) && !this.ours(lnk, a.id)) return false;
    try {
      fs.mkdirSync(path.dirname(lnk), { recursive: true });
      return this.o.shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? "replace" : "create", { target: exe, args: ARG + a.id, cwd: path.dirname(exe),
        description: a.tagline || a.name, icon: this.iconFor(a, png), iconIndex: 0, appUserModelId: appId(a.id) });
    } catch (e) { return false; }
  }
  remove(lnk, id) { try { if (fs.existsSync(lnk) && this.ours(lnk, id)) fs.unlinkSync(lnk); } catch (e) {} }
  startLink(a) { return path.join(this.o.startMenuDir, fileName(a.name) + ".lnk"); }
  deskLink(a) { return this.o.desktopDir ? path.join(this.o.desktopDir, fileName(a.name) + ".lnk") : null; }
  hasDesk(a) { const l = this.deskLink(a); return !!l && fs.existsSync(l) && this.ours(l, a.id); }
  // App umbenannt: Startmenü-Einträge unter dem alten Namen entfernen (nur im Startmenü; auf dem Desktop entscheidet der Nutzer)
  dropRenamed(apps) {
    let names = [];
    try { names = fs.readdirSync(this.o.startMenuDir).filter(n => /\.lnk$/i.test(n)); } catch (e) { return; }
    for (const n of names) {
      const f = path.join(this.o.startMenuDir, n), id = this.idOf(f), x = id && apps.find(y => y.app.id === id);
      if (x && n.toLowerCase() !== (fileName(x.app.name) + ".lnk").toLowerCase()) try { fs.unlinkSync(f); } catch (e) {}
    }
  }
  // apps: [{ app, installed, png, desktop }], startMenu: Apps im Startmenü.
  // Desktop: nur auffrischen, was schon da ist (HUB.exe verschoben, neues Symbol). Selbst angelegte oder umbenannte
  // Verknüpfungen bleiben, wie sie sind; gelöscht wird nur über setDesk(false) oder beim Deinstallieren.
  sync(apps, startMenu) {
    if (!this.ok) return;
    this.dropRenamed(apps);
    for (const x of apps) {
      const a = x.app, sl = this.startLink(a);
      if (x.installed && startMenu) this.write(sl, a, x.png); else this.remove(sl, a.id);
      if (x.installed && x.desktop && this.hasDesk(a)) this.write(this.deskLink(a), a, x.png);
    }
  }
  setDesk(a, png, on) {
    const dl = this.deskLink(a);
    if (!this.ok || !dl) return false;
    if (on) return this.write(dl, a, png);
    this.remove(dl, a.id); return true;
  }
}
module.exports = { Shortcuts, fromArgv, appId, pngToIco, ARG };
