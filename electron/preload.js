// Safe bridge between the renderer (web page) and the main process.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("nova", {
  backend: () => ipcRenderer.invoke("backend:info"),
  restartBackend: () => ipcRenderer.invoke("backend:restart"),
  minimize: () => ipcRenderer.send("win:minimize"),
  maximize: () => ipcRenderer.send("win:maximize"),
  close: () => ipcRenderer.send("win:close"),
  isMaximized: () => ipcRenderer.invoke("win:isMaximized"),
  onMaximized: (cb) => ipcRenderer.on("win:maximized", (_e, v) => cb(v)),
  openExternal: (url) => ipcRenderer.send("open:external", url),
  platform: process.platform,
});
