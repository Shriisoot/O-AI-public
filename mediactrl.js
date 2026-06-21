// mediactrl.js — O-AI Media Controller
// Controls Apple Music, Spotify, YouTube Music etc.
'use strict';
const { exec } = require('child_process');
const https = require('https');
const os = require('os');
const PLT = process.platform;

function run(cmd, timeout = 8000) {
  return new Promise(resolve => exec(cmd, { timeout }, (err, out) => resolve(err ? '' : out.trim())));
}

// ── Apple Music (macOS & Windows) ────────────────────────────────
const AppleMusic = {
  async play()    { return PLT==='darwin' ? run(`osascript -e 'tell application "Music" to play'`) : run(`start "" "ms-windows-store://pdp/?productid=9PFHDD62MXS1"`); },
  async pause()   { return PLT==='darwin' ? run(`osascript -e 'tell application "Music" to pause'`) : null; },
  async next()    { return PLT==='darwin' ? run(`osascript -e 'tell application "Music" to next track'`) : null; },
  async prev()    { return PLT==='darwin' ? run(`osascript -e 'tell application "Music" to previous track'`) : null; },
  async stop()    { return PLT==='darwin' ? run(`osascript -e 'tell application "Music" to stop'`) : null; },
  async shuffle() { return PLT==='darwin' ? run(`osascript -e 'tell application "Music" to set shuffle enabled of current playlist to true'`) : null; },
  async getCurrentTrack() {
    if (PLT !== 'darwin') return null;
    const out = await run(`osascript -e 'tell application "Music" to if player state is playing then return name of current track & " by " & artist of current track'`);
    return out || null;
  },
  async setVolume(v) { return PLT==='darwin' ? run(`osascript -e 'tell application "Music" to set sound volume to ${v}'`) : null; },
  async playPlaylist(name) {
    if (PLT !== 'darwin') return null;
    return run(`osascript -e 'tell application "Music" to play playlist "${name}"'`);
  },
  async getPlaylists() {
    if (PLT !== 'darwin') return [];
    const out = await run(`osascript -e 'tell application "Music" to get name of every playlist'`);
    return out ? out.split(', ') : [];
  },
  async searchAndPlay(query) {
    if (PLT !== 'darwin') {
      // Windows: Open Apple Music app (UWP)
      return run(`powershell -command "Start-Process 'ms-music://'"`) || run(`powershell -command "Start-Process 'mswindowsmusic:'"`);
    }
    return run(`osascript -e 'tell application "Music" to play track "${query}" of playlist "Library"' 2>/dev/null || osascript -e 'tell application "Music" to search library for "${query}"'`);
  },
  // Windows: use AppleMusic UWP or AppleMusic.exe
  async openWindows() {
    // Try AppleMusic.exe first, then MS Store
    const paths = [
      `%LOCALAPPDATA%\\Microsoft\\WindowsApps\\AppleMusic.exe`,
      `%PROGRAMFILES%\\iTunes\\iTunes.exe`,
    ];
    for (const p of paths) {
      const expanded = p.replace('%LOCALAPPDATA%', process.env.LOCALAPPDATA || '').replace('%PROGRAMFILES%', process.env.ProgramFiles || '');
      try {
        const { statSync } = require('fs');
        statSync(expanded);
        return run(`start "" "${expanded}"`);
      } catch {}
    }
    // Use protocol handler
    return run(`start "" "itms://"`);
  }
};

// ── Spotify ────────────────────────────────────────────────────────
const Spotify = {
  async play()    { return _spotifyKey('MediaPlayPause') || _spotifyApple('play'); },
  async pause()   { return _spotifyKey('MediaPlayPause') || _spotifyApple('pause'); },
  async next()    { return _spotifyKey('MediaNextTrack') || _spotifyApple('next track'); },
  async prev()    { return _spotifyKey('MediaPreviousTrack') || _spotifyApple('previous track'); },
  async open()    { return PLT==='win32' ? run(`start "" "spotify:"`) : PLT==='darwin' ? run(`open -a Spotify`) : run(`spotify &`); },
  async searchAndPlay(query) {
    const encoded = encodeURIComponent(query);
    if (PLT === 'win32') return run(`start "" "spotify:search:${encoded}"`);
    if (PLT === 'darwin') return run(`open "spotify:search:${encoded}"`);
    return run(`xdg-open "spotify:search:${encoded}"`);
  }
};

function _spotifyKey(key) {
  if (PLT !== 'win32') return null;
  return run(`powershell -command "[void][System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms'); [System.Windows.Forms.SendKeys]::SendWait('{${key}}')"`);
}

function _spotifyApple(cmd) {
  if (PLT !== 'darwin') return null;
  return run(`osascript -e 'tell application "Spotify" to ${cmd}'`);
}

