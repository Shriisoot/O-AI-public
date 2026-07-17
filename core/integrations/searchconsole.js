'use strict';
// ════════════════════════════════════════════════════════════════════
// Google Search Console integration — pure Node https, no dependencies.
//
// This module holds the OAuth token exchange + the Search Console API calls.
// It is intentionally UI-free and Electron-free so it can be unit-tested. The
// interactive consent window (opening a BrowserWindow + a loopback redirect
// server) lives in main.js, which calls exchangeCode() with the captured code.
//
// Setup the user must do ONCE (documented in the Settings UI):
//   1. Google Cloud Console → create/select a project.
//   2. Enable the "Google Search Console API".
//   3. OAuth consent screen → External → add yourself as a test user.
//   4. Credentials → Create OAuth client ID → type "Desktop app".
//   5. Copy the Client ID + Client Secret into O-AI Settings → Integrations.
// Scope used is read-only, so O-AI can never change anything in your account.
// ════════════════════════════════════════════════════════════════════
const https = require('https');
const { URL } = require('url');

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const AUTH_HOST = 'accounts.google.com';
const TOKEN_HOST = 'oauth2.googleapis.com';
const API_HOST = 'searchconsole.googleapis.com';

function _httpsJson(method, host, path, headers, bodyObj) {
  return new Promise((resolve, reject) => {
    const body = bodyObj == null ? null
      : (typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj));
    const h = Object.assign({ 'Accept': 'application/json' }, headers || {});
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
    req.setTimeout(30000, () => req.destroy(new Error('Search Console request timed out')));
    if (body != null) req.write(body);
    req.end();
  });
}

// Build the Google consent URL the user is sent to. redirectUri is a loopback
// address (http://127.0.0.1:PORT) that main.js listens on to capture the code.
function buildAuthUrl(clientId, redirectUri) {
  const u = new URL('https://' + AUTH_HOST + '/o/oauth2/v2/auth');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPE);
  u.searchParams.set('access_type', 'offline');   // ask for a refresh token
  u.searchParams.set('prompt', 'consent');         // force refresh token on re-auth
  return u.toString();
}

function _form(obj) {
  return Object.entries(obj).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
}

// Exchange the one-time auth code for access + refresh tokens.
async function exchangeCode(clientId, clientSecret, code, redirectUri) {
  const r = await _httpsJson('POST', TOKEN_HOST, '/token',
    { 'Content-Type': 'application/x-www-form-urlencoded' },
    _form({ client_id: clientId, client_secret: clientSecret, code,
            grant_type: 'authorization_code', redirect_uri: redirectUri }));
  if (r.status !== 200 || !r.json || !r.json.access_token) {
    throw new Error('Token exchange failed: ' + (r.json && r.json.error_description || r.json && r.json.error || ('HTTP ' + r.status)));
  }
  return r.json; // { access_token, refresh_token, expires_in, ... }
}

// Trade a stored refresh token for a fresh access token (they expire hourly).
async function refreshAccessToken(clientId, clientSecret, refreshToken) {
  const r = await _httpsJson('POST', TOKEN_HOST, '/token',
    { 'Content-Type': 'application/x-www-form-urlencoded' },
    _form({ client_id: clientId, client_secret: clientSecret,
            refresh_token: refreshToken, grant_type: 'refresh_token' }));
  if (r.status !== 200 || !r.json || !r.json.access_token) {
    throw new Error('Token refresh failed: ' + (r.json && r.json.error_description || ('HTTP ' + r.status)) + ' — you may need to reconnect in Settings.');
  }
  return r.json.access_token;
}

// List the sites (properties) this account has verified in Search Console.
async function listSites(accessToken) {
  const r = await _httpsJson('GET', API_HOST, '/webmasters/v3/sites',
    { 'Authorization': 'Bearer ' + accessToken });
  if (r.status !== 200) throw new Error('Could not list sites (HTTP ' + r.status + ')');
  return (r.json && r.json.siteEntry || []).map(s => ({ siteUrl: s.siteUrl, permission: s.permissionLevel }));
}

// The core report: clicks / impressions / CTR / position, optionally broken down
// by a dimension (query, page, country, device, date).
async function queryAnalytics(accessToken, siteUrl, { startDate, endDate, dimensions = [], rowLimit = 20 } = {}) {
  const path = '/webmasters/v3/sites/' + encodeURIComponent(siteUrl) + '/searchAnalytics/query';
  const body = { startDate, endDate, rowLimit };
  if (dimensions && dimensions.length) body.dimensions = dimensions;
  const r = await _httpsJson('POST', API_HOST, path, { 'Authorization': 'Bearer ' + accessToken, 'Content-Type': 'application/json' }, body);
  if (r.status !== 200) throw new Error('Search Console query failed (HTTP ' + r.status + '): ' + (r.json && r.json.error && r.json.error.message || r.raw && r.raw.slice(0, 200)));
  return r.json && r.json.rows || [];
}

// Convenience: totals + top queries for a date range, summarized into plain numbers.
async function monthlySummary(accessToken, siteUrl, startDate, endDate) {
  const totalsRows = await queryAnalytics(accessToken, siteUrl, { startDate, endDate, dimensions: [], rowLimit: 1 });
  const t = totalsRows[0] || { clicks: 0, impressions: 0, ctr: 0, position: 0 };
  const topQueries = await queryAnalytics(accessToken, siteUrl, { startDate, endDate, dimensions: ['query'], rowLimit: 10 });
  return {
    range: { startDate, endDate },
    totals: { clicks: Math.round(t.clicks || 0), impressions: Math.round(t.impressions || 0),
              ctr: +(100 * (t.ctr || 0)).toFixed(2), position: +(t.position || 0).toFixed(1) },
    topQueries: topQueries.map(q => ({ query: q.keys[0], clicks: Math.round(q.clicks || 0),
              impressions: Math.round(q.impressions || 0), ctr: +(100 * (q.ctr || 0)).toFixed(2),
              position: +(q.position || 0).toFixed(1) })),
  };
}

// Helper: first day of the current month → today, as YYYY-MM-DD (Search Console lags ~2-3 days,
// but the API just returns what it has). Also supports "last N days".
// NOTE: format from LOCAL date parts, not toISOString() — the latter converts to UTC and would
// shift "the 1st" back a day for any user east of UTC (e.g. IST), giving the wrong month start.
function _ymd(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function monthRange(now = new Date()) {
  return { startDate: _ymd(new Date(now.getFullYear(), now.getMonth(), 1)), endDate: _ymd(now) };
}
function lastNDays(n, now = new Date()) {
  const start = new Date(now); start.setDate(start.getDate() - n);
  return { startDate: _ymd(start), endDate: _ymd(now) };
}

module.exports = { SCOPE, buildAuthUrl, exchangeCode, refreshAccessToken, listSites,
                   queryAnalytics, monthlySummary, monthRange, lastNDays };
