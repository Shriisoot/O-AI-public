// ═══════════════════════════════════════════════════════════════════════
// cursor-preload.js — bridge for the O-AI Cursor overlay renderer.
// Intentionally receive-only: the overlay is a passive click-through guide;
// it doesn't need to submit anything back. Sandbox-safe (only 'electron').
// ═══════════════════════════════════════════════════════════════════════
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cursor', {
  onBubble: cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('cursor-bubble', h); return () => ipcRenderer.removeListener('cursor-bubble', h); },
  onState:  cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('cursor-state',  h); return () => ipcRenderer.removeListener('cursor-state',  h); },
});
