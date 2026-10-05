// auth.js — O-AI v3.0 Auth & Token System
'use strict';
const crypto = require('crypto');
const path = require('path');
const fs     = require('fs');

// SECURITY: never hardcode a real password here. This file ships inside the packaged app
// (and lives in a public repo), so any literal here is readable by every user who installs it.
// The admin EMAIL is fine to keep — it only grants admin to that address when THAT person
// registers with their own chosen password on their own machine. The password is supplied at
// runtime via OAI_ADMIN_PASS if you want the account pre-seeded; otherwise no admin account is
// created and the owner simply registers normally, which grants admin by email match anyway.
const ADMIN_EMAIL = 'user-998f0ecb@example.com';
const ADMIN_PASS  = process.env.OAI_ADMIN_PASS || '';

let usersFile = '';
let activeSession = null;

function setUsersFile(p) { usersFile = p; }

function hashPass(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, d) => {
      if (err) return reject(err);
      resolve(salt + ':' + d.toString('hex'));
    });
  });
}

function verifyPass(password, stored) {
  return new Promise(resolve => {
    try {
      const [salt, key] = stored.split(':');
      crypto.scrypt(password, salt, 64, (err, d) => {
        if (err) return resolve(false);
        // Timing-safe comparison: plain === can short-circuit on the first differing byte,
        // in principle leaking information about how many leading bytes of the derived key
        // matched via response-time differences. crypto.timingSafeEqual compares in constant
        // time regardless of where the buffers diverge. Buffers must be equal length (or it
        // throws) — a malformed/wrong-length stored hash just fails closed as "no match".
        let keyBuf;
        try { keyBuf = Buffer.from(key, 'hex'); } catch { return resolve(false); }
        if (keyBuf.length !== d.length) return resolve(false);
        resolve(crypto.timingSafeEqual(d, keyBuf));
      });
    } catch { resolve(false); }
  });
}

function _parseUsers(f) {
  try {
    if (!fs.existsSync(f)) return null;
    const raw = fs.readFileSync(f, 'utf8').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}
function loadUsers() {
  if (!usersFile) return [];
  if (!fs.existsSync(usersFile) && !fs.existsSync(usersFile + '.bak')) return [];
  // An unreadable users.json used to be overwritten with [] — deleting every account. Now the
  // last good backup is used, and a damaged file is kept aside rather than destroyed.
  for (const f of [usersFile, usersFile + '.bak', usersFile + '.tmp']) {
    const u = _parseUsers(f);
    if (u) {
      if (f !== usersFile) {
        console.warn('[O-AI auth] users.json unreadable — recovered from ' + path.basename(f));
        try { if (fs.existsSync(usersFile)) fs.copyFileSync(usersFile, usersFile + '.corrupt-' + Date.now()); } catch {}
        try { saveUsers(u); } catch {}
      }
      return u;
    }
  }
  console.warn('[O-AI auth] users.json unreadable and no backup — keeping the file aside.');
  try { if (fs.existsSync(usersFile)) fs.copyFileSync(usersFile, usersFile + '.corrupt-' + Date.now()); } catch {}
  return [];
}

// Atomic write (tmp + rename) with a backup of the previous good file.
function saveUsers(users) {
  if (!usersFile) return;
  const json = JSON.stringify(users, null, 2), tmp = usersFile + '.tmp';
  fs.writeFileSync(tmp, json);
  try { if (fs.existsSync(usersFile) && _parseUsers(usersFile)) fs.copyFileSync(usersFile, usersFile + '.bak'); } catch {}
  try { fs.renameSync(tmp, usersFile); } catch { fs.writeFileSync(usersFile, json); try { fs.unlinkSync(tmp); } catch {} }
}

async function seedAdmin() {
  const users = loadUsers();
  const ex = users.find(u => u.email === ADMIN_EMAIL);
  if (!ex) {
    // No pre-seed password configured → don't create a passworded account at all. The owner
    // registers normally and still gets admin, because register() matches on ADMIN_EMAIL.
    if (!ADMIN_PASS) return;
    const hash = await hashPass(ADMIN_PASS);
    // Admin ALWAYS gets -1 (infinite tokens)
    users.unshift({ email: ADMIN_EMAIL, passwordHash: hash, tokens: -1, isAdmin: true, createdAt: Date.now() });
    saveUsers(users);
  } else {
    let changed = false;
    if (!ex.isAdmin) { ex.isAdmin = true; changed = true; }
    if (ex.tokens !== -1) { ex.tokens = -1; changed = true; } // Force admin to infinite
    if (changed) saveUsers(users);
  }
}

async function register(email, password, confirm) {
  email = (email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) return { ok: false, error: 'Enter a valid email address.' };
  if (!password || password.length < 6) return { ok: false, error: 'Password must be at least 6 characters.' };
  if (password !== confirm) return { ok: false, error: 'Passwords do not match.' };
  const users = loadUsers();
  if (users.find(u => u.email === email)) return { ok: false, error: 'An account with that email already exists.' };
  const hash = await hashPass(password);
  const isAdmin = email === ADMIN_EMAIL;
  // Admin gets -1 (infinite), everyone else gets exactly 5000
  users.push({ email, passwordHash: hash, tokens: isAdmin ? -1 : 5000, isAdmin, createdAt: Date.now() });
  saveUsers(users);
  return { ok: true };
}

async function login(email, password) {
  email = (email || '').trim().toLowerCase();
  if (!email || !password) return { ok: false, error: 'Enter your email and password.' };
  const users = loadUsers();
  const user = users.find(u => u.email === email);
  if (!user) return { ok: false, error: 'No account found with that email.' };
  const ok = await verifyPass(password, user.passwordHash);
  if (!ok) return { ok: false, error: 'Incorrect password.' };
  // Enforce admin always gets infinite tokens
  if (user.isAdmin && user.tokens !== -1) { user.tokens = -1; saveUsers(users); }
  activeSession = { email: user.email, isAdmin: !!user.isAdmin, tokens: user.tokens };
  return { ok: true, session: activeSession };
}

// Restore session from saved email (app restart)
async function restoreSession(email) {
  email = (email || '').trim().toLowerCase();
  if (!email) return null;
  const users = loadUsers();
  const user = users.find(u => u.email === email);
  if (!user) return null;
  // Enforce admin tokens
  if (user.isAdmin && user.tokens !== -1) { user.tokens = -1; saveUsers(users); }
  activeSession = { email: user.email, isAdmin: !!user.isAdmin, tokens: user.tokens };
  return activeSession;
}

function logout()     { activeSession = null; }
function getSession() { return activeSession; }

function deductTokens(email, amount) {
  const users = loadUsers();
  const user = users.find(u => u.email === email);
  if (!user) return { ok: false, error: 'User not found' };
  if (user.tokens === -1) return { ok: true, remaining: -1 };     // Admin = always infinite
  if (user.isAdmin) { user.tokens = -1; saveUsers(users); return { ok: true, remaining: -1 }; } // Fix admin if wrong
  if (user.tokens < amount) return { ok: false, error: 'Not enough tokens', remaining: user.tokens };
  user.tokens -= amount;
  saveUsers(users);
  if (activeSession && activeSession.email === email) activeSession.tokens = user.tokens;
  return { ok: true, remaining: user.tokens };
}

function getTokens(email) {
  const users = loadUsers();
  const user = users.find(u => u.email === email);
  if (!user) return 0;
  if (user.isAdmin) return -1; // Admin always infinite
  return user.tokens;
}

module.exports = { setUsersFile, seedAdmin, register, login, logout, getSession, restoreSession, deductTokens, getTokens };
