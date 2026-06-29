// ════════════════════════════════════════════════════════════════════
// O-AI Multi-Agent — Orchestrator (the SOLE orchestration authority)
// Spec: Volume 13 (Multi-Agent) + Volume 5 PAR-0001 (Planner owns orchestration).
// Owns the PlanGraph, assigns each ready node to a CAPABILITY-matched agent,
// shares context via the Blackboard, resolves competing outputs via a consensus
// strategy, retries/reassigns on failure, and aggregates a verified result.
// Agents never self-orchestrate or talk to each other — everything flows through
// here + the EventBus + the Blackboard. Depends only on abstractions (DIP).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { Scheduler } = require('./scheduler');
const { Blackboard } = require('./blackboard');

// step/node type → capability (overridable per-node via node.data.capability).
const CAPABILITY_MAP = {
  search: 'research', read_website: 'research', rag_query: 'research', research: 'research',
  edit_file: 'code', run_code: 'code', code: 'code', index_repo: 'code',
  read_screen: 'browser', open_url: 'browser', click: 'browser', browser: 'browser',
  verification: 'verify', complete: 'verify', ask_user: 'verify', verify: 'verify',
  summarize: 'write', compose: 'write', write: 'write',
};

class Orchestrator {
  constructor({ registry, scheduler, consensus, memory, bus, audit, PlanGraph,
    maxConcurrency = 3, timeoutMs = 30000, maxRetries = 1 } = {}) {
    if (!registry) throw new Error('Orchestrator requires an AgentRegistry');
    this._registry = registry;
    this._scheduler = scheduler || new Scheduler({ maxConcurrency, timeoutMs, bus });
    this._consensus = consensus || null;        // ConsensusRegistry or a single IConsensusStrategy
    this._memory = memory || null;
    this._bus = bus || null;
    this._audit = audit || null;
    this._PlanGraph = PlanGraph || null;        // injected M2 PlanGraph (for steps[] → graph)
    this._maxRetries = Math.max(0, maxRetries | 0);
    this._runs = [];                            // recent traces (observability bridge)
  }

  _capabilityFor(node) {
    const d = node.data || {};
    if (d.capability) return d.capability;
    return CAPABILITY_MAP[d.stepType || node.type] || 'general';
  }

  /** Accepts a PlanGraph, a steps[] array, or { steps }. */
  _toGraph(goalOrGraph) {
    if (Array.isArray(goalOrGraph)) {
      if (!this._PlanGraph) throw new Error('steps[] given but no PlanGraph injected');
      return this._PlanGraph.fromSteps(goalOrGraph);
    }
    if (goalOrGraph && Array.isArray(goalOrGraph.steps)) {
      if (!this._PlanGraph) throw new Error('steps[] given but no PlanGraph injected');
      return this._PlanGraph.fromSteps(goalOrGraph.steps);
    }
    return goalOrGraph;
  }

  async run(goalOrGraph, ctx = {}) {
    const correlationId = ctx.correlationId || ('run-' + Date.now().toString(36));
    const taskId = ctx.taskId || correlationId;
    const graph = this._toGraph(goalOrGraph);
    if (!graph || typeof graph.readyNodes !== 'function') throw new Error('Orchestrator.run needs a PlanGraph or steps[]');

    const bb = ctx.blackboard || new Blackboard({ taskId, memory: this._memory });
    this._emit('TaskCreated', { taskId, nodes: graph.nodes().length }, correlationId);

    const dispatch = (node) => {
      const capability = this._capabilityFor(node);
      const task = {
        taskId, nodeId: node.id, type: node.type, capability,
        instruction: (node.data && node.data.description) || '',
        input: (node.data && node.data.input) || {},
        data: node.data || {},
      };
      const wantConsensus = this._consensus && (node.type === 'decision' || (node.data && node.data.consensus));
      return wantConsensus
        ? this._resolveByConsensus(node, capability, task, bb, correlationId)
        : this._dispatchSingle(node, capability, task, bb, correlationId);
    };

    const result = await this._scheduler.run(graph, dispatch, { correlationId, taskId, blackboard: bb });

    const run = {
      taskId, correlationId, ok: result.ok, complete: result.complete,
      failed: result.failed, trace: result.trace, peakConcurrency: result.peakConcurrency,
      artifacts: bb.artifacts(), at: Date.now(),
    };
    this._runs.unshift(run); if (this._runs.length > 50) this._runs.pop();
    this._emit(result.ok ? 'TaskUpdated' : 'ErrorRaised', { taskId, ok: result.ok, failed: result.failed }, correlationId);
    return run;
  }

