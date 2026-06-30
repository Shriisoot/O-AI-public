// ════════════════════════════════════════════════════════════════════
// O-AI Browser Automation Framework (Vol 8) — unit + integration + bench
// Covers: locator fallback chain, mock driver, session/tab/profile manager,
// navigation (normalize/history/readiness), the Ch16 retry/recovery ladder, page
// interaction (with recovery), form automation (schema + credential safety), auth
// (credential-safe), and the BrowserService + planner tools.
// Run: node test/browser_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { ElementLocator } = require('../core/browser/locator');
const { MockBrowserDriver } = require('../core/browser/driver');
const { BrowserSessionManager } = require('../core/browser/session');
const { NavigationEngine, normalizeUrl } = require('../core/browser/navigation');
const { RetryRecovery } = require('../core/browser/recovery');
const { PageInteraction } = require('../core/browser/interaction');
const { FormAutomation } = require('../core/browser/forms');
const { BrowserAuth } = require('../core/browser/auth');
const { BrowserService } = require('../core/browser/browser-service');
const { ToolRegistry } = require('../core/tool-registry');
const { ApiRegistry } = require('../core/sdk/api-registry');

const els = () => [
  { css: '#search', tag: 'input', aria: 'Search box' },
  { css: '#go', tag: 'button', text: 'Search', role: 'button' },
  { css: '#user', tag: 'input', aria: 'Username' },
];
async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }

