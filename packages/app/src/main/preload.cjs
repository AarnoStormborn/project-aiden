// The only things the renderer may ask the shell for. No Node, no file access: the renderer talks to the core over the socket.
// Plain CommonJS because a sandboxed preload cannot be TypeScript or ESM.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("aiden", {
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  openInEditor: (path) => ipcRenderer.invoke("open-in-editor", String(path)),
  saveKey: (key) => ipcRenderer.invoke("save-key", String(key)),
  notify: (title, body) => ipcRenderer.invoke("notify", String(title), String(body)),
});
