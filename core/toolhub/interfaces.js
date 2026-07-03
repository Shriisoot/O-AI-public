// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem (M22) — Interface Contracts (DIP foundation)
// Spec: _SPEC_ToolEcosystem_M22.md (APPROVED 2026-07-03). Five interlocking
// systems — Tool Library, MCP, VM execution, Co-Work, Knowledge Refresh — every
// stage behind an interface so providers/backends/registries register and are
// selected by capability, NEVER hardcoded (GR7/OCP). O-AI is never coupled to
// GitHub, VirtualBox, a specific MCP server, or a specific execution backend.
// ════════════════════════════════════════════════════════════════════
'use strict';

// ── 1. Universal Tool Library (hybrid registry) ─────────────────────
/** @interface IToolRegistry — hybrid: seed catalog + live discovery + community + installed. */
const IToolRegistry = ['search', 'get', 'list', 'discover'];
/** @interface IToolProvider — a discovery source (Seed/GitHub/GitLab/MCP-registry/Local/…). */
const IToolProvider = ['id', 'search', 'describe'];
/** @interface IToolIndexer — build/maintain the search index over tool metadata. */
const IToolIndexer = ['index', 'indexAll', 'stats'];
/** @interface IToolSearch — semantic/capability/category/tag/fuzzy/NL search + ranking. */
const IToolSearch = ['search'];
/** @interface IToolAnalyzer — auto-analyze a newly discovered tool (caps/lang/risk/…). */
const IToolAnalyzer = ['analyze'];
/** @interface IToolInstaller — import + install from a source, producing a manifest. */
const IToolInstaller = ['import', 'install'];
/** @interface IToolManifest — parse/validate/generate a tool manifest. */
const IToolManifest = ['parse', 'validate', 'generate'];
/** @interface IToolUpdater — check + apply updates via a channel. */
const IToolUpdater = ['checkForUpdate', 'update'];

// ── 2. Guarded execution ────────────────────────────────────────────
/** @interface IToolRunner — the ONLY execution entry point (perm→gov→risk→policy→backend). */
const IToolRunner = ['run', 'cancel', 'status'];
/** @interface IExecutionBackend — where a tool runs (LocalProcess/VM/Docker/Remote/Mock). */
const IExecutionBackend = ['id', 'canRun', 'execute'];
/** @interface IExecutionPolicy — classify risk + decide backend/approval per tool. */
const IExecutionPolicy = ['classify', 'decide'];
/** @interface IVirtualMachineProvider — VM lifecycle + exec + transfer + snapshot (VBox/…). */
const IVirtualMachineProvider = ['id', 'describe', 'start', 'stop', 'snapshot', 'restore', 'exec', 'transfer', 'screenshot', 'status'];

// ── 3. MCP ──────────────────────────────────────────────────────────
/** @interface IMCPProvider — MCP client/server: connect, discover tools, call, lifecycle. */
const IMCPProvider = ['connect', 'disconnect', 'listTools', 'call', 'health'];
/** @interface ITransport — JSON-RPC transport (stdio/HTTP/SSE/Mock). */
const ITransport = ['send', 'close'];

// ── 4. Co-Work ──────────────────────────────────────────────────────
/** @interface ICoWorkEngine — long-running autonomous task loop (planner-driven). */
const ICoWorkEngine = ['start', 'step', 'status', 'interrupt'];

// ── 5. Knowledge Refresh ────────────────────────────────────────────
/** @interface IKnowledgeRefreshProvider — a knowledge source (Docs/APIs/registries/feeds/web). */
const IKnowledgeRefreshProvider = ['id', 'fetch'];

// Required manifest fields (data contract; ManifestBuilder validates against these).
const MANIFEST_FIELDS = ['name', 'version', 'description', 'capabilities', 'permissions', 'runtime', 'categories', 'entryPoints'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = {
  IToolRegistry, IToolProvider, IToolIndexer, IToolSearch, IToolAnalyzer, IToolInstaller, IToolManifest, IToolUpdater,
  IToolRunner, IExecutionBackend, IExecutionPolicy, IVirtualMachineProvider,
  IMCPProvider, ITransport, ICoWorkEngine, IKnowledgeRefreshProvider,
  MANIFEST_FIELDS, assertImplements,
};
