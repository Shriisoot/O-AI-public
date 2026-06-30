// ════════════════════════════════════════════════════════════════════
// O-AI Desktop Automation Framework (Vol 9) — unit + integration + bench
// Covers: OS abstraction, mock driver, workspace sandbox (path-jail / traversal /
// symlink / limits / cleanup), window manager, input controller, NodeFileSystem +
// guarded FileSystemAutomation, NodeProcessManager (PIDs/output/timeout), the Ch16
// recovery ladder, and the DesktopService + planner tools.
// Run: node test/desktop_fw_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const path = require('path');
const { createSuite } = require('./framework');

const { OsAbstraction, detectPlatform } = require('../core/desktop/os-layer');
const { MockDesktopDriver } = require('../core/desktop/driver');
const { WorkspaceSandbox } = require('../core/desktop/sandbox');
const { WindowManager } = require('../core/desktop/window-manager');
const { InputController } = require('../core/desktop/input-controller');
const { NodeFileSystem, FileSystemAutomation } = require('../core/desktop/filesystem');
const { NodeProcessManager } = require('../core/desktop/process-manager');
const { DesktopRecovery } = require('../core/desktop/recovery');
const { DesktopService } = require('../core/desktop/desktop-service');
const { EventBus } = require('../core/event-bus');
const { ToolRegistry } = require('../core/tool-registry');

// in-memory fs/promises adapter
function fakeFsp() {
  const files = new Map();
  const F = {
    files,
    async readFile(p) { if (!files.has(p)) throw new Error('ENOENT ' + p); return files.get(p); },
    async writeFile(p, d) { files.set(p, String(d)); },
    async copyFile(s, d) { if (!files.has(s)) throw new Error('ENOENT'); files.set(d, files.get(s)); },
    async rename(s, d) { if (!files.has(s)) throw new Error('ENOENT'); files.set(d, files.get(s)); files.delete(s); },
    async unlink(p) { files.delete(p); },
    async mkdir() {},
    async readdir(d) { const pre = d.endsWith(path.sep) ? d : d + path.sep; const n = new Set(); for (const f of files.keys()) if (f.startsWith(pre)) n.add(f.slice(pre.length).split(/[\\/]/)[0]); return [...n]; },
    async stat(p) { if (files.has(p)) return { isDirectory: () => false, size: files.get(p).length }; const pre = p + path.sep; for (const f of files.keys()) if (f.startsWith(pre)) return { isDirectory: () => true }; throw new Error('ENOENT'); },
  };
  return F;
}
function fakeSpawn(behavior = {}) {
  return (cmd) => {
    const h = {};
    const child = { pid: 1000 + Math.floor(Math.random() * 9000),
      stdout: { on: (ev, cb) => { if (ev === 'data') setTimeout(() => cb(Buffer.from('out:' + cmd)), 1); } }, stderr: { on: () => {} },
      on: (ev, cb) => { h[ev] = cb; if (ev === 'exit' && !behavior.hang) setTimeout(() => cb(0), 5); },
      kill: () => { child._killed = true; if (h.exit) h.exit(null); } };
    return child;
  };
}
async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }
const ROOT = path.resolve('__ws_desktop_test__');

