// ════════════════════════════════════════════════════════════════════
// O-AI Browser — Navigation Engine
// Spec: Volume 8 Ch6 (open URLs, navigate history, wait for readiness, detect
// redirects, handle downloads; navigation events → Planner). Validates/normalizes
// URLs (rejects placeholders), tracks history, polls for readiness. Over the
// IBrowserDriver seam; emits observable navigation events (Ch1).
// ════════════════════════════════════════════════════════════════════
'use strict';

function normalizeUrl(raw) {
  let u = String(raw || '').trim();
  if (!u) return null;
  if (/^(undefined|null|the (website|url|page|link)|<.*>|example\.(com|org))$/i.test(u)) return null; // placeholder guard
  if (!/^[a-z]+:\/\//i.test(u)) { if (/^[\w-]+(\.[\w-]+)+/.test(u)) u = 'https://' + u; else return null; }
  return u;
}

class NavigationEngine {
  /** @param {{driver, bus?}} cfg */
  constructor(cfg = {}) { this._driver = cfg.driver; this._bus = cfg.bus || null; this._history = []; this._idx = -1; if (!this._driver) throw new Error('NavigationEngine requires a driver'); }

  async open(url) {
    const target = normalizeUrl(url);
    if (!target) return { ok: false, error: 'invalid or placeholder URL: ' + url };
    const r = await this._driver.navigate(target);
    this._history = this._history.slice(0, this._idx + 1); this._history.push(r.url); this._idx = this._history.length - 1;
    this._emit('BrowserNavigated', { url: r.url, redirected: !!r.redirected, status: r.status });
    return Object.assign({ ok: true }, r);
  }
  async back() { if (this._idx <= 0) return { ok: false, error: 'no history' }; this._idx--; const url = this._history[this._idx]; const r = await this._driver.navigate(url); this._emit('BrowserNavigated', { url: r.url, back: true }); return Object.assign({ ok: true }, r); }
  async forward() { if (this._idx >= this._history.length - 1) return { ok: false, error: 'no forward history' }; this._idx++; const url = this._history[this._idx]; const r = await this._driver.navigate(url); this._emit('BrowserNavigated', { url: r.url, forward: true }); return Object.assign({ ok: true }, r); }

  /** Poll a readiness predicate until true or timeout (bounded). */
  async waitForReady(predicate, opts = {}) {
    const timeout = opts.timeoutMs || 5000, interval = opts.intervalMs || 50;
    const start = Date.now();
    while (Date.now() - start < timeout) {
      let ready = false; try { ready = await predicate(); } catch (_) { ready = false; }
      if (ready) return { ok: true, waitedMs: Date.now() - start };
      await new Promise(r => setTimeout(r, interval));
    }
    return { ok: false, error: 'readiness timeout', waitedMs: Date.now() - start };
  }

  history() { return this._history.slice(); }
  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
}

module.exports = { NavigationEngine, normalizeUrl };
