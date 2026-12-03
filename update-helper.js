// Zweiter Teil des Selbst-Updates (nur Windows). Die alte HUB.exe hat die neue Version als HUB-update.exe geladen,
// startet sie mit --finish-update=<Pfad der alten HUB.exe> und beendet sich. Diese neue exe wartet, bis die alte
// Datei frei ist, kopiert sich selbst an ihren Platz und startet sie. Ohne Skripte und ohne PowerShell,
// damit Virenscanner und Richtlinien nicht dazwischenfunken.
"use strict";
const { app } = require("electron");
const fs = require("fs"), path = require("path"), os = require("os");
const { spawn } = require("child_process");

const arg = process.argv.find(a => a.startsWith("--finish-update="));
const target = arg ? arg.slice("--finish-update=".length).replace(/^"|"$/g, "") : "";
const self = process.env.PORTABLE_EXECUTABLE_FILE || process.env.MITSCHRIFTEN_HUB_SELF || "";
const logFile = path.join(os.tmpdir(), "HUB-update.log");
const log = t => { try { fs.appendFileSync(logFile, new Date().toISOString() + " " + t + "\n"); } catch (e) {} };

function start(ok) {
  log(ok ? "fertig, starte " + target : "aufgegeben, starte die alte Version");
  try {
    spawn(target, ["--after-update=" + (ok ? "ok" : "failed")], { detached: true, stdio: "ignore", cwd: path.dirname(target) }).on("error", e => log("Start fehlgeschlagen: " + e.message)).unref();
  } catch (e) { log("Start fehlgeschlagen: " + e.message); }
  setTimeout(() => app.exit(0), 500);
}

app.disableHardwareAcceleration();
try { app.setPath("userData", path.join(os.tmpdir(), "HUB-update-data")); } catch (e) {}
log("Update: " + self + " -> " + target);
if (!/\.exe$/i.test(target) || !fs.existsSync(target) || !self || !fs.existsSync(self) || path.resolve(self) === path.resolve(target)) {
  log("ungültige Pfade");
  if (/\.exe$/i.test(target) && fs.existsSync(target)) start(false); else app.exit(1);
} else {
  let tries = 0, lastErr = "";
  const t = setInterval(() => {
    tries++;
    try {
      fs.copyFileSync(self, target);
      clearInterval(t);
      start(true);
    } catch (e) {
      if (e.code !== lastErr) { lastErr = e.code; log("Versuch " + tries + ": " + e.code); }
      if (tries >= 180) { clearInterval(t); start(false); }   // 90 Sekunden
    }
  }, 500);
}
