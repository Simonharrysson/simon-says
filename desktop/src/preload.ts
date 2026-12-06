import { contextBridge, ipcRenderer } from "electron";

// The only thing the web page gets from the app: that it runs in the app, and which version.
// Sandboxed preload: no Node, no other IPC is exposed.
const version = ipcRenderer.sendSync("simon-says:version");

contextBridge.exposeInMainWorld("simonSays", Object.freeze({ isApp: true, version: typeof version === "string" ? version : "" }));
