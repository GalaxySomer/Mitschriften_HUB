// Abhängigkeiten zwischen Updates: Eine App-Version oder ein Feature kann eine Mindestversion des HUB
// oder anderer Apps verlangen. Steht im manifest.json der App:
//   "requires": { "hub": "2.4.0", "apps": { "skriva": "2.3.0" } }          (für die ganze App-Version)
//   features[i].requires = { "hub": "2.4.0", "apps": { "diaplot": "1.1.0" } } (nur wenn das Feature installiert wird)
// Ohne Electron-Abhängigkeit, damit es sich mit Node testen lässt.
"use strict";
const { cmpVer } = require("./installer");

const isVer = v => /^\d+\.\d+\.\d+$/.test(String(v || ""));
const isId = id => /^[a-z0-9][a-z0-9-]{0,40}$/.test(String(id || ""));
const maxVer = (a, b) => !a ? b : !b ? a : cmpVer(a, b) >= 0 ? a : b;

/** alle Anforderungen für diese Features (App-weit + je Feature) zusammenfassen: { hub, apps: { id: version } } */
function needs(manifest, features) {
  const out = { hub: null, apps: {} };
  const add = r => {
    if (!r || typeof r !== "object") return;
    if (isVer(r.hub)) out.hub = maxVer(out.hub, r.hub);
    if (r.apps && typeof r.apps === "object") for (const [id, v] of Object.entries(r.apps)) if (isId(id) && isVer(v)) out.apps[id] = maxVer(out.apps[id], v);
  };
  add(manifest && manifest.requires);
  const want = new Set(features || []);
  for (const f of (manifest && manifest.features) || []) if (want.has(f.id)) add(f.requires);
  return out;
}

/**
 * was davon noch fehlt
 * @param {{hub: string|null, apps: object}} req
 * @param {{hub: string, version: (id: string) => string|null, self?: string}} have  self: die App selbst (Selbstbezug ignorieren)
 * @returns {{hub: string|null, apps: {id: string, need: string, have: string|null}[]}}
 */
function unmet(req, have) {
  const apps = Object.entries(req.apps || {}).filter(([id]) => id !== have.self)
    .map(([id, need]) => ({ id, need, have: have.version(id) })).filter(x => !x.have || cmpVer(x.have, x.need) < 0);
  return { hub: req.hub && cmpVer(have.hub, req.hub) < 0 ? req.hub : null, apps };
}
const none = u => !u.hub && !u.apps.length;

module.exports = { needs, unmet, none, isVer, isId };