createSuite('desktop_fw').run(async (s) => {
  // ════════════════ OS abstraction ════════════════
  {
    s.ok('os: detect platform', detectPlatform('win32') === 'windows' && detectPlatform('darwin') === 'macos' && detectPlatform('linux') === 'linux');
    const win = new OsAbstraction({ platform: 'win32' }), mac = new OsAbstraction({ platform: 'darwin' });
    s.eq('os: hotkey normalized', win.normalizeHotkey('Ctrl+C'), ['ctrl', 'c']);
    s.eq('os: macOS maps ctrl→meta', mac.normalizeHotkey(['ctrl', 'c']), ['meta', 'c']);
    s.ok('os: sep', win.sep() === '\\' && mac.sep() === '/');
  }

  // ════════════════ Mock driver ════════════════
  {
    const d = new MockDesktopDriver({ windows: [{ id: 'w1', title: 'Notepad', app: 'notepad' }, { id: 'w2', title: 'Chrome', app: 'chrome' }] });
    s.ok('driver: listWindows', (await d.listWindows()).length === 2);
    await d.focusWindow('w1'); s.ok('driver: focus sets focused', (await d.metadata('w1')).focused === true);
    await d.resizeWindow('w1', 400, 300); s.ok('driver: resize', (await d.metadata('w1')).bounds.w === 400);
    await d.click({ x: 5, y: 6 }); await d.type('hi'); s.ok('driver: input logged', d.input.some(i => i.op === 'click') && d.input.some(i => i.op === 'type'));
    s.ok('driver: captureScreen', (await d.captureScreen()).ref === 'mock-desktop-screenshot');
  }

  // ════════════════ Workspace sandbox ════════════════
  {
    const sb = new WorkspaceSandbox({ root: ROOT, deny: ['secret'], maxBytes: 100 });
    s.ok('sandbox: resolve within', sb.resolve('a/b.txt') === path.join(ROOT, 'a', 'b.txt'));
    s.ok('sandbox: within true/false', sb.within('a.txt') === true && sb.within('../x') === false);
    s.throws('sandbox: traversal rejected', () => sb.resolve('../escape.txt'));
    s.throws('sandbox: absolute outside rejected', () => sb.resolve(path.resolve('/etc/passwd')));
    s.ok('sandbox: authorized escape allowed', !!sb.resolve('../ok.txt', { authorized: true }));
    s.throws('sandbox: deny-list blocks', () => sb.resolve('secret.txt'));
    const al = new WorkspaceSandbox({ root: ROOT, allow: ['^docs/'] });
    s.ok('sandbox: allow-list permits match', !!al.resolve('docs/a.txt'));
    s.throws('sandbox: allow-list blocks non-match', () => al.resolve('other.txt'));
    s.ok('sandbox: limits', sb.limits().maxBytes === 100);
    s.throws('sandbox: checkLimits maxBytes', () => sb.checkLimits({ bytes: 200 }));
    // symlink escape via realpath
    const ss = new WorkspaceSandbox({ root: ROOT, fs: { realpathSync: (p) => p === ROOT ? ROOT : '/elsewhere/evil' } });
    s.throws('sandbox: symlink escape rejected', () => ss.resolve('link.txt'));
    // cleanup honors retention
    let removed = false; const cs = new WorkspaceSandbox({ root: ROOT, retentionMs: 1000, fs: { rmSync: () => { removed = true; } } });
    s.ok('sandbox: cleanup retained by default', cs.cleanup().retained === true && removed === false);
    s.ok('sandbox: cleanup force removes', cs.cleanup({ force: true }).cleaned === true && removed === true);
  }

  // ════════════════ Window manager + input controller ════════════════
  {
    const bus = new EventBus();
    const d = new MockDesktopDriver({ windows: [{ id: 'w1', title: 'VS Code', app: 'code' }] });
    const wm = new WindowManager({ driver: d, bus });
    s.ok('window: find by title', (await wm.find('vs code')).length === 1);
    s.ok('window: focus', (await wm.focus('w1')).ok === true);

    const events = []; bus.on('DesktopInput', e => events.push(e.payload));
    const ic = new InputController({ driver: d, os: new OsAbstraction({ platform: 'darwin' }), bus });
    await ic.click({ x: 1, y: 2 });
    s.ok('input: click emits observable event', events.some(e => e.action === 'click'));
    await ic.hotkey('Ctrl+S');
    s.ok('input: hotkey normalized (macOS ctrl→meta)', d.input.find(i => i.op === 'hotkey').keys.includes('meta'));
  }

  // ════════════════ File system (NodeFileSystem + guarded automation) ════════════════
  {
    const fsp = fakeFsp();
    const nfs = new NodeFileSystem({ fsp });
    await nfs.write(path.join(ROOT, 'a.txt'), 'hello');
    s.ok('node-fs: write + read round-trip', (await nfs.read(path.join(ROOT, 'a.txt'))) === 'hello');
    await nfs.write(path.join(ROOT, 'sub', 'b.js'), 'x'); await nfs.write(path.join(ROOT, 'sub', 'c.txt'), 'y');
    s.ok('node-fs: recursive search by pattern', (await nfs.search(ROOT, /\.js$/)).length === 1);

    const audited = []; const audit = { append: (e) => audited.push(e) };
    const sandbox = new WorkspaceSandbox({ root: ROOT });
    let guardCalls = 0; const guard = (ctx) => { guardCalls++; return { allow: ctx.path.indexOf('forbidden') === -1, reason: 'forbidden' }; };
    const fsa = new FileSystemAutomation({ fs: nfs, sandbox, guard, audit });
    const w = await fsa.write('note.txt', 'data');
    s.ok('fs-automation: write jailed + audited', w.ok && w.path === path.join(ROOT, 'note.txt') && audited.some(a => a.action === 'desktop:file:write'));
    s.ok('fs-automation: read', (await fsa.read('note.txt')).content === 'data');
    await asyncThrows(s, 'fs-automation: path-jail blocks traversal', () => fsa.write('../escape.txt', 'x'));
    await asyncThrows(s, 'fs-automation: guard deny blocks', () => fsa.write('forbidden.txt', 'x'));
    s.ok('fs-automation: guard was consulted', guardCalls > 0);
    s.throws('fs-automation: rejects non-IFileSystem', () => new FileSystemAutomation({ fs: {}, sandbox }));
  }

  // ════════════════ Process manager ════════════════
  {
    const audited = []; const pm = new NodeProcessManager({ spawn: fakeSpawn(), audit: { append: (e) => audited.push(e) }, timeoutMs: 1000 });
    const st = await pm.start('echo', ['hi']);
    s.ok('process: start → pid', st.ok && st.pid.startsWith('proc_'));
    await pm.wait(st.pid);
    s.ok('process: captures output', /out:echo/.test(pm.output(st.pid).output));
    s.ok('process: status exited', pm.status(st.pid).status === 'exited');
    s.ok('process: list', pm.list().length === 1 && audited.some(a => a.action === 'desktop:process:start'));
    const st2 = await pm.start('sleep'); await pm.stop(st2.pid);
    s.ok('process: stop kills', pm.status(st2.pid).status === 'stopped');
    // guard deny
    const pmg = new NodeProcessManager({ spawn: fakeSpawn(), guard: () => ({ allow: false, reason: 'no' }) });
    s.ok('process: guard deny → ok:false', (await pmg.start('rm', ['-rf'])).ok === false);
    // timeout kills a hanging process
    const pmt = new NodeProcessManager({ spawn: fakeSpawn({ hang: true }), timeoutMs: 20 });
    const h = await pmt.start('hang'); await pmt.wait(h.pid);
    s.ok('process: timeout kills hanging process', pmt.status(h.pid).status === 'timeout');
  }

  // ════════════════ Recovery (Ch16 ladder) ════════════════
  {
    const rr = new DesktopRecovery();
    s.ok('recovery: success first try', (await rr.run(async () => 'ok')).attempts === 1);
    let n = 0; const out = await rr.run(async () => { if (++n < 2) throw new Error('flaky'); return 'recovered'; });
    s.ok('recovery: recovers after retry', out.ok && out.steps.includes('retry-action'));
    let restored = 0, m = 0;
    await rr.run(async () => { if (++m < 3) throw new Error('x'); return 'ok'; }, { restore: () => { restored++; } });
    s.ok('recovery: restore-state hook invoked', restored >= 1);
    await asyncThrows(s, 'recovery: exhausted → escalates', () => rr.run(async () => { throw new Error('always'); }));
  }

  // ════════════════ DesktopService (integration + tools) ════════════════
  {
    const d = new MockDesktopDriver({ windows: [{ id: 'w1', title: 'Terminal', app: 'term' }] });
    const os = new OsAbstraction();
    const fsp = fakeFsp(); const nfs = new NodeFileSystem({ fsp }); const sandbox = new WorkspaceSandbox({ root: ROOT });
    const svc = new DesktopService({
      driver: d, os, window: new WindowManager({ driver: d }), input: new InputController({ driver: d, os }),
      files: new FileSystemAutomation({ fs: nfs, sandbox }), processes: new NodeProcessManager({ spawn: fakeSpawn() }),
      sandbox, recovery: new DesktopRecovery(),
    });
    s.ok('service: findWindow', (await svc.findWindow('terminal')).windows.length === 1);
    s.ok('service: focusWindow', (await svc.focusWindow('w1')).ok === true);
    s.ok('service: click (recovery-wrapped)', (await svc.click({ x: 1, y: 1 })).ok === true);
    s.ok('service: type', (await svc.type('hello')).ok === true);
    s.ok('service: captureScreen', (await svc.captureScreen()).ok === true);
    const lp = await svc.launchProcess('echo', ['x']); s.ok('service: launchProcess', lp.ok && !!lp.pid);
    s.ok('service: file write via service', (await svc.files().write('s.txt', 'z')).ok === true);

    const tools = new ToolRegistry();
    svc.registerTools(tools);
    s.ok('service: registers planner tools', tools.has('desktop_click') && tools.has('desktop_file') && tools.has('desktop_process'));
    const ex = await tools.execute('desktop_type', { text: 'hi' }, { permissions: ['desktop:input'] });
    s.ok('service: desktop_type tool runs', ex.ok && ex.result.ok === true);
    const denied = await tools.execute('desktop_click', { x: 1 }, { permissions: [] });
    s.ok('service: tool permission-gated (desktop:input)', denied.ok === false && /Permission denied/.test(denied.error));
  }

  // ════════════════ Benchmark — input throughput ════════════════
  {
    const ic = new InputController({ driver: new MockDesktopDriver() });
    const N = 5000, t0 = Date.now();
    for (let i = 0; i < N; i++) await ic.click({ x: i % 100, y: i % 100 });
    const ms = Date.now() - t0;
    console.log('   ⏱  bench: ' + N + ' input actions in ' + ms + 'ms (' + (ms / N).toFixed(4) + 'ms/action)');
    s.ok('bench: input overhead within budget (<0.1ms/action)', (ms / N) < 0.1);
  }
});
