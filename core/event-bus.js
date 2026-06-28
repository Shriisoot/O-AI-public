// ════════════════════════════════════════════════════════════════════
// O-AI Core — Event Bus
// Spec: Volume 2 Ch24 (Event Bus), MEP Part 10 (Event-Driven Architecture).
// Responsibility (single): asynchronous pub/sub with correlation IDs and a
// bounded audit ring-buffer. Contains NO business logic and NO UI logic.
// Dependency-free CommonJS so it runs in Electron main, renderer, and tests.
// ════════════════════════════════════════════════════════════════════
'use strict';

// Canonical core events (Vol 2 Ch24). Subscribers may also use custom names.
const CORE_EVENTS = Object.freeze({
  TASK_CREATED: 'TaskCreated',
  TASK_UPDATED: 'TaskUpdated',
  TOOL_STARTED: 'ToolStarted',
  TOOL_FINISHED: 'ToolFinished',
  MODEL_RESPONSE: 'ModelResponse',
  ERROR_RAISED: 'ErrorRaised',
});

let _seq = 0;
function newCorrelationId() {
  _seq = (_seq + 1) % 1e9;
  return 'oai-' + Date.now().toString(36) + '-' + _seq.toString(36);
}

class EventBus {
  /** @param {{historyLimit?:number}} [opts] */
  constructor(opts = {}) {
    this._handlers = new Map();        // event -> Set<handler>
    this._wildcard = new Set();        // handlers subscribed to '*'
    this._history = [];                // bounded audit log of recent events
    this._historyLimit = opts.historyLimit || 500;
  }

  /** Subscribe. Returns an unsubscribe function. */
  on(event, handler) {
    if (typeof handler !== 'function') throw new TypeError('handler must be a function');
    if (event === '*') { this._wildcard.add(handler); return () => this._wildcard.delete(handler); }
    if (!this._handlers.has(event)) this._handlers.set(event, new Set());
    this._handlers.get(event).add(handler);
    return () => this.off(event, handler);
  }

  /** Subscribe once. */
  once(event, handler) {
    const off = this.on(event, (evt) => { off(); handler(evt); });
    return off;
  }

  off(event, handler) {
    if (event === '*') { this._wildcard.delete(handler); return; }
    const set = this._handlers.get(event);
    if (set) set.delete(handler);
  }

  /**
   * Publish an event. Returns the enriched event object.
   * Every event carries: type, payload, correlationId, ts.
   * Handler exceptions are isolated (one bad subscriber never breaks others).
   */
  emit(event, payload = {}, correlationId) {
    const evt = {
      type: event,
      payload,
      correlationId: correlationId || payload.correlationId || newCorrelationId(),
      ts: Date.now(),
    };
    this._history.push(evt);
    if (this._history.length > this._historyLimit) this._history.shift();

    const fire = (h) => { try { h(evt); } catch (e) { /* isolate subscriber faults */ if (event !== CORE_EVENTS.ERROR_RAISED) { this._safeErr(e, evt); } } };
    const set = this._handlers.get(event);
    if (set) for (const h of [...set]) fire(h);
    for (const h of [...this._wildcard]) fire(h);
    return evt;
  }

  _safeErr(error, sourceEvt) {
    const set = this._handlers.get(CORE_EVENTS.ERROR_RAISED);
    if (!set || !set.size) return;
    const evt = { type: CORE_EVENTS.ERROR_RAISED, payload: { error: error && error.message, source: sourceEvt && sourceEvt.type }, correlationId: sourceEvt && sourceEvt.correlationId, ts: Date.now() };
    for (const h of [...set]) { try { h(evt); } catch (_) { /* swallow */ } }
  }

  /** Recent events for observability / audit (newest last). */
  history(filterType) {
    return filterType ? this._history.filter(e => e.type === filterType) : this._history.slice();
  }

  clearHistory() { this._history.length = 0; }
}

module.exports = { EventBus, CORE_EVENTS, newCorrelationId };
