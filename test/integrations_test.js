// ════════════════════════════════════════════════════════════════════
// Integrations test — Firebase sync + Search Console pure logic.
// These modules do live HTTPS at runtime (not exercised here); this suite
// covers the deterministic parts: Firestore typed-value round-trips, the
// owner-only security rules, and Search Console date-range math (which had a
// real UTC/local off-by-one bug that this locks down).
// ════════════════════════════════════════════════════════════════════
'use strict';
const path = require('path');
const { createSuite } = require('./framework');

const fb = require(path.join(__dirname, '..', 'core', 'integrations', 'firebase-sync'));
const sc = require(path.join(__dirname, '..', 'core', 'integrations', 'searchconsole'));

createSuite('integrations').run(async (t) => {
  // ── Firebase: Firestore typed-value encode/decode round-trips ──
  const dev = { name: 'Sankalp-PC', type: 'desktop', platform: 'win32', online: true, lastSeen: 1784300000000 };
  const df = fb._toFields(dev);
  t.ok('integer encodes as integerValue string', df.lastSeen.integerValue === '1784300000000');
  t.ok('bool encodes as booleanValue', df.online.booleanValue === true);
  t.ok('string encodes as stringValue', df.name.stringValue === 'Sankalp-PC');
  t.ok('device round-trips exactly', JSON.stringify(fb._fromFields(df)) === JSON.stringify(dev));

  const msg = { fromDevice: 'ios-abc', toDevice: 'desktop', text: 'hi there', status: 'pending', ts: 42, tags: ['x', 'y'], meta: { k: 1, deep: { z: true } } };
  const rb = fb._fromFields(fb._toFields(msg));
  t.ok('nested message round-trips (array + map)', JSON.stringify(rb) === JSON.stringify(msg));
  t.ok('array decodes to real array', Array.isArray(rb.tags) && rb.tags[1] === 'y');
  t.ok('nested map decodes', rb.meta.deep.z === true);

  const dbl = fb._fromValue(fb._toValue(3.14));
  t.ok('non-integer number survives as double', dbl === 3.14);
  t.ok('null round-trips', fb._fromValue(fb._toValue(null)) === null);

  // ── Firebase: security rules are owner-scoped ──
  t.ok('rules require auth', /request\.auth != null/.test(fb.SECURITY_RULES));
  t.ok('rules lock to the owner uid', /request\.auth\.uid == uid/.test(fb.SECURITY_RULES));
  t.ok('rules scope to users/{uid}', /match \/users\/\{uid\}/.test(fb.SECURITY_RULES));

  // ── Firebase: public API surface is present ──
  ['signInWithPassword', 'refreshIdToken', 'registerDevice', 'heartbeat', 'listDevices',
   'fetchPendingForDesktop', 'answerMessage'].forEach(fn =>
    t.ok('firebase exports ' + fn, typeof fb[fn] === 'function'));

  // ── Search Console: date-range math (LOCAL parts, not UTC — the fixed bug) ──
  const mr = sc.monthRange(new Date(2026, 6, 18));   // local July 18 2026
  t.ok('monthRange start is the 1st (local)', mr.startDate === '2026-07-01');
  t.ok('monthRange end is today', mr.endDate === '2026-07-18');
  const jan = sc.monthRange(new Date(2026, 0, 5));
  t.ok('January does not roll to previous year', jan.startDate === '2026-01-01' && jan.endDate === '2026-01-05');
  const ln = sc.lastNDays(28, new Date(2026, 6, 18));
  t.ok('lastNDays(28) spans back 28 days', ln.startDate === '2026-06-20' && ln.endDate === '2026-07-18');

  // ── Search Console: auth URL is read-only + loopback ──
  const url = sc.buildAuthUrl('CID.apps.googleusercontent.com', 'http://127.0.0.1:5123');
  t.ok('auth url targets Google accounts', url.includes('accounts.google.com'));
  t.ok('auth url uses read-only scope', /webmasters\.readonly/.test(url));
  t.ok('auth url asks for offline (refresh token)', /access_type=offline/.test(url));
});
