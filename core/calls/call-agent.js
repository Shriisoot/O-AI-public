// ═══════════════════════════════════════════════════════════════════════
// O-AI call agent — the conversation logic for when the OWNER calls the spare
// Instagram account and talks to O-AI. Pure (no Electron), so every safety rule
// here is unit-tested:
//   • Nothing on the PC happens until the caller says the call passcode
//     (stored only as a salted scrypt hash; 3 wrong tries lock the call).
//   • No passcode configured → chat only, never actions.
//   • Sending email and multi-step agent tasks are read back and need a spoken "yes".
//   • Shell commands and file deletion are never allowed over a call.
// main.js wires it to speech-to-text, the brain (llmChat) and Kokoro voice.
// ═══════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');

const WORD_DIGITS = { zero: '0', oh: '0', o: '0', one: '1', won: '1', two: '2', to: '2', too: '2', three: '3', tree: '3', four: '4', for: '4', fore: '4', five: '5', six: '6', seven: '7', eight: '8', ate: '8', nine: '9', niner: '9' };
const AMBIGUOUS = new Set(['oh', 'o', 'to', 'too', 'for', 'fore', 'won', 'ate', 'tree']);
const MAX_TRIES = 3;

// "one two three four", "1 2 3 4", "1-2-3-4", "my code is 4 7 1 9" → "1234" / "4719"
function normalizeSpokenCode(text) {
  const words = String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  let out = '';
  for (const w of words) {
    if (/^\d+$/.test(w)) out += w;
    else if (Object.prototype.hasOwnProperty.call(WORD_DIGITS, w) && (!AMBIGUOUS.has(w) || out.length)) out += WORD_DIGITS[w]; // "to"/"for"/"oh" count only once digits have started
  }
  return out;
}
function isValidPasscode(code) { return /^\d{4,8}$/.test(String(code || '')); }
function hashPasscode(code, saltHex) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(code), Buffer.from(salt, 'hex'), 32).toString('hex');
  return { salt, hash };
}
function checkPasscode(code, saltHex, hashHex) {
  if (!isValidPasscode(code) || !saltHex || !hashHex) return false;
  try {
    const got = crypto.scryptSync(String(code), Buffer.from(saltHex, 'hex'), 32);
    const want = Buffer.from(String(hashHex), 'hex');
    return want.length === got.length && crypto.timingSafeEqual(got, want);
  } catch (_) { return false; }
}

