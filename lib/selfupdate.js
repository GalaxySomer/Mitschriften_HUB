// Selbst-Update des HUB: neue Versionen kommen als GitHub-Release (Tag „hub-vX.Y.Z“) mit der Datei HUB.exe.
// Ohne Electron-Abhängigkeit, damit es sich mit Node testen lässt.
"use strict";
const fs = require("fs"), path = require("path"), os = require("os"), crypto = require("crypto");
const { cmpVer } = require("./installer");

/** neuestes HUB-Release suchen. fetch: (url, opts) => {ok, status, text} */
async function check({ repo, current, fetch, api }) {
  const url = api || "https://api.github.com/repos/" + repo + "/releases?per_page=30";
  const r = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
  if (!r.ok) throw new Error("GitHub ist nicht erreichbar (HTTP " + r.status + ").");
  const list = JSON.parse(r.text);
  const rel = (Array.isArray(list) ? list : []).filter(x => !x.draft && !x.prerelease && /^hub-v\d+\.\d+\.\d+$/.test(x.tag_name || ""))
    .sort((a, b) => cmpVer(b.tag_name.slice(5), a.tag_name.slice(5)))[0];
  if (!rel) return { current, latest: null, available: false };
  const asset = (rel.assets || []).find(a => /^HUB\.exe$/i.test(a.name));
  const latest = rel.tag_name.slice(5);
  return {
    current, latest, available: !!asset && cmpVer(latest, current) > 0, page: rel.html_url, notes: String(rel.body || "").slice(0, 2000),
    date: rel.published_at, asset: asset ? { url: asset.browser_download_url, size: asset.size, sha256: /^sha256:/.test(asset.digest || "") ? asset.digest.slice(7) : null } : null
  };
}

/** neue exe laden und prüfen. Sie landet neben der alten (.new), oder im Temp-Ordner, wenn der Ordner gesperrt ist. */
async function download({ asset, exe, stream, onProgress = () => {}, tmpDir = os.tmpdir() }) {
  const buf = await stream(asset.url, (done, total) => onProgress({ phase: "download", done, total: total || asset.size, file: "HUB.exe" }));
  if (asset.size && buf.length !== asset.size) throw new Error("Download unvollständig (" + buf.length + " von " + asset.size + " Bytes).");
  if (asset.sha256 && crypto.createHash("sha256").update(buf).digest("hex") !== asset.sha256) throw new Error("Prüfsumme der neuen HUB.exe stimmt nicht.");
  if (buf.length < 1e6 || buf[0] !== 0x4d || buf[1] !== 0x5a) throw new Error("Die heruntergeladene Datei ist keine gültige HUB.exe.");
  for (const tmp of [exe + ".new", path.join(tmpDir, "HUB-update-" + process.pid + ".exe")]) {
    try { fs.writeFileSync(tmp, buf); return tmp; } catch (e) { if (!/EPERM|EACCES|EBUSY|EROFS/.test(e.code || "")) throw e; }
  }
  throw new Error("Die neue HUB.exe ließ sich nirgends speichern.");
}

/**
 * Windows: Die portable HUB.exe hält ihre eigene Datei offen, solange der HUB läuft, deshalb lässt sie sich
 * nicht im laufenden Betrieb umbenennen. Ein kleines PowerShell-Skript wartet, bis der HUB beendet ist,
 * legt dann die neue exe an ihren Platz und startet sie. Klappt das eine Minute lang nicht, startet es die alte exe.
 */
function swapLaterArgs({ exe, tmp, tries = 90 }) {
  const q = s => "'" + String(s).replace(/'/g, "''") + "'";
  const ps = "$exe=" + q(exe) + "; $new=" + q(tmp) + "; $ok=$false;" +
    " for($i=0; $i -lt " + tries + "; $i++){ Start-Sleep -Milliseconds 700;" +
    " try { Copy-Item -LiteralPath $new -Destination $exe -Force -ErrorAction Stop; $ok=$true; break } catch {} }" +
    " if($ok){ Remove-Item -LiteralPath $new -Force -ErrorAction SilentlyContinue };" +
    " if($ok){ $a='--after-update=ok' } else { $a='--after-update=failed' };" +
    " Start-Process -FilePath $exe -ArgumentList $a";
  // -EncodedCommand (UTF-16LE, Base64): Umlaute und Leerzeichen im Pfad machen so keine Probleme
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")];
}

/** (nicht Windows) alte exe beiseite (eine laufende exe darf unter Windows umbenannt werden), neue an ihren Platz */
function swap(exe) {
  const tmp = exe + ".new", old = exe + ".old";
  try { fs.unlinkSync(old); } catch (e) {}
  fs.renameSync(exe, old);
  try { fs.renameSync(tmp, exe); }
  catch (e) { try { fs.renameSync(old, exe); } catch (e2) {} throw e; }
  return old;
}

/** beim Start: Reste eines früheren Updates entfernen */
function cleanup(exe) {
  if (!exe) return;
  for (const f of [exe + ".old", exe + ".new"]) { try { fs.unlinkSync(f); } catch (e) {} }
  try { for (const f of fs.readdirSync(os.tmpdir())) if (/^HUB-update-\d+\.exe$/.test(f)) { try { fs.unlinkSync(path.join(os.tmpdir(), f)); } catch (e) {} } } catch (e) {}
}

module.exports = { check, download, swap, swapLaterArgs, cleanup };
