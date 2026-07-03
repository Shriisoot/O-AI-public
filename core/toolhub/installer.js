// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — ToolInstaller (IToolInstaller) + ToolUpdater (IToolUpdater)
// Spec: _SPEC_ToolEcosystem_M22.md (Importing / Installation / Update). One-click
// import from many sources (GitHub/GitLab/ZIP/folder/npm/pip/binary/docker/MCP/
// manifest). The installer PLANS every step (clone→detect-lang→resolve-deps→build→
// gen-manifest→detect-caps+perms→verify→register→update-channel) and only executes
// via an injected `exec` seam AFTER approval — it never silently runs code. Fully
// deterministic + testable in plan mode.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');
const { IToolInstaller, IToolUpdater, assertImplements } = require('./interfaces');

const SOURCE_TYPES = ['github', 'gitlab', 'zip', 'folder', 'npm', 'pip', 'binary', 'docker', 'mcp', 'manifest', 'url'];

class ToolInstaller {
  /** @param {{analyzer, manifestBuilder, exec?:Function, integrity?, audit?, bus?}} cfg */
  constructor(cfg = {}) {
    this._analyzer = cfg.analyzer; this._manifest = cfg.manifestBuilder;
    this._exec = cfg.exec || null; this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    if (!this._analyzer || !this._manifest) throw new Error('ToolInstaller requires analyzer + manifestBuilder');
  }

  /** Import from a source → analyzed tool + generated manifest + install plan (no execution). */
  async import(source = {}, opts = {}) {
    const type = source.type || detectType(source);
    if (!SOURCE_TYPES.includes(type)) return { ok: false, error: 'unsupported source type: ' + type };
    const raw = rawFromSource(type, source);
    const tool = this._analyzer.analyze(raw);
    const plan = buildPlan(type, source, tool);
    const manifest = this._manifest.generate(tool, { command: guessCommand(type, tool, source), version: source.version, updateChannel: source.repo || source.url ? { type: 'git', source: source.repo || source.url, channel: 'stable' } : undefined });
    const val = this._manifest.validate(manifest);
    return { ok: val.ok, type, tool, manifest, plan, valid: val.ok, errors: val.errors, integrity: null, installed: false };
  }

  /**
   * Install a previously-imported tool. Executes the plan ONLY if an exec seam is
   * configured AND opts.execute is set (post-approval); otherwise returns the plan.
   */
  async install(imported, opts = {}) {
    if (!imported || !imported.manifest) return { ok: false, error: 'nothing to install (import first)' };
    this._emit('tool:install:start', { name: imported.manifest.name });
    const steps = [];
    let integrity = null;
    if (this._exec && opts.execute) {
      for (const step of imported.plan) {
        try { const r = await this._exec(step, imported); steps.push({ step: step.name, ok: r && r.ok !== false, detail: r && r.detail }); if (r && r.ok === false) { this._audit && this._audit.record && this._audit.record({ action: 'tool.install.fail', meta: { name: imported.manifest.name, step: step.name } }); return { ok: false, failedStep: step.name, steps, installed: false }; } }
        catch (e) { return { ok: false, failedStep: step.name, error: e.message, steps, installed: false }; }
      }
      integrity = crypto.createHash('sha256').update(JSON.stringify(imported.manifest)).digest('hex');
    }
    const installed = !!(this._exec && opts.execute);
    const record = { name: imported.manifest.name, manifest: imported.manifest, tool: imported.tool, integrity, installed, updateChannel: imported.manifest.updateChannel, installedAt: new Date().toISOString() };
    this._audit && this._audit.record && this._audit.record({ action: installed ? 'tool.install' : 'tool.install.planned', meta: { name: record.name, installed } });
    this._emit('tool:install:end', { name: record.name, installed });
    return { ok: true, installed, steps, integrity, record, plan: imported.plan };
  }
  _emit(ev, d) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, d); } catch (_) {} } }
}