createSuite('browser').run(async (s) => {
  // ════════════════ Locator (fallback chain) ════════════════
  {
    const L = new ElementLocator();
    s.eq('locator: chain ordered by strategy', L.chain({ text: 'x', css: '#a' }).map(c => c.strategy), ['css', 'text']);
    s.eq('locator: string → css', L.chain('#a'), [{ strategy: 'css', value: '#a' }]);
    s.eq('locator: {strategy,value} passthrough', L.chain({ strategy: 'role', value: 'button' }), [{ strategy: 'role', value: 'button' }]);
    const d = new MockBrowserDriver({ elements: els() });
    s.ok('locator: resolve first matching strategy', (await L.resolve(d, { css: '#go' })).strategy === 'css');
    const fb = await L.resolve(d, { css: '#missing', text: 'Search' });
    s.ok('locator: falls back to text when css misses', fb && fb.strategy === 'text');
    s.ok('locator: no match → null', (await L.resolve(d, { css: '#nope' })) === null);
    await asyncThrows(s, 'locator: empty spec throws', () => L.resolve(d, {}));
  }

  // ════════════════ Mock driver ════════════════
  {
    const d = new MockBrowserDriver({ elements: els(), redirects: { 'http://a': 'http://b' } });
    s.ok('driver: find by css', !!(await d.find({ strategy: 'css', value: '#go' })));
    await d.click({ strategy: 'css', value: '#go' }); s.ok('driver: click logged', d.log.some(l => l.op === 'click'));
    await d.type({ strategy: 'css', value: '#search' }, 'hello'); s.ok('driver: type sets value', (await d.readDom()).elements.find(e => e.id === 'el0').value === 'hello');
    const nav = await d.navigate('http://a'); s.ok('driver: navigate + redirect', nav.url === 'http://b' && nav.redirected === true);
    const f = new MockBrowserDriver({ elements: els(), failNext: 1 });
    await asyncThrows(s, 'driver: failNext throws once', () => f.find({ strategy: 'css', value: '#go' }));
    s.ok('driver: recovers after failNext', !!(await f.find({ strategy: 'css', value: '#go' })));
  }

  // ════════════════ Session manager ════════════════
  {
    const sm = new BrowserSessionManager();
    const sess = sm.create({ profile: 'work' });
    s.ok('session: create with profile', sess.profile === 'work' && sess.id.startsWith('sess_'));
    const tab = sm.newTab(sess.id, 'https://x.com');
    s.ok('session: newTab → active', sm.activeTab(sess.id).id === tab.id && sm.tabs(sess.id).length === 1);
    const tab2 = sm.newTab(sess.id, 'https://y.com'); sm.closeTab(sess.id, tab2.id);
    s.ok('session: closeTab updates active', sm.activeTab(sess.id).id === tab.id);
    s.ok('session: list + workspace isolation', sm.list()[0].workspace === sess.id);
    const snap = sm.snapshot(); const sm2 = new BrowserSessionManager().restore(snap);
    s.ok('session: snapshot + restore', sm2.get(sess.id).profile === 'work');
    sm.close(sess.id); s.ok('session: close', sm.get(sess.id) === null);
  }

  // ════════════════ Navigation engine ════════════════
  {
    s.ok('nav: normalize adds https', normalizeUrl('mysite.com') === 'https://mysite.com');
    s.ok('nav: rejects placeholder', normalizeUrl('the website') === null && normalizeUrl('undefined') === null);
    const ne = new NavigationEngine({ driver: new MockBrowserDriver({ redirects: { 'https://a.com': 'https://b.com' } }) });
    s.ok('nav: open rejects invalid', (await ne.open('  ')).ok === false);
    const r = await ne.open('a.com'); s.ok('nav: open + redirect detected', r.ok && r.redirected === true && r.url === 'https://b.com');
    await ne.open('c.com'); s.ok('nav: history tracked', ne.history().length === 2);
    s.ok('nav: back', (await ne.back()).url === 'https://b.com');
    s.ok('nav: waitForReady true', (await ne.waitForReady(() => true)).ok === true);
    s.ok('nav: waitForReady timeout', (await ne.waitForReady(() => false, { timeoutMs: 30, intervalMs: 10 })).ok === false);
  }

  // ════════════════ Retry & recovery (Ch16 ladder) ════════════════
  {
    const rr = new RetryRecovery();
    s.ok('recovery: success first try', (await rr.run(async () => 'ok')).attempts === 1);
    let n = 0;
    const out = await rr.run(async () => { if (++n < 3) throw new Error('flaky'); return 'recovered'; });
    s.ok('recovery: recovers after retries', out.ok && out.result === 'recovered' && out.steps.length >= 2);
    let refreshed = 0, m = 0;
    // fail the initial + retry-locator + retry-action rungs (3 failures) so the
    // ladder reaches the 'refresh' rung (i=3), then succeed.
    await rr.run(async () => { if (++m < 4) throw new Error('still'); return 'ok'; }, { refresh: () => { refreshed++; } });
    s.ok('recovery: refresh hook invoked', refreshed >= 1);
    await asyncThrows(s, 'recovery: exhausted → escalates (throws)', () => rr.run(async () => { throw new Error('always'); }));
    const esc = await rr.run(async () => { throw new Error('x'); }, { onEscalate: () => ({ ok: false, escalated: true }) });
    s.ok('recovery: onEscalate hook', esc.escalated === true);
  }

  // ════════════════ Page interaction (with recovery) ════════════════
  {
    const d = new MockBrowserDriver({ elements: els() });
    const ix = new PageInteraction({ driver: d, locator: new ElementLocator(), recovery: new RetryRecovery() });
    const c = await ix.click({ css: '#go' });
    s.ok('interaction: click resolves + acts', c.ok && c.strategy === 'css');
    await ix.type({ css: '#search' }, 'query'); s.ok('interaction: type', (await ix.readDom()).elements.find(e => e.id === 'el0').value === 'query');

    // transient failure recovers via the ladder
    const flaky = new MockBrowserDriver({ elements: els(), failNext: 1 });
    const ix2 = new PageInteraction({ driver: flaky, locator: new ElementLocator(), recovery: new RetryRecovery() });
    const r = await ix2.click({ css: '#go' });
    s.ok('interaction: recovers from transient failure', r.ok && r.steps.includes('retry-locator'));

    // missing element → recovery exhausts
    const empty = new PageInteraction({ driver: new MockBrowserDriver({ elements: [] }), locator: new ElementLocator(), recovery: new RetryRecovery() });
    await asyncThrows(s, 'interaction: missing element → escalates', () => empty.click({ css: '#none' }));
    s.ok('interaction: evaluate', (await ix.evaluate(() => 42)).result === 42);
  }

  // ════════════════ Form automation (schema + credential safety) ════════════════
  {
    const d = new MockBrowserDriver({ elements: [{ css: '#name' }, { css: '#submit' }] });
    const ix = new PageInteraction({ driver: d, locator: new ElementLocator(), recovery: new RetryRecovery() });
    const forms = new FormAutomation({ interaction: ix });

    const r = await forms.fill([{ name: 'name', locator: { css: '#name' }, value: 'Alice' }], { submit: { css: '#submit' } });
    s.ok('forms: fill + submit', r.ok && r.filled === 1 && r.submitted === true);
    s.ok('forms: credential field blocked', (await forms.fill([{ name: 'password', locator: { css: '#p' }, value: 'x' }])).blocked.includes('password'));
    const bad = await forms.fill([{ name: 'age', locator: { css: '#age' }, value: 'NaN' }], { schema: { type: 'object', properties: { age: { type: 'integer' } } } });
    s.ok('forms: schema validation blocks before submit', bad.ok === false && !!bad.validation);
  }

  // ════════════════ Auth (credential-safe) ════════════════
  {
    const auth = new BrowserAuth();
    auth.saveProfile('work', { cookies: [{ name: 'sid', value: 'SECRET123' }], session: 'tok_abc' });
    s.ok('auth: getProfile full (for driver)', auth.getProfile('work').session === 'tok_abc');
    s.ok('auth: list never exposes secrets', !JSON.stringify(auth.list()).includes('SECRET123') && !JSON.stringify(auth.list()).includes('tok_abc'));
    const view = auth.exposeToModel('work');
    s.ok('auth: model view redacts credentials', view.session === '«redacted»' && JSON.stringify(view).indexOf('SECRET123') === -1);
    s.ok('auth: hasProfile', auth.hasProfile('work') && !auth.hasProfile('none'));
  }

  // ════════════════ BrowserService (integration + tools) ════════════════
  {
    const d = new MockBrowserDriver({ elements: els() });
    const locator = new ElementLocator(); const recovery = new RetryRecovery();
    const ix = new PageInteraction({ driver: d, locator, recovery });
    const svc = new BrowserService({
      driver: d, locator, session: new BrowserSessionManager(),
      navigation: new NavigationEngine({ driver: d }), interaction: ix,
      forms: new FormAutomation({ interaction: ix }), auth: new BrowserAuth(),
    });
    s.ok('service: openPage', (await svc.openPage('mysite.com')).url === 'https://mysite.com');
    s.ok('service: click', (await svc.click({ css: '#go' })).ok === true);
    s.ok('service: type + read', (await svc.type({ css: '#search' }, 'hi'), (await svc.readDom()).elements.find(e => e.id === 'el0').value === 'hi'));
    s.ok('service: fillForm', (await svc.fillForm([{ name: 'q', locator: { css: '#search' }, value: 'x' }])).ok === true);

    const tools = new ToolRegistry();
    svc.registerTools(tools);
    s.ok('service: registers planner tools', tools.has('browser_open') && tools.has('browser_click') && tools.has('browser_evaluate'));
    const ex = await tools.execute('browser_open', { url: 'other.com' }, { permissions: ['browser:navigate'] });
    s.ok('service: browser_open tool runs', ex.ok && ex.result.url === 'https://other.com');
    const denied = await tools.execute('browser_read', {}, { permissions: [] });
    s.ok('service: tool permission-gated (browser:read)', denied.ok === false && /Permission denied/.test(denied.error));

    const api = new ApiRegistry({ apiVersion: '1.0.0' });
    svc.registerApi(api);
    s.ok('service: registers browser.* API', api.has('browser.open') && api.has('browser.act'));
  }

  // ════════════════ Benchmark — locate + click throughput ════════════════
  {
    const d = new MockBrowserDriver({ elements: els() });
    const ix = new PageInteraction({ driver: d, locator: new ElementLocator(), recovery: new RetryRecovery() });
    const N = 3000, t0 = Date.now();
    for (let i = 0; i < N; i++) await ix.click({ css: '#missing', text: 'Search' }); // exercises the fallback chain
    const ms = Date.now() - t0;
    console.log('   ⏱  bench: ' + N + ' locate+click (with fallback) in ' + ms + 'ms (' + (ms / N).toFixed(4) + 'ms/op)');
    s.ok('bench: interaction overhead within budget (<0.3ms/op)', (ms / N) < 0.3);
  }
});
