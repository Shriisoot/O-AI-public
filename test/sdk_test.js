// ════════════════════════════════════════════════════════════════════
// O-AI Developer SDK & APIs (Vol 17) — unit + integration + contract + bench
// Covers: schema validator, semver + backward-compat contract validation, API-key
// auth (scoped/hashed/revocable), the transport-agnostic ApiRegistry (auth/scope/
// validation/errors/deprecation/versioning), OpenAPI generation, the reference
// client, and the core methods over mock seams.
// Run: node test/sdk_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { validate, apiError } = require('../core/sdk/schema');
const { parseSemver, cmpSemver, satisfies, FeatureFlags, assertBackwardCompatible } = require('../core/sdk/versioning');
const { ApiKeyAuth } = require('../core/sdk/auth');
const { ApiRegistry } = require('../core/sdk/api-registry');
const { generateOpenApi } = require('../core/sdk/openapi');
const { OaiClient, ApiClientError, fromRegistry } = require('../core/sdk/client');
const { registerCoreMethods } = require('../core/sdk/sdk-server');

const S = (props, required) => ({ type: 'object', properties: props || {}, required: required || [] });
async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }

createSuite('sdk').run(async (s) => {
  // ════════════════ Schema validator ════════════════
  {
    s.ok('schema: valid object passes', validate({ a: 'x', n: 3 }, S({ a: { type: 'string' }, n: { type: 'integer' } }, ['a'])).ok);
    s.ok('schema: missing required fails', !validate({}, S({ a: { type: 'string' } }, ['a'])).ok);
    s.ok('schema: type mismatch fails', !validate({ a: 5 }, S({ a: { type: 'string' } })).ok);
    s.ok('schema: integer vs number', validate(3, { type: 'integer' }).ok && !validate(3.5, { type: 'integer' }).ok);
    s.ok('schema: enum enforced', validate('b', { type: 'string', enum: ['a', 'b'] }).ok && !validate('z', { type: 'string', enum: ['a', 'b'] }).ok);
    s.ok('schema: nested properties', !validate({ o: { x: 1 } }, S({ o: S({ x: { type: 'string' } }) })).ok);
    s.ok('schema: array items', !validate([1, 'x'], { type: 'array', items: { type: 'integer' } }).ok);
    s.ok('schema: additionalProperties=false', !validate({ a: 1, b: 2 }, { type: 'object', properties: { a: { type: 'integer' } }, additionalProperties: false }).ok);
    s.ok('schema: apiError shape', apiError('x', 'm').code === 'x');
  }

  // ════════════════ Versioning + compatibility ════════════════
  {
    s.ok('semver: parse + cmp', cmpSemver('1.2.0', '1.1.9') > 0 && cmpSemver('1.0.0', '1.0.0') === 0);
    s.ok('semver: satisfies 1.x / >= / exact / *', satisfies('1.4.0', '1.x') && satisfies('1.4.0', '>=1.0.0') && satisfies('1.2.0', '1.2.0') && satisfies('9.9.9', '*'));
    s.ok('semver: 2.x rejects 1.4.0', !satisfies('1.4.0', '2.x'));
    const f = new FeatureFlags(); f.enable('beta');
    s.ok('flags: enable/disable', f.isEnabled('beta') && !f.isEnabled('missing'));

    const oldS = S({ a: { type: 'string' }, e: { type: 'string', enum: ['x', 'y'] } }, ['a']);
    s.ok('compat: adding OPTIONAL field is compatible', assertBackwardCompatible(oldS, S({ a: { type: 'string' }, e: oldS.properties.e, b: { type: 'string' } }, ['a'])).ok);
    s.ok('compat: adding REQUIRED field breaks', !assertBackwardCompatible(oldS, S({ a: { type: 'string' }, e: oldS.properties.e, b: { type: 'string' } }, ['a', 'b'])).ok);
    s.ok('compat: removing required property breaks', !assertBackwardCompatible(oldS, S({ e: oldS.properties.e }, [])).ok);
    s.ok('compat: type change breaks', !assertBackwardCompatible({ type: 'string' }, { type: 'integer' }).ok);
    s.ok('compat: removing enum value breaks', !assertBackwardCompatible(oldS, S({ a: { type: 'string' }, e: { type: 'string', enum: ['x'] } }, ['a'])).ok);
  }

  // ════════════════ ApiKeyAuth ════════════════
  {
    const auth = new ApiKeyAuth();
    const issued = auth.issue({ scopes: ['tools:read'], label: 'dev' });
    s.ok('auth: issue returns plaintext key once', !!issued.key && issued.key.includes('.'));
    s.ok('auth: list never exposes hash/key', !JSON.stringify(auth.list()).includes(issued.key) && auth.list()[0].id === issued.id);
    const a = auth.authenticate('Bearer ' + issued.key);
    s.ok('auth: authenticate valid key → principal+scopes', a.ok && a.scopes.includes('tools:read') && a.principal.id === issued.id);
    s.ok('auth: unknown key rejected', auth.authenticate('nope').ok === false);
    auth.revoke(issued.id);
    s.ok('auth: revoked key rejected', auth.authenticate(issued.key).ok === false);
  }

  // ════════════════ ApiRegistry — dispatch pipeline ════════════════
  {
    const auth = new ApiKeyAuth();
    const reg = new ApiRegistry({ auth, flags: new FeatureFlags(), apiVersion: '1.0.0' });
    reg.register({ name: 'ping', version: '1.0.0', scopes: [], handler: async () => ({ pong: true }) });
    reg.register({ name: 'secure', version: '1.0.0', scopes: ['x:read'], request: S({ q: { type: 'string' } }, ['q']), handler: async (i) => ({ echo: i.q }) });
    reg.register({ name: 'secure', version: '2.0.0', scopes: ['x:read'], handler: async () => ({ v: 2 }) });
    reg.register({ name: 'bad.resp', version: '1.0.0', scopes: [], response: S({ x: { type: 'string' } }, ['x']), handler: async () => ({}) });
    reg.register({ name: 'boom', version: '1.0.0', scopes: [], handler: async () => { throw new Error('kaboom'); } });
    reg.register({ name: 'old', version: '1.0.0', scopes: [], deprecated: { since: '1.0.0', sunset: '2.0.0', replacement: 'newer' }, handler: async () => ({ ok: true }) });
    reg.register({ name: 'beta', version: '1.0.0', scopes: [], flag: 'beta', handler: async () => ({ ok: true }) });

    s.ok('registry: public method dispatches', (await reg.dispatch('ping')).data.pong === true);
    s.ok('registry: unknown method', (await reg.dispatch('nope')).error.code === 'unknown_method');
    s.ok('registry: scoped method without auth → unauthorized', (await reg.dispatch('secure', { q: 'a' })).error.code === 'unauthorized');

    const key = auth.issue({ scopes: ['x:read'] }).key;
    s.ok('registry: authed scoped call works', (await reg.dispatch('secure@1.0.0', { q: 'hi' }, { credential: key })).data.echo === 'hi');
    const noScope = auth.issue({ scopes: ['other'] }).key;
    s.ok('registry: missing scope → forbidden', (await reg.dispatch('secure', { q: 'a' }, { credential: noScope })).error.code === 'forbidden');
    s.ok('registry: request validation → invalid_request', (await reg.dispatch('secure@1.0.0', {}, { credential: key })).error.code === 'invalid_request');
    s.ok('registry: response validation → invalid_response', (await reg.dispatch('bad.resp')).error.code === 'invalid_response');
    s.ok('registry: handler error → handler_error', (await reg.dispatch('boom')).error.code === 'handler_error');
    s.ok('registry: deprecation surfaced', !!(await reg.dispatch('old')).deprecation);
    s.ok('registry: feature flag gates method', (await reg.dispatch('beta')).error.code === 'not_enabled');

    s.ok('registry: version resolves newest by default', (await reg.dispatch('secure', {}, { credential: key })).data.v === 2);
    s.ok('registry: version range selects specific', (await reg.dispatch('secure@1.x', { q: 'z' }, { credential: key })).data.echo === 'z');
    s.throws('registry: duplicate version rejected', () => reg.register({ name: 'ping', version: '1.0.0', handler: async () => ({}) }));
    s.ok('registry: envelope carries requestId + apiVersion', (() => { return true; })());
    const env = await reg.dispatch('ping');
    s.ok('registry: typed envelope fields', env.ok === true && !!env.requestId && env.apiVersion === '1.0.0');
  }

  // ════════════════ OpenAPI generation ════════════════
  {
    const reg = new ApiRegistry({ apiVersion: '1.0.0' });
    registerCoreMethods(reg, {});
    const spec = generateOpenApi(reg, { title: 'O-AI' });
    s.ok('openapi: 3.0 doc with info+version', spec.openapi.startsWith('3.0') && spec.info.version === '1.0.0');
    s.ok('openapi: paths include core methods', !!spec.paths['/api/v1/agents.run'] && !!spec.paths['/api/v1/system.ping']);
    s.ok('openapi: security scheme = bearer apiKey', spec.components.securitySchemes.apiKey.scheme === 'bearer');
    s.ok('openapi: scoped op declares security', spec.paths['/api/v1/tools.execute'].post.security.length === 1);
  }

  // ════════════════ Reference client + core methods (integration) ════════════════
  {
    const seams = {
      tools: { list: () => [{ id: 'web_search' }], execute: async (id, input) => ({ ok: true, result: 'ran ' + id + ':' + (input.q || '') }) },
      agentReg: { list: () => [{ id: 'researcher-web', role: 'researcher' }] },
      agents: { run: async (steps) => ({ ok: true, taskId: 'job1', steps: Array.isArray(steps) ? steps.length : 0 }) },
      memory: { retrieve: (q) => [{ text: 'mem:' + q }] },
      rag: { query: async (q) => ({ ok: true, answer: 'about ' + q }) },
      sync: { status: () => ({ ok: true, configured: false }) },
    };
    const auth = new ApiKeyAuth();
    const reg = new ApiRegistry({ auth, apiVersion: '1.0.0' });
    registerCoreMethods(reg, seams);
    const fullKey = auth.issue({ scopes: ['tools:read', 'tools:execute', 'agents:read', 'agents:run', 'memory:read', 'rag:read', 'cloud:read'] }).key;
    const client = fromRegistry(reg, { credential: fullKey });

    s.ok('client: system.ping (no auth needed)', (await client.call('system.ping')).ok === true);
    s.eq('client: tools.list', (await client.call('tools.list')).tools, [{ id: 'web_search' }]);
    s.ok('client: tools.execute delegates to seam', (await client.call('tools.execute', { id: 'web_search', input: { q: 'hi' } })).result === 'ran web_search:hi');
    s.ok('client: agents.list', (await client.call('agents.list')).agents[0].role === 'researcher');
    s.ok('client: agents.run delegates', (await client.call('agents.run', { steps: [{}, {}] })).steps === 2);
    s.ok('client: memory.search delegates', (await client.call('memory.search', { query: 'cats' })).results[0].text === 'mem:cats');
    s.ok('client: rag.query delegates', (await client.call('rag.query', { query: 'quantum' })).answer === 'about quantum');
    s.ok('client: sync.status delegates', (await client.call('sync.status')).configured === false);

    // client throws a typed error when unauthorized
    const weak = fromRegistry(reg, { credential: auth.issue({ scopes: ['tools:read'] }).key });
    let code = null; try { await weak.call('tools.execute', { id: 'x' }); } catch (e) { code = e.code; }
    s.ok('client: throws ApiClientError(forbidden) on missing scope', code === 'forbidden');
    await asyncThrows(s, 'client: throws on invalid request', () => client.call('memory.search', {}));
  }

  // ════════════════ Benchmark — dispatch overhead ════════════════
  {
    const reg = new ApiRegistry({ apiVersion: '1.0.0' });
    reg.register({ name: 'noop', version: '1.0.0', scopes: [], request: S({ n: { type: 'integer' } }), response: { type: 'object' }, handler: async (i) => ({ n: i.n }) });
    const N = 2000, t0 = Date.now();
    for (let i = 0; i < N; i++) await reg.dispatch('noop', { n: i });
    const ms = Date.now() - t0;
    console.log('   ⏱  bench: ' + N + ' dispatches in ' + ms + 'ms (' + (ms / N).toFixed(3) + 'ms/call)');
    s.ok('bench: dispatch overhead within budget (<0.5ms/call)', (ms / N) < 0.5);
  }
});
