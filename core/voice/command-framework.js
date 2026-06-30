// ════════════════════════════════════════════════════════════════════
// O-AI Voice — Voice Command Framework
// Spec: Volume 11 Ch8 (Wake Phrase (optional) → Intent Detection → Planner → Tool
// Execution → Spoken Response; continuous conversation). Voice NEVER bypasses the
// planner (Vol 5 PAR-0001): this detects the wake phrase + a coarse intent, then
// hands the command to the injected planner. Pure + testable.
// ════════════════════════════════════════════════════════════════════
'use strict';

const DEFAULT_WAKE = ['hey o', 'hey oai', 'okay o', 'o ai', 'jarvis'];

function defaultIntent(text) {
  const t = String(text || '').trim().toLowerCase();
  if (/^(what|who|when|where|why|how|is|are|do|does|can|could|tell me|explain)\b/.test(t) || t.endsWith('?')) return { type: 'question', text };
  if (/^(open|launch|play|search|send|write|create|set|turn|stop|close|find|go to|navigate)\b/.test(t)) return { type: 'command', text };
  return { type: 'statement', text };
}

class VoiceCommandFramework {
  /** @param {{wakePhrases?:string[], intent?:Function, continuous?:boolean}} cfg */
  constructor(cfg = {}) {
    this.wakePhrases = (cfg.wakePhrases || DEFAULT_WAKE).map(w => w.toLowerCase());
    this._intent = typeof cfg.intent === 'function' ? cfg.intent : defaultIntent;
    this.continuous = !!cfg.continuous;
  }
  setContinuous(v) { this.continuous = !!v; return this; }

  /** Detect a leading/embedded wake phrase; return the stripped command. */
  detectWake(transcript) {
    const t = String(transcript || '').trim();
    const low = t.toLowerCase();
    for (const w of this.wakePhrases) {
      const i = low.indexOf(w);
      if (i === 0 || (i > 0 && i <= 3)) { return { matched: true, phrase: w, command: t.slice(i + w.length).replace(/^[\s,.:!?-]+/, '').trim() }; }
    }
    return { matched: false, phrase: null, command: t };
  }

  /**
   * Process a final transcript. In continuous mode the wake phrase is optional.
   * @returns {{ handled, wake, command, intent, reason? }}
   */
  handle(transcript) {
    const wake = this.detectWake(transcript);
    if (!this.continuous && !wake.matched) return { handled: false, wake: false, reason: 'no wake phrase' };
    const command = wake.matched ? wake.command : String(transcript || '').trim();
    if (!command) return { handled: false, wake: wake.matched, reason: 'empty command' };
    return { handled: true, wake: wake.matched, command, intent: this._intent(command) };
  }
}

module.exports = { VoiceCommandFramework, defaultIntent, DEFAULT_WAKE };
