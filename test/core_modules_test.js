// ─────────────────────────────────────────────────────────────────────────
// O-AI Core Modules — unit tests (Volume 19 testing foundation)
// Runs under plain node: node test/core_modules_test.js
// Verifies EventBus, ToolRegistry, MemoryService contracts.
// ─────────────────────────────────────────────────────────────────────────
const { EventBus, CORE_EVENTS } = require('../core/event-bus');
const { ToolRegistry } = require('../core/tool-registry');
const { MemoryService } = require('../core/memory-service');

let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; console.log('✓ ' + name); } else { fail++; console.log('✗ ' + name); } }
async function main() {

  // ── EventBus ──
  const bus = new EventBus();
  let got = null;
  const off = bus.on('TaskCreated', e => { got = e; });
  const evt = bus.emit(CORE_EVENTS.TASK_CREATED, { id: 't1' });
  ok('emit delivers to subscriber', got && got.payload.id === 't1');
  ok('event carries correlationId', !!evt.correlationId);
  ok('event carries ts', typeof evt.ts === 'number');
  off(); got = null; bus.emit('TaskCreated', { id: 't2' });
  ok('unsubscribe stops delivery', got === null);
  let wild = 0; bus.on('*', () => wild++); bus.emit('Anything', {});
  ok('wildcard subscriber fires', wild === 1);
  bus.on('Boom', () => { throw new Error('bad subscriber'); });
  let after = false; bus.on('Boom', () => { after = true; });
  bus.emit('Boom', {});
  ok('one bad subscriber does not break others', after === true);
  ok('history records events', bus.history().length > 0);

  // ── ToolRegistry ──
  const reg = new ToolRegistry({ bus });
  reg.register({ id: 'echo', permissions: [], run: async (i) => i.text });
  ok('register + has', reg.has('echo'));
  ok('list returns metadata only', reg.list()[0].id === 'echo' && !('run' in reg.list()[0]));
  let r = await reg.execute('echo', { text: 'hi' });
  ok('execute returns result', r.ok && r.result === 'hi' && r.correlationId);
  r = await reg.execute('nope', {});
  ok('unknown tool fails cleanly', !r.ok && /Unknown tool/.test(r.error));
  reg.register({ id: 'netjob', permissions: ['network'], run: async () => 'done' });
  r = await reg.execute('netjob', {}, { permissions: [] });
  ok('permission gate denies missing perms', !r.ok && /Permission denied/.test(r.error));
  r = await reg.execute('netjob', {}, { permissions: ['network'] });
  ok('permission gate allows granted perms', r.ok && r.result === 'done');
  reg.register({ id: 'val', validate: (i) => i.n > 0 ? true : 'n must be > 0', run: async (i) => i.n });
  r = await reg.execute('val', { n: -1 });
  ok('input validation rejects bad input', !r.ok && /Invalid input/.test(r.error));
  reg.register({ id: 'slow', timeoutMs: 50, run: () => new Promise(res => setTimeout(() => res('late'), 300)) });
  r = await reg.execute('slow', {});
  ok('timeout enforced', !r.ok && /timed out/.test(r.error));
  reg.register({ id: 'sec', run: async () => 'k' });
  await reg.execute('sec', { password: 'hunter2', text: 'ok' });
  const secRec = reg.audit().find(a => a.id === 'sec');
  ok('audit records execution', !!secRec);
  // secrets must never appear in the bus history payloads
  const startedSec = bus.history('ToolStarted').find(e => e.payload.tool === 'sec');
  ok('secrets redacted in events', startedSec && startedSec.payload.input.password === '«redacted»');

  // ── MemoryService ──
  let store = {};
  const mem = new MemoryService({ load: () => store, save: (o) => { store = o; }, convoLimit: 3 });
  mem.appendConversation('user', 'hello');
  mem.appendConversation('assistant', 'hi there');
  ok('conversation append + get', mem.getConversation().length === 2 && mem.getConversation()[0].role === 'user');
  mem.appendConversation('user', 'a'); mem.appendConversation('user', 'b');
  ok('conversation respects limit', mem.getConversation().length === 3);
  mem.addNote('website is x.com'); mem.addNote('website is x.com');
  ok('notes de-dupe', mem.getNotes().length === 1);
  mem.addNote('ext: name is Sankalp', { replacePrefix: 'ext: ' });
  mem.addNote('ext: name is Sankalp K', { replacePrefix: 'ext: ' });
  ok('note prefix replacement', mem.getNotes().filter(n => n.text.startsWith('ext: ')).length === 1);
  mem.mergeProfile({ website: 'x.com' }); mem.mergeProfile({ name: 'S' });
  ok('profile merge keeps both', mem.getProfile().website === 'x.com' && mem.getProfile().name === 'S');
  mem.create('user', 'theme', 'dark');
  ok('generic KV create/read', mem.read('user', 'theme') === 'dark');
  mem.update('user', 'theme', 'light');
  ok('generic KV update', mem.read('user', 'theme') === 'light');
  mem.remove('user', 'theme');
  ok('generic KV remove', mem.read('user', 'theme') === undefined);
  let threw = false; try { mem.create('bogus', 'k', 1); } catch (e) { threw = true; }
  ok('invalid scope rejected', threw);
  ok('search finds across notes/convo', mem.search('website').length >= 1);
  // persistence: a second service over the same store sees the data
  const mem2 = new MemoryService({ load: () => store, save: (o) => { store = o; } });
  ok('persistence across instances', mem2.getNotes().length === mem.getNotes().length);

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
