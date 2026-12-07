// App-Katalog: Welche Apps der HUB anbietet. Liegt als apps.json im HUB-Repository und wird beim Start
// von GitHub geladen, damit neue Apps ohne neue HUB-Version erscheinen. Die mitgelieferte apps.json ist der Ersatz ohne Internet.
"use strict";
const { isVer, isId } = require("./requires");

const COLOR = /^#[0-9a-f]{6}$/i, PATH = /^[\w./-]{1,120}$/;
const str = (v, n) => typeof v === "string" && v.length <= n;

/** Eintrag prüfen und nur bekannte Felder übernehmen; null, wenn unbrauchbar */
function clean(e) {
  if (!e || typeof e !== "object" || !isId(e.id) || !str(e.name, 60) || !/^[\w.-]+\/[\w.-]+$/.test(e.repo || "")) return null;
  const a = { id: e.id, name: e.name, repo: e.repo, branch: /^[\w./-]{1,60}$/.test(e.branch || "") ? e.branch : "main",
    tagline: str(e.tagline, 200) ? e.tagline : "", category: str(e.category, 60) ? e.category : "" };
  if (/^[a-z0-9-]{1,40}$/.test(e.host || "")) a.host = e.host;
  if (COLOR.test(e.color || "")) a.color = e.color;
  if (COLOR.test(e.color2 || "")) a.color2 = e.color2;
  if (e.designs === false) a.designs = false;
  if (isId(e.folderFrom)) a.folderFrom = e.folderFrom;   // Ordner einer anderen App mitbenutzen (Codia → Skriva)
  if (isVer(e.minHub)) a.minHub = e.minHub;
  if (e.browser === true) a.browser = true;              // Browser-App (Librario, ab 2.8.0): darf Webseiten in <webview> zeigen, Downloads laufen über den HUB
  // Dateiendungen, die diese App öffnet (ab 2.6.1): Andere Apps reichen solche Dateien aus ihrem Explorer weiter
  if (Array.isArray(e.opens)) { const o = e.opens.filter(x => typeof x === "string" && /^[a-z0-9]{1,12}$/i.test(x)).map(x => x.toLowerCase()).slice(0, 30); if (o.length) a.opens = o; }
  // Symbole im App-Repository (Pfad ab Repository-Wurzel), für Apps, die der HUB noch nicht mitbringt
  if (e.icon && PATH.test(e.icon.svg || "") && !/\.\./.test(e.icon.svg)) a.icon = { svg: e.icon.svg };
  if (a.icon && PATH.test(e.icon.png || "") && !/\.\./.test(e.icon.png)) a.icon.png = e.icon.png;
  return a;
}

/** GitHub-Katalog vorne, mitgelieferte Apps, die dort (noch) fehlen, hinten */
function merge(bundled, remote) {
  const out = [], seen = new Set();
  for (const e of [...(remote || []), ...(bundled || [])]) {
    const a = clean(e);
    if (a && !seen.has(a.id)) { seen.add(a.id); out.push(a); }
    else if (a && !(out.find(x => x.id === a.id) || {}).opens && a.opens) out.find(x => x.id === a.id).opens = a.opens;   // älterer Online-Katalog ohne „opens“
  }
  return out;
}

/** Katalog von GitHub laden. fetch: (url, opts) => {ok, status, text} */
async function load({ fetch, url }) {
  const r = await fetch(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now());
  if (!r.ok) throw new Error("App-Katalog nicht erreichbar (HTTP " + r.status + ").");
  const list = JSON.parse(r.text);
  if (!Array.isArray(list)) throw new Error("App-Katalog hat ein unbekanntes Format.");
  return list.map(clean).filter(Boolean);
}

module.exports = { clean, merge, load };