class ToolUpdater {
  constructor(cfg = {}) { this._fetch = cfg.fetch || null; this._exec = cfg.exec || null; this._audit = cfg.audit || null; this._bus = cfg.bus || null; }
  /** Check whether a newer version exists on the tool's update channel. */
  async checkForUpdate(record, opts = {}) {
    const ch = record && record.updateChannel; if (!ch) return { ok: false, reason: 'no update channel' };
    const current = record.manifest && record.manifest.version;
    if (opts.latestVersion) { const avail = opts.latestVersion !== current; if (avail) this._emit('tool:update:available', { name: record.manifest.name, current, latest: opts.latestVersion }); return { ok: true, current, latest: opts.latestVersion, updateAvailable: avail, channel: ch }; }
    if (ch.type === 'manual' || !this._fetch) return { ok: true, updateAvailable: false, current, channel: ch, note: 'manual channel — check upstream' };
    return { ok: true, updateAvailable: false, current, channel: ch };
  }
  /** Check many installed records at once → the ones with updates (for the Updates tab). */
  async checkAll(records = [], versionMap = {}) { const out = []; for (const r of records) { const chk = await this.checkForUpdate(r, { latestVersion: versionMap[r.manifest && r.manifest.name] }); if (chk.updateAvailable) out.push({ name: r.manifest.name, current: chk.current, latest: chk.latest }); } return out; }
  /** Apply an update with checkpoint → apply → verify → ROLLBACK on failure. */
  async update(record, opts = {}) {
    const chk = await this.checkForUpdate(record, opts);
    if (!chk.ok || !chk.updateAvailable) return { ok: true, updated: false, reason: chk.reason || 'up to date' };
    if (!(this._exec && opts.execute)) return { ok: true, updated: false, plan: [{ name: 'checkpoint' }, { name: 'pull', channel: record.updateChannel }, { name: 'rebuild' }, { name: 'verify' }, { name: 'rollback-on-failure' }], note: 'plan only — approve to apply' };
    const checkpoint = { version: chk.current, manifest: JSON.parse(JSON.stringify(record.manifest || {})) }; // for rollback
    try {
      const r = await this._exec({ name: 'update', record, to: chk.latest });
      const verified = await this._exec({ name: 'verify', record, to: chk.latest });
      if (r && r.ok === false || (verified && verified.ok === false)) throw new Error('post-update verification failed');
      if (record.manifest) record.manifest.version = chk.latest;
      this._audit && this._audit.record && this._audit.record({ action: 'tool.update', meta: { name: record.manifest.name, from: chk.current, to: chk.latest } });
      this._emit('tool:updated', { name: record.manifest.name, version: chk.latest });
      return { ok: true, updated: true, version: chk.latest, from: checkpoint.version };
    } catch (e) {
      try { await this._exec({ name: 'rollback', record, to: checkpoint.version }); if (record.manifest) record.manifest.version = checkpoint.version; } catch (_) {}
      this._audit && this._audit.record && this._audit.record({ action: 'tool.update.rollback', meta: { name: record.manifest && record.manifest.name, error: e.message } });
      this._emit('tool:update:failed', { name: record.manifest && record.manifest.name, error: e.message, rolledBackTo: checkpoint.version });
      return { ok: false, updated: false, error: e.message, rolledBackTo: checkpoint.version };
    }
  }
  _emit(ev, d) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, d); } catch (_) {} } }
}

function detectType(s) { if (s.manifest) return 'manifest'; if (s.url && /github\.com/.test(s.url)) return 'github'; if (s.url && /gitlab\.com/.test(s.url)) return 'gitlab'; if (s.path) return 'folder'; if (s.url) return 'url'; return 'manifest'; }
function rawFromSource(type, s) {
  if (type === 'manifest' && s.manifest) return { ...s.manifest, provider: 'imported' };
  const name = s.name || (s.url ? s.url.split('/').filter(Boolean).pop().replace(/\.git$/, '') : (s.path ? s.path.split(/[\\/]/).pop() : 'tool'));
  return { provider: 'imported', name, description: s.description || '', language: s.language || 'unknown', repo: s.repo || s.url || null, homepage: s.homepage || null, license: s.license || 'unknown', topics: s.topics || [], stars: s.stars || 0, mcp: type === 'mcp' };
}
function buildPlan(type, source, tool) {
  const p = [];
  if (type === 'github' || type === 'gitlab' || type === 'url') p.push({ name: 'clone', detail: source.url || source.repo });
  if (type === 'zip') p.push({ name: 'extract', detail: source.path });
  if (type === 'folder') p.push({ name: 'link', detail: source.path });
  p.push({ name: 'detect-language', detail: tool.language });
  p.push({ name: 'resolve-dependencies', detail: (tool.dependencies || []).join(', ') || 'none' });
  if (tool.installComplexity === 'high') p.push({ name: 'build', detail: 'compile from source' });
  if (type === 'npm') p.push({ name: 'npm-install', detail: source.name });
  if (type === 'pip') p.push({ name: 'pip-install', detail: source.name });
  if (type === 'docker') p.push({ name: 'docker-pull', detail: source.image || source.name });
  p.push({ name: 'generate-manifest' }, { name: 'detect-capabilities' }, { name: 'derive-permissions' }, { name: 'verify-integrity' }, { name: 'register' }, { name: 'create-update-channel' });
  return p;
}
function guessCommand(type, tool, source) {
  if (source.command) return source.command;
  const id = tool.id || (tool.name || '').toLowerCase();
  if (tool.runtime === 'python') return id; if (tool.runtime === 'node') return id; if (type === 'docker') return 'docker'; return id;
}

assertImplements(ToolInstaller.prototype, IToolInstaller, 'ToolInstaller');
assertImplements(ToolUpdater.prototype, IToolUpdater, 'ToolUpdater');
module.exports = { ToolInstaller, ToolUpdater, SOURCE_TYPES };
