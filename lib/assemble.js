// Setzt die Mitschriften-App aus Kern und Feature-Modulen zusammen.
// Wird vom Build-Skript (Browser-Version in einer Datei) und vom HUB (index.html der Installation) benutzt.
"use strict";

const MIME = { ".txt": "text/plain", ".json": "application/json" };

/**
 * @param {object} manifest   Inhalt von app/manifest.json
 * @param {string[]} installed Feature-IDs (der Kern ist immer dabei)
 * @param {(rel: string) => string} read liest eine Datei relativ zu app/
 * @param {{ inline?: boolean }} opts inline = alles in eine Datei (Browser-Version)
 */
function assemble(manifest, installed, read, opts = {}) {
  const on = new Set(["core", ...installed]);
  const files = manifest.files.filter(f => on.has(f.feature));
  const known = manifest.features.map(f => f.id).filter(id => id !== "core");
  const missing = known.filter(id => !on.has(id));
  const ext = p => p.slice(p.lastIndexOf("."));
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const styles = [], data = [], scripts = [];
  for (const f of files) {
    if (f.type === "css") styles.push(opts.inline ? "<style>\n" + read(f.path) + "</style>" : '<link rel="stylesheet" href="' + esc(f.path) + '">');
    else if (f.type === "data") data.push('<script type="' + (MIME[ext(f.path)] || "text/plain") + '" id="' + esc(f.id) + '">' + read(f.path) + "</script>");
    else if (f.type === "js") scripts.push(opts.inline ? "<script>\n" + read(f.path) + "</script>" : '<script src="' + esc(f.path) + '"></script>');
  }
  // Oberfläche nicht installierter Features ausblenden
  if (missing.length) styles.push("<style>" + missing.map(id => '[data-feature="' + id + '"]').join(",") + "{display:none!important}</style>");
  const info = { version: manifest.version, features: [...on] };
  scripts.unshift("<script>window.MS_APP = " + JSON.stringify(info) + ";</script>");

  const tpl = read(manifest.files.find(f => f.type === "template").path);
  let html = tpl.replace("<!--@STYLES-->", () => styles.join("\n"))
            .replace("<!--@DATA-->", () => data.join("\n"))
            .replace("<!--@SCRIPTS-->", () => scripts.join("\n"));
  // Browser-Version in einer Datei: Bilder (SVG) direkt einbetten
  if (opts.inline) html = html.replace(/src="((?:core|features)\/[^"]+\.svg)"/g, (m, p) => 'src="data:image/svg+xml;base64,' + Buffer.from(read(p)).toString("base64") + '"');
  return html;
}

// Features mit allen Abhängigkeiten (z. B. Catch-up braucht Kalender und Lern-Apps)
function withDeps(manifest, ids) {
  const byId = Object.fromEntries(manifest.features.map(f => [f.id, f]));
  const out = new Set();
  const add = id => { if (out.has(id) || !byId[id]) return; out.add(id); (byId[id].deps || []).forEach(add); };
  ids.forEach(add);
  manifest.features.filter(f => f.required).forEach(f => out.add(f.id));
  return [...out];
}

// Features, die von einem Feature abhängen (beim Deinstallieren mit entfernen)
function dependents(manifest, id, installed) {
  const set = new Set(installed);
  return manifest.features.filter(f => set.has(f.id) && (f.deps || []).includes(id)).map(f => f.id);
}

module.exports = { assemble, withDeps, dependents };
