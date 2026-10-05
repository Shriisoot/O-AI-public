// ═══════════════════════════════════════════════════════════════════════
// Preload for O-AI's isolated Instagram session windows. During a call the main
// process hands back a getUserMedia override (see buildAudioInjection) and this
// runs it in the page's main world before Instagram's own scripts, so the call's
// microphone is O-AI's synthesized voice. Outside a call it receives '' and does
// nothing. While O-AI is listening for the owner's calls it also relays the live
// call injection's messages (finished utterances, playback state) to the main
// process — only messages carrying this session's nonce. Sandbox-safe: only
// require('electron').
// ═══════════════════════════════════════════════════════════════════════
'use strict';
const { ipcRenderer, webFrame } = require('electron');
try {
  const src = ipcRenderer.sendSync('ig-call-injection');
  if (src) webFrame.executeJavaScript(src).catch(() => {});
  const nonce = ipcRenderer.sendSync('ig-call-nonce');
  if (nonce) {
    window.addEventListener('message', (e) => {
      try {
        if (e.source !== window) return;
        const d = e.data;
        if (!d || d.__oai !== 1 || d.n !== nonce) return;
        if (d.t === 'utt') { if (d.pcm instanceof ArrayBuffer && d.pcm.byteLength <= 16000 * 4 * 16) ipcRenderer.send('ig-call-live', { t: 'utt', pcm: d.pcm }); }
        else if (d.t === 'live' || d.t === 'said' || d.t === 'saying' || d.t === 'ended') ipcRenderer.send('ig-call-live', { t: d.t });
      } catch (_) {}
    });
  }
} catch (_) { /* never break Instagram's page */ }
