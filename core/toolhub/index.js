// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem (M22) — module barrel + default wiring helper.
// Spec: _SPEC_ToolEcosystem_M22.md. createToolHub() assembles all five systems
// with local-first, safe defaults (Mock execution backend + MockVM; real GitHub/
// GitLab/VirtualBox/process/RAG providers are injectable seams). Nothing runs
// arbitrary code without approval; live discovery + real execution are opt-in.
// ════════════════════════════════════════════════════════════════════
'use strict';
const interfaces = require('./interfaces');
const { SEED } = require('./catalog');
const { ToolAnalyzer } = require('./analyzer');
const providersMod = require('./providers');
const { ToolIndexer, ToolSearch } = require('./search');
const { ManifestBuilder } = require('./manifest');
const { ToolInstaller, ToolUpdater } = require('./installer');
const execMod = require('./execution');
const vmMod = require('./vm');
const mcpMod = require('./mcp');
const { CoWorkEngine } = require('./cowork');
const knowledgeMod = require('./knowledge');
const { ToolHubRegistry } = require('./registry');
const { ToolHubService } = require('./toolhub-service');

function createToolHub(cfg = {}) {
  const audit = cfg.audit, bus = cfg.bus;
  // Tool library
  const analyzer = new ToolAnalyzer();
  const providerRegistry = new providersMod.ToolProviderRegistry();
  providerRegistry.register(new providersMod.SeedProvider());
  if (cfg.github !== false) providerRegistry.register(new providersMod.GitHubProvider({ fetch: cfg.fetch }));
  if (cfg.gitlab) providerRegistry.register(new providersMod.GitLabProvider({ fetch: cfg.fetch }));
  providerRegistry.register(new providersMod.McpRegistryProvider({ fetch: cfg.fetch, servers: cfg.mcpServers || null }));
  providerRegistry.register(new providersMod.LocalToolProvider({ tools: cfg.localTools || [] }));
  const indexer = new ToolIndexer();
  const search = new ToolSearch({ indexer });
  const registry = new ToolHubRegistry({ providerRegistry, indexer, search, analyzer, community: cfg.community, audit, bus });

  // Install / update
  const manifestBuilder = new ManifestBuilder();
  const installer = new ToolInstaller({ analyzer, manifestBuilder, exec: cfg.installExec || null, audit, bus });
  const updater = new ToolUpdater({ fetch: cfg.fetch, exec: cfg.installExec || null, audit });

  // VM
  const vm = new vmMod.VmProviderRegistry();
  vm.register(new vmMod.MockVirtualMachineProvider(), { default: !cfg.vboxExec });
  if (cfg.vboxExec) vm.register(new vmMod.VirtualBoxProvider({ exec: cfg.vboxExec }), { default: true });

  // Guarded execution
  const backends = [new execMod.MockExecutionBackend()];
  if (cfg.processManager) backends.push(new execMod.LocalProcessBackend({ processManager: cfg.processManager }));
  backends.push(new execMod.VmExecutionBackend({ vmProvider: vm.default(), vmName: cfg.vmName || 'oai-sandbox' }));
  const runner = new execMod.ToolRunner({ policy: new execMod.ExecutionPolicy(), backends, permission: cfg.permission, governance: cfg.governance, audit, bus });

  // MCP
  const mcp = new mcpMod.McpClient({ bus, audit });

  // Co-Work — the executor routes commands through the guarded runner.
  const execute = cfg.coworkExecute || (async (task) => {
    const r = await runner.run({ id: 'cowork', name: task.command || task.type, riskHint: task.risk || 'medium', permissions: ['execute'] }, { command: task.command, args: task.args || [] }, { approved: !!task.approved, allowMock: true });
    return { ok: r.status === 'completed', output: r.result && r.result.stdout, error: r.status !== 'completed' ? (r.reason || (r.result && r.result.stderr) || r.status) : null, done: !!task.done };
  });
  const cowork = new CoWorkEngine({ planner: cfg.coworkPlanner || null, execute, audit, bus });

  // Knowledge refresh (skills ≠ knowledge)
  const knowledge = new knowledgeMod.KnowledgeRefreshPipeline({ rag: cfg.rag || null, audit, bus });
  knowledge.register(new knowledgeMod.ToolRegistryKnowledgeProvider({ catalog: () => registry.list() }));
  if (cfg.fetch) { knowledge.register(new knowledgeMod.ReleaseFeedProvider({ fetch: cfg.fetch, feeds: cfg.releaseFeeds || [] })); knowledge.register(new knowledgeMod.DocsProvider({ fetch: cfg.fetch, sources: cfg.docSources || [] })); knowledge.register(new knowledgeMod.ApprovedWebProvider({ fetch: cfg.fetch, approved: cfg.approvedUrls || [] })); }
  if (!cfg.fetch) knowledge.register(new knowledgeMod.MockKnowledgeProvider());

  const service = new ToolHubService({ registry, installer, updater, runner, mcp, vm, cowork, knowledge, permission: cfg.permission, governance: cfg.governance, audit, bus });
  service.providerRegistry = providerRegistry;
  return service;
}

module.exports = Object.assign({}, interfaces, providersMod, execMod, vmMod, mcpMod, knowledgeMod, {
  SEED, ToolAnalyzer, ToolIndexer, ToolSearch, ManifestBuilder, ToolInstaller, ToolUpdater,
  CoWorkEngine, ToolHubRegistry, ToolHubService, createToolHub,
});
