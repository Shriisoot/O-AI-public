// ═══════════════════════════════════════════════════════════════════════
// clicky-preload.js — bridge exposed to the Clicky AI floating window.
// Deliberately MINIMAL: Clicky only needs (a) window controls (drag/resize/
// close), (b) submit-a-query, and (c) subscribe-to-streamed-replies. Every
// heavy operation — model inference, tool execution, permission checks —
// happens inside the MAIN window's existing pipeline, not here. Sandbox-safe
// (only requires 'electron').
// ═══════════════════════════════════════════════════════════════════════
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('clicky', {
  // Window controls
  setPos:      (x, y) => ipcRenderer.send('clicky-set-pos', { x: x|0, y: y|0 }),
  savePos:     ()     => ipcRenderer.send('clicky-save-pos'),
  resize:      (w, h) => ipcRenderer.send('clicky-resize', { w: w|0, h: h|0 }),
  close:       ()     => ipcRenderer.send('clicky-close'),

  // Submit a query. main.js forwards to the mainWindow's renderer, which runs
  // it through the existing chat/agent/tool pipeline and streams the answer
  // back over the three channels below. Returns { ok, requestId } — Clicky
  // filters incoming events on that requestId so a stale reply can't cross
  // the streams if the user fires a new query mid-answer.
  submit:      (text) => ipcRenderer.invoke('clicky-submit', { text: String(text || '') }),

  // Stream subscriptions. Each returns an unsubscribe fn.
  onToken:     cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('clicky-reply-token', h); return () => ipcRenderer.removeListener('clicky-reply-token', h); },
  onFinal:     cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('clicky-reply-final', h); return () => ipcRenderer.removeListener('clicky-reply-final', h); },
  onState:     cb => { const h=(_,d)=>{ try{ cb(d); }catch(_){} }; ipcRenderer.on('clicky-reply-state', h); return () => ipcRenderer.removeListener('clicky-reply-state', h); },
});
