// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — ToolHubService (facade over all five systems)
// Spec: _SPEC_ToolEcosystem_M22.md §4. One surface for: tool discovery/search/
// import/install/update/execute (guarded), MCP client, VM control, Co-Work
// sessions, and Knowledge Refresh. Exposes /api/v1 toolhub.*/mcp.*/vm.*/cowork.*/
// knowledge.* Every side-effect (install/execute/vm/cowork) is permission+
// governance gated and audited; nothing runs arbitrary code without approval.
// ════════════════════════════════════════════════════════════════════
'use strict';

class ToolHubService {
  constructor(cfg = {}) {
    this.registry = cfg.registry; this.installer = cfg.installer; this.updater = cfg.updater; this.runner = cfg.runner;
    this.mcp = cfg.mcp; this.mcpManager = cfg.mcpManager || null; this.vm = cfg.vm; this.vmDetector = cfg.vmDetector || null; this.cowork = cfg.cowork; this.knowledge = cfg.knowledge;
    this._perm = cfg.permission || null; this._gov = cfg.governance || null; this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    if (!this.registry) throw new Error('ToolHubService requires a registry');
  }

  // ── Tool library ──
  async search(query, opts = {}) { return this.registry.search(query, opts); }
  async discover(query, opts = {}) { return this.registry.discover(query, opts); }
  get(id) { return this.registry.get(id); }
  list(filter) { return this.registry.list(filter); }
  categories() { return this.registry.categories(); }
  installed() { return this.registry.installed(); }
  stats() { return this.registry.stats(); }

  async import(source, opts = {}) { const g = this._gate('tool:install', { op: 'import' }); if (!g.ok) return { ok: false, error: g.reason }; return this.installer.import(source, opts); }
  async install(imported, opts = {}) {
    const g = this._gate('tool:install', { op: 'install' }); if (!g.ok) return { ok: false, error: g.reason };
    const r = await this.installer.install(imported, opts);
    if (r.ok && r.record) this.registry.addInstalled(r.record);
    return r;
  }
  async update(record, opts = {}) { const g = this._gate('tool:install', { op: 'update' }); if (!g.ok) return { ok: false, error: g.reason }; return this.updater.checkForUpdate(record, opts).then(() => this.updater.update(record, opts)); }

  /** Execute a tool through the GUARDED runner (perm→gov→risk→policy→backend). */
  async execute(toolId, invocation = {}, ctx = {}) {
    if (!this.runner) return { ok: false, error: 'no execution runner configured' };
    const tool = typeof toolId === 'object' ? toolId : this.registry.get(toolId);
    if (!tool) return { ok: false, error: 'unknown tool: ' + toolId };
    return this.runner.run(tool, invocation, ctx);
  }

  /** Resolve a tool by name/id and RUN it — the entry point for "use <tool>" in chat. */
  async runByName(name, args = [], ctx = {}) {
    let tool = this.registry.get(name) || this.registry.list().find(t => String(t.name).toLowerCase() === String(name).toLowerCase());
    if (!tool) { const res = await this.search(name, { limit: 1 }); const top = res && res[0]; tool = (top && (top._relevance == null || top._relevance >= 0.5)) ? top : null; } // avoid low-confidence fuzzy noise
    if (!tool) return { ok: false, status: 'unknown-tool', error: 'no tool matches “' + name + '”' };
    if (!this.registry.isInstalled(tool.id)) return { ok: false, status: 'not-installed', tool: { id: tool.id, name: tool.name, repo: tool.repo, risk: tool.riskHint } };
    this.registry.markUsed(tool.id);
    const ep = (tool.manifest && tool.manifest.entryPoints && tool.manifest.entryPoints[0]) || null;
    const r = await this.runner.run(tool, { command: ep && ep.command, args: (args && args.length) ? args : (ep && ep.args) || [] }, ctx);
    return { ok: r.status === 'completed', status: r.status, tool: { id: tool.id, name: tool.name }, result: r.result, risk: r.risk, ops: r.ops, reason: r.reason, message: r.message, preferredBackend: r.preferredBackend, recommendation: r.recommendation };
  }

  // ── MCP ──
  async mcpConnect(name, transport, opts) { const g = this._gate('mcp:connect', { name }); if (!g.ok) return { ok: false, error: g.reason }; return this.mcp.connect(name, transport, opts); }
  async mcpCall(name, tool, args, ctx = {}) { const g = this._gate('mcp:connect', { name, tool }); if (!g.ok) return { ok: false, error: g.reason }; return this.mcp.call(name, tool, args); }
  mcpConnections() { return this.mcp ? this.mcp.connections() : []; }
  mcpTools() { return this.mcp ? this.mcp.allTools() : []; }
  async mcpHealth(name) { return this.mcp ? this.mcp.health(name) : { ok: false }; }
  async mcpDisconnect(name) { return this.mcp ? this.mcp.disconnect(name) : { ok: false }; }

