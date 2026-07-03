// ════════════════════════════════════════════════════════════════════
// O-AI Global Memory Manager (M23) — test suite
// Verifies the unified memory: cross-module synchronization (a write in one
// module view is visible in another), subscriptions, namespaced views, snapshot/
// restore, and persistence via load/save.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');
const { GlobalMemory, DEFAULT_NAMESPACES } = require('../core/memory-hub/global-memory');

const suite = createSuite('memory_hub');
suite.run(async (s) => {
  // in-memory persistence backend
  let store = {};
  const load = () => store; const save = (db) => { store = db; };

  const gm = new GlobalMemory({ load, save, debounceMs: 0 });
  s.ok('seeds the default module namespaces', DEFAULT_NAMESPACES.every(ns => gm.namespaces().includes(ns)));

  // ── cross-module synchronization (SAME instance = shared state) ──
  const chat = gm.view('chat'); const agent = gm.view('agent');
  chat.setShared('currentProject', 'oai'); // written via chat's view into shared
  s.eq('a shared write from one module is visible to another', agent.shared().currentProject, 'oai');
  chat.set('lastMessage', 'hello');
  s.eq('namespaced write is isolated to its module', agent.get('lastMessage'), undefined);
  s.eq('but readable via the owning module view', chat.get('lastMessage'), 'hello');

  // ── subscriptions fire on change (the sync mechanism) ──
  let events = 0; let lastEvt = null;
  const unsub = gm.subscribe((e) => { events++; lastEvt = e; });
  gm.set('cowork', 'task', 'build');
  s.ok('subscribers are notified on write', events === 1 && lastEvt.ns === 'cowork' && lastEvt.value === 'build');
  unsub(); gm.set('cowork', 'task2', 'x');
  s.eq('unsubscribe stops notifications', events, 1);

  // ── module view only sees its own + shared changes ──
  let vmSeen = 0; const vm = gm.view('vm'); vm.subscribe(() => vmSeen++);
  gm.set('vm', 'status', 'running'); gm.set('shared', 'theme', 'dark'); gm.set('agent', 'x', 1);
  s.ok('a module view is notified for its ns + shared, not others', vmSeen === 2);

  // ── merge + delete ──
  gm.merge('mcp', { serverA: true, serverB: false });
  s.eq('merge writes multiple keys', gm.get('mcp', 'serverA'), true);
  gm.delete('mcp', 'serverB');
  s.eq('delete removes a key', gm.get('mcp', 'serverB'), undefined);

  // ── persistence: a fresh instance rehydrates the same state ──
  gm.flush();
  const gm2 = new GlobalMemory({ load, save, debounceMs: 0 });
  s.eq('state persists across instances (restart-safe)', gm2.get('shared', 'currentProject'), 'oai');
  s.eq('namespaced values persist too', gm2.get('vm', 'status'), 'running');

  // ── snapshot / restore ──
  const snap = gm2.snapshot();
  gm2.set('shared', 'currentProject', 'changed');
  gm2.restore(snap);
  s.eq('restore reverts to a snapshot', gm2.get('shared', 'currentProject'), 'oai');

  // ── stats ──
  s.ok('stats report keys per namespace', gm2.stats().keys > 0 && typeof gm2.stats().perNamespace.chat === 'number');
});