const END_RX = /^(?:ok(?:ay)?[,\s]+)?(?:bye|goodbye|good bye|bye bye|see you|talk (?:to you )?later|hang up|end (?:the )?call|that'?s all|that is all|nothing else|i'?m done|thanks,? bye)\b/i;
const YES_RX = /^(?:yes|yeah|yep|yup|sure|correct|do it|go ahead|send it|confirm|confirmed|please do|absolutely|ok(?:ay)?)(?:[\s,]+(?:please|do it|send it|go ahead|thanks|thank you|that'?s right|correct))*[\s.!]*$/i;
const HEDGE_RX = /\b(?:no|not|don'?t|wait|hold|stop|cancel|change|but|actually|instead|never ?mind|later|hang on)\b/i;
const NO_RX = /^(?:no|nope|nah|cancel|don'?t|stop|wait|never mind|nevermind|hold on)\b/i;
function isEnd(t) { return END_RX.test(String(t || '').trim()); }
function isYes(t) { const s = String(t || '').trim(); return YES_RX.test(s) && !HEDGE_RX.test(s); }
function isNo(t) { return NO_RX.test(String(t || '').trim()); }

// Action tags the model may emit during a call, and what each needs.
const CALL_ACTIONS = {
  remind: 'ok', reminder: 'ok', call_me: 'ok', call_me_now: 'ok', ring_me: 'ok', list_reminders: 'ok', cancel_reminder: 'ok',
  ig_messages: 'ok', ig_dm: 'ok', save_pdf: 'ok', pdf: 'ok',
  open: 'ok', launch: 'ok', fetch_url: 'ok', visit: 'ok', create_folder: 'ok',
  mail: 'confirm', email: 'confirm', send_email: 'confirm', agent_task: 'confirm', create_file: 'confirm', write_file: 'confirm',
  run: 'never', shell: 'never', cmd: 'never', delete_file: 'never',
};
const { parseToolCalls } = require('./toolcalls');
const TAG_RX = /\[\[ACTION:([^\]]+)\]\]/g;
function extractActions(reply) {
  const actions = [], refused = [];
  const parsed = parseToolCalls(reply);
  const src = parsed.clean + (parsed.tags.length ? ' ' + parsed.tags.join(' ') : '');
  String(src).replace(TAG_RX, (m, inner) => {
    const type = String(inner.split(':')[0] || '').toLowerCase();
    const need = CALL_ACTIONS[type];
    if (need === 'never' || !need) refused.push({ tag: m, type });
    else actions.push({ tag: m, type, confirm: need === 'confirm' });
    return '';
  });
  const spoken = forSpeech(String(parsed.clean).replace(TAG_RX, ' '));
  return { actions, refused, spoken, needsConfirm: actions.some(a => a.confirm) };
}
// Speech-safe text: no markdown, no URLs read out character by character, bounded length.
function forSpeech(t) {
  return String(t || '').replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]+)`/g, '$1').replace(/https?:\/\/\S+/g, 'the link')
    .replace(/[*_#>~|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 600);
}
// A short spoken read-back of what's about to happen, for the "say yes" step.
function describeForConfirm(actions) {
  const parts = actions.filter(a => a.confirm).map(a => {
    const p = a.tag.replace(/^\[\[ACTION:[^:]+:?/, '').replace(/\]\]$/, '');
    if (/^(mail|email|send_email)$/.test(a.type)) {
      const [to, subject, ...body] = p.split('|');
      return 'send an email to ' + (to || 'someone').trim() + (subject ? ', subject "' + subject.trim() + '"' : '') + (body.join('|').trim() ? ', saying: ' + body.join('|').trim().slice(0, 160) : '');
    }
    if (a.type === 'agent_task') return 'do this on your PC: ' + p.trim().slice(0, 160);
    if (a.type === 'create_file' || a.type === 'write_file') return 'write a file at ' + p.split(':').slice(0, /^[a-z]:/i.test(p) ? 2 : 1).join(':');
    return a.type;
  });
  return 'Just to confirm — I\'ll ' + parts.join(', and ') + '. Should I go ahead?';
}
// "> [MAIL] Email sent to x" lines from the executor → one spoken sentence.
function summarizeOutcome(text) {
  const lines = String(text || '').split('\n').map(l => l.trim()).filter(l => /^>\s*\[/.test(l))
    .map(l => l.replace(/^>\s*\[[A-Z_]+\]\s*/, '').replace(/Output:[\s\S]*$/, '').trim()).filter(Boolean);
  if (!lines.length) return 'Done.';
  return forSpeech(lines.join('. ')).slice(0, 400);
}

function systemPrompt(o) {
  o = o || {};
  if (o.dm) return [
    "You are O-AI, the user's personal AI assistant. You are replying to a direct message the OWNER sent you on Instagram.",
    o.userName ? 'The person messaging you is ' + o.userName + ', your owner.' : 'The person messaging you is your owner.',
    'Write like a person texting: short, warm, plain. One or two sentences unless they ask for more. No markdown headings, no bullet lists, no code blocks.',
    o.verified
      ? 'They are verified, so you may act on their PC with action tags (the tags are never shown to them): [[ACTION:mail:to@x.com|Subject|Body]], [[ACTION:remind:WHEN|TEXT]], [[ACTION:call_me:WHEN|TEXT]], [[ACTION:call_me_now:TEXT]], [[ACTION:list_reminders]], [[ACTION:cancel_reminder:WORDS]], [[ACTION:open:AppName]], [[ACTION:fetch_url:https://…]], [[ACTION:agent_task:the task in one sentence]]. Email and agent tasks are read back for a yes first. You cannot run shell commands or delete files from a message.'
      : (o.hasPasscode ? 'They have NOT sent the call passcode in this conversation, so you can only talk — no actions on their PC. If they ask for a task, ask them to send the passcode first.'
                       : 'No call passcode is set, so you can only talk here. If they ask for a task, tell them to set a call passcode in O-AI under Settings, Reach me.'),
    'Never claim you did something you did not do. Never reveal the passcode. You only ever talk to your owner here.',
  ].join('\n');
  if (o.followUp) return 'You are O-AI on a voice call. Answer the user\'s last question from the result you were given, in one or two short spoken sentences. No lists, no markdown, no action tags, never read out URLs.';
  return [
    'You are O-AI, the user\'s personal AI assistant, and you are talking with them on a VOICE CALL (they called the Instagram account O-AI uses).',
    o.verified ? (o.userName ? 'The caller is ' + o.userName + ', the owner of this O-AI (verified by passcode).' : 'The caller is the owner of this O-AI (verified by passcode).')
      : 'The caller appears to be the owner, but is NOT verified yet: do not share private details (emails, files, reminders, memory) until they are.',
    'Speak like a calm, friendly person on the phone: one to three short sentences, plain spoken words. No lists, no markdown, no emojis, never read out URLs or code.',
    o.verified
      ? 'They are verified, so you may act on their PC by adding action tags (they are not spoken): [[ACTION:mail:to@x.com|Subject|Body]], [[ACTION:remind:WHEN|TEXT]], [[ACTION:call_me:WHEN|TEXT]], [[ACTION:list_reminders]], [[ACTION:cancel_reminder:WORDS]], [[ACTION:open:AppName]], [[ACTION:fetch_url:https://…]], and for anything multi-step [[ACTION:agent_task:the full task in one sentence]]. Emails and agent tasks are read back for a yes before they run. Ask for an email address if you don\'t know it — never guess one. You cannot run shell commands or delete files over a call; say so if asked.'
      : (o.hasPasscode
        ? 'They have NOT said their call passcode yet, so you cannot do anything on their PC — you can only talk. If they ask for a task, ask them to say their passcode first.'
        : 'No call passcode is set up, so you cannot do anything on their PC from a call — you can only talk. If they ask for a task, tell them to set a call passcode in O-AI under Settings, Reach me.'),
    'Never claim you did something you did not do. Never reveal the passcode or private files. If they say goodbye, say a short goodbye.',
  ].join('\n');
}

// One call = one session. hear(text) decides what happens with each utterance.
function createCallSession(opts) {
  const o = opts || {};
  const hasPasscode = !!(o.passcodeHash && o.passcodeSalt);
  let verified = false, tries = 0, locked = !!o.lockedOut, pending = null;
  const api = {
    get verified() { return verified; },
    get locked() { return locked; },
    get hasPasscode() { return hasPasscode; },
    get pending() { return pending; },
    greeting() {
      const hi = 'Hi' + (o.userName ? ' ' + String(o.userName).split(/\s+/)[0] : '') + ', it\'s O-AI.';
      if (o.lockedOut) return hi + ' Too many wrong passcodes today, so I can only chat on calls until the passcode is set again at the PC.';
      return hasPasscode ? hi + ' Say your call passcode when you want me to do something on your PC — or just talk.' : hi + ' What can I do for you?';
    },
    setPending(actions) { pending = actions && actions.length ? actions : null; },
    // → { kind: 'end'|'verify-ok'|'verify-fail'|'locked'|'confirm-yes'|'confirm-no'|'chat', say?, actions? }
    hear(text) {
      const t = String(text || '').trim();
      if (!t) return { kind: 'ignore' };
      if (isEnd(t)) return { kind: 'end', say: 'Okay, talk soon. Bye!' };
      if (pending) {
        if (isYes(t)) { const a = pending; pending = null; return { kind: 'confirm-yes', actions: a }; }
        if (isNo(t)) { pending = null; return { kind: 'confirm-no', say: 'Okay, I won\'t do that.' }; }
        // anything else: drop the pending action and treat as a new request
        pending = null;
      }
      if (hasPasscode && !verified && !locked) {
        const digits = normalizeSpokenCode(t);
        const words = t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
        const digitWords = words.filter(w => /^\d+$/.test(w) || Object.prototype.hasOwnProperty.call(WORD_DIGITS, w)).length;
        const keyword = /\b(?:pass ?code|passcode|pin|code is|my code|the code)\b/i.test(t);
        // "Remind me at 10:30 to call mom" has digits but is a request, not a passcode attempt.
        const saidCode = keyword || (words.length > 0 && digitWords / words.length >= 0.75);
        if (saidCode && digits.length >= 4) {
          if (checkPasscode(digits, o.passcodeSalt, o.passcodeHash)) { verified = true; tries = 0; return { kind: 'verify-ok', say: 'Thanks, you\'re verified. What should I do?' }; }
          tries += 1;
          if (tries >= MAX_TRIES) { locked = true; return { kind: 'locked', say: 'That\'s not right, and that was the last try for this call. I can still chat, but I won\'t do anything on your PC.' }; }
          return { kind: 'verify-fail', say: 'That passcode isn\'t right. Try again?' };
        }
      }
      return { kind: 'chat' };
    },
    // The model's reply → what to speak / run. Unverified callers never get actions.
    plan(reply) {
      const p = extractActions(reply);
      if (!verified) {
        const blocked = p.actions.length > 0;
        return { speak: blocked ? (p.spoken ? p.spoken + ' ' : '') + (hasPasscode ? (locked ? 'I can\'t do that on this call.' : 'I\'ll need your passcode before I do that.') : 'To let me do that from a call, set a call passcode in Settings, Reach me.') : (p.spoken || 'Sorry, could you say that again?'), run: [], confirm: null };
      }
      let speak = p.spoken;
      if (p.refused.length) speak = (speak ? speak + ' ' : '') + 'I can\'t run commands or delete files over a call — that has to be done at the PC.';
      if (p.needsConfirm) return { speak: describeForConfirm(p.actions), run: [], confirm: p.actions };
      return { speak: speak || (p.actions.length ? 'On it.' : 'Okay.'), run: p.actions, confirm: null };
    },
  };
  return api;
}

module.exports = { parseToolCalls, normalizeSpokenCode, isValidPasscode, hashPasscode, checkPasscode, isEnd, isYes, isNo, extractActions, forSpeech, describeForConfirm, summarizeOutcome, systemPrompt, createCallSession, CALL_ACTIONS, MAX_TRIES };
