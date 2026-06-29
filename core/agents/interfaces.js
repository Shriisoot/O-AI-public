// ════════════════════════════════════════════════════════════════════
// O-AI Multi-Agent — Interface Contracts (DIP foundation)
// Spec: Volume 13; MEP Part 13 (Multi-Agent), Part 5 (SOLID/DIP). Each
// replaceable part declares a contract here; the Orchestrator depends ONLY on
// these abstractions, never on a concrete agent/strategy (no hardcoding; GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface IAgent — a stateless, role-scoped executor. Performs a subtask via
 * ToolRegistry tools/model within a permission scope. It does NOT orchestrate.
 *   id: string
 *   role: string
 *   capabilities: string[]                    // e.g. ['research','web','rag']
 *   permissions?: string[]                    // scope it may use (M5)
 *   handle(task, ctx): Promise<{ ok, output, confidence, artifacts? }>
 */
const IAgent = ['id', 'role', 'capabilities', 'handle'];

/**
 * @interface IConsensusStrategy — resolve competing agent outputs (Vol 13 Ch13).
 *   id: string
 *   resolve(candidates:[{agent,output,confidence}], ctx): { chosen, rationale }
 */
const IConsensusStrategy = ['id', 'resolve'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || typeof obj !== 'object') throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (!(m in obj) || obj[m] === undefined || obj[m] === null) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { IAgent, IConsensusStrategy, assertImplements };
