// ════════════════════════════════════════════════════════════════════
// O-AI Developer SDK — Core methods (the stable public face of the seams)
// Spec: Volume 17 Ch11 (core endpoints /planner /agents /memory /tools /rag /...).
// Each method is a THIN, typed adapter over an existing M1–M10 seam — it never
// reimplements logic (GR6). Seams are injected (DI) so this is testable with
// mocks and decoupled from main.js. Registers everything onto an ApiRegistry.
// ════════════════════════════════════════════════════════════════════
'use strict';

const S = (props, required) => ({ type: 'object', properties: props || {}, required: required || [] });
const OBJ = { type: 'object' };

/**
 * Register the v1 core methods. @param {{tools,agents,agentReg,memory,rag,sync}} seams
 */
function registerCoreMethods(registry, seams = {}) {
  const need = (x, name) => { if (!x) throw new Error(name + ' unavailable'); return x; };

  registry.register({
    name: 'system.ping', version: '1.0.0', scopes: [], description: 'Liveness + API version',
    response: S({ ok: { type: 'boolean' }, time: { type: 'integer' }, apiVersion: { type: 'string' } }, ['ok']),
    handler: async (_input, ctx) => ({ ok: true, time: Date.now(), apiVersion: ctx.apiVersion }),
  });

  registry.register({
    name: 'tools.list', version: '1.0.0', scopes: ['tools:read'], description: 'List registered tools',
    response: OBJ, handler: async () => ({ tools: need(seams.tools, 'tools').list() }),
  });

  registry.register({
    name: 'tools.execute', version: '1.0.0', scopes: ['tools:execute'], description: 'Execute a tool',
    request: S({ id: { type: 'string' }, input: { type: 'object' }, permissions: { type: 'array', items: { type: 'string' } } }, ['id']),
    response: OBJ,
    handler: async (i) => need(seams.tools, 'tools').execute(i.id, i.input || {}, { permissions: i.permissions || [], actor: 'api' }),
  });

  registry.register({
    name: 'agents.list', version: '1.0.0', scopes: ['agents:read'], description: 'List registered agents',
    response: OBJ, handler: async () => ({ agents: need(seams.agentReg, 'agents').list() }),
  });

  registry.register({
    name: 'agents.run', version: '1.0.0', scopes: ['agents:run'], description: 'Run a multi-agent plan',
    request: S({ goal: { type: 'string' }, steps: { type: 'array', items: { type: 'object' } }, taskId: { type: 'string' } }),
    response: OBJ,
    handler: async (i) => need(seams.agents, 'agents').run(i.steps || i.goal || [], { taskId: i.taskId }),
  });

  registry.register({
    name: 'memory.search', version: '1.0.0', scopes: ['memory:read'], description: 'Semantic memory retrieval',
    request: S({ query: { type: 'string' }, limit: { type: 'integer' } }, ['query']),
    response: OBJ,
    handler: async (i) => ({ results: need(seams.memory, 'memory').retrieve(i.query, { limit: i.limit || 5 }) }),
  });

  registry.register({
    name: 'rag.query', version: '1.0.0', scopes: ['rag:read'], description: 'Retrieve grounded knowledge',
    request: S({ query: { type: 'string' }, opts: { type: 'object' } }, ['query']),
    response: OBJ,
    handler: async (i) => need(seams.rag, 'rag').query(i.query, i.opts || {}),
  });

  registry.register({
    name: 'sync.status', version: '1.0.0', scopes: ['cloud:read'], description: 'Cloud sync status (read-only)',
    response: OBJ, handler: async () => need(seams.sync, 'sync').status(),
  });

  return registry;
}

module.exports = { registerCoreMethods };