// ── YouTube (browser control) ─────────────────────────────────────
const YouTube = {
  async open(query) {
    const url = query ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}` : 'https://www.youtube.com';
    if (PLT === 'win32') return run(`start "" "${url}"`);
    if (PLT === 'darwin') return run(`open "${url}"`);
    return run(`xdg-open "${url}"`);
  },
};

// ── Activity tracker ───────────────────────────────────────────────
class ActivityTracker {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = require('path').join(dataDir, 'activity.json');
    this.data = this._load();
  }
  _load() {
    try { return JSON.parse(require('fs').readFileSync(this.file, 'utf8')); }
    catch { return { youtube: [], appleMusic: [], spotify: [], apps: [], searches: [] }; }
  }
  save() {
    try { require('fs').writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch {}
  }
  track(category, item) {
    if (!this.data[category]) this.data[category] = [];
    const entry = { ...item, ts: Date.now(), date: new Date().toLocaleDateString() };
    this.data[category].unshift(entry);
    this.data[category] = this.data[category].slice(0, 200); // Keep last 200
    this.save();
  }
  getRecent(category, n = 10) {
    return (this.data[category] || []).slice(0, n);
  }
  getFavorites(category) {
    const items = this.data[category] || [];
    const counts = {};
    items.forEach(i => { const k = i.title || i.name || i.query; if (k) counts[k] = (counts[k] || 0) + 1; });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, c]) => ({ name: k, count: c }));
  }
  getContext() {
    // Build a summary for the AI to use
    const ytRecent = this.getRecent('youtube', 5);
    const musicRecent = this.getRecent('appleMusic', 5);
    const faveMusic = this.getFavorites('appleMusic');
    const faveYt = this.getFavorites('youtube');
    let ctx = '';
    if (faveMusic.length) ctx += `User's favorite music: ${faveMusic.map(f => f.name).join(', ')}. `;
    if (faveYt.length) ctx += `User frequently watches on YouTube: ${faveYt.map(f => f.name).join(', ')}. `;
    if (musicRecent.length) ctx += `Recently played: ${musicRecent.map(f => f.title || f.name).join(', ')}. `;
    return ctx;
  }
}

// ── Smart media command parser ─────────────────────────────────────
async function handleMediaCommand(text, tracker) {
  const t = text.toLowerCase().trim();

  // Apple Music
  if (/apple music|itunes/.test(t)) {
    if (/play|open|launch|start/.test(t)) {
      // Extract song/playlist name
      const m = t.match(/play\s+(?:my\s+)?(?:favourite|favorite|fav|playlist|song|album)?\s*(.+?)(?:\s+on apple music)?$/i);
      const query = m?.[1]?.trim();
      if (query && query !== 'music' && query !== 'apple') {
        tracker?.track('appleMusic', { title: query, action: 'play', type: 'search' });
        const r = await AppleMusic.searchAndPlay(query);
        return { ok: true, msg: `Playing "${query}" on Apple Music` };
      }
      const r = await AppleMusic.openWindows();
      tracker?.track('appleMusic', { title: 'Apple Music', action: 'open' });
      return { ok: true, msg: 'Opening Apple Music' };
    }
    if (/pause|stop/.test(t)) { await AppleMusic.pause(); return { ok: true, msg: 'Paused Apple Music' }; }
    if (/next|skip/.test(t)) { await AppleMusic.next(); return { ok: true, msg: 'Next track' }; }
    if (/previous|prev|back/.test(t)) { await AppleMusic.prev(); return { ok: true, msg: 'Previous track' }; }
    if (/shuffle/.test(t)) { await AppleMusic.shuffle(); return { ok: true, msg: 'Shuffle on' }; }
    if (/favourite|favorite|fav/.test(t)) {
      const faves = tracker?.getFavorites('appleMusic') || [];
      if (faves.length) {
        const fav = faves[0].name;
        await AppleMusic.searchAndPlay(fav);
        tracker?.track('appleMusic', { title: fav, action: 'play', type: 'favorite' });
        return { ok: true, msg: `Playing your favourite: "${fav}"` };
      }
      return { ok: false, msg: 'No favorite music tracked yet. I\'ll remember what you play!' };
    }
  }

  // Spotify
  if (/spotify/.test(t)) {
    if (/play|open/.test(t)) {
      const m = t.match(/play\s+(?:my\s+)?(?:favourite|favorite|fav|playlist|song|album)?\s*(.+?)(?:\s+on spotify)?$/i);
      const query = m?.[1]?.trim();
      if (query && query !== 'spotify') {
        await Spotify.searchAndPlay(query);
        tracker?.track('spotify', { title: query, action: 'play' });
        return { ok: true, msg: `Searching "${query}" on Spotify` };
      }
      await Spotify.open();
      return { ok: true, msg: 'Opening Spotify' };
    }
    if (/pause|stop/.test(t)) { await Spotify.pause(); return { ok: true, msg: 'Paused Spotify' }; }
    if (/next|skip/.test(t)) { await Spotify.next(); return { ok: true, msg: 'Next track' }; }
  }

  // YouTube
  if (/youtube/.test(t)) {
    const m = t.match(/(?:search|play|watch|open)\s+(?:on youtube\s+)?(.+?)(?:\s+on youtube)?$/i);
    const query = m?.[1]?.trim();
    await YouTube.open(query);
    if (query) tracker?.track('youtube', { title: query, action: 'search' });
    return { ok: true, msg: query ? `Searching "${query}" on YouTube` : 'Opening YouTube', url: query ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}` : 'https://www.youtube.com' };
  }

  return null;
}

module.exports = { AppleMusic, Spotify, YouTube, ActivityTracker, handleMediaCommand };
