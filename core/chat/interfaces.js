// ════════════════════════════════════════════════════════════════════
// O-AI Chat — Interface Contracts (DIP foundation)
// Spec: Volume 3 Ch1 ("the chat layer is an interface to the Core Engine, not the
// intelligence itself"); MEP Part 5 (SOLID/DIP). Chat is orchestration — it
// depends ONLY on these abstractions: the model (IModelProvider), prompt assembly
// (IContextManager), search (IChatSearch). Providers are pluggable (GR7, OCP).
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface IModelProvider — a model the ModelRouter can route to (Ch8).
 *   id: string
 *   capabilities: string[]            // chat|coding|reasoning|vision|embeddings|stt|tts
 *   contextWindow?: number; online?: bool; costPer1k?: number; avgLatencyMs?: number
 *   generate(prompt, opts): Promise<{ text, ... }>
 *   stream?(prompt, opts, onToken): Promise<{ text }>
 */
const IModelProvider = ['id', 'capabilities', 'generate'];

/**
 * @interface IContextManager — the ONLY component that assembles prompts (Ch3/Ch10/
 * Ch11). Token-budgeted, priority-ranked, deterministic, provider-independent.
 *   assemble(inputs, opts): { prompt, included, dropped, summarized, tokens }
 */
const IContextManager = ['assemble'];

/**
 * @interface IChatSearch — hybrid full-text + semantic search (Ch13).
 *   index(message): void
 *   query(text, opts): { results:[{ id, score, highlights }] }
 */
const IChatSearch = ['index', 'query'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { IModelProvider, IContextManager, IChatSearch, assertImplements };
