// Preload for the agent-cursor overlay window (M24). Exposes only a one-way
// listener so the main process can trigger the click-ripple animation.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('cur', {
  on: (cb) => ipcRenderer.on('cursor-act', (_, d) => { try { cb(d); } catch (_) {} }),
});
