// Brücke zwischen der HUB-Oberfläche und dem Hauptprozess
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("hub", {
  apps: () => ipcRenderer.invoke("hub:apps"),
  local: id => ipcRenderer.invoke("hub:local", id),
  remote: id => ipcRenderer.invoke("hub:remote", id),
  apply: (id, mode, features, withApps) => ipcRenderer.invoke("hub:apply", { id, mode, features, withApps }),
  catalog: () => ipcRenderer.invoke("hub:catalog"),
  uninstall: id => ipcRenderer.invoke("hub:uninstall", id),
  chooseDir: id => ipcRenderer.invoke("hub:chooseDir", id),
  openDir: id => ipcRenderer.invoke("hub:openDir", id),
  openUrl: url => ipcRenderer.invoke("hub:openUrl", url),
  launch: (id, password) => ipcRenderer.invoke("hub:launch", id, password),
  settings: id => ipcRenderer.invoke("hub:settings", id),
  setDesign: (id, design) => ipcRenderer.invoke("hub:setDesign", id, design),
  setOption: (id, key, val) => ipcRenderer.invoke("hub:setOption", id, key, val),
  ai: () => ipcRenderer.invoke("hub:ai"),
  setAi: p => ipcRenderer.invoke("hub:setAi", p),
  testAi: () => ipcRenderer.invoke("hub:testAi"),
  setAppLink: (id, on) => ipcRenderer.invoke("hub:setAppLink", id, on),
  setPassword: (id, oldPw, newPw) => ipcRenderer.invoke("hub:setPassword", id, oldPw, newPw),
  selfCheck: () => ipcRenderer.invoke("hub:selfCheck"),
  selfInstall: () => ipcRenderer.invoke("hub:selfInstall"),
  onProgress: fn => ipcRenderer.on("hub:progress", (e, p) => fn(p)),
  // laufende Apps und Hintergrundbetrieb
  running: () => ipcRenderer.invoke("hub:running"),
  focus: id => ipcRenderer.invoke("hub:focus", id),
  quitApp: id => ipcRenderer.invoke("hub:quitApp", id),
  prefs: () => ipcRenderer.invoke("hub:prefs"),
  setPrefs: p => ipcRenderer.invoke("hub:setPrefs", p),
  onRunning: fn => ipcRenderer.on("hub:running", (e, list) => fn(list)),
  onPrefs: fn => ipcRenderer.on("hub:prefs", (e, p) => fn(p)),
  onGoto: fn => ipcRenderer.on("hub:goto", (e, g) => fn(g)),
  // gefundene Updates melden (Benachrichtigung, Infobereich, App-Umschalter)
  updates: u => ipcRenderer.invoke("hub:updates", u),
  onPoke: fn => ipcRenderer.on("hub:poke", () => fn())
});
