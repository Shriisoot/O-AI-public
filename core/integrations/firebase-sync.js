'use strict';
// ════════════════════════════════════════════════════════════════════
// O-AI ↔ Firebase sync — pure Node https, no dependencies.
//
// Powers the O-AI mobile app link: one shared account (Firebase Auth) owns
// several DEVICES (this PC + your iPhone), and the phone talks to the PC's O-AI
// through a Firestore message relay — so it works over the internet without
// exposing the PC directly (Firebase is the middleman). This module is UI-free
// and Electron-free so it can be unit-tested; main.js drives it (the login form,
// the poll loop, gating on the network toggle) and holds the secrets.
//
// Data model (all under the signed-in user's own uid — the rules deny cross-user):
//   users/{uid}/devices/{deviceId}   { name, type:'desktop'|'ios', platform, appVersion, online, lastSeen }
//   users/{uid}/messages/{msgId}     { fromDevice, fromName, toDevice, text, status, reply, ts, replyTs }
//     phone writes { toDevice:'desktop', text, status:'pending' }; the PC answers
//     by PATCHing { reply, status:'answered', replyTs } onto the SAME doc.
//
// Auth is the standard Firebase "installed app" flow: sign in with email+password
// ONCE → keep only the refresh token (never the password) → exchange it for fresh
// id tokens as needed. Scope is the user's own data only.
// ════════════════════════════════════════════════════════════════════
const https = require('https');

const AUTH_HOST = 'identitytoolkit.googleapis.com';
const TOKEN_HOST = 'securetoken.googleapis.com';
const FS_HOST = 'firestore.googleapis.com';

function _req(method, host, path, headers, bodyObj) {
  return new Promise((resolve, reject) => {
    const body = bodyObj == null ? null : (typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj));
    const h = Object.assign({ 'Accept': 'application/json' }, headers || {});
    if (body != null && !h['Content-Type']) h['Content-Type'] = 'application/json';
    if (body != null) h['Content-Length'] = Buffer.byteLength(body);
    const req = https.request({ hostname: host, path, method, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = raw ? JSON.parse(raw) : null; } catch (_) {}
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('Firebase request timed out')));
    if (body != null) req.write(body);
    req.end();
  });
}
function _authErr(r) {
  const m = r.json && r.json.error && (r.json.error.message || r.json.error.status);
  return String(m || ('HTTP ' + r.status)).replace(/_/g, ' ').toLowerCase();
}

// ── Auth ──────────────────────────────────────────────────────────
async function signInWithPassword(apiKey, email, password) {
  const r = await _req('POST', AUTH_HOST, '/v1/accounts:signInWithPassword?key=' + encodeURIComponent(apiKey),
    null, { email, password, returnSecureToken: true });
  if (r.status !== 200 || !r.json || !r.json.idToken) throw new Error('Sign-in failed: ' + _authErr(r));
  return { idToken: r.json.idToken, refreshToken: r.json.refreshToken, uid: r.json.localId, email: r.json.email };
}
async function signUp(apiKey, email, password) {
  const r = await _req('POST', AUTH_HOST, '/v1/accounts:signUp?key=' + encodeURIComponent(apiKey),
    null, { email, password, returnSecureToken: true });
  if (r.status !== 200 || !r.json || !r.json.idToken) throw new Error('Sign-up failed: ' + _authErr(r));
  return { idToken: r.json.idToken, refreshToken: r.json.refreshToken, uid: r.json.localId, email: r.json.email };
}
async function refreshIdToken(apiKey, refreshToken) {
  const form = 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(refreshToken);
  const r = await _req('POST', TOKEN_HOST, '/v1/token?key=' + encodeURIComponent(apiKey),
    { 'Content-Type': 'application/x-www-form-urlencoded' }, form);
  if (r.status !== 200 || !r.json || !r.json.id_token) throw new Error('Token refresh failed: ' + _authErr(r) + ' — you may need to sign in again.');
  // expires_in is seconds (Firebase ID tokens last 3600s). Returned so the caller can cache
  // the token instead of re-refreshing on every poll — hammering this endpoint gets throttled.
  return { idToken: r.json.id_token, refreshToken: r.json.refresh_token, uid: r.json.user_id,
           expiresInSec: Number(r.json.expires_in) || 3600 };
}

// ── Firestore typed-value <-> plain JS ────────────────────────────
function _toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(_toValue) } };
  if (typeof v === 'object') return { mapValue: { fields: _toFields(v) } };
  return { stringValue: String(v) };
}
function _toFields(obj) {
  const f = {}; for (const k of Object.keys(obj)) f[k] = _toValue(obj[k]); return f;
}
function _fromValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return parseInt(val.integerValue, 10);
  if ('doubleValue' in val) return val.doubleValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) return ((val.arrayValue && val.arrayValue.values) || []).map(_fromValue);
  if ('mapValue' in val) return _fromFields((val.mapValue && val.mapValue.fields) || {});
  return null;
}
function _fromFields(fields) {
  const o = {}; for (const k of Object.keys(fields || {})) o[k] = _fromValue(fields[k]); return o;
}
function _docId(name) { return String(name || '').split('/').pop(); }

// ── Firestore REST ────────────────────────────────────────────────
function _base(projectId) { return '/v1/projects/' + projectId + '/databases/(default)/documents'; }
function _bearer(idToken) { return { 'Authorization': 'Bearer ' + idToken }; }

