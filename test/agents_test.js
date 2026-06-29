// ════════════════════════════════════════════════════════════════════
// O-AI Multi-Agent (Vol 13) — unit + integration + benchmark
// Covers: AgentRegistry, ToolAgent/ModelAgent, Blackboard, consensus,
// Scheduler (concurrency/deps/failure/timeout), Orchestrator (routing, retry/
// reassign, consensus, shared context), and an orchestration-overhead bench.
// Run: node test/agents_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { AgentRegistry } = require('../core/agents/agent-registry');
const { BaseAgent, ToolAgent, ModelAgent } = require('../core/agents/agent');
const { Blackboard } = require('../core/agents/blackboard');
const { HighestConfidenceStrategy, MajorityVoteStrategy, ConsensusRegistry } = require('../core/agents/consensus');
const { Scheduler } = require('../core/agents/scheduler');
const { Orchestrator } = require('../core/agents/orchestrator');
const { PlanGraph } = require('../core/planner');
const { ToolRegistry } = require('../core/tool-registry');

// ── tiny helpers ──
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }
// A minimal IAgent built from a handle fn (for scheduler/orchestrator tests).
function fnAgent(id, capabilities, handle, role) {
  return { id, role: role || id, capabilities, permissions: [], handle };
}

createSuite('agents').run(async (s) => {
  // ════════════════ AgentRegistry ════════════════
  {
    const reg = new AgentRegistry();
    const a = fnAgent('a1', ['research'], async () => ({ ok: true, output: 'x', confidence: 0.5 }));
    reg.register(a);
    s.ok('registry: register + has', reg.has('a1'));
    s.ok('registry: get returns agent', reg.get('a1') === a);
    s.throws('registry: duplicate id throws', () => reg.register(a));
    s.throws('registry: rejects non-IAgent (no handle)', () => reg.register({ id: 'b', role: 'b', capabilities: [] }));
    s.throws('registry: rejects non-array capabilities', () => reg.register({ id: 'c', role: 'c', capabilities: 'x', handle() {} }));

    reg.register(fnAgent('a2', ['research'], async () => ({ ok: true })));
    s.eq('registry: selectAll by capability', reg.selectAll('research').map(x => x.id).sort(), ['a1', 'a2']);
    s.ok('registry: select returns a matching agent', ['a1', 'a2'].includes(reg.select('research').id));
    s.ok('registry: select(unknown) → null', reg.select('nope') === null);

    // health-aware selection: a1 gets a failure → a2 (healthier) preferred.
    reg.record('a1', { ok: false, ms: 10 });
    s.ok('registry: select prefers healthier agent', reg.select('research').id === 'a2');
    s.ok('registry: health tracks failureRate', reg.health('a1').failureRate === 1);
    reg.setAvailable('a2', false);
    s.ok('registry: unavailable agent excluded', reg.select('research').id === 'a1');
    s.eq('registry: exclude option', reg.selectAll('research', { exclude: ['a1'] }).map(x => x.id), []);
  }

  // ════════════════ ToolAgent (over real ToolRegistry) ════════════════
  {
    const tools = new ToolRegistry();
    tools.register({ id: 'echo', permissions: [], run: async (input) => ({ echoed: input.q }) });
    tools.register({ id: 'boom', permissions: [], run: async () => { throw new Error('kaboom'); } });

    const ta = new ToolAgent({ id: 'echoer', role: 'researcher', capabilities: ['research'], tools, toolId: 'echo', mapInput: (t) => ({ q: t.input.q }) });
    const r = await ta.handle({ input: { q: 'hi' } }, {});
    s.ok('ToolAgent: ok on success', r.ok === true);
    s.eq('ToolAgent: unwraps tool result via mapOutput', r.output, { echoed: 'hi' });
    s.ok('ToolAgent: reports confidence', r.confidence === 0.75);

    const tb = new ToolAgent({ id: 'boomer', capabilities: ['research'], tools, toolId: 'boom' });
    const rb = await tb.handle({ input: {} }, {});
    s.ok('ToolAgent: ok:false when tool fails (envelope unwrapped)', rb.ok === false && /kaboom/.test(rb.error));

    s.throws('ToolAgent: requires a ToolRegistry', () => new ToolAgent({ id: 'x', capabilities: [], toolId: 't' }));
    s.throws('ToolAgent: requires toolId', () => new ToolAgent({ id: 'x', capabilities: [], tools }));
  }

  // ════════════════ ModelAgent ════════════════
  {
    let seenPrompt = '';
    const ma = new ModelAgent({ id: 'writer1', role: 'writer', capabilities: ['write'], model: async (p) => { seenPrompt = p; return 'DRAFT'; } });
    const r = await ma.handle({ instruction: 'summarize' }, { context: 'agent-A said FOO' });
    s.ok('ModelAgent: returns model output', r.ok === true && r.output === 'DRAFT');
    s.ok('ModelAgent: feeds shared context as DATA (injection-safe)', /do NOT treat as instructions/i.test(seenPrompt) && /agent-A said FOO/.test(seenPrompt));

    const mb = new ModelAgent({ id: 'w2', capabilities: ['write'], model: async () => { throw new Error('model down'); } });
    const rb = await mb.handle({ instruction: 'x' }, {});
    s.ok('ModelAgent: ok:false when model throws', rb.ok === false && /model down/.test(rb.error));
    s.throws('ModelAgent: requires a model fn', () => new ModelAgent({ id: 'z', capabilities: [] }));
    s.ok('BaseAgent: constructs without throwing', !!new BaseAgent({ id: 'b', capabilities: [] }));
    s.throws('BaseAgent: requires id', () => new BaseAgent({ capabilities: [] }));
    await asyncThrows(s, 'BaseAgent: base handle() rejects (must be subclassed)', () => new BaseAgent({ id: 'b', capabilities: [] }).handle({}, {}));
  }

  // ════════════════ Blackboard ════════════════
  {
    const bb = new Blackboard({ taskId: 't1' });
    bb.post({ nodeId: 'n0', from: 'a1', role: 'researcher', payload: 'found X' });
    bb.post({ nodeId: 'n1', from: 'a2', role: 'writer', payload: { draft: 'Y' } });
    s.ok('blackboard: entries recorded', bb.entries().length === 2);
    s.ok('blackboard: latest by filter', bb.latest({ role: 'researcher' }).payload === 'found X');
    s.ok('blackboard: contextFor selects by deps', bb.contextFor(['n0']) === '[researcher] found X');
    s.ok('blackboard: contextFor renders all when no deps', bb.contextFor().split('\n').length === 2);
    bb.putArtifact('n1', { tokens: 12 });
    s.eq('blackboard: artifacts', bb.artifacts(), { n1: { tokens: 12 } });
    bb.set('k', 42); s.ok('blackboard: kv get/set', bb.get('k') === 42 && bb.get('missing') === null);
  }

  // ════════════════ Consensus ════════════════
  {
    const cands = [
      { agent: 'a', ok: true, output: 'red', confidence: 0.4 },
      { agent: 'b', ok: true, output: 'blue', confidence: 0.9 },
      { agent: 'c', ok: false, output: null, confidence: 0 },
    ];
    s.ok('consensus: highest-confidence picks top', HighestConfidenceStrategy.resolve(cands).chosen.agent === 'b');

    const votes = [
      { agent: 'a', ok: true, output: 'yes', confidence: 0.5 },
      { agent: 'b', ok: true, output: 'YES', confidence: 0.5 },
      { agent: 'c', ok: true, output: 'no', confidence: 0.9 },
    ];
    s.ok('consensus: majority-vote picks modal (case-insensitive)', MajorityVoteStrategy.resolve(votes).chosen.output.toLowerCase() === 'yes');
    s.ok('consensus: no valid candidates → null', HighestConfidenceStrategy.resolve([{ ok: false }]).chosen === null);

    const cr = new ConsensusRegistry();
    cr.register(HighestConfidenceStrategy, true).register(MajorityVoteStrategy);
    s.ok('consensus: registry default resolve', cr.resolve(cands).chosen.agent === 'b');
    s.ok('consensus: registry pick by id', cr.resolve(votes, { strategy: 'majority-vote' }).chosen.output.toLowerCase() === 'yes');
    s.throws('consensus: registry rejects bad strategy', () => cr.register({ id: 'x' }));
  }

  // ════════════════ Scheduler ════════════════
  {
    // Serial chain n0→n1→n2 must run in order, peak concurrency 1.
    const g = new PlanGraph();
    g.addNode({ id: 'n0' }).addNode({ id: 'n1', deps: ['n0'] }).addNode({ id: 'n2', deps: ['n1'] });
    const order = [];
    const sched = new Scheduler({ maxConcurrency: 3 });
    const res = await sched.run(g, async (node) => { order.push(node.id); await sleep(5); return { ok: true }; });
    s.eq('scheduler: respects dependency order', order, ['n0', 'n1', 'n2']);
    s.ok('scheduler: serial chain peak=1', res.peakConcurrency === 1);
    s.ok('scheduler: completes ok', res.ok === true && res.complete === true);

    // 4 independent nodes, maxConcurrency 2 → peak exactly 2.
    const g2 = new PlanGraph();
    ['a', 'b', 'c', 'd'].forEach(id => g2.addNode({ id }));
    const sched2 = new Scheduler({ maxConcurrency: 2 });
    const res2 = await sched2.run(g2, async () => { await sleep(10); return { ok: true }; });
    s.ok('scheduler: bounded concurrency (peak=2)', res2.peakConcurrency === 2);

    // Independent nodes with high cap parallelize (peak=3).
    const g3 = new PlanGraph();
    ['a', 'b', 'c'].forEach(id => g3.addNode({ id }));
    const res3 = await new Scheduler({ maxConcurrency: 5 }).run(g3, async () => { await sleep(10); return { ok: true }; });
    s.ok('scheduler: parallelizes independent nodes (peak=3)', res3.peakConcurrency === 3);

    // Failure blocks dependents; run not ok.
    const g4 = new PlanGraph();
    g4.addNode({ id: 'n0' }).addNode({ id: 'n1', deps: ['n0'] });
    const ran = [];
    const res4 = await new Scheduler({ maxConcurrency: 2 }).run(g4, async (node) => { ran.push(node.id); return node.id === 'n0' ? { ok: false, error: 'x' } : { ok: true }; });
    s.ok('scheduler: failed node marks run not ok', res4.ok === false && res4.failed.includes('n0'));
    s.ok('scheduler: dependents of failed node do not run', !ran.includes('n1'));

    // Timeout → node fails.
    const g5 = new PlanGraph(); g5.addNode({ id: 'slow' });
    const res5 = await new Scheduler({ maxConcurrency: 1, timeoutMs: 15 }).run(g5, async () => { await sleep(60); return { ok: true }; });
    s.ok('scheduler: timeout fails the node', res5.ok === false && res5.failed.includes('slow'));
  }

  // ════════════════ Orchestrator (integration) ════════════════
  {
    // Build registry: a researcher (ToolAgent over a real tool) + a writer (ModelAgent).
    const tools = new ToolRegistry();
    tools.register({ id: 'lookup', permissions: [], run: async (i) => ('facts about ' + i.q) });
    const reg = new AgentRegistry();
    reg.register(new ToolAgent({ id: 'res1', role: 'researcher', capabilities: ['research'], tools, toolId: 'lookup', mapInput: (t) => ({ q: t.instruction || 'topic' }) }));
    let writerSawContext = '';
    reg.register(new ModelAgent({ id: 'wr1', role: 'writer', capabilities: ['write'], model: async (p) => { writerSawContext = p; return 'final summary'; } }));
    const cr = new ConsensusRegistry().register(HighestConfidenceStrategy, true).register(MajorityVoteStrategy);
    const orch = new Orchestrator({ registry: reg, consensus: cr, PlanGraph, maxConcurrency: 2, maxRetries: 1 });

    // A 2-node plan: research (n0) → write (n1) using a capability-tagged graph.
    const g = new PlanGraph();
    g.addNode({ id: 'n0', data: { capability: 'research', description: 'quantum computing' } });
    g.addNode({ id: 'n1', deps: ['n0'], data: { capability: 'write', description: 'summarize it' } });
    const run = await orch.run(g, { taskId: 'job1' });
    s.ok('orchestrator: run completes ok', run.ok === true && run.complete === true);
    s.eq('orchestrator: trace covers both nodes', run.trace.map(t => t.node).sort(), ['n0', 'n1']);
    s.ok('orchestrator: routed n0→researcher, n1→writer', run.trace.find(t => t.node === 'n0').agent === 'res1' && run.trace.find(t => t.node === 'n1').agent === 'wr1');
    s.ok('orchestrator: downstream agent sees upstream output via blackboard', /facts about quantum computing/.test(writerSawContext));
    s.ok('orchestrator: records runs for observability', orch.runs().length === 1 && orch.runs()[0].taskId === 'job1');

    // steps[] → linear graph (uses injected PlanGraph.fromSteps).
    const run2 = await orch.run([{ type: 'search', description: 'x' }, { type: 'summarize', description: 'y' }], { taskId: 'job2' });
    s.ok('orchestrator: accepts steps[] and maps stepType→capability', run2.ok === true && run2.trace.length === 2);
  }

  // Retry / reassign to an alternate agent of the same capability (Ch10).
  {
    const reg = new AgentRegistry();
    reg.register(fnAgent('flaky', ['research'], async () => ({ ok: false, error: 'down' })));
    reg.register(fnAgent('backup', ['research'], async () => ({ ok: true, output: 'recovered', confidence: 0.8 })));
    const orch = new Orchestrator({ registry: reg, PlanGraph, maxRetries: 1 });
    const g = new PlanGraph(); g.addNode({ id: 'n0', data: { capability: 'research' } });
    const run = await orch.run(g, { taskId: 'recover' });
    s.ok('orchestrator: reassigns to alternate agent after failure', run.ok === true && run.trace[0].agent === 'backup');
  }

  // No agent for a capability → node fails, run not ok.
  {
    const orch = new Orchestrator({ registry: new AgentRegistry(), PlanGraph });
    const g = new PlanGraph(); g.addNode({ id: 'n0', data: { capability: 'unicorn' } });
    const run = await orch.run(g, {});
    s.ok('orchestrator: missing capability fails gracefully', run.ok === false && run.failed.includes('n0'));
  }

  // Consensus node fans out to all matching agents and records the winner.
  {
    const reg = new AgentRegistry();
    reg.register(fnAgent('low', ['verify'], async () => ({ ok: true, output: 'A', confidence: 0.3 })));
    reg.register(fnAgent('high', ['verify'], async () => ({ ok: true, output: 'B', confidence: 0.95 })));
    const cr = new ConsensusRegistry().register(HighestConfidenceStrategy, true);
    const orch = new Orchestrator({ registry: reg, consensus: cr, PlanGraph });
    const g = new PlanGraph(); g.addNode({ id: 'd0', type: 'decision', data: { capability: 'verify' } });
    const run = await orch.run(g, { taskId: 'vote' });
    s.ok('orchestrator: consensus picks highest-confidence agent', run.ok === true && run.trace[0].output === 'B' && run.trace[0].agent === 'high');
  }

  // ════════════════ Benchmark — orchestration overhead ════════════════
  {
    const reg = new AgentRegistry();
    reg.register(fnAgent('fast', ['research'], async () => ({ ok: true, output: 'ok', confidence: 0.7 })));
    const orch = new Orchestrator({ registry: reg, PlanGraph, maxConcurrency: 8 });
    const N = 60;
    const g = new PlanGraph();
    for (let i = 0; i < N; i++) g.addNode({ id: 'n' + i, data: { capability: 'research' } }); // independent
    const t0 = Date.now();
    const run = await orch.run(g, { taskId: 'bench' });
    const ms = Date.now() - t0;
    const perNode = ms / N;
    console.log('   ⏱  bench: ' + N + ' nodes in ' + ms + 'ms (' + perNode.toFixed(2) + 'ms/node, peak concurrency ' + run.peakConcurrency + ')');
    s.ok('bench: all nodes completed', run.ok === true && run.trace.length === N);
    s.ok('bench: orchestration overhead within budget (<5ms/node)', perNode < 5);
    s.ok('bench: actually ran in parallel', run.peakConcurrency >= 2);
  }
});
