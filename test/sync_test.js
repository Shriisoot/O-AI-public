// ════════════════════════════════════════════════════════════════════
// O-AI Cloud Sync & Distributed Infrastructure (Vol 15) — unit + integration
// Covers: AES-256-GCM crypto (round-trip + tamper), transports, content-addressed
// ObjectStore, version-vector conflict resolution, DeviceRegistry, and a
// TWO-DEVICE end-to-end sync over a shared transport (incremental, delete,
// concurrent-conflict, E2E ciphertext-only, snapshot/restore).
// Run: node test/sync_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { AesGcmCrypto, NoopCrypto, contentHash, newSaltHex } = require('../core/sync/crypto');
const { MemoryTransport, LocalFolderTransport } = require('../core/sync/transport');
const { ObjectStore, computeDelta, recordKey } = require('../core/sync/objects');
const { vvCompare, vvMerge, vvBump, LastWriteWins, MergeFields, UserConfirm, ConflictResolver } = require('../core/sync/conflict');
const { DeviceRegistry } = require('../core/sync/device');
const { SyncEngine } = require('../core/sync/sync-engine');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }

// in-memory data facet (the "local store" the engine syncs)
function makeData(initial) {
  const self = { _store: initial || {}, read() { return JSON.parse(JSON.stringify(self._store)); }, write(ns) { self._store = JSON.parse(JSON.stringify(ns)); } };
  return self;
}
function makeState() { let m = null; return { load: () => m, save: (x) => { m = JSON.parse(JSON.stringify(x)); } }; }
// a "device" sharing the given remote transport
function makeDevice(transport, crypto) {
  const objects = new ObjectStore({ transport, crypto });
  const resolver = new ConflictResolver().register(LastWriteWins, true).register(MergeFields).register(UserConfirm);
  const device = new DeviceRegistry();
  const data = makeData({});
  const engine = new SyncEngine({ objects, resolver, device, data, state: makeState() });
  return {
    objects, resolver, device, data, engine,
    push: (...a) => engine.push(...a), pull: (...a) => engine.pull(...a), sync: (...a) => engine.sync(...a),
    status: (...a) => engine.status(...a), snapshot: (...a) => engine.snapshot(...a), restore: (...a) => engine.restore(...a),
  };
}
// a fake filesystem for LocalFolderTransport
function fakeFs() {
  const files = new Map();
  return {
    files,
    async mkdirp() {}, async writeText(p, d) { files.set(p, d); }, async readText(p) { return files.get(p); },
    async exists(p) { return files.has(p); }, async remove(p) { files.delete(p); },
    async readdir() { return [...files.keys()].map(p => p.split('/').pop()); },
  };
}

