// ═══════════════════════════════════════════════════════════════════════
// Preload for O-AI's isolated Instagram session windows. During a call the main
// process hands back a getUserMedia override (see buildAudioInjection) and this
// runs it in the page's main world before Instagram's own scripts, so the call's
// microphone is O-AI's synthesized voice. Outside a call it receives '' and does
// nothing. Sandbox-safe: only require('electron').
// ═══════════════════════════════════════════════════════════════════════
'use strict';
const { ipcRenderer, webFrame } = require('electron');
try {
  const src = ipcRenderer.sendSync('ig-call-injection');
  if (src) webFrame.executeJavaScript(src).catch(() => {});
} catch (_) { /* never break Instagram's page */ }
