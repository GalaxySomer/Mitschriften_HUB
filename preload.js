const { contextBridge, ipcRenderer, webFrame } = require("electron");
contextBridge.exposeInMainWorld("mitschriftenNative", {
  prompt: (m, d) => ipcRenderer.sendSync("prompt", m, d),
  alert: m => ipcRenderer.sendSync("alert", m),
  confirm: m => ipcRenderer.sendSync("confirm", m),
  printPdf: title => ipcRenderer.invoke("print-pdf", title),
  fullscreen: () => ipcRenderer.send("toggle-fullscreen"),
  avrPorts: () => ipcRenderer.invoke("avr-ports"),
  avrFlash: o => ipcRenderer.invoke("avr-flash", o),
  getDesign: () => ipcRenderer.sendSync("design-get"),
  setDesign: d => ipcRenderer.send("design-set", d),
  onAvrLog: fn => { const h = (e, t) => fn(String(t)); ipcRenderer.on("avr-log", h); return () => ipcRenderer.removeListener("avr-log", h); }
});
// Verbindung zwischen den Apps über den HUB (z. B. Skriva ↔ Diaplot)
const appId = (process.argv.find(a => a.startsWith("--hub-app=")) || "").slice(10);
contextBridge.exposeInMainWorld("hubLink", {
  app: appId,
  // Block in einer anderen App bearbeiten lassen; Ergebnis kommt über onResult
  edit: (target, payload) => ipcRenderer.invoke("link:edit", target, payload),
  onResult: fn => ipcRenderer.on("link:result", (e, r) => fn(r)),
  // Ziel-App: Aufträge empfangen und beantworten
  onEdit: fn => ipcRenderer.on("link:edit", (e, job) => fn(job)),
  onSourceClosed: fn => ipcRenderer.on("link:source-closed", (e, ids) => fn(ids)),
  ready: () => ipcRenderer.send("link:ready"),
  reply: (job, block, error) => ipcRenderer.invoke("link:reply", job, block, error || null),
  // Drag & Drop zwischen den App-Fenstern (Ersatzweg, falls das Betriebssystem Daten unterwegs verliert)
  dragging: json => ipcRenderer.send("link:drag", json),
  takeDrag: () => ipcRenderer.sendSync("link:take-drag"),
  installed: id => ipcRenderer.sendSync("link:installed", id),
  running: () => ipcRenderer.sendSync("link:running")
});
ipcRenderer.on("fkey", (e, k) => window.dispatchEvent(new CustomEvent("app-fkey", { detail: String(k) })));
// window.prompt und window.print im Programm ersetzen, alles andere bleibt wie im Browser
webFrame.executeJavaScript(`(() => {
  window.prompt = (m, d) => window.mitschriftenNative.prompt(m, d);
  window.alert = m => { window.mitschriftenNative.alert(m); };
  window.confirm = m => window.mitschriftenNative.confirm(m);
  window.print = () => { window.dispatchEvent(new Event("beforeprint")); window.mitschriftenNative.printPdf(document.title).finally(() => window.dispatchEvent(new Event("afterprint"))); };
  window.__desktop = true;
})();`);
