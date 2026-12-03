const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("promptApi", { done: v => ipcRenderer.send("prompt-done", v) });