  // Single-agent path with retry → reassign-to-alternate → fail (Vol 13 Ch10).
  async _dispatchSingle(node, capability, task, bb, correlationId) {
    const tried = [];
    let last = null;
    for (let attempt = 0; attempt <= this._maxRetries; attempt++) {
      const agent = this._registry.select(capability, { exclude: tried, correlationId });
      if (!agent) { last = { ok: false, error: 'no agent for capability: ' + capability, agent: null }; break; }
      tried.push(agent.id);
      this._audited('AgentAssigned', node.id, agent.id, { capability, attempt }, correlationId);
      const started = Date.now();
      let res;
      try { res = await agent.handle(task, { correlationId, taskId: task.taskId, context: bb.contextFor(node.deps) }); }
      catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
      res = res || { ok: false };
      res.agent = agent.id;
      this._registry.record(agent.id, { ok: res.ok !== false, ms: Date.now() - started });
      last = res;
      if (res.ok !== false) {
        bb.post({ nodeId: node.id, from: agent.id, role: agent.role, payload: res.output });
        if (res.artifacts) bb.putArtifact(node.id, res.artifacts);
        this._audited('AgentResult', node.id, agent.id, { confidence: res.confidence }, correlationId);
        return res;
      }
      this._audited('AgentFailed', node.id, agent.id, { error: res.error, attempt }, correlationId, 'error');
    }
    return last || { ok: false, error: 'dispatch failed', agent: null };
  }

  // Consensus path — fan out to ALL agents with the capability, then resolve.
  async _resolveByConsensus(node, capability, task, bb, correlationId) {
    const agents = this._registry.selectAll(capability);
    if (!agents.length) return { ok: false, error: 'no agents for consensus: ' + capability, agent: null };
    const candidates = [];
    for (const agent of agents) {
      this._audited('AgentAssigned', node.id, agent.id, { capability, consensus: true }, correlationId);
      const started = Date.now();
      let res;
      try { res = await agent.handle(task, { correlationId, taskId: task.taskId, context: bb.contextFor(node.deps) }); }
      catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
      res = res || { ok: false };
      this._registry.record(agent.id, { ok: res.ok !== false, ms: Date.now() - started });
      candidates.push(Object.assign({ agent: agent.id, role: agent.role }, res));
    }
    const { chosen, rationale } = this._consensus.resolve(candidates, { strategy: node.data && node.data.strategy });
    this._audited('ConsensusResolved', node.id, chosen ? chosen.agent : null, { rationale, candidates: candidates.length }, correlationId);
    if (!chosen) return { ok: false, error: 'consensus: no winner', agent: null, candidates: candidates.length };
    bb.post({ nodeId: node.id, from: chosen.agent, role: chosen.role, payload: chosen.output });
    return { ok: true, output: chosen.output, confidence: chosen.confidence, agent: chosen.agent, rationale, candidates: candidates.length };
  }

  runs(limit = 20) { return this._runs.slice(0, limit); }

  _emit(ev, payload, cid) { if (this._bus) try { this._bus.emit(ev, payload, cid); } catch (_) {} }
  _audited(action, target, actor, meta, cid, status) {
    this._emit(action, Object.assign({ node: target, agent: actor }, meta), cid);
    if (this._audit && typeof this._audit.append === 'function') {
      try { this._audit.append({ actor: actor || 'orchestrator', action, target: String(target), status: status || 'ok', meta: Object.assign({ correlationId: cid }, meta) }); } catch (_) {}
    }
  }
}

module.exports = { Orchestrator, CAPABILITY_MAP };
