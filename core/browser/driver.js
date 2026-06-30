// ════════════════════════════════════════════════════════════════════
// O-AI Browser — Drivers (IBrowserDriver implementations)
// Spec: Volume 8 Ch2/Ch3 + the seam contract. MockBrowserDriver = an in-memory
// DOM for tests (and to prove the framework logic). DelegatingBrowserDriver wraps
// the real Chrome MV3 extension via an injected send() (the localhost bridge). A
// real Playwright/Puppeteer driver implements the same interface later (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';

// strategy match for the mock: 'text' is substring, others exact.
function matchLocator(el, loc) {
  const v = el[loc.strategy];
  if (v == null) return false;
  return loc.strategy === 'text' ? String(v).includes(String(loc.value)) : String(v) === String(loc.value);
}

class MockBrowserDriver {
  /** @param {{url?, elements?, redirects?, failNext?, evalResult?, title?}} opts */
  constructor(opts = {}) {
    this.id = 'mock';
    this._url = opts.url || 'about:blank';
    this._title = opts.title || '';
    this._els = (opts.elements || []).map((e, i) => Object.assign({ id: 'el' + i }, e));
    this._redirects = opts.redirects || {};
    this._failNext = opts.failNext || 0;
    this._evalResult = opts.evalResult;
    this.log = []; this.refreshed = 0;
  }
  _fail(op) { if (this._failNext > 0) { this._failNext--; throw new Error('mock failure: ' + op); } }
  _resolve(loc) { return this._els.find(e => matchLocator(e, loc)) || null; }

  async find(loc) { this._fail('find'); const el = this._resolve(loc); return el ? { id: el.id, strategy: loc.strategy } : null; }
  async click(loc) { this._fail('click'); const el = this._resolve(loc); if (!el) throw new Error('element not found'); el.clicked = (el.clicked || 0) + 1; this.log.push({ op: 'click', el: el.id }); return { ok: true, el: el.id }; }
  async type(loc, text) { this._fail('type'); const el = this._resolve(loc); if (!el) throw new Error('element not found'); el.value = text; this.log.push({ op: 'type', el: el.id }); return { ok: true }; }
  async select(loc, value) { const el = this._resolve(loc); if (!el) throw new Error('element not found'); el.value = value; return { ok: true }; }
  async scroll(opts) { this._scroll = opts; return { ok: true }; }
  async upload(loc, files) { const el = this._resolve(loc); if (el) el.files = files; return { ok: true }; }
  async readDom() { this._fail('readDom'); return { url: this._url, title: this._title, elements: this._els.map(e => ({ id: e.id, tag: e.tag || '', text: e.text || '', value: e.value })) }; }
  async evaluate(script) { return typeof script === 'function' ? script(this._els) : (this._evalResult !== undefined ? this._evalResult : null); }
  async navigate(url) { this._fail('navigate'); const dest = this._redirects[url] || url; const redirected = dest !== url; this._url = dest; this.log.push({ op: 'navigate', url: dest }); return { url: dest, status: 200, redirected, from: url }; }
  async screenshot() { return { ref: 'mock-screenshot', url: this._url }; }
  async refresh() { this.refreshed++; return { ok: true }; }
  url() { return this._url; }
}

// Wraps the existing extension: send(action, args) → Promise (over the bridge).
class DelegatingBrowserDriver {
  constructor(opts = {}) { this.id = opts.id || 'extension'; this._send = opts.send; if (typeof this._send !== 'function') throw new Error('DelegatingBrowserDriver requires a send(action,args) fn'); this._url = 'about:blank'; }
  async find(loc) { return this._send('find', { locator: loc }); }
  async click(loc) { return this._send('click', { locator: loc }); }
  async type(loc, text) { return this._send('type', { locator: loc, text }); }
  async select(loc, value) { return this._send('select', { locator: loc, value }); }
  async scroll(opts) { return this._send('scroll', opts); }
  async upload(loc, files) { return this._send('upload', { locator: loc, files }); }
  async readDom(opts) { return this._send('readDom', opts || {}); }
  async evaluate(script) { return this._send('evaluate', { script: String(script) }); }
  async navigate(url) { const r = await this._send('navigate', { url }); this._url = (r && r.url) || url; return r || { url, status: 0 }; }
  async screenshot() { return this._send('screenshot', {}); }
  async refresh() { return this._send('refresh', {}); }
  url() { return this._url; }
}

module.exports = { MockBrowserDriver, DelegatingBrowserDriver, matchLocator };
