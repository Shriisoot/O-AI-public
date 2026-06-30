// ════════════════════════════════════════════════════════════════════
// O-AI Plugins — PluginHost (the "official API" / API gateway)
// Spec: Volume 14 Ch2/Ch7/Ch9/Ch12/Ch13. This is the ONLY surface a plugin may
// touch (Ch2 "plugins communicate only through official APIs"; Ch9 no direct
// plugin↔plugin). Every call is permission-filtered (Ch7/Ch12) and least-
// privilege: a plugin can register/invoke only within its GRANTED permissions.
// Every registration is tracked so disable() reverses it cleanly (hot-unload).
// ════════════════════════════════════════════════════════════════════
'use strict';

// Map a tool/agent permission (M5 vocab) → a plugin permission category (Ch7
// vocab: file/network/browser/desktop/memory/system). Anything unmapped is
// treated as 'system' (most restrictive — must be explicitly granted).
function permCategory(p) {
  p = String(p || '').toLowerCase();
  if (p === 'network' || p.startsWith('net')) return 'network';
  if (p.startsWith('filesystem') || p === 'fs' || p === 'file') return 'file';
  if (p.startsWith('browser')) return 'browser';
  if (p.startsWith('desktop') || p === 'shell' || p === 'terminal') return 'desktop';
  if (p.startsWith('rag') || p === 'memory') return 'memory';
  if (p === 'system') return 'system';
  return 'system';
}
// Event name → required plugin permission (Ch12). Planner/Tool/Task/Model events
// are general observability (no special grant); device events are gated.
function eventPermission(type) {
  type = String(type || '');
  if (/^Browser/i.test(type)) return 'browser';
  if (/^Desktop/i.test(type)) return 'desktop';
  if (/^Memory/i.test(type)) return 'memory';
  return null; // general events
}

class PluginHost {
  /**
   * @param {{pluginId, permissions:string[], tools, agents?, sources?, bus, kv?, logger?, apiVersion?}} cfg
   *   permissions = the GRANTED subset (Ch7 categories). tools = ToolRegistry,
   *   agents = AgentRegistry, sources = SourceRegistry (all DI), bus = EventBus,
   *   kv = { get(key), set(key,value) } persistence adapter.
   */
  constructor(cfg = {}) {
    if (!cfg.pluginId) throw new Error('PluginHost requires pluginId');
    this.pluginId = cfg.pluginId;
    this.apiVersion = cfg.apiVersion || '1.0.0';
    this._perms = new Set(cfg.permissions || []);
    this._tools = cfg.tools || null;
    this._agents = cfg.agents || null;
    this._sources = cfg.sources || null;     // may be a SourceRegistry or a () => registry
    this._bus = cfg.bus || null;
    this._kv = cfg.kv || null;
    this._logger = cfg.logger || null;
    // reversal tracking (Ch4 hot-unload)
    this._tools_ids = []; this._agent_ids = []; this._source_ids = []; this._unsubs = [];
    this._disposed = false;
    // namespaced KV fallback when no adapter injected
    this._memFallback = new Map();
    // public, permission-filtered memory facet
    this.memory = {
      get: (key) => { this._require('memory'); return this._kvGet(this._ns(key)); },
      set: (key, value) => { this._require('memory'); return this._kvSet(this._ns(key), value); },
    };
  }

  // ── internal guards ──
  _alive() { if (this._disposed) throw new Error('plugin host disposed: ' + this.pluginId); }
  _require(category) {
    this._alive();
    if (!this._perms.has(category)) throw new Error('permission denied: plugin "' + this.pluginId + '" lacks "' + category + '"');
  }
  _requireAll(perms) {
    for (const p of (perms || [])) this._require(permCategory(p));
  }
  _ns(name) { return 'plugin:' + this.pluginId + ':' + name; }
  _kvGet(k) { return this._kv ? this._kv.get(k) : (this._memFallback.has(k) ? this._memFallback.get(k) : null); }
  _kvSet(k, v) { if (this._kv) this._kv.set(k, v); else this._memFallback.set(k, v); return v; }

