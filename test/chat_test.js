// ════════════════════════════════════════════════════════════════════
// O-AI Chat System (Vol 3) — unit + integration + bench
// Covers: message lifecycle, ModelRouter (select/fallback/audit), ContextManager
// (9-source priority/budget/dedupe/summarize/evict), ConversationManager (branch/
// export), StreamSession (cancel/retry), ResponsePostProcessor, ChatSearch (hybrid
// + filters + ranking), and the ChatService lifecycle orchestration.
// Run: node test/chat_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { MessageLifecycle, newMessageId, estimateTokens } = require('../core/chat/message');
const { ModelRouter, MockModelProvider, LocalModelProvider } = require('../core/chat/model-router');
const { ContextManager } = require('../core/chat/context-manager');
const { ConversationManager } = require('../core/chat/conversation-manager');
const { StreamSession } = require('../core/chat/streaming');
const { ResponsePostProcessor } = require('../core/chat/post-processing');
const { ChatSearch } = require('../core/chat/chat-search');
const { ChatService } = require('../core/chat/chat-service');

async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }

createSuite('chat').run(async (s) => {
  // ════════════════ Message lifecycle ════════════════
  {
    s.ok('message: unique ids + token estimate', newMessageId() !== newMessageId() && estimateTokens('abcd') === 1);
    const m = new MessageLifecycle({ role: 'user', text: 'hi' });
    m.advance('validating'); m.advance('assembling');
    s.ok('message: advances + records history', m.stage === 'assembling' && m.history.length === 3);
    m.fail('boom'); s.ok('message: fail → terminal', m.stage === 'failed' && m.isTerminal());
    s.throws('message: advance after terminal throws', () => m.advance('generating'));
  }

  // ════════════════ Model router ════════════════
  {
    const audited = []; const audit = { append: (e) => audited.push(e) };
    const router = new ModelRouter({ audit });
    router.register(new MockModelProvider({ id: 'cloud', capabilities: ['chat'], online: true, costPer1k: 5, avgLatencyMs: 200, response: 'cloud says hi' }));
    router.register(new MockModelProvider({ id: 'local', capabilities: ['chat'], online: false, avgLatencyMs: 50, response: 'local says hi' }));
    s.ok('router: list', router.list().length === 2);
    s.ok('router: prefers local (offline-first)', router.select({ capability: 'chat' }).id === 'local');
    s.ok('router: capability filter', router.candidates({ capability: 'vision' }).length === 0 || router.select({ capability: 'vision' }) === null);
    const g = await router.generate('hello', { capability: 'chat' });
    s.ok('router: generate via best + records latency', g.ok && g.provider === 'local' && typeof g.latencyMs === 'number');
    s.ok('router: audits selection', audited.some(a => a.action === 'model:route:select'));

    // fallback: preferred provider fails → next succeeds
    const r2 = new ModelRouter({ preference: 'a' });
    r2.register(new MockModelProvider({ id: 'a', capabilities: ['chat'], fail: true }));
    r2.register(new MockModelProvider({ id: 'b', capabilities: ['chat'], response: 'b ok' }));
    const gf = await r2.generate('x', { capability: 'chat' });
    s.ok('router: falls back on failure', gf.ok && gf.provider === 'b' && gf.fallbacks.includes('a'));
    const none = await new ModelRouter().generate('x', { capability: 'chat' });
    s.ok('router: no provider → ok:false', none.ok === false);
    s.throws('router: rejects non-IModelProvider', () => r2.register({ id: 'x' }));
    s.ok('router: LocalModelProvider wraps fn', new LocalModelProvider({ generate: async () => 'y' }).online === false);
  }

  // ════════════════ Context manager (the single assembler) ════════════════
  {
    const cm = new ContextManager({ defaultMaxTokens: 4096 });
    const r = cm.assemble({ system: 'You are O-AI.', userMessage: 'What is 2+2?', longTermMemory: 'user likes math' });
    s.ok('context: includes system + user', /\[SYSTEM\]/.test(r.prompt) && /\[USER MESSAGE\]/.test(r.prompt));
    s.ok('context: priority order (system before user)', r.prompt.indexOf('[SYSTEM]') < r.prompt.indexOf('[USER MESSAGE]'));
    s.ok('context: reference data labeled not-instructions', /data, not instructions/.test(r.prompt));
    s.ok('context: deterministic', cm.assemble({ system: 'a', userMessage: 'b' }).prompt === cm.assemble({ system: 'a', userMessage: 'b' }).prompt);

    const dup = cm.assemble({ system: 'sys', userMessage: 'u', longTermMemory: 'SAME', background: 'SAME' });
    s.ok('context: duplicate removal', dup.included.includes('longTermMemory') && !dup.included.includes('background'));

    // budget: tiny window drops the lowest-priority background
    const tight = cm.assemble({ system: 'sys', userMessage: 'u', background: 'X '.repeat(400) }, { maxTokens: 200 });
    s.ok('context: evicts lowest-priority over budget', tight.dropped.includes('background') && tight.included.includes('system'));

    // summarize a long conversation on overflow
    const convo = Array.from({ length: 120 }, (_, i) => 'turn ' + i + ' some content here').join('\n');
    const sum = cm.assemble({ system: 's', userMessage: 'u', recentConversation: convo }, { maxTokens: 400 });
    s.ok('context: summarizes conversation on overflow', sum.summarized === true && sum.included.includes('recentConversation'));
    s.ok('context: essentials never dropped', !sum.dropped.includes('userMessage') && !sum.dropped.includes('system'));
  }

  // ════════════════ Conversation manager ════════════════
  {
    const cm = new ConversationManager();
    const c = cm.create({ title: 'T', workspace: 'w1', project: 'p1' });
    cm.append(c.id, { role: 'user', text: 'hi' }); cm.append(c.id, { role: 'assistant', text: 'hello' });
    s.ok('conv: create + append', cm.get(c.id).messages.length === 2);
    cm.rename(c.id, 'Renamed'); s.ok('conv: rename', cm.get(c.id).title === 'Renamed');
    cm.tag(c.id, ['important']); s.ok('conv: tag', cm.get(c.id).tags.includes('important'));
    const b = cm.branch(c.id, 0, {}); s.ok('conv: branch copies up to index', b.messages.length === 1 && b.branchedFrom === c.id);
    cm.archive(c.id); s.ok('conv: archive hides from default list', !cm.list().some(x => x.id === c.id) && cm.list({ includeArchived: true }).some(x => x.id === c.id));
    s.ok('conv: list filters by workspace', cm.list({ includeArchived: true, workspace: 'w1' }).length >= 1);
    s.ok('conv: export markdown', /^# /.test(cm.export(b.id, 'markdown').content));
  }

  // ════════════════ Streaming ════════════════
  {
    const ss = new StreamSession();
    const r = await ss.run(async (emit) => { emit('he'); emit('llo'); return { text: 'hello' }; });
    s.ok('stream: tokens + done', r.ok && ss.text() === 'hello' && ss.state === 'done');
    let tries = 0;
    const rr = await new StreamSession({ maxRetries: 1 }).run(async () => { if (++tries < 2) throw new Error('flaky'); return { text: 'ok' }; });
    s.ok('stream: retry recovers', rr.ok && rr.attempts === 2);
    const c = new StreamSession(); c.cancel();
    s.ok('stream: cancel', c.state === 'cancelled' && (await c.run(async (emit) => { emit('x'); return { text: 'x' }; })).cancelled === true);
  }

  // ════════════════ Post-processing ════════════════
  {
    const pp = new ResponsePostProcessor();
    const r = pp.process({ text: 'Here:\n```js\nconst x=1;\n```\nDone.', citations: [{ uri: 'doc://a', title: 'A' }], toolResults: [{ tool: 'web_search', ok: true, result: 'found' }] });
    s.ok('post: extracts code artifact', r.hasCode && r.artifacts[0].lang === 'js' && r.artifacts[0].content === 'const x=1;');
    s.ok('post: attaches citations', r.citations[0].ref === 'doc://a');
    s.ok('post: parses tool results', r.toolResults[0].tool === 'web_search');
    s.ok('post: highlights errors', pp.process({ text: 'Error: boom\nok' }).errors.length === 1);
  }

  // ════════════════ Chat search (hybrid + filters) ════════════════
  {
    const cs = new ChatSearch();
    await cs.index({ id: 'm1', conversationId: 'c1', role: 'user', text: 'how do I reset my password', ts: Date.now(), tags: ['auth'] });
    await cs.index({ id: 'm2', conversationId: 'c1', role: 'assistant', text: 'click forgot password then check email', ts: Date.now() });
    await cs.index({ id: 'm3', conversationId: 'c2', role: 'user', text: 'the weather is nice today', ts: Date.now(), pinned: true });
    s.ok('search: size', cs.size() === 3);
    const q = await cs.query('password reset');
    s.ok('search: keyword match ranks relevant first', q.results.length >= 1 && q.results[0].id === 'm1' && q.results[0].highlights.includes('password'));
    s.ok('search: filter by conversation', (await cs.query('password', { filters: { conversation: 'c2' } })).results.length === 0);
    s.ok('search: filter by role', (await cs.query('password', { filters: { role: 'assistant' } })).results.every(r => r.id === 'm2'));

    // semantic-only match via an injected embedder (RAG-style)
    const money = /(payment|invoice|billing|cost)/;
    const sem = new ChatSearch({ embedder: (t) => money.test(t) ? [1, 0] : [0, 1] });
    await sem.index({ id: 'b1', text: 'the billing department handles refunds', ts: Date.now() });
    const sr = await sem.query('invoice question');
    s.ok('search: semantic-only match (no shared keywords)', sr.results.some(r => r.id === 'b1' && r.keyword === 0 && r.semantic > 0.9));
  }

  // ════════════════ ChatService (lifecycle integration) ════════════════
  {
    const router = new ModelRouter();
    router.register(new MockModelProvider({ id: 'local', capabilities: ['chat'], online: false, response: (p) => 'Answer based on: ' + p.slice(0, 10) }));
    const conv = new ConversationManager(); const search = new ChatSearch();
    const memory = { retrieve: () => [{ text: 'remembered fact' }], appendConversation: () => {} };
    const rag = { query: async () => ({ context: 'KB: relevant doc', citations: [{ uri: 'doc://kb', title: 'KB' }] }) };
    const svc = new ChatService({ router, context: new ContextManager(), conversations: conv, search, memory, rag });

    const r = await svc.send('What is the capital of France?', { system: 'You are O-AI.' });
    s.ok('service: send ok + structured response', r.ok && !!r.messageId && !!r.conversationId && r.response.markdown.startsWith('Answer'));
    s.ok('service: lifecycle reached persisted', r.lifecycle.includes('persisted'));
    s.ok('service: persists both turns', conv.get(r.conversationId).messages.length === 2);
    s.ok('service: indexes for search', search.size() === 2);
    s.ok('service: injects RAG citations', r.response.citations.some(c => c.ref === 'doc://kb'));
    s.ok('service: empty message rejected', (await svc.send('   ')).ok === false);

    // model failure surfaces cleanly
    const failSvc = new ChatService({ router: (() => { const rt = new ModelRouter(); rt.register(new MockModelProvider({ id: 'x', capabilities: ['chat'], fail: true })); return rt; })(), context: new ContextManager(), conversations: new ConversationManager() });
    s.ok('service: model failure → ok:false', (await failSvc.send('hi')).ok === false);
  }

  // ════════════════ Benchmark — context assembly throughput ════════════════
  {
    const cm = new ContextManager();
    const convo = Array.from({ length: 30 }, (_, i) => 'turn ' + i).join('\n');
    const N = 3000, t0 = Date.now();
    for (let i = 0; i < N; i++) cm.assemble({ system: 'sys', userMessage: 'q' + i, longTermMemory: 'mem', ragResults: 'kb', recentConversation: convo }, { maxTokens: 2048 });
    const ms = Date.now() - t0;
    console.log('   ⏱  bench: ' + N + ' prompt assemblies in ' + ms + 'ms (' + (ms / N).toFixed(4) + 'ms/assembly)');
    s.ok('bench: context assembly within budget (<0.3ms)', (ms / N) < 0.3);
  }
});
