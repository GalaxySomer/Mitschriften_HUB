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
ipcRenderer.on("fkey", (e, k) => window.dispatchEvent(new CustomEvent("app-fkey", { detail: String(k) })));
// window.prompt und window.print im Programm ersetzen, alles andere bleibt wie im Browser
webFrame.executeJavaScript(`(() => {
  window.prompt = (m, d) => window.mitschriftenNative.prompt(m, d);
  window.alert = m => { window.mitschriftenNative.alert(m); };
  window.confirm = m => window.mitschriftenNative.confirm(m);
  window.print = () => { window.dispatchEvent(new Event("beforeprint")); window.mitschriftenNative.printPdf(document.title).finally(() => window.dispatchEvent(new Event("afterprint"))); };
  window.__desktop = true;
})();`);