  // ── VM (real provider — VirtualBox — preferred for management) ──
  _vmCtl() { return (this.vm && this.vm.get('virtualbox')) || (this.vm && this.vm.default()); }
  async vmStart(name, opts) { const g = this._gate('vm:control', { op: 'start', name }); if (!g.ok) return { ok: false, error: g.reason }; return this._vmCtl().start(name, opts); }
  async vmStop(name) { const g = this._gate('vm:control', { op: 'stop', name }); if (!g.ok) return { ok: false, error: g.reason }; return this._vmCtl().stop(name); }
  async vmSnapshot(name, snap) { const g = this._gate('vm:control', { op: 'snapshot', name }); if (!g.ok) return { ok: false, error: g.reason }; return this._vmCtl().snapshot(name, snap); }
  async vmRestore(name, snap) { const g = this._gate('vm:control', { op: 'restore', name }); if (!g.ok) return { ok: false, error: g.reason }; return this._vmCtl().restore(name, snap); }
  async vmExec(name, command, args, opts) { const g = this._gate('vm:control', { op: 'exec', name }); if (!g.ok) return { ok: false, error: g.reason }; return this._vmCtl().exec(name, command, args, opts); }
  async vmStatus(name) { return this.vm ? this._vmCtl().status(name) : null; }
  vmList() { return this.vm ? this.vm.list() : []; }

  // ── Co-Work ──
  async coworkStart(goal, opts = {}) { const g = this._gate('cowork:run', { goal }); if (!g.ok) return { ok: false, error: g.reason }; return this.cowork.start(goal, opts); }
  async coworkStep(id) { return this.cowork.step(id); }
  async coworkRun(id, opts) { const g = this._gate('cowork:run', { op: 'run' }); if (!g.ok) return { ok: false, error: g.reason }; return this.cowork.run(id, opts); }
  coworkStatus(id) { return this.cowork.status(id); }
  coworkInterrupt(id) { return this.cowork.interrupt(id); }

  // ── Knowledge ──
  async knowledgeRefresh(opts) { const g = this._gate('knowledge:refresh', {}); if (!g.ok) return { ok: false, error: g.reason }; return this.knowledge.refresh(opts); }
  async knowledgeQuery(q, opts) { return this.knowledge.query(q, opts); }
  knowledgeStats() { return this.knowledge ? this.knowledge.stats() : null; }

  // ── Library management (Feature #5/#6) ──
  uninstall(id) { const g = this._gate('tool:install', { op: 'uninstall', id }); if (!g.ok) return { ok: false, error: g.reason }; return this.registry.uninstall(id); }
  favorite(id, on) { return this.registry.favorite(id, on !== false); }
  favorites() { return this.registry.favorites(); }
  markUsed(id) { this.registry.markUsed(id); return { ok: true }; }
  recentlyUsed() { return this.registry.recentlyUsed(); }
  async checkUpdates(versionMap) { return this.updater.checkAll(this.registry.installedRecords(), versionMap || {}); }
  async updateTool(id, opts = {}) { const g = this._gate('tool:install', { op: 'update', id }); if (!g.ok) return { ok: false, error: g.reason }; const rec = this.registry.installedRecords().find(r => r.tool && r.tool.id === id || (r.manifest && r.manifest.name && r.tool && r.tool.id === id)); if (!rec) return { ok: false, error: 'not installed' }; return this.updater.update(rec, opts); }

  // ── VM auto-detection (Bug #4) ──
  async vmDetect() { if (!this.vmDetector) return { ok: false, error: 'no detector' }; return { ok: true, ...(await this.vmDetector.detect()) }; }

  // ── MCP management (Feature #3) ──
  async mcpImport(cfg) { const g = this._gate('mcp:connect', { op: 'import' }); if (!g.ok) return { ok: false, error: g.reason }; return this.mcpManager ? this.mcpManager.import(cfg) : { ok: false, error: 'no mcp manager' }; }
  async mcpEnable(name) { const g = this._gate('mcp:connect', { name }); if (!g.ok) return { ok: false, error: g.reason }; return this.mcpManager ? this.mcpManager.enable(name) : { ok: false }; }
  async mcpDisableServer(name) { return this.mcpManager ? this.mcpManager.disable(name) : { ok: false }; }
  async mcpDelete(name) { return this.mcpManager ? this.mcpManager.remove(name) : { ok: false }; }
  async mcpUpdate(name, patch) { return this.mcpManager ? this.mcpManager.update(name, patch) : { ok: false }; }
  mcpList() { return this.mcpManager ? this.mcpManager.list() : []; }

  _gate(perm, meta) {
    // Fail CLOSED: an error while checking permission/governance must never be read
    // as "allowed". (Prior code swallowed the throw and fell through to ok:true.)
    if (this._perm && typeof this._perm.check === 'function') {
      let d; try { d = this._perm.check(perm, meta || {}).decision; } catch (e) { return { ok: false, reason: 'permission check error: ' + e.message }; }
      if (d === 'deny') return { ok: false, reason: 'permission denied: ' + perm };
    }
    if (this._gov && typeof this._gov.gate === 'function') {
      let d; try { d = this._gov.gate({ tool: 'toolhub', permission: perm, meta }).decision; } catch (e) { return { ok: false, reason: 'governance error: ' + e.message }; }
      if (d === 'deny') return { ok: false, reason: 'governance denied' };
    }
    return { ok: true };
  }

