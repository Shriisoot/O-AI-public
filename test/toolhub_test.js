// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem (M22) — test suite
// Spec: _SPEC_ToolEcosystem_M22.md. Exercises all five systems: hybrid tool
// registry (seed catalog + live discovery + search), guarded execution (perm→gov→
// risk→policy→backend, VM-preferred for high-risk, approval-gated), MCP client/
// server, VM control, Co-Work sessions, and Knowledge Refresh. Focus: capability
// search returns REAL tools (not repo keywords), and dangerous execution NEVER
// runs without explicit approval.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');
const H = require('../core/toolhub');

const ids = (rs) => rs.map(r => r.id);
const suite = createSuite('toolhub');
suite.run(async (s) => {
  // ═══ 1. Interfaces + seed catalog ═══
  s.ok('exports the interface contracts', ['IToolRegistry', 'IToolProvider', 'IToolIndexer', 'IToolSearch', 'IToolAnalyzer', 'IToolRunner', 'IExecutionBackend', 'IExecutionPolicy', 'IVirtualMachineProvider', 'IMCPProvider', 'ICoWorkEngine', 'IKnowledgeRefreshProvider'].every(k => Array.isArray(H[k])));
  s.throws('assertImplements rejects a bad object', () => H.assertImplements({}, H.IToolRunner, 'x'));
  s.ok('seed catalog has a rich set of real tools', H.SEED.length >= 100);
  s.ok('seed tools are capability-organized (not just repos)', H.SEED.every(t => t.categories.length && t.capabilities.length));

  // ═══ 2. Analyzer ═══
  const analyzer = new H.ToolAnalyzer();
  const enriched = analyzer.analyze({ name: 'somescanner', description: 'A fast network port scanner for security testing', language: 'Go', topics: ['security', 'scanner'], stars: 5000, provider: 'github' });
  s.ok('analyzer infers categories + capabilities', enriched.categories.includes('port-scanner') && enriched.capabilities.includes('port-scanning'));
  s.eq('analyzer flags scanners as high risk', enriched.riskHint, 'high');
  s.ok('analyzer derives runtime + summary', enriched.runtime === 'native' && typeof enriched.summary === 'string' && enriched.summary.length > 0);

  // ═══ 3. Capability search — returns REAL tools, not keyword repos ═══
  const svc = H.createToolHub();
  const osint = ids(await svc.search('OSINT', { limit: 15 }));
  s.ok('"OSINT" returns actual OSINT tools', ['spiderfoot', 'amass', 'theharvester', 'sherlock', 'maigret'].filter(x => osint.includes(x)).length >= 4);
  const ports = ids(await svc.search('port scanner', { limit: 8 }));
  s.ok('"port scanner" → Nmap/RustScan/Masscan', ['nmap', 'rustscan', 'masscan'].every(x => ports.includes(x)));
  const vids = ids(await svc.search('video generator', { limit: 8 }));
  s.ok('"video generator" → video-generation tools', ['comfyui', 'animatediff', 'stable-video-diffusion', 'deforum'].some(x => vids.includes(x)));
  const fmt = ids(await svc.search('python formatter', { limit: 8 }));
  s.ok('"python formatter" → Black/Ruff/autopep8', ['black', 'ruff', 'autopep8'].filter(x => fmt.includes(x)).length >= 2);
  s.ok('fuzzy search tolerates a typo ("nmpa" → Nmap)', ids(await svc.search('nmpa', { limit: 5 })).includes('nmap'));
  s.ok('category filter works', (await svc.search('', { category: 'reverse-engineering', limit: 20 })).every(t => t.categories.includes('reverse-engineering')));
  s.ok('capability filter works', (await svc.search('', { capability: 'port-scanning', limit: 20 })).length >= 3);
  s.ok('categories list is aggregated', svc.categories().some(c => c.name === 'osint' && c.count >= 5));

  // ═══ 4. Live discovery (hybrid registry) ═══
  const fakeGh = async () => ({ ok: true, json: async () => ({ items: [{ name: 'novel-recon-xyz', full_name: 'acme/novel-recon-xyz', description: 'brand new osint reconnaissance framework', language: 'Python', topics: ['osint'], stargazers_count: 1200, html_url: 'https://github.com/acme/novel-recon-xyz', license: { spdx_id: 'MIT' } }] }) });
  const svc2 = H.createToolHub({ fetch: fakeGh });
  const before = svc2.get('novel-recon-xyz');
  const disc = await svc2.discover('novel-recon-xyz');
  s.ok('live discovery finds + analyzes + indexes new tools', !before && disc.length === 1 && !!svc2.get('novel-recon-xyz'));
  s.eq('discovered tool is now searchable', !!svc2.get('novel-recon-xyz'), true);

  // ═══ 5. Manifest + import + install ═══
  const imp = await svc.import({ type: 'github', url: 'https://github.com/nmap/nmap', name: 'nmap' });
  s.ok('import produces a validated manifest + install plan', imp.ok && imp.manifest.name && imp.plan.length > 0 && imp.valid);
  s.ok('manifest derives least-privilege permissions', Array.isArray(imp.manifest.permissions) && imp.manifest.permissions.length > 0);
  const planOnly = await svc.install(imp);
  s.ok('install is PLAN-ONLY without an exec seam (nothing runs)', planOnly.ok && planOnly.installed === false);
  const execHub = H.createToolHub({ installExec: async () => ({ ok: true }) });
  const imp2 = await execHub.import({ type: 'github', url: 'https://github.com/psf/black', name: 'black' });
  const realInstall = await execHub.install(imp2, { execute: true });
  s.ok('install runs the plan only when exec + execute are given', realInstall.ok && realInstall.installed === true && realInstall.integrity);
  s.ok('installed tool is tracked by the registry', execHub.installed().some(t => t.name === 'black'));

  // ═══ 6. Execution policy + risk classification ═══
  const policy = new H.ExecutionPolicy();
  s.eq('nmap classified high risk', policy.classify({ name: 'nmap', riskHint: 'high', capabilities: ['port-scanning'] }, { command: 'nmap', args: ['-sS'] }).risk, 'high');
  s.eq('metasploit classified critical', policy.classify({ name: 'msfconsole', capabilities: ['exploitation'] }, { command: 'msfconsole' }).risk, 'critical');
  s.eq('a formatter is low risk', policy.classify({ name: 'black', riskHint: 'low' }, { command: 'black', args: ['.'] }).risk, 'low');
  const decHigh = policy.decide({ riskHint: 'high' }, {});
  s.ok('high risk → VM required + approval', decHigh.requiresApproval && decHigh.preferredBackend === 'vm');

  // ═══ 7. Guarded runner — approval gate + VM routing ═══
  const runner = new H.ToolRunner({ backends: [new H.MockExecutionBackend()] });
  const gated = await runner.run({ name: 'nmap', riskHint: 'high', permissions: ['network', 'execute'] }, { command: 'nmap', args: ['-sS', '10.0.0.0/24'] });
  s.eq('HIGH-risk tool is NOT executed without approval', gated.status, 'approval-required');
  s.ok('approval-required response explains risk + backend', gated.risk === 'high' && gated.preferredBackend === 'vm');
  // with a running VM + approval → executes in the VM backend
  const vm = new H.MockVirtualMachineProvider(); await vm.start('oai-sandbox');
  const runner2 = new H.ToolRunner({ backends: [new H.MockExecutionBackend(), new H.VmExecutionBackend({ vmProvider: vm, vmName: 'oai-sandbox' })] });
  const approved = await runner2.run({ name: 'nmap', riskHint: 'high', permissions: ['network'] }, { command: 'nmap', args: ['-sS'] }, { approved: true });
  s.ok('approved high-risk runs inside the VM', approved.status === 'completed' && approved.backend === 'vm');
  const lowRun = await runner.run({ name: 'black', riskHint: 'low', permissions: ['execute'] }, { command: 'black', args: ['.'] });
  s.eq('low-risk tool runs without approval', lowRun.status, 'completed');
  // permission denied → blocked
  const denyRunner = new H.ToolRunner({ backends: [new H.MockExecutionBackend()], permission: { check: () => ({ decision: 'deny' }) } });
  s.eq('permission denial blocks execution', (await denyRunner.run({ name: 't', riskHint: 'low', permissions: ['network'] }, { command: 't' })).status, 'denied');
  // disabled policy → blocked
  s.eq('disabled execution policy blocks', (await runner.run({ name: 't', executionPolicy: 'disabled' }, { command: 't' })).status, 'blocked');

  // ═══ 8. VM providers ═══
  const vreg = new H.VmProviderRegistry(); vreg.register(new H.MockVirtualMachineProvider(), { default: true });
  await vreg.default().start('box'); await vreg.default().snapshot('box', 'clean');
  s.eq('VM starts + reports running', vreg.default().status('box').state, 'running');
  s.ok('VM exec works when running', (await vreg.default().exec('box', 'ls', ['-la'])).ok);
  s.ok('VM snapshot recorded', vreg.default().status('box').snapshots.includes('clean'));
  s.ok('VirtualBox provider is honest without a backend', (await new H.VirtualBoxProvider().start('x')).ok === false);

  // ═══ 9. MCP client/server ═══
  const server = new H.McpServer({ name: 'demo', tools: [{ name: 'echo', description: 'echoes input', handler: async (a) => ({ echoed: a.text }) }] });
  const transport = new H.MockTransport({ server });
  const client = new H.McpClient();
  const conn = await client.connect('demo', transport);
  s.ok('MCP connect handshakes + discovers tools', conn.ok && conn.server.name === 'demo' && conn.tools.some(t => t.name === 'echo'));
  const call = await client.call('demo', 'echo', { text: 'hi' });
  s.ok('MCP tool call returns content', call.ok && JSON.stringify(call.content).includes('hi'));
  s.eq('MCP health reports healthy', (await client.health('demo')).state, 'healthy');
  const reload = await client.reload('demo', new H.MockTransport({ server }));
  s.ok('MCP hot-reload reconnects', reload.ok && reload.tools.length === 1);
  s.ok('MCP disconnect works', (await client.disconnect('demo')).ok);
  s.eq('unknown MCP method → JSON-RPC error', (await server.handle({ jsonrpc: '2.0', id: 1, method: 'bogus' })).error.code, -32601);

  // ═══ 10. Co-Work engine ═══
  // planner emits 3 build tasks then signals done; executor succeeds.
  let planned = 0;
  const planner = { plan: async () => (planned++ === 0 ? [{ id: 'a', command: 'npm install' }, { id: 'b', command: 'npm run build' }, { id: 'c', command: 'npm test', done: true }] : []) };
  const cw = new H.CoWorkEngine({ planner, execute: async (task) => ({ ok: true, output: 'ok:' + task.command, done: !!task.done }) });
  const sess = await cw.start('build the app');
  const done = await cw.run(sess.id);
  s.ok('co-work runs a multi-step session to completion', done.status === 'completed' && done.completed >= 3);
  s.ok('co-work keeps task memory', done.memoryKeys.length >= 3);
  // interrupt
  const cw2 = new H.CoWorkEngine({ planner: { plan: async () => [{ command: 'x' }, { command: 'y' }] }, execute: async () => ({ ok: true }) });
  const s2 = await cw2.start('loop'); cw2.interrupt(s2.id);
  s.eq('co-work can be interrupted', cw2.status(s2.id).status, 'interrupted');
  // retry on failure then recover
  let n = 0;
  const cw3 = new H.CoWorkEngine({ maxRetries: 2, planner: { plan: async () => (n === 0 ? [{ command: 'flaky', done: true }] : []) }, execute: async () => { n++; return n < 2 ? { ok: false, error: 'transient' } : { ok: true, done: true }; } });
  const s3 = await cw3.start('flaky'); const r3 = await cw3.run(s3.id);
  s.ok('co-work retries a failing step then succeeds', r3.status === 'completed');
  // regression: a terminating/ack step must NOT loop (was: printed "acknowledge" ~50×)
  let ackCalls = 0;
  const cwAck = new H.CoWorkEngine({ planner: { plan: async () => { ackCalls++; return [{ id: 'ack', command: 'echo', args: ['hi'], done: true }]; } }, execute: async () => ({ ok: true }) });
  const sa = await cwAck.start('do xyz'); const ra = await cwAck.run(sa.id);
  s.ok('co-work terminates after a done step (no acknowledge loop)', ra.status === 'completed' && ra.completed === 1 && ackCalls === 1);
  // M24: co-work BUILDS REAL FILES (the "make a calculator app + README on desktop" test)
  const calcFiles = H.coworkFiles.fallbackFiles('make a calculator app with a readme.md and save it on desktop');
  s.ok('fallback generates a calculator app + README', calcFiles.length === 2 && calcFiles.some(f => /index\.html$/.test(f.path)) && calcFiles.some(f => /readme\.md$/i.test(f.path)));
  s.ok('generated calculator HTML is real + working', /function eq\(/.test(calcFiles[0].content) && /onclick="n\('7'\)"/.test(calcFiles[0].content));
  s.ok('isFileGoal detects build vs run goals', H.coworkFiles.isFileGoal('make a calculator app') && !H.coworkFiles.isFileGoal('run nmap on the network'));
  const written = {};
  const filePlanner = { plan: async (goal) => { const fl = H.coworkFiles.fallbackFiles(goal); const st = fl.map((f, i) => ({ id: 'f' + i, type: 'write_file', path: f.path, content: f.content })); st[st.length - 1].done = true; return st; } };
  const cwf = new H.CoWorkEngine({ planner: filePlanner, execute: async (task) => { if (task.type === 'write_file') { written[task.path] = task.content; return { ok: true, done: !!task.done }; } return { ok: false }; } });
  const sf = await cwf.start('make a calculator app with a readme on desktop'); const rf = await cwf.run(sf.id);
  s.ok('co-work runs a file-creation session to completion', rf.status === 'completed' && Object.keys(written).length === 2 && Object.values(written).some(c => /function eq/.test(c)));

  // ═══ 11. Knowledge refresh (skills ≠ knowledge, attributable) ═══
  const know = svc.knowledge;
  const refreshed = await know.refresh();
  s.ok('knowledge refresh indexes without retraining', refreshed.ok && refreshed.indexed > 0);
  const kq = await know.query('nmap port scanner');
  s.ok('knowledge query returns attributed results', kq.results.length > 0 && kq.attributions.every(a => a.source));
  s.ok('tool catalog is indexed as refreshable knowledge', know.stats().stored > 0);

  // ═══ 12. Service facade + planner bridge ═══
  // installed tool bridges into a mock M1 planner ToolRegistry → usable "in chat"
  const m1 = (() => { const map = new Map(); return { register: (t) => map.set(t.id, t), get: (id) => map.get(id), size: () => map.size }; })();
  execHub.registry.bridgeToPlanner(m1, execHub.runner);
  s.ok('installed tools bridge into the M1 planner registry', m1.size() >= 1 && !!m1.get('ext:black'));
  s.ok('bridged tool carries manifest permissions', (m1.get('ext:black').permissions || []).length > 0);
  // registerApi surface
  const registered = [];
  execHub.registerApi({ register: (m) => registered.push(m.name) });
  s.ok('registerApi exposes toolhub/mcp/vm/cowork/knowledge methods', ['toolhub.search', 'toolhub.execute', 'mcp.connections', 'vm.start', 'cowork.start', 'knowledge.refresh'].every(m => registered.includes(m)));
  s.ok('service stats aggregate the registry', svc.stats().tools >= 100 && Array.isArray(svc.stats().providers));

  // ═══ 13. VM auto-detection (M23 Bug #4) ═══
  const det = new H.VirtualizationDetector({ probe: async (cmd, args) => {
    if (cmd === 'VBoxManage' && args[0] === '--version') return { ok: true, stdout: '7.0.14r161095' };
    if (cmd === 'VBoxManage' && args[0] === 'list' && args[1] === 'vms') return { ok: true, stdout: '"kali" {abc}\n"win10" {def}' };
    if (cmd === 'VBoxManage' && args[1] === 'runningvms') return { ok: true, stdout: '"kali" {abc}' };
    if (cmd === 'docker' && args[0] === '--version') return { ok: true, stdout: 'Docker version 25.0.3' };
    if (cmd === 'docker' && args[0] === 'ps') return { ok: true, stdout: 'web running\ndb exited' };
    return { ok: false };
  } });
  const dres = await det.detect();
  s.ok('detects installed virtualization platforms', dres.platforms.find(p => p.id === 'virtualbox').installed && dres.platforms.find(p => p.id === 'docker').installed);
  s.ok('reports platforms that are NOT installed honestly', dres.platforms.find(p => p.id === 'vmware').installed === false && dres.platforms.find(p => p.id === 'hyperv').installed === false && dres.platforms.find(p => p.id === 'wsl').installed === false && dres.platforms.find(p => p.id === 'qemu').installed === false);
  s.ok('discovers existing VMs with running/stopped state', dres.vms.some(v => v.name === 'kali' && v.state === 'running') && dres.vms.some(v => v.name === 'win10' && v.state === 'stopped'));
  s.ok('detects docker containers too', dres.vms.some(v => v.provider === 'docker' && v.name === 'web' && v.state === 'running'));

  // ═══ 14. MCP management (M23 Feature #3) ═══
  const mserver = new H.McpServer({ name: 'srv', tools: [{ name: 'ping', handler: async () => 'pong' }] });
  const mclient = new H.McpClient();
  const mgr = new H.McpManager({ client: mclient, transportFactory: () => new H.MockTransport({ server: mserver }) });
  const imp3 = await mgr.import({ name: 'srv', type: 'local', command: 'node', args: ['srv.js'] });
  s.ok('MCP import registers + auto-connects an enabled server', imp3.ok && mgr.list().find(s => s.name === 'srv').connected);
  await mgr.disable('srv');
  s.eq('MCP disable disconnects', mgr.list().find(s => s.name === 'srv').connected, false);
  await mgr.enable('srv');
  s.eq('MCP enable reconnects', mgr.list().find(s => s.name === 'srv').connected, true);
  await mgr.remove('srv');
  s.eq('MCP delete removes the server', mgr.list().length, 0);

  // ═══ 15. Install persistence + favorites + uninstall (M23 Bug #2/#4/#5) ═══
  let pstore = {};
  const persist = { load: () => pstore, save: (db) => { pstore = db; } };
  const hub1 = H.createToolHub({ persist, installExec: async () => ({ ok: true }) });
  const im = await hub1.import({ type: 'github', url: 'https://github.com/psf/black', name: 'black' });
  await hub1.install(im, { execute: true });
  hub1.favorite('black', true); hub1.markUsed('black');
  s.ok('installed tool is persisted to the store', (pstore.installedTools || []).some(r => r.tool && r.tool.id === 'black') && (pstore.toolFavorites || []).includes('black'));
  // a NEW hub reading the same store rehydrates installed + favorites (survives restart)
  const hub2 = H.createToolHub({ persist });
  s.ok('installed tools survive restart', hub2.registry.isInstalled('black') && hub2.favorites().some(t => t.id === 'black'));
  s.ok('recently-used is tracked', hub2.recentlyUsed().some(t => t.id === 'black'));
  const un = hub2.uninstall('black');
  s.ok('uninstall removes + persists', un.ok && !hub2.registry.isInstalled('black') && !(pstore.installedTools || []).some(r => r.tool && r.tool.id === 'black'));

  // ═══ 15b. runByName — the "use <tool>" chat entry point (M24 fix) ═══
  const runHub = H.createToolHub({ installExec: async () => ({ ok: true }) });
  s.eq('runByName rejects an unknown tool', (await runHub.runByName('totally-unknown-xyz')).status, 'unknown-tool');
  s.eq('runByName reports a known-but-not-installed tool (offers install)', (await runHub.runByName('nmap')).status, 'not-installed');
  const imR = await runHub.import({ type: 'github', url: 'https://github.com/psf/black', name: 'black' });
  await runHub.install(imR, { execute: true });
  const rr = await runHub.runByName('black', ['.']);
  s.ok('runByName runs an INSTALLED tool through the guarded runner', rr.ok && rr.status === 'completed' && rr.tool.id === 'black');

  // ═══ 16. Tool updates with rollback (M23 Feature #6) ═══
  const upRec = { manifest: { name: 'black', version: '24.1.0' }, tool: { id: 'black' }, updateChannel: { type: 'git', source: 'x' } };
  const okUpd = new H.ToolUpdater({ exec: async () => ({ ok: true }) });
  const up1 = await okUpd.update(upRec, { latestVersion: '24.2.0', execute: true });
  s.ok('update applies a newer version', up1.ok && up1.updated && upRec.manifest.version === '24.2.0');
  const failRec = { manifest: { name: 'x', version: '1.0.0' }, tool: { id: 'x' }, updateChannel: { type: 'git', source: 'y' } };
  const failUpd = new H.ToolUpdater({ exec: async (step) => (step.name === 'verify' ? { ok: false } : { ok: true }) });
  const up2 = await failUpd.update(failRec, { latestVersion: '2.0.0', execute: true });
  s.ok('failed update ROLLS BACK to the prior version', up2.ok === false && up2.rolledBackTo === '1.0.0' && failRec.manifest.version === '1.0.0');
});
