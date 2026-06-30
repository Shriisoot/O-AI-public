// ════════════════════════════════════════════════════════════════════
// O-AI Chat — Chat Service (orchestrator)
// Spec: Volume 3 Ch1/Ch2. Runs the message lifecycle (validate → assemble →
// [plan] → model → [tools] → post-process → persist), DELEGATING intelligence to
// the ContextManager + ModelRouter + (optional) Planner. The chat layer is an
// interface to the Core Engine, not the intelligence itself. Tools/API exposed.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { MessageLifecycle } = require('./message');
const { ResponsePostProcessor } = require('./post-processing');

class ChatService {
  /** @param {{ router, context, conversations, search?, post?, memory?, rag?, bus?, audit? }} cfg */
  constructor(cfg = {}) {
    this._router = cfg.router; this._ctx = cfg.context; this._conv = cfg.conversations;
    this._search = cfg.search || null; this._post = cfg.post || new ResponsePostProcessor();
    this._memory = cfg.memory || null; this._rag = cfg.rag || null; this._bus = cfg.bus || null; this._audit = cfg.audit || null;
    if (!this._router || !this._ctx || !this._conv) throw new Error('ChatService requires router, context, conversations');
  }

  /**
   * Send a user message through the lifecycle. @returns structured response.
   * ctx: { conversationId?, model?, capability?, inputs?, system?, activeTask?, citations? }
   */
  async send(text, ctx = {}) {
    if (text == null || String(text).trim() === '') return { ok: false, error: 'empty message' };
    const conversationId = ctx.conversationId || (this._conv.create({ workspace: ctx.workspace, project: ctx.project }).id);
    const msg = new MessageLifecycle({ role: 'user', text: String(text), conversationId, bus: this._bus });

    try {
      msg.advance('validating');
      msg.advance('assembling');
      const inputs = await this._gatherInputs(text, ctx, conversationId);
      const pkg = this._ctx.assemble(inputs, { model: ctx.model, maxTokens: ctx.maxTokens });

      msg.advance('generating');
      const gen = await this._router.generate(pkg.prompt, { capability: ctx.capability || 'chat', preference: ctx.model, conversationId, maxContext: pkg.maxTokens });
      if (!gen.ok) { msg.fail(gen.error); return { ok: false, error: gen.error, messageId: msg.id, conversationId }; }

      msg.advance('verifying');
      const response = this._post.process({ text: gen.text, citations: inputs._citations, toolResults: ctx.toolResults });

      // persist both turns + index for search
      msg.advance('streaming');
      this._conv.append(conversationId, { id: msg.id, role: 'user', text: String(text) });
      const assistantTs = Date.now();
      const aMsg = { id: 'msg_a_' + msg.id, role: 'assistant', text: gen.text, provider: gen.provider, ts: assistantTs };
      this._conv.append(conversationId, aMsg);
      if (this._search) { try { await this._search.index({ id: msg.id, conversationId, role: 'user', text: String(text), ts: msg.ts, workspace: ctx.workspace, project: ctx.project }); await this._search.index(Object.assign({ conversationId, workspace: ctx.workspace, project: ctx.project }, aMsg)); } catch (_) {} }
      if (this._memory && typeof this._memory.appendConversation === 'function') { try { this._memory.appendConversation([{ role: 'user', text: String(text) }, { role: 'assistant', text: gen.text }]); } catch (_) {} }

      msg.advance('persisted');
      this._log('send', conversationId, 'ok', { provider: gen.provider, latencyMs: gen.latencyMs, tokens: pkg.tokens });
      return { ok: true, messageId: msg.id, conversationId, provider: gen.provider, latencyMs: gen.latencyMs, fallbacks: gen.fallbacks, context: { tokens: pkg.tokens, included: pkg.included, dropped: pkg.dropped, summarized: pkg.summarized }, lifecycle: msg.history.map(h => h.stage), response };
    } catch (e) {
      msg.fail(e); this._log('send', conversationId, 'error', { error: e.message });
      return { ok: false, error: e.message, messageId: msg.id, conversationId };
    }
  }

  // Gather the 9 context sources (delegates retrieval to Memory + RAG seams).
  async _gatherInputs(text, ctx, conversationId) {
    const inputs = ctx.inputs ? Object.assign({}, ctx.inputs) : {};
    inputs.userMessage = String(text);
    if (ctx.system && !inputs.system) inputs.system = ctx.system;
    if (ctx.activeTask && !inputs.activeTask) inputs.activeTask = ctx.activeTask;
    // recent conversation
    if (!inputs.recentConversation) { const c = this._conv.get(conversationId); if (c && c.messages.length) inputs.recentConversation = c.messages.slice(-8).map(m => (m.role || 'user') + ': ' + (m.text || '')).join('\n'); }
    // long-term memory
    if (!inputs.longTermMemory && this._memory && typeof this._memory.retrieve === 'function') { try { const hits = this._memory.retrieve(text, { limit: 3 }) || []; if (hits.length) inputs.longTermMemory = hits.map(h => h.text || h).join('\n'); } catch (_) {} }
    // RAG retrieval injection
    if (!inputs.ragResults && this._rag && typeof this._rag.query === 'function') { try { const r = await this._rag.query(text, { maxResults: 3 }); if (r && r.context) { inputs.ragResults = r.context; inputs._citations = r.citations || []; } } catch (_) {} }
    return inputs;
  }

  registerApi(api) {
    if (!api || typeof api.register !== 'function') return this;
    const OBJ = { type: 'object' };
    api.register({ name: 'chat.send', version: '1.0.0', scopes: ['chat:write'], request: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } }, response: OBJ, handler: async (i) => this.send(i.text, i.ctx || {}) });
    api.register({ name: 'chat.conversations', version: '1.0.0', scopes: ['chat:read'], response: OBJ, handler: async (i) => ({ ok: true, conversations: this._conv.list(i.filter || {}) }) });
    if (this._search) api.register({ name: 'chat.search', version: '1.0.0', scopes: ['chat:read'], request: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } }, response: OBJ, handler: async (i) => this._search.query(i.query, i.opts || {}) });
    return this;
  }

  conversations() { return this._conv; }
  search() { return this._search; }

  _log(action, target, status, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'chat', action: 'chat:' + action, target: String(target), status, meta }); } catch (_) {} }
}

module.exports = { ChatService };