createSuite('sync').run(async (s) => {
  // ════════════════ Crypto ════════════════
  {
    const salt = newSaltHex();
    const c = new AesGcmCrypto({ passphrase: 'correct horse', salt });
    const blob = await c.encrypt('secret payload');
    s.ok('crypto: AES-GCM round-trips', (await c.decrypt(blob)) === 'secret payload');
    s.ok('crypto: ciphertext hides plaintext', !blob.includes('secret payload'));
    // same passphrase+salt on a fresh instance decrypts (deterministic key derivation)
    const c2 = new AesGcmCrypto({ passphrase: 'correct horse', salt });
    s.ok('crypto: key derivation is reproducible', (await c2.decrypt(blob)) === 'secret payload');
    // tamper: flip a byte in the ciphertext → auth tag fails
    const env = JSON.parse(blob); const ctBuf = Buffer.from(env.ct, 'base64'); ctBuf[0] ^= 0xff; env.ct = ctBuf.toString('base64');
    await asyncThrows(s, 'crypto: tamper detected (GCM auth)', () => c.decrypt(JSON.stringify(env)));
    await asyncThrows(s, 'crypto: wrong passphrase fails', () => new AesGcmCrypto({ passphrase: 'nope', salt }).decrypt(blob));
    s.ok('crypto: contentHash deterministic', contentHash('abc') === contentHash('abc') && contentHash('abc') !== contentHash('abd'));
    const n = new NoopCrypto(); s.ok('crypto: Noop round-trips', (await n.decrypt(await n.encrypt('x'))) === 'x');
  }

  // ════════════════ Transports ════════════════
  {
    const mt = new MemoryTransport();
    await mt.put('obj/a', 'AAA'); await mt.put('obj/b', 'BBB'); await mt.put('manifest', 'M');
    s.ok('transport(mem): get', (await mt.get('obj/a')) === 'AAA');
    s.ok('transport(mem): has/miss', (await mt.has('obj/a')) === true && (await mt.get('zzz')) === null);
    s.eq('transport(mem): list prefix', (await mt.list('obj/')).sort(), ['obj/a', 'obj/b']);
    await mt.remove('obj/a'); s.ok('transport(mem): remove', (await mt.has('obj/a')) === false);

    const lt = new LocalFolderTransport(fakeFs(), { root: '/sync' });
    await lt.put('obj/x', 'XYZ');
    s.ok('transport(folder): put/get round-trip', (await lt.get('obj/x')) === 'XYZ' && (await lt.has('obj/x')) === true);
    await lt.remove('obj/x'); s.ok('transport(folder): remove', (await lt.has('obj/x')) === false);
  }

  // ════════════════ ObjectStore ════════════════
  {
    const os = new ObjectStore({ transport: new MemoryTransport(), crypto: new NoopCrypto() });
    const oid1 = await os.put({ a: 1 }); const oid2 = await os.put({ a: 1 });
    s.ok('objects: content-addressed (same value → same id)', oid1 === oid2);
    s.eq('objects: get round-trips', await os.get(oid1), { a: 1 });
    s.ok('objects: missing id → undefined', (await os.get('deadbeef')) === undefined);
    // integrity: corrupt the stored blob → get throws
    const t = new MemoryTransport(); const os2 = new ObjectStore({ transport: t, crypto: new NoopCrypto() });
    const oid = await os2.put({ v: 'orig' }); await t.put('obj/' + oid, 'noop:{"v":"tampered"}');
    await asyncThrows(s, 'objects: integrity mismatch detected', () => os2.get(oid));

    const delta = computeDelta({ [recordKey('p', 'k1')]: { objectId: 'h1' }, [recordKey('p', 'k2')]: { objectId: 'h2' } }, { [recordKey('p', 'k1')]: 'h1', [recordKey('p', 'k3')]: 'h3' });
    s.eq('objects: computeDelta', { added: delta.added, changed: delta.changed, removed: delta.removed }, { added: [recordKey('p', 'k3')], changed: [], removed: [recordKey('p', 'k2')] });
  }

  // ════════════════ Conflict (version vectors) ════════════════
  {
    s.ok('vv: eq', vvCompare({ A: 1 }, { A: 1 }) === 'eq');
    s.ok('vv: dominates', vvCompare({ A: 2 }, { A: 1 }) === 'dominates');
    s.ok('vv: dominated', vvCompare({ A: 1 }, { A: 2 }) === 'dominated');
    s.ok('vv: concurrent', vvCompare({ A: 2 }, { A: 1, B: 1 }) === 'concurrent');
    s.eq('vv: merge takes elementwise max', vvMerge({ A: 2, B: 1 }, { A: 1, B: 3 }), { A: 2, B: 3 });
    s.eq('vv: bump', vvBump({ A: 1 }, 'A'), { A: 2 });

    s.ok('conflict: LWW picks newer ts', LastWriteWins.resolve({ value: 'old', ts: 1, deviceId: 'A' }, { value: 'new', ts: 2, deviceId: 'B' }).chosen.value === 'new');
    s.eq('conflict: merge combines object fields', MergeFields.resolve({ value: { a: 1 }, ts: 1 }, { value: { b: 2 }, ts: 2 }).chosen.value, { a: 1, b: 2 });
    s.ok('conflict: user-confirm defers', UserConfirm.resolve({ value: 1 }, { value: 2 }).needsUser === true);
    const r = new ConflictResolver().register(LastWriteWins, true).register(MergeFields);
    s.ok('conflict: resolver default', r.resolve({ value: 'a', ts: 2 }, { value: 'b', ts: 1 }).chosen.value === 'a');
    s.eq('conflict: resolver by id', r.resolve({ value: { a: 1 }, ts: 1 }, { value: { c: 3 }, ts: 2 }, { strategy: 'merge' }).chosen.value, { a: 1, c: 3 });
  }

  // ════════════════ DeviceRegistry ════════════════
  {
    const dr = new DeviceRegistry();
    const id = dr.selfId();
    s.ok('device: selfId stable + self trusted', id === dr.selfId() && dr.list().find(d => d.self).trusted === true);
    dr.register('dev-other', {}); dr.revoke('dev-other');
    s.ok('device: revoke', dr.isRevoked('dev-other') === true);
    dr.trust('dev-other'); s.ok('device: trust', dr.isRevoked('dev-other') === false);
    dr.setPref('autoSync', false); s.ok('device: prefs', dr.getPref('autoSync', true) === false);
  }

  // ════════════════ Two-device end-to-end sync (shared transport) ════════════════
  {
    const remote = new MemoryTransport();           // the shared "cloud"
    const A = makeDevice(remote, new NoopCrypto());
    const B = makeDevice(remote, new NoopCrypto());

    // A creates state and pushes; B pulls and converges
    A.data._store = { profile: { name: 'Alice', city: 'NYC' }, notes: { n1: 'hello' } };
    const pushA = await A.push();
    s.ok('e2e: push uploads records', pushA.ok && pushA.uploaded === 3);
    const pullB = await B.pull();
    s.ok('e2e: pull applies remote records', pullB.applied === 3 && B.data._store.profile.name === 'Alice' && B.data._store.notes.n1 === 'hello');

    // incremental: A changes one field → only 1 object uploaded; B converges
    A.data._store.profile.name = 'Alicia';
    const pushA2 = await A.push();
    s.ok('e2e: incremental push uploads only the delta', pushA2.uploaded === 1);
    await B.pull(); s.ok('e2e: incremental change converges', B.data._store.profile.name === 'Alicia');

    // delete: A removes a key → tombstone → B removes it on pull
    delete A.data._store.notes.n1;
    await A.push(); await B.pull();
    s.ok('e2e: deletion propagates (tombstone)', !(B.data._store.notes && B.data._store.notes.n1));

    // status reflects pending local edits before a push
    B.data._store.profile.city = 'LA';
    s.ok('e2e: status reports pending delta', B.status().pending.changed === 1);
  }

  // ════════════════ Concurrent conflict → LWW converges ════════════════
  {
    const remote = new MemoryTransport();
    const A = makeDevice(remote, new NoopCrypto());
    const B = makeDevice(remote, new NoopCrypto());
    // common base
    A.data._store = { profile: { name: 'base' } }; await A.push(); await B.pull();
    // both edit the SAME record offline, A first then B (so B's ts is newer)
    A.data._store.profile.name = 'alice'; await A.push();
    await sleep(5);
    B.data._store.profile.name = 'bob'; await B.push();           // concurrent with A's edit
    const pullA = await A.pull();                                  // A sees the conflict
    s.ok('conflict-e2e: concurrency detected', pullA.conflicts >= 1);
    s.ok('conflict-e2e: LWW newest wins + converges', A.data._store.profile.name === 'bob');
  }

  // ════════════════ E2E encryption — transport holds ciphertext only ════════════════
  {
    const remote = new MemoryTransport();
    const A = makeDevice(remote, new AesGcmCrypto({ passphrase: 'pw', salt: newSaltHex() }));
    A.data._store = { profile: { name: 'TopSecret' } };
    await A.push();
    const objKey = (await remote.list('obj/'))[0];
    const raw = await remote.get(objKey);
    s.ok('e2e-crypto: stored blob is ciphertext (no plaintext leak)', !raw.includes('TopSecret') && JSON.parse(raw).ct);
  }

  // ════════════════ Backup / restore (Ch13) ════════════════
  {
    const remote = new MemoryTransport();
    const A = makeDevice(remote, new NoopCrypto());
    A.data._store = { profile: { name: 'v1' } }; await A.push();
    const snap = await A.snapshot('backup');
    s.ok('backup: snapshot created', snap.ok && !!snap.id);
    A.data._store.profile.name = 'v2'; await A.push();
    const res = await A.restore(snap.id);
    s.ok('backup: point-in-time restore', res.ok && A.data._store.profile.name === 'v1');
  }
});
