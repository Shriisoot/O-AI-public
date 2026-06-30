// ════════════════════════════════════════════════════════════════════
// O-AI Plugin & Extension Ecosystem (Vol 14) — unit + integration + bench
// Covers: manifest validate/semver, PluginRegistry, IntegrityVerifier,
// InProcessSandbox (timeout/budget), PluginHost gateway (least-privilege +
// hot-unload), and the full PluginManager lifecycle wiring real Tool/Agent/
// Source registries (tools+agents+RAG sources per the V1 sign-off).
// Run: node test/plugins_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { parseManifest, validateManifest, satisfies } = require('../core/plugins/manifest');
const { PluginRegistry } = require('../core/plugins/plugin-registry');
const { PluginHost, permCategory, eventPermission } = require('../core/plugins/host-api');
const { InProcessSandbox, IntegrityVerifier, computeIntegrity } = require('../core/plugins/sandbox');
const { PluginManager } = require('../core/plugins/plugin-manager');

const { ToolRegistry } = require('../core/tool-registry');
const { AgentRegistry } = require('../core/agents/agent-registry');
const { SourceRegistry } = require('../core/rag/sources');
const { EventBus } = require('../core/event-bus');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }

function validManifest(over = {}) {
  return Object.assign({ id: 'com.acme.weather', name: 'Weather', version: '1.2.0', author: 'Acme', entry: 'entry.js', apiVersion: '1.x', permissions: ['network'], capabilities: ['tool:forecast'] }, over);
}
// A sample plugin module: contributes a tool, plus optional initialize/shutdown.
function makeWeatherPlugin() {
  return {
    initialized: false, shutdownCalled: false,
    register(host) { this._toolId = host.registerTool({ name: 'forecast', permissions: ['network'], run: async (input) => ('sunny in ' + (input.city || '?')) }); },
    initialize() { this.initialized = true; },
    shutdown() { this.shutdownCalled = true; },
  };
}