  // ── contributions (Ch2/Ch11) ──
  /** Register a tool. Capped to the plugin's grants; namespaced plugin:<id>:<name>. */
  registerTool(def) {
    this._alive();
    if (!this._tools) throw new Error('host: tools unavailable');
    if (!def || !def.name || typeof def.run !== 'function') throw new Error('registerTool: requires { name, run }');
    this._requireAll(def.permissions); // least privilege — cannot declare beyond grant
    const id = this._ns(def.name);
    this._tools.register({
      id, name: def.name, description: def.description || '', permissions: (def.permissions || []).slice(),
      validate: def.validate, timeoutMs: def.timeoutMs,
      run: def.run, // ToolRegistry passes (input, ctx); plugin sees no ambient host
      plugin: this.pluginId,
    });
    this._tools_ids.push(id);
    return id;
  }

  /** Register an agent (M8 IAgent). Capabilities/permissions capped to grant. */
  registerAgent(def) {
    this._alive();
    if (!this._agents) throw new Error('host: agents unavailable');
    if (!def || !def.role || typeof def.handle !== 'function') throw new Error('registerAgent: requires { role, handle }');
    this._requireAll(def.permissions);
    const id = this._ns(def.id || def.role);
    this._agents.register({
      id, role: def.role, capabilities: (def.capabilities || []).slice(),
      permissions: (def.permissions || []).slice(), handle: def.handle, plugin: this.pluginId,
    });
    this._agent_ids.push(id);
    return id;
  }

  /** Register a RAG knowledge source (M7 IKnowledgeSource). Requires 'memory'. */
  registerSource(src) {
    this._require('memory');
    const reg = typeof this._sources === 'function' ? this._sources() : this._sources;
    if (!reg) throw new Error('host: knowledge sources unavailable');
    if (!src || !src.id || typeof src.list !== 'function' || typeof src.read !== 'function') throw new Error('registerSource: requires IKnowledgeSource { id, list, read }');
    const id = this._ns(src.id);
    reg.register(Object.assign(Object.create(Object.getPrototypeOf(src)), src, { id, type: src.type || 'plugin', plugin: this.pluginId }));
    this._source_ids.push(id);
    return id;
  }

  // ── actions (Ch9) ──
  /** Invoke a tool. Least-privilege: the target's declared perms must be granted. */
  async execute(toolId, input = {}) {
    if (this._disposed) throw new Error('plugin host disposed: ' + this.pluginId);
    if (!this._tools) throw new Error('host: tools unavailable');
    const tool = this._tools.get(toolId);
    if (!tool) return { ok: false, error: 'unknown tool: ' + toolId };
    this._requireAll(tool.permissions); // plugin may only call tools within its grant
    return this._tools.execute(toolId, input, {
      actor: 'plugin:' + this.pluginId, permissions: (tool.permissions || []).slice(), plugin: this.pluginId,
    });
  }

  /** Subscribe to an event, filtered by permission (Ch12). Returns unsubscribe. */
  subscribe(eventType, handler) {
    if (this._disposed) throw new Error('plugin host disposed: ' + this.pluginId);
    if (!this._bus) throw new Error('host: bus unavailable');
    if (typeof handler !== 'function') throw new TypeError('subscribe: handler must be a function');
    const need = eventPermission(eventType);
    if (need) this._require(need);
    // Plugin handlers are isolated — a throwing handler never breaks the bus.
    const off = this._bus.on(eventType, (evt) => { try { handler(evt); } catch (e) { this.log('handler error:', e && e.message); } });
    this._unsubs.push(off);
    return off;
  }

  log(...args) { if (this._logger) try { this._logger('[plugin:' + this.pluginId + ']', ...args); } catch (_) {} }

  /** Reverse every registration + subscription (Ch4 disable / hot-unload). */
  dispose() {
    if (this._disposed) return;
    for (const id of this._tools_ids) try { this._tools && this._tools.unregister(id); } catch (_) {}
    for (const id of this._agent_ids) try { this._agents && this._agents.unregister(id); } catch (_) {}
    const reg = typeof this._sources === 'function' ? this._sources() : this._sources;
    for (const id of this._source_ids) try { reg && reg.unregister && reg.unregister(id); } catch (_) {}
    for (const off of this._unsubs) try { off(); } catch (_) {}
    this._tools_ids = []; this._agent_ids = []; this._source_ids = []; this._unsubs = [];
    this._disposed = true;
  }

  /** Snapshot of what this plugin contributed (observability). */
  contributions() { return { tools: this._tools_ids.slice(), agents: this._agent_ids.slice(), sources: this._source_ids.slice(), subscriptions: this._unsubs.length }; }
}

module.exports = { PluginHost, permCategory, eventPermission };
