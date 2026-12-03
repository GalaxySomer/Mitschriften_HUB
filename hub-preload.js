// Brücke zwischen der HUB-Oberfläche und dem Hauptprozess
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("hub", {
  apps: () => ipcRenderer.invoke("hub:apps"),
  local: id => ipcRenderer.invoke("hub:local", id),
  remote: id => ipcRenderer.invoke("hub:remote", id),
  apply: (id, mode, features) => ipcRenderer.invoke("hub:apply", { id, mode, features }),
  uninstall: id => ipcRenderer.invoke("hub:uninstall", id),
  chooseDir: id => ipcRenderer.invoke("hub:chooseDir", id),
  openDir: id => ipcRenderer.invoke("hub:openDir", id),
  openUrl: url => ipcRenderer.invoke("hub:openUrl", url),
  launch: (id, password) => ipcRenderer.invoke("hub:launch", id, password),
  settings: id => ipcRenderer.invoke("hub:settings", id),
  setDesign: (id, design) => ipcRenderer.invoke("hub:setDesign", id, design),
  setPassword: (id, oldPw, newPw) => ipcRenderer.invoke("hub:setPassword", id, oldPw, newPw),
  selfCheck: () => ipcRenderer.invoke("hub:selfCheck"),
  selfInstall: () => ipcRenderer.invoke("hub:selfInstall"),
  onProgress: fn => ipcRenderer.on("hub:progress", (e, p) => fn(p))
});
