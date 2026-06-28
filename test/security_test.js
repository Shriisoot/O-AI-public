// ─────────────────────────────────────────────────────────────────────────
// O-AI Security core — unit tests (Volume 16: Permission Engine + Audit Log)
// Run: node test/security_test.js
// ─────────────────────────────────────────────────────────────────────────
const { PermissionEngine, DECISION } = require('../core/permission-engine');
const { AuditLog } = require('../core/audit-log');
const { ToolRegistry } = require('../core/tool-registry');

let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; console.log('✓ ' + name); } else { fail++; console.log('✗ ' + name); } }
async function main() {

  // ── PermissionEngine ──
  let store = {};
  const pe = new PermissionEngine({ load: () => store, save: (o) => { store = o; } });
  ok('low-risk auto-allow', pe.check('filesystem:read').decision === DECISION.ALLOW);
  ok('high-risk needs approval', pe.check('terminal').decision === DECISION.APPROVE);
  ok('medium-risk needs approval by default', pe.check('network').decision === DECISION.APPROVE);
  ok('trusted caller allowed', pe.check('terminal', { trusted: true }).decision === DECISION.ALLOW);
  ok('explicit per-call grant allowed', pe.check('network', { permissions: ['network'] }).decision === DECISION.ALLOW);
  pe.grant('network');
  ok('granted in profile → allow', pe.check('network').decision === DECISION.ALLOW);
  ok('grant persists to store', store.permissions.granted.includes('network'));
  pe.revoke('network');
  ok('revoked → deny (overrides grant)', pe.check('network').decision === DECISION.DENY);
  ok('revoke removes from granted', !pe.list().granted.includes('network'));
  ok('checkAll returns first non-allow', pe.checkAll(['filesystem:read', 'terminal']).permission === 'terminal');
  ok('checkAll all-allow', pe.checkAll(['filesystem:read'], { trusted: true }).decision === DECISION.ALLOW);
  // persistence across instances
  const pe2 = new PermissionEngine({ load: () => store, save: (o) => { store = o; } });
  ok('profile persists across instances', pe2.isRevoked('network'));

  // ── AuditLog ──
  let astore = {};
  const al = new AuditLog({ load: () => astore, save: (o) => { astore = o; } });
  const r1 = al.append({ actor: 'agent', action: 'tool:web_search', target: 'web_search', status: 'ok' });
  const r2 = al.append({ actor: 'agent', action: 'tool:send_email', target: 'send_email', status: 'ok', meta: { to: 'x@y.com', password: 'sekret' } });
  ok('append returns id+ts+hash', !!(r1.id && r1.ts && r1.hash));
  ok('first record prevHash=0', r1.prevHash === '0');
  ok('chain links to previous', r2.prevHash === r1.hash);
  ok('secrets redacted in audit meta', astore.auditLog[1].meta.password === '«redacted»');
  ok('persists to store', astore.auditLog.length === 2);
  ok('verify intact chain', al.verify().ok === true);
  ok('search by action', al.search({ action: 'send_email' }).length === 1);
  ok('search by status', al.search({ status: 'ok' }).length === 2);
  // tamper detection
  astore.auditLog[0].action = 'tool:HACKED';
  ok('verify detects tampering', new AuditLog({ load: () => astore, save: (o) => { astore = o; } }).verify().ok === false);

  // ── ToolRegistry + engine + audit integration ──
  let s2 = {}; let a2 = {};
  const eng = new PermissionEngine({ load: () => s2, save: (o) => { s2 = o; } });
  const log = new AuditLog({ load: () => a2, save: (o) => { a2 = o; } });
  const reg = new ToolRegistry({ permissionEngine: eng, auditLog: log });
  reg.register({ id: 'net', permissions: ['network'], run: async () => 'done' });
  reg.register({ id: 'safe', permissions: ['filesystem:read'], run: async () => 'ok' });

  let r = await reg.execute('net', {}); // no grant → needs approval, NOT executed
  ok('engine: unapproved high/med perm → needsApproval (not run)', r.needsApproval === true && !r.ok);
  r = await reg.execute('net', {}, { permissions: ['network'] }); // explicit grant → runs
  ok('engine: explicit grant runs tool', r.ok && r.result === 'done');
  r = await reg.execute('safe', {}); // low-risk → runs without grant
  ok('engine: low-risk runs without grant', r.ok && r.result === 'ok');
  eng.grant('network'); r = await reg.execute('net', {});
  ok('engine: profile grant runs tool', r.ok);
  eng.revoke('network'); r = await reg.execute('net', {});
  ok('engine: revoked → denied', !r.ok && /Permission denied/.test(r.error));
  ok('integration writes audit records', log.all().length >= 3 && log.verify().ok);
  ok('audit records the denial', log.search({ status: 'denied' }).length >= 1);

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
