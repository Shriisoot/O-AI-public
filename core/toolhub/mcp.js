// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — MCP (IMCPProvider + ITransport)
// Spec: _SPEC_ToolEcosystem_M22.md (MCP). Full Model Context Protocol support over
// JSON-RPC 2.0: client + server, tool + capability discovery, lifecycle, health,
// hot-reload. The wire is a TRANSPORT seam — MockTransport (in-process, tests) or
// real stdio/HTTP/SSE transports. Discovered MCP tools register into the hub so
// they become usable from chat, still permission + governance gated.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IMCPProvider, ITransport, assertImplements } = require('./interfaces');

const PROTOCOL_VERSION = '2024-11-05';
function rpc(id, method, params) { return { jsonrpc: '2.0', id, method, params: params || {} }; }
function rpcError(code, message) { return { code, message }; }

// ── MCP server (in-process; a real server would speak over a transport) ──
class McpServer {
  constructor(cfg = {}) { this.name = cfg.name || 'oai-mcp-server'; this.version = cfg.version || '1.0.0'; this._tools = new Map(); (cfg.tools || []).forEach(t => this.registerTool(t)); }
  registerTool(t) { if (!t || !t.name) throw new Error('MCP tool requires a name'); this._tools.set(t.name, { name: t.name, description: t.description || '', inputSchema: t.inputSchema || { type: 'object' }, handler: t.handler || (async () => ({ ok: true })) }); return this; }
  async handle(req) {
    if (!req || req.jsonrpc !== '2.0') return { jsonrpc: '2.0', id: req && req.id, error: rpcError(-32600, 'invalid request') };
    const { id, method, params } = req;
    try {
      if (method === 'initialize') return { jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: this.name, version: this.version } } };
      if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: Array.from(this._tools.values()).map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) } };
      if (method === 'tools/call') { const t = this._tools.get(params && params.name); if (!t) return { jsonrpc: '2.0', id, error: rpcError(-32602, 'unknown tool: ' + (params && params.name)) }; const out = await t.handler((params && params.arguments) || {}); return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }], isError: false } }; }
      if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
      return { jsonrpc: '2.0', id, error: rpcError(-32601, 'method not found: ' + method) };
    } catch (e) { return { jsonrpc: '2.0', id, error: rpcError(-32603, 'internal error: ' + e.message) }; }
  }
}

// ── Transports ──────────────────────────────────────────────────────
class MockTransport { // in-process: routes directly to a server object
  constructor(cfg = {}) { this._server = cfg.server; this._open = true; }
  async send(message) { if (!this._open) throw new Error('transport closed'); return this._server.handle(message); }
  close() { this._open = false; }
}
class HttpTransport { // opt-in: POST JSON-RPC to an endpoint (needs fetch)
  constructor(cfg = {}) { this._url = cfg.url; this._fetch = cfg.fetch || (typeof fetch === 'function' ? fetch : null); this._open = true; }
  async send(message) { if (!this._fetch) throw new Error('no fetch runtime for HTTP transport'); const r = await this._fetch(this._url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) }); if (!r || !r.ok) throw new Error('MCP HTTP ' + (r && r.status)); return r.json(); }
  close() { this._open = false; }
}

// ── MCP client / manager (IMCPProvider) ─────────────────────────────
class McpClient {
  constructor(cfg = {}) { this._conns = new Map(); this._bus = cfg.bus || null; this._audit = cfg.audit || null; this._id = 0; }
  _next() { return ++this._id; }
  async connect(name, transport, opts = {}) {
    assertImplements(transport, ITransport, 'mcp transport');
    const init = await transport.send(rpc(this._next(), 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'O-AI', version: opts.version || '1.0.0' } }));
    if (init.error) return { ok: false, error: init.error.message };
    const conn = { name, transport, serverInfo: init.result.serverInfo, capabilities: init.result.capabilities, tools: [], connectedAt: Date.now(), state: 'connected' };
    this._conns.set(name, conn);
    const list = await this.listTools(name);
    conn.tools = list.tools || [];
    this._emit('mcp:connect', { name, tools: conn.tools.length }); this._log('mcp.connect', { name, server: conn.serverInfo });
    return { ok: true, server: conn.serverInfo, capabilities: conn.capabilities, tools: conn.tools };
  }
  async disconnect(name) { const c = this._conns.get(name); if (!c) return { ok: false, reason: 'not connected' }; try { c.transport.close(); } catch (_) {} c.state = 'disconnected'; this._conns.delete(name); this._emit('mcp:disconnect', { name }); return { ok: true }; }
  async listTools(name) { const c = this._conns.get(name); if (!c) return { ok: false, tools: [], reason: 'not connected' }; const r = await c.transport.send(rpc(this._next(), 'tools/list', {})); if (r.error) return { ok: false, tools: [], error: r.error.message }; return { ok: true, tools: (r.result && r.result.tools) || [] }; }
  async call(name, tool, args = {}) { const c = this._conns.get(name); if (!c) return { ok: false, reason: 'not connected' }; const r = await c.transport.send(rpc(this._next(), 'tools/call', { name: tool, arguments: args })); this._log('mcp.call', { server: name, tool }); if (r.error) return { ok: false, error: r.error.message }; return { ok: !((r.result && r.result.isError)), content: r.result && r.result.content }; }
  async health(name) { if (name) { const c = this._conns.get(name); if (!c) return { ok: false, state: 'disconnected' }; try { const r = await c.transport.send(rpc(this._next(), 'ping', {})); return { ok: !r.error, state: r.error ? 'unhealthy' : 'healthy' }; } catch (_) { return { ok: false, state: 'unreachable' }; } } const out = {}; for (const n of this._conns.keys()) out[n] = await this.health(n); return out; }
  /** Hot-reload: reconnect with a fresh transport, refreshing the tool list. */
  async reload(name, transport) { await this.disconnect(name); return this.connect(name, transport); }
  connections() { return Array.from(this._conns.values()).map(c => ({ name: c.name, server: c.serverInfo, tools: c.tools.length, state: c.state })); }
  allTools() { const out = []; for (const c of this._conns.values()) for (const t of c.tools) out.push({ server: c.name, ...t }); return out; }
  _emit(ev, d) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, d); } catch (_) {} } }
  _log(a, m) { if (this._audit && this._audit.record) { try { this._audit.record({ action: a, meta: m }); } catch (_) {} } }
}

assertImplements(McpClient.prototype, IMCPProvider, 'McpClient');
assertImplements(MockTransport.prototype, ITransport, 'MockTransport');
assertImplements(HttpTransport.prototype, ITransport, 'HttpTransport');
module.exports = { McpServer, McpClient, MockTransport, HttpTransport, PROTOCOL_VERSION, rpc };
