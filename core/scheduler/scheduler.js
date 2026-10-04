// ═══════════════════════════════════════════════════════════════════════
// O-AI scheduler — persistent reminders and "call me at X" jobs.
// Runs in the main process so a job still fires when the window is hidden,
// and survives restarts (jobs live in the store). Everything external is
// injected (load/save/now/fire/timers) so it is fully testable in node.
// Guarantees: each occurrence fires exactly once, even if ticks overlap;
// jobs missed while O-AI was closed are reported once (not silently lost);
// recurring jobs jump straight to their next FUTURE occurrence — no burst
// of catch-up alarms after the PC was asleep for a week.
// ═══════════════════════════════════════════════════════════════════════
'use strict';

const MIN = 60000, DAY = 24 * 60 * MIN;
const MAX_FINISHED = 200;

// Next occurrence strictly after `afterMs`, in local wall-clock time (a daily 8:00 AM stays
// 8:00 AM across DST changes because we step by calendar days, not by 24h of milliseconds).
function nextOccurrence(job, afterMs) {
  const r = job && job.recurrence;
  if (!r) return null;
  if (r.kind === 'every') {
    const step = Math.max(MIN, Number(r.ms) || 0);
    let t = Number(job.at) || afterMs;
    if (t > afterMs) return t;
    const n = Math.floor((afterMs - t) / step) + 1;
    return t + n * step;
  }
  const base = new Date(Number(job.at));
  const hh = base.getHours(), mm = base.getMinutes();
  const after = new Date(afterMs);
  let d = new Date(after.getFullYear(), after.getMonth(), after.getDate(), hh, mm, 0, 0);
  const ok = (x) => r.kind === 'daily'
    || (r.kind === 'weekdays' && x.getDay() >= 1 && x.getDay() <= 5)
    || (r.kind === 'weekly' && x.getDay() === r.dow);
  for (let i = 0; i < 9; i++) {
    if (d.getTime() > afterMs && ok(d)) return d.getTime();
    d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, hh, mm, 0, 0);
  }
  return null;
}

let _seq = 0;
function newId(now) { _seq = (_seq + 1) % 1e6; return 'job_' + now.toString(36) + '_' + _seq.toString(36); }

function createScheduler(opts) {
  const o = Object.assign({ graceMs: 10 * MIN, tickMs: 15000, setTimer: setInterval, clearTimer: clearInterval }, opts || {});
  if (typeof o.load !== 'function' || typeof o.save !== 'function' || typeof o.now !== 'function' || typeof o.fire !== 'function') {
    throw new TypeError('createScheduler needs load, save, now and fire');
  }
  let jobs = [];
  try { jobs = (o.load() || []).filter(j => j && j.id && typeof j.at === 'number'); } catch (_) { jobs = []; }
  const inFlight = new Set();
  let timer = null;

  function persist() {
    const finished = jobs.filter(j => j.status !== 'pending').sort((a, b) => (b.firedAt || b.at) - (a.firedAt || a.at));
    if (finished.length > MAX_FINISHED) {
      const drop = new Set(finished.slice(MAX_FINISHED).map(j => j.id));
      jobs = jobs.filter(j => !drop.has(j.id));
    }
    try { o.save(jobs.slice()); } catch (_) {}
  }

  function add(partial) {
    const p = partial || {};
    const at = Number(p.at);
    if (!Number.isFinite(at)) throw new TypeError('job.at must be a timestamp');
    const job = {
      id: p.id || newId(o.now()),
      kind: p.kind === 'call' ? 'call' : 'remind',
      text: String(p.text || 'Your reminder').slice(0, 500),
      at,
      recurrence: p.recurrence || null,
      createdAt: o.now(),
      status: 'pending',
      firedAt: null,
      lastError: null,
      source: p.source || 'ui',
      urgent: !!p.urgent,
    };
    jobs.push(job);
    persist();
    return Object.assign({}, job);
  }

  function find(id) { return jobs.find(j => j.id === id); }
  function cancel(id) {
    const j = find(id);
    if (!j || j.status !== 'pending') return false;
    j.status = 'cancelled';
    persist();
    return true;
  }
  function snooze(id, ms) {
    const j = find(id);
    if (!j) return null;
    const until = o.now() + Math.max(MIN, Number(ms) || 10 * MIN);
    if (j.status === 'pending') { j.at = until; persist(); return Object.assign({}, j); }
    return add({ kind: j.kind, text: j.text, at: until, source: j.source, urgent: j.urgent });
  }
  function list() { return jobs.slice().sort((a, b) => a.at - b.at).map(j => Object.assign({}, j)); }
  function get(id) { const j = find(id); return j ? Object.assign({}, j) : null; }

  async function tick() {
    const now = o.now();
    const due = jobs.filter(j => j.status === 'pending' && j.at <= now && !inFlight.has(j.id));
    const fired = [];
    for (const j of due) {
      inFlight.add(j.id);                                      // claim before awaiting: no double-fire
      const missed = now - j.at > o.graceMs;
      try {
        await o.fire(Object.assign({}, j, { missed }));
      } catch (e) {
        j.lastError = String((e && e.message) || e).slice(0, 300);
      }
      j.firedAt = o.now();
      j.status = missed ? 'missed' : 'done';
      if (j.recurrence) {
        const next = nextOccurrence(j, Math.max(o.now(), j.at));
        if (next) add({ kind: j.kind, text: j.text, at: next, recurrence: j.recurrence, source: j.source, urgent: j.urgent });
      }
      inFlight.delete(j.id);
      fired.push(Object.assign({}, j));
    }
    if (fired.length) persist();
    return fired;
  }

  function start() {
    if (timer) return;
    tick().catch(() => {});                                   // catch up on launch
    timer = o.setTimer(() => { tick().catch(() => {}); }, o.tickMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  function stop() { if (timer) { o.clearTimer(timer); timer = null; } }

  return { add, cancel, snooze, list, get, tick, start, stop };
}

module.exports = { createScheduler, nextOccurrence };
