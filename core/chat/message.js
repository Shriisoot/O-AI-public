// ════════════════════════════════════════════════════════════════════
// O-AI Chat — Message + Lifecycle
// Spec: Volume 3 Ch2 (User Input → Validation → Context Assembly → Planner →
// Model → Tool Calls → Verification → Streaming Response → History Persistence;
// every message gets a unique Message ID). A small state machine with audited
// transitions; pure + testable.
// ════════════════════════════════════════════════════════════════════
'use strict';

const STAGES = ['received', 'validating', 'assembling', 'planning', 'generating', 'tooling', 'verifying', 'streaming', 'persisted', 'failed', 'cancelled'];
const TERMINAL = ['persisted', 'failed', 'cancelled'];
let _seq = 0;
function newMessageId() { _seq = (_seq + 1) % 1e9; return 'msg_' + Date.now().toString(36) + '-' + _seq.toString(36); }

function estimateTokens(text) { return Math.ceil(String(text || '').length / 4); }

class MessageLifecycle {
  /** @param {{role, text, conversationId, bus?}} init */
  constructor(init = {}) {
    this.id = init.id || newMessageId();
    this.role = init.role || 'user';
    this.text = init.text || '';
    this.conversationId = init.conversationId || null;
    this.ts = Date.now();
    this.stage = 'received';
    this.history = [{ stage: 'received', at: this.ts }];
    this._bus = init.bus || null;
  }
  isTerminal() { return TERMINAL.includes(this.stage); }
  /** Advance to a new stage (forward-or-terminal). */
  advance(stage, meta) {
    if (!STAGES.includes(stage)) throw new Error('unknown stage: ' + stage);
    if (this.isTerminal()) throw new Error('message is terminal (' + this.stage + ')');
    this.stage = stage;
    this.history.push(Object.assign({ stage, at: Date.now() }, meta));
    if (this._bus) try { this._bus.emit('ChatMessageStage', { id: this.id, stage, conversationId: this.conversationId }); } catch (_) {}
    return this;
  }
  fail(error) { if (!this.isTerminal()) this.advance('failed', { error: String(error && error.message || error) }); return this; }
  cancel() { if (!this.isTerminal()) this.advance('cancelled', {}); return this; }
  toJSON() { return { id: this.id, role: this.role, text: this.text, conversationId: this.conversationId, ts: this.ts, stage: this.stage }; }
}

module.exports = { MessageLifecycle, newMessageId, estimateTokens, STAGES, TERMINAL };
