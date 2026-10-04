// Time parsing + scheduler (core/scheduler/*). Run: node test/scheduler_test.js
'use strict';
const { createSuite } = require('./framework');
const T = require('../core/scheduler/timeparse');
const { createScheduler, nextOccurrence } = require('../core/scheduler/scheduler');

const NOW = new Date(2026, 9, 4, 14, 30);          // Sunday 4 Oct 2026, 2:30 PM local
const LATE = new Date(2026, 9, 4, 22, 15);         // Sunday 10:15 PM
const L = (y, mo, d, h, mi) => new Date(y, mo, d, h, mi || 0, 0, 0).getTime();
const w = (txt, now) => { const r = T.parseWhen(txt, now || NOW); return r && r.at; };

createSuite('scheduler').run(async (s) => {
  // ── relative ──
  s.eq('in 20 minutes', w('remind me in 20 minutes'), NOW.getTime() + 20 * 60000);
  s.eq('in 20 mins', w('in 20 mins'), NOW.getTime() + 20 * 60000);
  s.eq('in 20m', w('ping me in 20m'), NOW.getTime() + 20 * 60000);
  s.eq('in 2 hours', w('in 2 hours'), NOW.getTime() + 2 * 3600000);
  s.eq('in 2h', w('in 2h'), NOW.getTime() + 2 * 3600000);
  s.eq('in 1.5 hours', w('in 1.5 hours'), NOW.getTime() + 1.5 * 3600000);
  s.eq('in half an hour', w('in half an hour'), NOW.getTime() + 30 * 60000);
  s.eq('in an hour', w('call me in an hour'), NOW.getTime() + 3600000);
  s.eq('in a minute', w('in a minute'), NOW.getTime() + 60000);
  s.eq('in 3 days', w('in 3 days'), NOW.getTime() + 3 * 86400000);

  // ── clock ──
  s.eq('at 5pm', w('at 5pm'), L(2026, 9, 4, 17));
  s.eq('at 5 pm', w('at 5 pm'), L(2026, 9, 4, 17));
  s.eq('at 5:30pm', w('at 5:30pm'), L(2026, 9, 4, 17, 30));
  s.eq('at 17:30', w('at 17:30'), L(2026, 9, 4, 17, 30));
  s.eq('at noon (passed) → tomorrow', w('at noon'), L(2026, 9, 5, 12));
  s.eq('at midnight', w('at midnight'), L(2026, 9, 5, 0));
  s.eq('at 1pm passed → tomorrow 1pm', w('at 1pm'), L(2026, 9, 5, 13));
  s.eq('bare at 9 (afternoon now) → 9pm today', w('at 9'), L(2026, 9, 4, 21));
  s.eq('bare at 3 (2:30pm now) → 3pm today', w('at 3'), L(2026, 9, 4, 15));
  s.eq('bare at 9 late night → 9am tomorrow', w('at 9', LATE), L(2026, 9, 5, 9));
  s.eq('5pm with no "at"', w('remind me 5pm to stretch'), L(2026, 9, 4, 17));
  s.eq('a.m. form', w('at 7 a.m.'), L(2026, 9, 5, 7));

  // ── day words ──
  s.eq('tomorrow alone → 9am', w('tomorrow'), L(2026, 9, 5, 9));
  s.eq('tomorrow at 7 → 7am', w('tomorrow at 7'), L(2026, 9, 5, 7));
  s.eq('tomorrow at 3 → 3pm', w('tomorrow at 3'), L(2026, 9, 5, 15));
  s.eq('tomorrow morning', w('tomorrow morning'), L(2026, 9, 5, 9));
  s.eq('tomorrow afternoon', w('tomorrow afternoon'), L(2026, 9, 5, 14));
  s.eq('tomorrow evening at 7', w('tomorrow evening at 7'), L(2026, 9, 5, 19));
  s.eq('at 5pm tomorrow (swapped)', w('at 5pm tomorrow'), L(2026, 9, 5, 17));
  s.eq('tonight → 9pm', w('tonight'), L(2026, 9, 4, 21));
  s.eq('tonight at 10', w('tonight at 10'), L(2026, 9, 4, 22));
  s.eq('tonight after 9pm → +1h', w('tonight', LATE), LATE.getTime() + 3600000);
  s.eq('this evening', w('this evening'), L(2026, 9, 4, 18));
  s.eq('today at 3pm', w('today at 3pm'), L(2026, 9, 4, 15));
  s.eq('in the morning (no day word) → next 9am', w('remind me in the morning to call'), L(2026, 9, 5, 9));

  // ── weekdays ──
  s.eq('on monday → 9am', w('on monday'), L(2026, 9, 5, 9));
  s.eq('monday at 10am', w('monday at 10am'), L(2026, 9, 5, 10));
  s.eq('next friday at 6pm', w('next friday at 6pm'), L(2026, 9, 9, 18));
  s.eq('sunday (today) 9am already passed → next week', w('sunday'), L(2026, 9, 11, 9));
  s.eq('sunday at 6pm (today, still future)', w('sunday at 6pm'), L(2026, 9, 4, 18));
  s.eq('next sunday → +7', w('next sunday at 6pm'), L(2026, 9, 11, 18));

  // ── recurrence ──
  let r = T.parseWhen('every day at 8am', NOW);
  s.ok('every day at 8am', r.at === L(2026, 9, 5, 8) && r.recurrence.kind === 'daily');
  r = T.parseWhen('daily at 8', NOW); s.ok('daily at 8 → 8am', r.at === L(2026, 9, 5, 8) && r.recurrence.kind === 'daily');
  r = T.parseWhen('every morning', NOW); s.ok('every morning → 9am daily', r.at === L(2026, 9, 5, 9) && r.recurrence.kind === 'daily');
  r = T.parseWhen('every weekday at 9', NOW); s.ok('every weekday at 9 → Mon 9am', r.at === L(2026, 9, 5, 9) && r.recurrence.kind === 'weekdays');
  r = T.parseWhen('every monday at 10', NOW); s.ok('every monday at 10', r.at === L(2026, 9, 5, 10) && r.recurrence.kind === 'weekly' && r.recurrence.dow === 1);
  r = T.parseWhen('every 2 hours', NOW); s.ok('every 2 hours', r.at === NOW.getTime() + 7200000 && r.recurrence.kind === 'every' && r.recurrence.ms === 7200000);
  r = T.parseWhen('every 30 minutes', NOW); s.ok('every 30 minutes', r.recurrence.ms === 1800000);

  // ── no time → null; amounts are not clock times ──
  s.eq('no time phrase', T.parseWhen('remind me to call mom', NOW), null);
  s.eq('plain chat', T.parseWhen('what is the capital of france', NOW), null);
  s.eq('"for 5 minutes" is not 5 o\'clock', T.parseWhen('stretch for 5 minutes', NOW), null);
  s.eq('"3 tabs" is not a time', T.parseWhen('open 3 tabs', NOW), null);

  // ── rest extraction ──
  s.eq('rest strips time phrase', T.parseWhen('remind me to call mom at 5pm', NOW).rest, 'remind me to call mom');
  s.eq('rest with time in the middle', T.parseWhen('remind me at 5pm to call mom', NOW).rest, 'remind me to call mom');

  // ── parseIntent ──
  const I = (t, now) => T.parseIntent(t, now || NOW);
  let i = I('remind me to call mom at 5pm');
  s.ok('remind: kind/text/when', i && i.kind === 'remind' && i.text === 'Call mom' && i.when.at === L(2026, 9, 4, 17));
  i = I('remind me at 5pm to call mom'); s.eq('remind (time first) text', i && i.text, 'Call mom');
  i = I('set a reminder for 9am tomorrow to submit the form'); s.ok('set a reminder…', i && i.kind === 'remind' && i.text === 'Submit the form' && i.when.at === L(2026, 9, 5, 9));
  i = I('call me at 6 and remind me to take my meds'); s.ok('call + remind', i && i.kind === 'call' && i.text === 'Take my meds' && i.when.at === L(2026, 9, 4, 18));
  i = I('call me in 20 minutes'); s.ok('call, no topic → default text', i && i.kind === 'call' && /calling you/i.test(i.text) && i.when.at === NOW.getTime() + 1200000);
  i = I('ring me tomorrow at 8 about the meeting'); s.ok('ring me … about', i && i.kind === 'call' && i.text === 'The meeting' && i.when.at === L(2026, 9, 5, 8));
  i = I('give me a call at noon to remind me about lunch'); s.ok('give me a call … about lunch', i && i.kind === 'call' && i.text === 'Lunch');
  i = I('wake me up at 7'); s.ok('wake me up at 7 (2:30pm now) → 7 AM tomorrow, call', i && i.kind === 'call' && i.when.at === L(2026, 9, 5, 7));
  i = I('every day at 8am remind me to stand up'); s.ok('recurring remind', i && i.kind === 'remind' && i.text === 'Stand up' && i.when.recurrence && i.when.recurrence.kind === 'daily');
  i = I('O-AI, please remind me in 10 minutes to check the oven'); s.ok('polite prefix stripped', i && i.text === 'Check the oven');
  i = I("don't let me forget the keys tomorrow"); s.ok("don't let me forget", i && i.kind === 'remind' && /keys/i.test(i.text));
  s.eq('remind me what you said → not a schedule', I('remind me what you said'), null);
  s.eq('remind me what you said yesterday → not a schedule', I('remind me what you said at 5pm'), null);
  s.eq('what time is it → null', I('what time is it'), null);
  s.eq('call mom at 5 → not OUR call (agent task)', I('call mom at 5pm'), null);
  s.eq('remind with no time → null', I('remind me to buy milk'), null);
  s.eq('empty → null', I(''), null);

  // ── formatWhen / describeRecurrence ──
  s.eq('format in 20 min', T.formatWhen(NOW.getTime() + 20 * 60000, NOW), 'in 20 min');
  s.eq('format today', T.formatWhen(L(2026, 9, 4, 17, 30), NOW), 'today 5:30 PM');
  s.eq('format tomorrow', T.formatWhen(L(2026, 9, 5, 9), NOW), 'tomorrow 9:00 AM');
  s.eq('format weekday', T.formatWhen(L(2026, 9, 7, 10), NOW), 'Wed 10:00 AM');
  s.eq('format far date', T.formatWhen(L(2026, 9, 20, 9), NOW), 'Oct 20, 9:00 AM');
  s.eq('describe daily', T.describeRecurrence({ kind: 'daily' }), 'every day');
  s.eq('describe every 2h', T.describeRecurrence({ kind: 'every', ms: 7200000 }), 'every 2 hours');

  // ── scheduler (fake clock) ──
  let clock = NOW.getTime(), saved = null, firedLog = [];
  const mk = (initial, fire) => createScheduler({ load: () => initial || [], save: (j) => { saved = j; }, now: () => clock, fire: fire || (async (j) => { firedLog.push(j); }), setTimer: () => 1, clearTimer: () => {} });
  let sch = mk();
  const j1 = sch.add({ kind: 'remind', text: 'tea', at: clock + 60000 });
  s.ok('add returns pending job with id', j1.id && j1.status === 'pending' && saved.length === 1);
  s.eq('nothing due yet', (await sch.tick()).length, 0);
  clock += 61000;
  const f1 = await sch.tick();
  s.ok('fires when due', f1.length === 1 && firedLog[0].text === 'tea' && firedLog[0].missed === false);
  s.eq('fires exactly once', (await sch.tick()).length, 0);
  s.eq('one-shot becomes done', sch.get(j1.id).status, 'done');

  // concurrent ticks must not double-fire
  firedLog = []; let release;
  sch = mk([], () => new Promise(res => { firedLog.push(1); release = res; }));
  sch.add({ text: 'x', at: clock - 1 });
  const pA = sch.tick(), pB = sch.tick();
  await Promise.resolve(); release(); await pA; await pB;
  s.eq('overlapping ticks fire once', firedLog.length, 1);

  // cancel / snooze
  sch = mk();
  const jc = sch.add({ text: 'c', at: clock + 1000 });
  s.ok('cancel pending', sch.cancel(jc.id) && sch.get(jc.id).status === 'cancelled');
  s.ok('cancel twice is false', !sch.cancel(jc.id));
  const js = sch.add({ text: 's', at: clock + 1000 });
  const sn = sch.snooze(js.id, 10 * 60000);
  s.ok('snooze moves a pending job', sn && sn.at === clock + 10 * 60000);

  // missed while the app was off: fires once flagged missed
  firedLog = [];
  sch = mk([{ id: 'old', kind: 'remind', text: 'missed one', at: clock - 3 * 3600000, status: 'pending', recurrence: null }]);
  await sch.tick();
  s.ok('missed job reported once with missed=true', firedLog.length === 1 && firedLog[0].missed === true && sch.get('old').status === 'missed');

  // recurring: after a week asleep → ONE fire, next occurrence in the future (no burst)
  firedLog = [];
  const weekAgo = clock - 7 * 86400000;
  sch = mk([{ id: 'daily', kind: 'remind', text: 'stand up', at: weekAgo, status: 'pending', recurrence: { kind: 'daily' } }]);
  await sch.tick();
  const pend = sch.list().filter(j => j.status === 'pending');
  s.ok('one catch-up fire only', firedLog.length === 1);
  s.ok('exactly one next occurrence, in the future, same wall-clock time', pend.length === 1 && pend[0].at > clock && new Date(pend[0].at).getHours() === new Date(weekAgo).getHours());

  // fire() throwing still completes (no infinite retries)
  sch = mk([], async () => { throw new Error('boom'); });
  const je = sch.add({ text: 'e', at: clock - 1 });
  await sch.tick();
  s.ok('fire error recorded, job done', sch.get(je.id).status === 'done' && /boom/.test(sch.get(je.id).lastError));
  s.eq('and not re-fired', (await sch.tick()).length, 0);

  // finished-job cap
  const many = Array.from({ length: 260 }, (_, k) => ({ id: 'f' + k, kind: 'remind', text: 'x', at: clock - k, status: 'done', firedAt: clock - k }));
  sch = mk(many); sch.add({ text: 'trigger persist', at: clock + 1e6 });
  s.ok('finished jobs capped at 200', saved.filter(j => j.status !== 'pending').length === 200);

  // start() idempotent
  let timers = 0;
  sch = createScheduler({ load: () => [], save: () => {}, now: () => clock, fire: async () => {}, setTimer: () => { timers++; return { unref() {} }; }, clearTimer: () => {} });
  sch.start(); sch.start();
  s.eq('start twice → one timer', timers, 1);
  s.throws('missing deps throws', () => createScheduler({}));

  // nextOccurrence
  s.eq('weekdays from Friday 9am → Monday 9am', nextOccurrence({ at: L(2026, 9, 9, 9), recurrence: { kind: 'weekdays' } }, L(2026, 9, 9, 9)), L(2026, 9, 12, 9));
  s.eq('weekly monday', nextOccurrence({ at: L(2026, 9, 5, 10), recurrence: { kind: 'weekly', dow: 1 } }, L(2026, 9, 5, 10)), L(2026, 9, 12, 10));
  s.eq('every 2h skips forward past now', nextOccurrence({ at: clock - 5 * 3600000, recurrence: { kind: 'every', ms: 7200000 } }, clock), clock - 5 * 3600000 + 3 * 7200000);
});