// PATCH with no updateMask = create-or-replace the whole doc.
async function setDoc(projectId, idToken, docPath, obj) {
  const r = await _req('PATCH', FS_HOST, _base(projectId) + '/' + docPath, _bearer(idToken), { fields: _toFields(obj) });
  if (r.status !== 200) throw new Error('Firestore write failed (HTTP ' + r.status + '): ' + _authErr(r));
  return r.json;
}
// PATCH only the listed fields (leaves the rest of the doc intact).
async function updateDoc(projectId, idToken, docPath, obj) {
  const mask = Object.keys(obj).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  const r = await _req('PATCH', FS_HOST, _base(projectId) + '/' + docPath + '?' + mask, _bearer(idToken), { fields: _toFields(obj) });
  if (r.status !== 200) throw new Error('Firestore update failed (HTTP ' + r.status + '): ' + _authErr(r));
  return r.json;
}
async function listDocs(projectId, idToken, collPath) {
  const r = await _req('GET', FS_HOST, _base(projectId) + '/' + collPath + '?pageSize=100', _bearer(idToken), null);
  if (r.status !== 200) throw new Error('Firestore list failed (HTTP ' + r.status + '): ' + _authErr(r));
  return ((r.json && r.json.documents) || []).map(d => Object.assign({ id: _docId(d.name) }, _fromFields(d.fields)));
}
// Read a single document. Returns its plain-JS fields, or null if it doesn't exist yet.
async function getDoc(projectId, idToken, docPath) {
  const r = await _req('GET', FS_HOST, _base(projectId) + '/' + docPath, _bearer(idToken), null);
  if (r.status === 404) return null;
  if (r.status !== 200) throw new Error('Firestore get failed (HTTP ' + r.status + '): ' + _authErr(r));
  return (r.json && r.json.fields) ? _fromFields(r.json.fields) : null;
}
// Fetch all pending docs in a sub-collection, oldest-first.
//
// IMPORTANT: this uses a SINGLE equality filter (status == 'pending') and NO
// server-side orderBy on purpose. The old query combined two equality filters
// (toDevice + status) AND an orderBy on a third field (ts) — Firestore requires a
// hand-created COMPOSITE INDEX for that, and without it runQuery returns HTTP 400.
// The relay swallowed that error, so every phone message sat on "pending" forever
// ("waiting for your desktop to reply"). A lone equality filter is served by the
// automatic single-field index, so this always works with zero setup. We do the
// remaining filtering (toDevice) and ordering (ts) in JS, which is trivial at this
// scale (≤100 pending docs).
async function _queryPendingRaw(projectId, idToken, uid, collectionId) {
  const body = { structuredQuery: {
    from: [{ collectionId }],
    where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
    limit: 100,
  } };
  const r = await _req('POST', FS_HOST, _base(projectId) + '/users/' + uid + ':runQuery', _bearer(idToken), body);
  if (r.status !== 200) throw new Error('Firestore query failed (HTTP ' + r.status + '): ' + _authErr(r));
  return ((r.json) || []).filter(row => row.document).map(row =>
    Object.assign({ id: _docId(row.document.name) }, _fromFields(row.document.fields)))
    .sort((a, b) => (a.ts || 0) - (b.ts || 0));
}
// Pending messages for a target device (JS-filtered by toDevice — no composite index).
async function queryPending(projectId, idToken, uid, toDevice, limit = 10) {
  const rows = await _queryPendingRaw(projectId, idToken, uid, 'messages');
  return rows.filter(m => m.toDevice === toDevice).slice(0, limit);
}
// Pending docs in an arbitrary command sub-collection (e.g. 'pcCommands').
async function fetchPendingDocs(projectId, idToken, uid, collectionId, limit = 10) {
  const rows = await _queryPendingRaw(projectId, idToken, uid, collectionId);
  return rows.slice(0, limit);
}

// ── High-level helpers ────────────────────────────────────────────
function registerDevice(projectId, idToken, uid, deviceId, info) {
  return setDoc(projectId, idToken, 'users/' + uid + '/devices/' + deviceId,
    Object.assign({ online: true, lastSeen: Date.now() }, info || {}));
}
function heartbeat(projectId, idToken, uid, deviceId) {
  return updateDoc(projectId, idToken, 'users/' + uid + '/devices/' + deviceId, { online: true, lastSeen: Date.now() });
}
function markOffline(projectId, idToken, uid, deviceId) {
  return updateDoc(projectId, idToken, 'users/' + uid + '/devices/' + deviceId, { online: false, lastSeen: Date.now() });
}
function listDevices(projectId, idToken, uid) {
  return listDocs(projectId, idToken, 'users/' + uid + '/devices');
}
function fetchPendingForDesktop(projectId, idToken, uid, limit) {
  return queryPending(projectId, idToken, uid, 'desktop', limit);
}
// Answer a phone message by writing the reply back onto its own doc.
function answerMessage(projectId, idToken, uid, msgId, reply, status = 'answered') {
  return updateDoc(projectId, idToken, 'users/' + uid + '/messages/' + msgId,
    { reply: String(reply || ''), status, replyTs: Date.now() });
}

// The Firestore security rules the user must paste in the console — locks every
// document to its owner (a signed-in user can only touch users/{their-own-uid}/**).
const SECURITY_RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{uid}/{document=**} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }
  }
}`;

module.exports = {
  signInWithPassword, signUp, refreshIdToken,
  setDoc, updateDoc, listDocs, getDoc, queryPending, fetchPendingDocs,
  registerDevice, heartbeat, markOffline, listDevices, fetchPendingForDesktop, answerMessage,
  _toFields, _fromFields, _toValue, _fromValue, SECURITY_RULES,
};
