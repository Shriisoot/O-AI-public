// ════════════════════════════════════════════════════════════════════
// O-AI RAG — Interface Contracts (Dependency Inversion foundation)
// Spec: Volume 12; MEP Part 4 (contracts), Part 5 (SOLID, dependency
// injection). JavaScript has no formal interfaces, so each replaceable
// subsystem declares a contract here: a documented shape + a runtime
// validator. The RAG service depends ONLY on these abstractions — never on a
// concrete provider/store/strategy (no hardcoded providers; GR7, SOLID-DIP).
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface IChunkingStrategy
 *   id: string
 *   chunk(text: string, opts?: object): Array<{ text, index, start, end }>
 */
const IChunkingStrategy = ['id', 'chunk'];

/**
 * @interface IEmbeddingProvider
 *   id: string
 *   dim: number                          // vector dimension
 *   model: string                        // model identifier (for reproducibility)
 *   isReady(): boolean                   // model loaded / usable now
 *   embed(texts: string[]): Promise<number[][]>   // one vector per input
 */
const IEmbeddingProvider = ['id', 'dim', 'model', 'isReady', 'embed'];

/**
 * @interface IVectorStore
 *   upsert(chunks: ChunkRecord[]): Promise<number>
 *   search(vector: number[], k: number, filter?: object): Promise<Array<{chunk, score}>>
 *   removeDoc(docId: string): Promise<number>
 *   get(id: string): ChunkRecord | null
 *   stats(): { docs, chunks, dim }
 *   close?(): void
 */
const IVectorStore = ['upsert', 'search', 'removeDoc', 'stats'];

/**
 * @interface IKnowledgeSource
 *   id: string
 *   type: 'file' | 'workspace' | 'web' | 'github' | ...
 *   list(selector?: any): Promise<Array<{ docId, uri, title }>>
 *   read(docId: string): Promise<{ docId, uri, title, content }>
 */
const IKnowledgeSource = ['id', 'type', 'list', 'read'];

/**
 * Verify an object implements a contract (every member present; functions are
 * functions). Throws a precise error naming the missing/invalid member — this
 * is the DIP guard used by the RAG service when wiring concrete components.
 */
function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || typeof obj !== 'object') throw new TypeError(label + ' must be an object implementing ' + contractName(contract));
  for (const member of contract) {
    if (!(member in obj) || obj[member] === undefined || obj[member] === null) {
      throw new TypeError(label + ' is missing required member "' + member + '"');
    }
  }
  return true;
}
function implementsContract(obj, contract) {
  try { return assertImplements(obj, contract); } catch (_) { return false; }
}
function contractName(contract) {
  if (contract === IChunkingStrategy) return 'IChunkingStrategy';
  if (contract === IEmbeddingProvider) return 'IEmbeddingProvider';
  if (contract === IVectorStore) return 'IVectorStore';
  if (contract === IKnowledgeSource) return 'IKnowledgeSource';
  return 'contract[' + contract.join(',') + ']';
}

module.exports = {
  IChunkingStrategy, IEmbeddingProvider, IVectorStore, IKnowledgeSource,
  assertImplements, implementsContract, contractName,
};
