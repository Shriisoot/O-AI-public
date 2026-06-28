// ════════════════════════════════════════════════════════════════════
// O-AI Core — Planner State Machine & Plan Graph
// Spec: Volume 5 (Planner & Agent System) Ch4 (Planning Graph), Ch10 (Agent
// State), Ch8/9 (Verification, Retry/Recovery); Volume 2 Ch16 (Task states).
// MEP Part 6 (deterministic execution), Golden Rule 7 (modular).
//
// Single responsibility: model the Planner LIFECYCLE and PLAN STRUCTURE.
// Contains NO model calls, NO tool execution, NO UI — it only governs and
// validates state + dependency order. The orchestrator drives it.
//
// Dual-loadable: CommonJS (Node tests) AND browser global (window.OAIPlanner)
// so the Electron renderer's runAgentTask can use the SAME code.
// ════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.OAIPlanner = api;
  else if (typeof globalThis !== 'undefined') globalThis.OAIPlanner = api;
})(this, function () {
  'use strict';

  // ── Agent lifecycle states (Vol 5 Ch10 + Vol 2 Ch16) ──
  const STATES = Object.freeze({
    IDLE: 'Idle', PLANNING: 'Planning', WAITING: 'Waiting', EXECUTING: 'Executing',
    VERIFYING: 'Verifying', RECOVERING: 'Recovering',
    COMPLETED: 'Completed', FAILED: 'Failed', CANCELLED: 'Cancelled',
  });
  const TERMINAL = [STATES.COMPLETED, STATES.FAILED, STATES.CANCELLED];

  // Allowed transitions — the documented planner flow. Any non-terminal state
  // may also go to Failed or Cancelled (failure/abort can happen anywhere).
  const TRANSITIONS = {
    [STATES.IDLE]:       [STATES.PLANNING],
    [STATES.PLANNING]:   [STATES.EXECUTING, STATES.VERIFYING, STATES.WAITING],
    [STATES.WAITING]:    [STATES.PLANNING, STATES.EXECUTING],
    [STATES.EXECUTING]:  [STATES.VERIFYING, STATES.WAITING, STATES.RECOVERING, STATES.COMPLETED],
    [STATES.VERIFYING]:  [STATES.EXECUTING, STATES.RECOVERING, STATES.COMPLETED],
    [STATES.RECOVERING]: [STATES.EXECUTING, STATES.VERIFYING],
    [STATES.COMPLETED]:  [],
    [STATES.FAILED]:     [],
    [STATES.CANCELLED]:  [],
  };

  class PlannerStateMachine {
    /** @param {{bus?:object, correlationId?:string}} [opts] */
    constructor(opts = {}) {
      this._state = STATES.IDLE;
      this._bus = opts.bus || null;
      this._cid = opts.correlationId || null;
      this._history = [{ state: STATES.IDLE, at: Date.now() }];
    }
    get state() { return this._state; }
    isTerminal() { return TERMINAL.includes(this._state); }
    /** Is a transition to `to` allowed from the current state? */
    can(to) {
      if (this._state === to) return true; // idempotent re-entry allowed
      if (TERMINAL.includes(this._state)) return false;
      if (to === STATES.FAILED || to === STATES.CANCELLED) return true; // fail/abort from anywhere
      return (TRANSITIONS[this._state] || []).includes(to);
    }
    /** Strict transition — throws on invalid (used by tests + governs logic). */
    transition(to, meta = {}) {
      if (!Object.values(STATES).includes(to)) throw new Error('Unknown state: ' + to);
      if (!this.can(to)) throw new Error('Illegal transition: ' + this._state + ' → ' + to);
      this._state = to;
      this._history.push(Object.assign({ state: to, at: Date.now() }, meta));
      if (this._bus) try { this._bus.emit('TaskUpdated', { state: to, meta }, this._cid); } catch (e) {}
      return to;
    }
    /** Safe transition — never throws; returns true/false. For the live renderer. */
    tryTransition(to, meta = {}) { try { this.transition(to, meta); return true; } catch (e) { return false; } }
    history() { return this._history.slice(); }
  }

  // ── Plan Graph (Vol 5 Ch4) ──
  const NODE_TYPES = Object.freeze(['task', 'decision', 'verification', 'approval', 'completion']);
  const NODE_STATUS = Object.freeze(['pending', 'ready', 'running', 'done', 'failed', 'skipped']);

  class PlanGraph {
    constructor() { this._nodes = new Map(); }

    addNode(node) {
      if (!node || !node.id) throw new Error('node requires id');
      const type = node.type || 'task';
      if (!NODE_TYPES.includes(type)) throw new Error('invalid node type: ' + type);
      this._nodes.set(node.id, { id: node.id, type, deps: (node.deps || []).slice(), status: 'pending', data: node.data || {} });
      return this;
    }
    addEdge(fromId, toId) { // fromId must run before toId  (toId depends on fromId)
      const to = this._nodes.get(toId);
      if (!to || !this._nodes.has(fromId)) throw new Error('addEdge: unknown node');
      if (!to.deps.includes(fromId)) to.deps.push(fromId);
      return this;
    }
    get(id) { return this._nodes.get(id) || null; }
    nodes() { return [...this._nodes.values()]; }
    markStatus(id, status) {
      if (!NODE_STATUS.includes(status)) throw new Error('invalid status: ' + status);
      const n = this._nodes.get(id); if (!n) throw new Error('unknown node: ' + id);
      n.status = status; return this;
    }
    /** Nodes whose deps are all done and which are not yet started. */
    readyNodes() {
      return this.nodes().filter(n =>
        (n.status === 'pending' || n.status === 'ready') &&
        n.deps.every(d => { const dn = this._nodes.get(d); return dn && dn.status === 'done'; })
      );
    }
    /** Topological order; throws on cycle (Vol 5: graphs must be acyclic). */
    topoOrder() {
      const order = [], visited = new Map(); // 0=visiting,1=done
      const visit = (id) => {
        const st = visited.get(id);
        if (st === 1) return;
        if (st === 0) throw new Error('cycle detected at node: ' + id);
        visited.set(id, 0);
        const n = this._nodes.get(id);
        if (n) for (const d of n.deps) { if (!this._nodes.has(d)) throw new Error('missing dependency: ' + d); visit(d); }
        visited.set(id, 1); order.push(id);
      };
      for (const id of this._nodes.keys()) visit(id);
      return order;
    }
    isComplete() { return this.nodes().every(n => n.status === 'done' || n.status === 'skipped'); }
    failedNodes() { return this.nodes().filter(n => n.status === 'failed'); }

    /**
     * Build a linear graph from an existing plan.steps array (each step depends
     * on the previous). Lets the current planner's output gain dependency-aware
     * status tracking without changing execution.
     */
    static fromSteps(steps) {
      const g = new PlanGraph();
      (steps || []).forEach((s, i) => {
        const type = s.type === 'complete' ? 'completion' : (s.type === 'ask_user' ? 'approval' : 'task');
        g.addNode({ id: 'n' + i, type, deps: i > 0 ? ['n' + (i - 1)] : [], data: { stepType: s.type, description: s.description } });
      });
      return g;
    }
  }

  return { PlannerStateMachine, PlanGraph, STATES, TERMINAL, NODE_TYPES, NODE_STATUS };
});
