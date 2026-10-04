// ════════════════════════════════════════════════════════════════════
// Cloud provider layer (live-extracted from main.js): reasoning split,
// cross-chunk <think> filter, and callProvider's OpenAI-compatible branch
// (NVIDIA NIM / OpenAI / Groq / …) driven against a mocked network.
// Run: node test/providers_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const fs = require('fs');
const path = require('path');
const { createSuite } = require('./framework');
const OAIModels = require('../core/models/catalog');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
function extractFn(name) {
  let start = SRC.indexOf('function ' + name + '(');
  if (start === -1) throw new Error(name + ' not found in main.js');
  if (SRC.slice(Math.max(0, start - 6), start) === 'async ') start -= 6;
  let i = SRC.indexOf('{', start), depth = 0, end = -1;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  return SRC.slice(start, end);
}

// Mock network: each test sets `net.post` / `net.sse` handlers.
const net = { post: null, sse: null, calls: [] };
const _httpsPost = async (host, p, headers, body) => { net.calls.push({ kind: 'post', host, p, headers, body: JSON.parse(JSON.stringify(body)) }); return net.post(body); };
const _httpsPostSSE = async (host, p, headers, body, onEvent) => { net.calls.push({ kind: 'sse', host, p, headers, body: JSON.parse(JSON.stringify(body)) }); return net.sse(body, onEvent); };

// eslint-disable-next-line no-eval
const L = eval('(function(_httpsPost,_httpsPostSSE,OAIModels){ const log=()=>{}; const providersConfig=()=>({models:{}}); const saveProvidersConfig=()=>{}; const _geminiListModels=async()=>[];\n'
  + extractFn('_normModelId') + '\n' + extractFn('_provErr') + '\n' + extractFn('_splitReasoning') + '\n'
  + extractFn('_makeThinkFilter') + '\n' + extractFn('callProvider')
  + '\n; return { _splitReasoning, _makeThinkFilter, callProvider }; })')(_httpsPost, _httpsPostSSE, OAIModels);

const NV = { id: 'nvidia', host: 'integrate.api.nvidia.com', path: '/v1/chat/completions', defaultModel: OAIModels.NVIDIA_DEFAULT_MODEL, kind: 'openai', maxOut: 8192 };
const OA = { id: 'openai', host: 'api.openai.com', path: '/v1/chat/completions', defaultModel: 'gpt-4o', kind: 'openai', maxOut: 16384 };
const ok200 = (content, extra) => ({ status: 200, json: { choices: [{ message: Object.assign({ content }, extra || {}), finish_reason: 'stop' }] } });