createSuite('plugins').run(async (s) => {
  // ════════════════ Manifest + semver ════════════════
  {
    s.ok('manifest: parse from JSON string', parseManifest(JSON.stringify(validManifest())).id === 'com.acme.weather');
    s.ok('manifest: valid passes', validateManifest(parseManifest(validManifest()), { hostApiVersion: '1.4.0' }).ok);
    s.ok('manifest: missing entry rejected', !validateManifest(parseManifest(validManifest({ entry: undefined })), {}).ok);
    s.ok('manifest: invalid version rejected', !validateManifest(parseManifest(validManifest({ version: 'banana' })), {}).ok);
    s.ok('manifest: unknown permission rejected', !validateManifest(parseManifest(validManifest({ permissions: ['mindcontrol'] })), {}).ok);
    s.ok('manifest: permission not allowed by host rejected', !validateManifest(parseManifest(validManifest({ permissions: ['system'] })), { allowedPermissions: ['network'] }).ok);
    s.ok('manifest: empty permissions array is allowed', validateManifest(parseManifest(validManifest({ permissions: [] })), {}).ok);
    s.ok('manifest: incompatible apiVersion rejected', !validateManifest(parseManifest(validManifest({ apiVersion: '2.x' })), { hostApiVersion: '1.4.0' }).ok);

    s.ok('semver: 1.x matches 1.4.0', satisfies('1.4.0', '1.x'));
    s.ok('semver: 1.2.x matches 1.2.9', satisfies('1.2.9', '1.2.x'));
    s.ok('semver: 1.2.x rejects 1.3.0', !satisfies('1.3.0', '1.2.x'));
    s.ok('semver: * matches anything', satisfies('9.9.9', '*'));
    s.ok('semver: >=1.0.0 matches 1.4.0', satisfies('1.4.0', '>=1.0.0'));
    s.ok('semver: <2.0.0 rejects 2.0.0', !satisfies('2.0.0', '<2.0.0'));
    s.ok('semver: exact 1.2.0 matches', satisfies('1.2.0', '1.2.0') && !satisfies('1.2.1', '1.2.0'));
  }

  // ════════════════ PluginRegistry ════════════════
  {
    const reg = new PluginRegistry();
    const rec = reg.add({ id: 'p1', manifest: validManifest({ id: 'p1', capabilities: ['tool:x'] }), grantedPermissions: ['network'] });
    s.ok('registry: add + state installed', rec.state === 'installed' && reg.has('p1'));
    s.throws('registry: duplicate add throws', () => reg.add({ id: 'p1', manifest: validManifest({ id: 'p1' }) }));
    s.throws('registry: invalid state throws', () => reg.setState('p1', 'bogus'));
    reg.setState('p1', 'enabled');
    s.eq('registry: discover by capability (enabled)', reg.discover('tool:x').map(r => r.id), ['p1']);
    s.eq('registry: discover excludes disabled', (reg.setState('p1', 'disabled'), reg.discover('tool:x')).length, 0);
    reg.record('p1', { ok: false, ms: 20, error: 'boom' });
    s.ok('registry: health tracks failure', reg.health('p1').failureRate === 1 && reg.health('p1').lastError === 'boom');
    s.ok('registry: list shape', reg.list()[0].id === 'p1' && reg.list()[0].name === 'Weather');
  }

  // ════════════════ IntegrityVerifier ════════════════
  {
    const v = new IntegrityVerifier();
    s.ok('integrity: deterministic hash', computeIntegrity('CODE') === computeIntegrity('CODE'));
    const integ = computeIntegrity('CODE');
    s.ok('integrity: verify match', v.verify({ integrity: integ }, 'CODE').ok === true);
    const bad = v.verify({ integrity: integ }, 'TAMPERED');
    s.ok('integrity: detects tamper', bad.ok === false && bad.trust === 'tampered');
    s.ok('integrity: no hash allowed in V1 (unverified)', v.verify({}, 'CODE').ok === true);
    s.ok('integrity: requireIntegrity rejects missing hash', new IntegrityVerifier({ requireIntegrity: true }).verify({}, 'CODE').ok === false);
  }

  // ════════════════ InProcessSandbox ════════════════
  {
    const sb = new InProcessSandbox({ callTimeoutMs: 50, callBudget: 2 });
    let registered = false;
    const fakeHost = { pluginId: 't', registerTool() { registered = true; } };
    const plugin = { register(h) { h.registerTool({}); }, echo(x) { return x; }, slow: async () => { await sleep(200); return 1; } };
    const inst = await sb.load(plugin, fakeHost);
    s.ok('sandbox: load calls register(host)', registered === true);
    s.ok('sandbox: call runs method', (await inst.call('echo', 42)) === 42);
    await inst.call('echo', 1); // 2nd call (budget=2 used: register doesn't count, echo x2)
    await asyncThrows(s, 'sandbox: call budget enforced', () => inst.call('echo', 1));
    const sb2 = new InProcessSandbox({ callTimeoutMs: 20, callBudget: 99 });
    const inst2 = await sb2.load({ register() {}, slow: async () => { await sleep(200); return 1; } }, { pluginId: 't2' });
    await asyncThrows(s, 'sandbox: per-call timeout enforced', () => inst2.call('slow'));
    const p3 = { register() {}, shutdown() { this.bye = true; } };
    const inst3 = await new InProcessSandbox().load(p3, { pluginId: 't3' });
    await new InProcessSandbox().dispose(inst3);
    s.ok('sandbox: dispose calls shutdown', p3.bye === true);
  }

  // ════════════════ permission mappers ════════════════
  {
    s.ok('perm: filesystem→file', permCategory('filesystem:write') === 'file');
    s.ok('perm: network→network', permCategory('network') === 'network');
    s.ok('perm: rag:read→memory', permCategory('rag:read') === 'memory');
    s.ok('perm: unknown→system (restrictive)', permCategory('whatever') === 'system');
    s.ok('event: BrowserX needs browser', eventPermission('BrowserTabOpened') === 'browser');
    s.ok('event: general event ungated', eventPermission('ToolFinished') === null);
  }

  // ════════════════ PluginHost gateway (least-privilege + hot-unload) ════════════════
  {
    const tools = new ToolRegistry(); const agents = new AgentRegistry(); const sources = new SourceRegistry(); const bus = new EventBus();
    const kvStore = new Map();
    const host = new PluginHost({ pluginId: 'com.acme.weather', permissions: ['network', 'memory'], tools, agents, sources, bus, kv: { get: (k) => kvStore.has(k) ? kvStore.get(k) : null, set: (k, v) => kvStore.set(k, v) } });

    const tid = host.registerTool({ name: 'forecast', permissions: ['network'], run: async () => 'ok' });
    s.ok('host: registerTool namespaces id', tid === 'plugin:com.acme.weather:forecast' && tools.has(tid));
    s.throws('host: registerTool beyond grant rejected (least privilege)', () => host.registerTool({ name: 'rm', permissions: ['filesystem'], run: () => {} }));

    const ex = await host.execute(tid, {});
    s.ok('host: execute granted tool runs', ex.ok === true && ex.result === 'ok');
    // a tool needing a permission the plugin lacks → host denies before the registry.
    tools.register({ id: 'danger', permissions: ['filesystem'], run: async () => 'nope' });
    await asyncThrows(s, 'host: execute denies ungranted-permission tool', () => host.execute('danger', {}));

    // event subscriptions filtered by permission
    let gotGeneral = 0; host.subscribe('ToolFinished', () => { gotGeneral++; });
    bus.emit('ToolFinished', {}); s.ok('host: subscribe to general event works', gotGeneral === 1);
    s.throws('host: subscribe to Desktop event denied without desktop perm', () => host.subscribe('DesktopClicked', () => {}));

    // agent + source contributions
    const aid = host.registerAgent({ role: 'translator', capabilities: ['translate'], permissions: ['network'], handle: async () => ({ ok: true, output: 'hola', confidence: 0.8 }) });
    s.ok('host: registerAgent into AgentRegistry', agents.has(aid) && agents.select('translate').id === aid);
    const sid = host.registerSource({ id: 'feed', type: 'plugin', list: async () => [{ docId: 'a' }], read: async (d) => ({ docId: d, content: 'x' }) });
    s.ok('host: registerSource into SourceRegistry', sources.has(sid));

    // memory facet — gated + namespaced
    host.memory.set('city', 'NYC');
    s.ok('host: memory set/get namespaced', host.memory.get('city') === 'NYC' && kvStore.has('plugin:com.acme.weather:city'));
    const noMem = new PluginHost({ pluginId: 'x', permissions: ['network'], tools: new ToolRegistry(), bus: new EventBus() });
    s.throws('host: memory denied without memory perm', () => noMem.memory.set('k', 1));

    // dispose reverses EVERYTHING (hot-unload)
    let afterDispose = 0; const off = host.subscribe('Custom', () => { afterDispose++; });
    host.dispose();
    bus.emit('Custom', {});
    s.ok('host: dispose unregisters tool', !tools.has(tid));
    s.ok('host: dispose unregisters agent', !agents.has(aid));
    s.ok('host: dispose unregisters source', !sources.has(sid));
    s.ok('host: dispose removes subscriptions', afterDispose === 0);
    s.throws('host: use after dispose throws', () => host.registerTool({ name: 'y', run: () => {} }));
  }

  // ════════════════ PluginManager — full lifecycle (integration) ════════════════
  {
    const tools = new ToolRegistry(); const agents = new AgentRegistry(); const sources = new SourceRegistry();
    const bus = new EventBus(); const kvStore = new Map();
    const hostFactory = (pluginId, grant) => new PluginHost({ pluginId, permissions: grant, tools, agents, sources, bus, kv: { get: (k) => kvStore.get(k), set: (k, v) => kvStore.set(k, v) } });
    const phases = []; bus.on('PluginLifecycle', (e) => phases.push(e.payload.phase));

    const mgr = new PluginManager({ registry: new PluginRegistry({ bus }), sandbox: new InProcessSandbox(), verifier: new IntegrityVerifier(), bus, hostFactory, apiVersion: '1.4.0' });

    // install (with integrity recorded from bytes)
    const plugin = makeWeatherPlugin();
    const ins = mgr.install({ manifest: validManifest(), module: plugin, bytes: 'PLUGIN-CODE' }, { grant: ['network'] });
    s.ok('manager: install → installed + trust verified', ins.ok && ins.state === 'installed' && ins.trust === 'verified');
    s.ok('manager: list shows installed plugin', mgr.list()[0].id === 'com.acme.weather');

    // invalid manifest rejected
    await asyncThrows(s, 'manager: install rejects invalid manifest', async () => mgr.install({ manifest: validManifest({ id: 'other', version: 'bad' }), module: {} }));
    // tamper → install trust gate rejects
    await asyncThrows(s, 'manager: install rejects bad integrity (tamper)', async () => mgr.install({ manifest: validManifest({ id: 'com.evil', integrity: 'sha-djb2:deadbeef' }), module: {}, bytes: 'REAL' }));

    // enable → wires contributions + runs initialize()
    const en = await mgr.enable('com.acme.weather');
    s.ok('manager: enable ok + contributions wired', en.ok && en.contributions.tools.length === 1);
    s.ok('manager: enable ran initialize()', plugin.initialized === true);
    const ptool = 'plugin:com.acme.weather:forecast';
    s.ok('manager: plugin tool registered in ToolRegistry', tools.has(ptool));
    const r = await tools.execute(ptool, { city: 'Paris' }, { permissions: ['network'] });
    s.ok('manager: plugin tool callable end-to-end', r.ok && r.result === 'sunny in Paris');

    // disable → hot-unload (tool gone) + shutdown()
    await mgr.disable('com.acme.weather');
    s.ok('manager: disable removes plugin tool (hot-unload)', !tools.has(ptool));
    s.ok('manager: disable ran shutdown()', plugin.shutdownCalled === true);

    // update while ENABLED → hot reload at the new version
    await mgr.enable('com.acme.weather');
    const up = await mgr.update('com.acme.weather', { manifest: validManifest({ version: '1.3.0' }), module: makeWeatherPlugin(), bytes: 'V2' }, { grant: ['network'] });
    s.ok('manager: update re-enables at new version', up.ok && up.state === 'enabled');
    s.ok('manager: updated tool present again', tools.has(ptool));

    // uninstall → gone
    await mgr.uninstall('com.acme.weather');
    s.ok('manager: uninstall removes plugin', mgr.list().length === 0 && !tools.has(ptool));
    s.ok('manager: lifecycle events emitted', ['install', 'enable', 'disable', 'update', 'uninstall'].every(p => phases.includes(p)));
  }

  // ════════════════ Agent-contributing plugin (M8 reuse) ════════════════
  {
    const tools = new ToolRegistry(); const agents = new AgentRegistry(); const bus = new EventBus();
    const hostFactory = (pluginId, grant) => new PluginHost({ pluginId, permissions: grant, tools, agents, bus });
    const mgr = new PluginManager({ registry: new PluginRegistry(), sandbox: new InProcessSandbox(), hostFactory, apiVersion: '1.0.0' });
    const agentPlugin = { register(host) { host.registerAgent({ role: 'translator', capabilities: ['translate'], permissions: ['network'], handle: async () => ({ ok: true, output: 'bonjour', confidence: 0.9 }) }); } };
    mgr.install({ manifest: validManifest({ id: 'com.acme.translate', apiVersion: '*', capabilities: ['agent:translate'] }), module: agentPlugin }, { grant: ['network'] });
    await mgr.enable('com.acme.translate');
    const picked = agents.select('translate');
    s.ok('manager: plugin contributes a selectable agent', !!picked && (await picked.handle({}, {})).output === 'bonjour');
    await mgr.disable('com.acme.translate');
    s.ok('manager: disabling plugin removes its agent', agents.select('translate') === null);
  }

  // ════════════════ Benchmark — install+enable+disable throughput ════════════════
  {
    const tools = new ToolRegistry(); const bus = new EventBus();
    const hostFactory = (pluginId, grant) => new PluginHost({ pluginId, permissions: grant, tools, bus });
    const mgr = new PluginManager({ registry: new PluginRegistry(), sandbox: new InProcessSandbox(), verifier: new IntegrityVerifier(), hostFactory, apiVersion: '1.0.0' });
    const N = 50;
    const t0 = Date.now();
    for (let i = 0; i < N; i++) {
      const id = 'com.bench.p' + i;
      mgr.install({ manifest: validManifest({ id, apiVersion: '*', capabilities: ['tool:f'] }), module: makeWeatherPlugin(), bytes: 'b' + i }, { grant: ['network'] });
      await mgr.enable(id);
    }
    const ms = Date.now() - t0;
    console.log('   ⏱  bench: install+enable ' + N + ' plugins in ' + ms + 'ms (' + (ms / N).toFixed(2) + 'ms/plugin)');
    s.ok('bench: all plugins enabled', mgr.list().filter(p => p.state === 'enabled').length === N);
    s.ok('bench: lifecycle overhead within budget (<5ms/plugin)', (ms / N) < 5);
  }
});