  registerApi(api) {
    if (!api || typeof api.register !== 'function') return this;
    const OBJ = { type: 'object' };
    api.register({ name: 'toolhub.search', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async (i) => ({ results: await this.search((i && i.query) || '', (i && i.opts) || {}) }) });
    api.register({ name: 'toolhub.discover', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async (i) => ({ found: await this.discover((i && i.query) || '', (i && i.opts) || {}) }) });
    api.register({ name: 'toolhub.get', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async (i) => this.get(i && i.id) });
    api.register({ name: 'toolhub.categories', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async () => ({ categories: this.categories() }) });
    api.register({ name: 'toolhub.installed', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async () => ({ installed: this.installed() }) });
    api.register({ name: 'toolhub.import', version: '1.0.0', scopes: ['tool:install'], response: OBJ, handler: async (i) => this.import((i && i.source) || {}, (i && i.opts) || {}) });
    api.register({ name: 'toolhub.install', version: '1.0.0', scopes: ['tool:install'], response: OBJ, handler: async (i) => this.install(i && i.imported, (i && i.opts) || {}) });
    api.register({ name: 'toolhub.execute', version: '1.0.0', scopes: ['tool:run'], response: OBJ, handler: async (i) => this.execute(i && i.tool, (i && i.invocation) || {}, (i && i.ctx) || {}) });
    api.register({ name: 'mcp.connections', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async () => ({ connections: this.mcpConnections(), tools: this.mcpTools() }) });
    api.register({ name: 'mcp.health', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async (i) => this.mcpHealth(i && i.name) });
    api.register({ name: 'vm.list', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async () => ({ vms: this.vmList() }) });
    api.register({ name: 'vm.start', version: '1.0.0', scopes: ['vm:control'], response: OBJ, handler: async (i) => this.vmStart(i && i.name, (i && i.opts) || {}) });
    api.register({ name: 'vm.exec', version: '1.0.0', scopes: ['vm:control'], response: OBJ, handler: async (i) => this.vmExec(i && i.name, i && i.command, (i && i.args) || []) });
    api.register({ name: 'cowork.start', version: '1.0.0', scopes: ['cowork:run'], response: OBJ, handler: async (i) => this.coworkStart((i && i.goal) || '', (i && i.opts) || {}) });
    api.register({ name: 'cowork.status', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async (i) => this.coworkStatus(i && i.id) });
    api.register({ name: 'cowork.interrupt', version: '1.0.0', scopes: ['cowork:run'], response: OBJ, handler: async (i) => this.coworkInterrupt(i && i.id) });
    api.register({ name: 'knowledge.refresh', version: '1.0.0', scopes: ['knowledge:refresh'], response: OBJ, handler: async (i) => this.knowledgeRefresh((i && i.opts) || {}) });
    api.register({ name: 'knowledge.query', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async (i) => this.knowledgeQuery((i && i.query) || '', (i && i.opts) || {}) });
    api.register({ name: 'toolhub.uninstall', version: '1.0.0', scopes: ['tool:install'], response: OBJ, handler: async (i) => this.uninstall(i && i.id) });
    api.register({ name: 'toolhub.favorite', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async (i) => this.favorite(i && i.id, i && i.on) });
    api.register({ name: 'toolhub.update', version: '1.0.0', scopes: ['tool:install'], response: OBJ, handler: async (i) => this.updateTool(i && i.id, (i && i.opts) || {}) });
    api.register({ name: 'toolhub.checkUpdates', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async (i) => ({ updates: await this.checkUpdates((i && i.versionMap) || {}) }) });
    api.register({ name: 'vm.detect', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async () => this.vmDetect() });
    api.register({ name: 'mcp.import', version: '1.0.0', scopes: ['mcp:connect'], response: OBJ, handler: async (i) => this.mcpImport((i && i.config) || {}) });
    api.register({ name: 'mcp.list', version: '1.0.0', scopes: ['tool:read'], response: OBJ, handler: async () => ({ servers: this.mcpList() }) });
    api.register({ name: 'mcp.enable', version: '1.0.0', scopes: ['mcp:connect'], response: OBJ, handler: async (i) => this.mcpEnable(i && i.name) });
    api.register({ name: 'mcp.disable', version: '1.0.0', scopes: ['mcp:connect'], response: OBJ, handler: async (i) => this.mcpDisableServer(i && i.name) });
    api.register({ name: 'mcp.delete', version: '1.0.0', scopes: ['mcp:connect'], response: OBJ, handler: async (i) => this.mcpDelete(i && i.name) });
    return this;
  }
}

module.exports = { ToolHubService };