createSuite('providers').run(async (s) => {
  const { _splitReasoning: SR, _makeThinkFilter: TF, callProvider } = L;

  // ── _splitReasoning ──
  s.eq('closed think block', SR('<think>plan it</think>The answer.'), { content: 'The answer.', reasoning: 'plan it' });
  s.eq('<thinking> tag + case-insensitive', SR('<THINKING>a</THINKING> B'), { content: 'B', reasoning: 'a' });
  s.eq('multiple blocks concatenated', SR('<think>a</think>x<think>b</think>y'), { content: 'xy', reasoning: 'a\n\nb' });
  s.eq('orphan close (template opened it)', SR('secret steps</think>Hello'), { content: 'Hello', reasoning: 'secret steps' });
  s.eq('unclosed open = truncated thought', SR('Sure. <think>half a thou'), { content: 'Sure.', reasoning: 'half a thou' });
  s.eq('plain text untouched', SR('just text'), { content: 'just text', reasoning: '' });
  s.eq('null safe', SR(null), { content: '', reasoning: '' });
  s.eq('a < b is not a tag', SR('if a < b then'), { content: 'if a < b then', reasoning: '' });

  // ── _makeThinkFilter (streaming, tags split across chunks) ──
  const run = (chunks) => { let a = '', t = ''; const f = TF(x => { a += x; }, x => { t += x; }); chunks.forEach(f.push); f.flush(); return { a, t }; };
  s.eq('tag split across chunks', run(['Hi <thi', 'nk>secret</th', 'ink> there']), { a: 'Hi  there', t: 'secret' });
  s.eq('char-by-char stream', run('<think>xy</think>ok'.split('')), { a: 'ok', t: 'xy' });
  s.eq('no tags passes through', run(['hello ', 'world']), { a: 'hello world', t: '' });
  s.eq('lone < released on flush', run(['a <']), { a: 'a <', t: '' });
  s.eq('a < b across chunks not swallowed', run(['a <', ' b']), { a: 'a < b', t: '' });
  s.eq('unclosed think flushes to thought', run(['<think>never closed']), { a: '', t: 'never closed' });
  s.eq('<thinking> variant', run(['<thinki', 'ng>q</thinking>A']), { a: 'A', t: 'q' });

  // ── callProvider: OpenAI-compatible, non-streaming ──
  net.calls = []; net.post = () => ok200('Hello from Nemotron', { reasoning_content: 'I should greet.' });
  let r = await callProvider(NV, 'nvapi-x', NV.defaultModel, [{ role: 'system', content: 'sys' }, { role: 'assistant', content: "Hi! I'm O-AI." }, { role: 'user', content: 'hi' }], 6000);
  s.ok('nvidia ok', r.ok && r.content === 'Hello from Nemotron');
  s.eq('reasoning_content captured', r.reasoning, 'I should greet.');
  s.eq('via = provider id (not "openai")', [r.via, r.provider, r.model], ['nvidia', 'nvidia', NV.defaultModel]);
  s.ok('assistant prefill before first user dropped', !net.calls[0].body.messages.some(m => m.role === 'assistant'));
  s.ok('system kept', net.calls[0].body.messages[0].role === 'system');
  s.ok('nvidia uses max_tokens', net.calls[0].body.max_tokens === 6000 && !('max_completion_tokens' in net.calls[0].body));
  s.ok('bearer header', net.calls[0].headers.Authorization === 'Bearer nvapi-x');
  s.ok('no stream flag without onToken', !net.calls[0].body.stream);

  net.calls = []; await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 20000);
  s.eq('max tokens clamped to maxOut', net.calls[0].body.max_tokens, 8192);
  net.calls = []; net.post = () => ok200('ok');
  await callProvider(OA, 'k', 'o3', [{ role: 'user', content: 'x' }], 500);
  s.ok('openai uses max_completion_tokens (o3/gpt-5 reject max_tokens)', net.calls[0].body.max_completion_tokens === 500 && !('max_tokens' in net.calls[0].body));

  net.post = () => ok200('<think>long hidden chain</think>Clean answer');
  r = await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 100);
  s.ok('inline think stripped from content', r.content === 'Clean answer' && /long hidden chain/.test(r.reasoning));

  net.post = () => ok200('<think>thinking forever and ever');
  r = await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 100);
  s.ok('answer budget spent thinking → clear error, not a blank bubble', !r.ok && /thinking/.test(r.error));
  net.post = () => ok200('');
  r = await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 100);
  s.ok('empty reply is an error', !r.ok && /empty/.test(r.error));

  // retry: refused output cap → once at 2048
  let n = 0; net.calls = [];
  net.post = (body) => (++n === 1 ? { status: 400, json: { error: { message: 'max_tokens must be <= 4096' } } } : ok200('fine'));
  r = await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 8000);
  s.ok('retried with smaller cap and succeeded', r.ok && net.calls.length === 2 && net.calls[1].body.max_tokens === 2048);
  // retry: 429 once
  n = 0; net.post = () => (++n === 1 ? { status: 429, json: { error: { message: 'rate limit' } } } : ok200('after wait'));
  r = await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 100);
  s.ok('429 retried once', r.ok && r.content === 'after wait' && n === 2);
  // no endless retries
  n = 0; net.post = () => { n++; return { status: 401, json: { error: { message: 'Invalid API key' } } }; };
  r = await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 100);
  s.ok('401 not retried, error surfaced', !r.ok && n === 1 && /Invalid API key/.test(r.error));
  net.post = () => ({ status: 422, json: { detail: 'Input validation failed' } });
  r = await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 100);
  s.ok('problem+json "detail" error read', !r.ok && /validation/.test(r.error));

  // ── callProvider: streaming (SSE) ──
  const ev = (content, reasoning) => ({ choices: [{ delta: Object.assign({}, content != null ? { content } : {}, reasoning != null ? { reasoning_content: reasoning } : {}) }] });
  let toks = '', thinks = '';
  net.calls = [];
  net.sse = async (body, onEvent) => { [ev(null, 'step one. '), ev(null, 'step two.'), ev('Hello '), ev('<thi'), ev('nk>inline</think>'), ev('world')].forEach(onEvent); return { status: 200 }; };
  r = await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 100, (t) => { toks += t; }, (t) => { thinks += t; });
  s.ok('stream flag sent', net.calls[0].kind === 'sse' && net.calls[0].body.stream === true);
  s.eq('onToken got ONLY answer text', toks, 'Hello world');
  s.ok('onReasoning got reasoning_content + inline think', /step one/.test(thinks) && /inline/.test(thinks));
  s.ok('streamed result', r.ok && r.content === 'Hello world' && r.streamed === true);

  // streamed some tokens then failed → partial, no retry (would duplicate visible text)
  n = 0;
  net.sse = async (body, onEvent) => { n++; onEvent(ev('Partial answ')); return { status: 0, error: 'socket hang up' }; };
  r = await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 100, () => {}, () => {});
  s.ok('mid-stream failure → partial:true and NOT retried', !r.ok && r.partial === true && n === 1);
  // failed before any token → retried
  n = 0;
  net.sse = async (body, onEvent) => { if (++n === 1) return { status: 503, json: { error: { message: 'busy' } } }; onEvent(ev('ok now')); return { status: 200 }; };
  r = await callProvider(NV, 'k', NV.defaultModel, [{ role: 'user', content: 'x' }], 100, () => {}, () => {});
  s.ok('pre-token 503 retried', r.ok && r.content === 'ok now' && n === 2);
});
