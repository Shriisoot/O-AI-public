// scanner.js — O-AI Full PC Scanner v2
'use strict';
const { exec, execSync } = require('child_process');
const fs   = require('fs');
const path = require('path');
const os   = require('os');

const PLT = process.platform;
const HOME = os.homedir();

// ── Result cache ───────────────────────────────────────────────────
let scanCache = null;
let lastScanTime = 0;

function getScanFile(dataDir) {
  return path.join(dataDir, 'pc-scan.json');
}

function loadCachedScan(dataDir) {
  try {
    const f = getScanFile(dataDir);
    if (fs.existsSync(f)) {
      const data = JSON.parse(fs.readFileSync(f, 'utf8'));
      return data;
    }
  } catch {}
  return null;
}

function saveScan(dataDir, data) {
  try {
    const f = getScanFile(dataDir);
    fs.writeFileSync(f, JSON.stringify(data, null, 2));
  } catch {}
}

// ── Helpers ────────────────────────────────────────────────────────
function run(cmd, timeout = 15000) {
  return new Promise(resolve => {
    exec(cmd, { timeout, maxBuffer: 20 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? '' : stdout.trim());
    });
  });
}

function fileExistsSync(p) {
  try { return fs.existsSync(p) && fs.statSync(p).isFile(); } catch { return false; }
}

function walkDir(dir, depth, results, emit) {
  if (depth < 0) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      walkDir(full, depth - 1, results, emit);
    } else if (e.isFile() && (e.name.endsWith('.exe') || e.name.endsWith('.app') || e.name.endsWith('.AppImage'))) {
      const name = e.name.replace(/\.(exe|app|AppImage)$/, '');
      results.push({ name, path: full, type: 'exe' });
      if (results.length % 100 === 0) emit?.('Found ' + results.length + ' executables so far...');
    }
  }
}

// ── Windows scanner ────────────────────────────────────────────────
async function scanWindows(emit) {
  const apps = [];
  emit?.('🔍 Reading Windows registry for installed apps...');

  // Registry scan via PowerShell (much faster than reg query)
  const psCmd = `powershell -NoProfile -NonInteractive -Command "
$paths = @(
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
$apps = @()
foreach ($p in $paths) {
  try {
    Get-ItemProperty $p -ErrorAction SilentlyContinue | 
    Where-Object { $_.DisplayName -and $_.DisplayName -ne '' } |
    Select-Object @{N='name';E={$_.DisplayName}}, @{N='path';E={$_.InstallLocation}}, @{N='exe';E={$_.DisplayIcon}} |
    ForEach-Object { $apps += $_ }
  } catch {}
}
$apps | ConvertTo-Json -Compress"`;

  const regOut = await run(psCmd, 30000);
  try {
    const parsed = JSON.parse(regOut);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    for (const a of list) {
      if (a?.name) {
        apps.push({
          name: a.name.trim(),
          path: (a.path || a.exe || '').replace(/[",]/g, '').trim(),
          source: 'registry',
          type: 'installed'
        });
      }
    }
    emit?.(`✓ Registry: ${apps.length} apps found`);
  } catch {}

  // ── Steam games ─────────────────────────────────────────────────
  emit?.('🎮 Scanning Steam libraries...');
  const steamPaths = [
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
    path.join(HOME, '.steam', 'steam'),
    'D:\\Steam', 'E:\\Steam', 'F:\\Steam',
  ];
  for (const sp of steamPaths) {
    const vdf = path.join(sp, 'steamapps', 'libraryfolders.vdf');
    if (fs.existsSync(vdf)) {
      try {
        const content = fs.readFileSync(vdf, 'utf8');
        const libPaths = [...content.matchAll(/"path"\s+"([^"]+)"/g)].map(m => m[1]);
        for (const lp of [sp, ...libPaths]) {
          const appsDir = path.join(lp, 'steamapps', 'common');
          if (fs.existsSync(appsDir)) {
            const games = fs.readdirSync(appsDir, { withFileTypes: true })
              .filter(e => e.isDirectory())
              .map(e => ({ name: e.name, path: path.join(appsDir, e.name), source: 'steam', type: 'game' }));
            apps.push(...games);
            emit?.(`✓ Steam: ${games.length} games in ${lp}`);
          }
        }
      } catch {}
    }
  }

  // ── Epic Games ──────────────────────────────────────────────────
  emit?.('🎮 Scanning Epic Games...');
  const epicManifests = [
    path.join('C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests'),
    path.join(HOME, 'AppData\\Local\\EpicGamesLauncher\\Saved\\Config'),
  ];
  for (const ep of epicManifests) {
    if (fs.existsSync(ep)) {
      try {
        const files = fs.readdirSync(ep).filter(f => f.endsWith('.item'));
        for (const f of files) {
          const data = JSON.parse(fs.readFileSync(path.join(ep, f), 'utf8'));
          if (data.DisplayName) {
            apps.push({ name: data.DisplayName, path: data.InstallLocation || '', source: 'epic', type: 'game' });
          }
        }
      } catch {}
    }
  }

  // ── Microsoft Store apps ─────────────────────────────────────────
  emit?.('🏪 Scanning Microsoft Store apps...');
  const msStoreOut = await run(`powershell -NoProfile -NonInteractive -Command "Get-AppxPackage | Select-Object Name, PackageFullName, InstallLocation | ConvertTo-Json -Compress"`, 20000);
  try {
    const msApps = JSON.parse(msStoreOut);
    const list = Array.isArray(msApps) ? msApps : [msApps];
    for (const a of list) {
      if (a?.Name) {
        apps.push({ name: a.Name, path: a.InstallLocation || '', source: 'msstore', type: 'msapp', fullName: a.PackageFullName });
      }
    }
    emit?.(`✓ Microsoft Store: ${list.length} apps`);
  } catch {}

  // ── Search all drives for .exe files ────────────────────────────
  emit?.('💾 Scanning all drives for executables (this may take a few minutes)...');
  const drivesOut = await run('wmic logicaldisk where drivetype=3 get caption /value', 10000);
  const drives = [...drivesOut.matchAll(/Caption=([A-Z]:)/g)].map(m => m[1]);
  
  const commonDirs = [];
  for (const d of drives) {
    commonDirs.push(
      path.join(d, '\\', 'Program Files'),
      path.join(d, '\\', 'Program Files (x86)'),
      path.join(d, '\\', 'Games'),
      path.join(d, '\\', 'Riot Games'),
      path.join(d, '\\', 'Steam'),
      path.join(d, '\\', 'Epic Games'),
      path.join(d, '\\', 'Ubisoft'),
      path.join(d, '\\', 'EA Games'),
      path.join(d, '\\', 'GOG Games'),
    );
  }

  const exeResults = [];
  for (const dir of commonDirs) {
    if (fs.existsSync(dir)) {
      emit?.('  Scanning ' + dir + '...');
      walkDir(dir, 4, exeResults, emit);
    }
  }
  apps.push(...exeResults);
  emit?.(`✓ Executable scan: ${exeResults.length} .exe files found`);

  // ── Start Menu shortcuts ─────────────────────────────────────────
  emit?.('📋 Reading Start Menu shortcuts...');
  const startMenuDirs = [
    path.join(HOME, 'AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs'),
    'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs',
  ];
  for (const smd of startMenuDirs) {
    if (fs.existsSync(smd)) {
      const lnkResults = [];
      walkLnk(smd, lnkResults);
      apps.push(...lnkResults);
    }
  }

  return apps;
}

function walkLnk(dir, results) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walkLnk(full, results);
      else if (e.name.endsWith('.lnk')) {
        results.push({ name: e.name.replace('.lnk', ''), path: full, source: 'startmenu', type: 'shortcut' });
      }
    }
  } catch {}
}

// ── macOS scanner ──────────────────────────────────────────────────
async function scanMac(emit) {
  const apps = [];
  emit?.('🔍 Scanning /Applications...');
  const appDirs = ['/Applications', path.join(HOME, 'Applications'), '/System/Applications'];
  for (const d of appDirs) {
    if (fs.existsSync(d)) {
      try {
        const entries = fs.readdirSync(d).filter(f => f.endsWith('.app'));
        for (const e of entries) {
          apps.push({ name: e.replace('.app', ''), path: path.join(d, e), source: 'applications', type: 'app' });
        }
        emit?.(`✓ ${d}: ${entries.length} apps`);
      } catch {}
    }
  }
  // Homebrew apps
  const brewOut = await run('brew list --formula 2>/dev/null; brew list --cask 2>/dev/null', 10000);
  if (brewOut) {
    brewOut.split('\n').filter(Boolean).forEach(name => {
      apps.push({ name, path: '/usr/local/bin/' + name, source: 'brew', type: 'cli' });
    });
  }
  return apps;
}

// ── Main scan function ─────────────────────────────────────────────
async function scanPC(dataDir, emit) {
  emit?.('🖥️  Starting full PC scan...');
  const startTime = Date.now();
  let apps = [];

  if (PLT === 'win32') apps = await scanWindows(emit);
  else if (PLT === 'darwin') apps = await scanMac(emit);
  else {
    // Linux: scan /usr/bin, /opt, ~/.local/bin, snap, flatpak
    emit?.('🔍 Scanning Linux apps...');
    const dirs = ['/usr/bin', '/usr/local/bin', '/opt', path.join(HOME, '.local/bin')];
    for (const d of dirs) {
      if (fs.existsSync(d)) walkDir(d, 2, apps, emit);
    }
    const snapOut = await run('snap list 2>/dev/null', 5000);
    if (snapOut) snapOut.split('\n').slice(1).forEach(l => { const n = l.split(/\s+/)[0]; if (n) apps.push({ name: n, path: '/snap/bin/' + n, source: 'snap', type: 'snap' }); });
    const flatOut = await run('flatpak list --app 2>/dev/null', 5000);
    if (flatOut) flatOut.split('\n').forEach(l => { const n = l.split('\t')[0]; if (n) apps.push({ name: n, path: n, source: 'flatpak', type: 'flatpak' }); });
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  emit?.(`✅ Scan complete in ${elapsed}s — found ${apps.length} apps/games/executables`);

  const result = {
    apps,
    scannedAt: new Date().toISOString(),
    totalFound: apps.length,
    platform: PLT,
  };

  saveScan(dataDir, result);
  scanCache = result;
  return result;
}

// ── Find app by name (fuzzy) ───────────────────────────────────────
// Well-known aliases: user-friendly name → fragment that appears in the actual app name
const APP_ALIASES = {
  'apple music': 'AppleMusic', 'itunes': 'iTunes', 'spotify': 'Spotify',
  'discord': 'Discord', 'whatsapp': 'WhatsApp', 'telegram': 'Telegram',
  'netflix': 'Netflix', 'prime video': 'Amazon', 'amazon prime': 'Amazon',
  'windows terminal': 'WindowsTerminal', 'terminal': 'WindowsTerminal',
  'xbox': 'Xbox', 'game bar': 'XboxGamingOverlay', 'photos': 'Photos',
  'calculator': 'Calculator', 'calendar': 'windowscommunicationsapps',
  'mail': 'windowscommunicationsapps', 'maps': 'WindowsMaps',
  'weather': 'BingWeather', 'news': 'BingNews', 'store': 'WindowsStore',
  'paint': 'mspaint', 'paint 3d': 'Microsoft.MSPaint', 'notepad': 'notepad',
  'media player': 'ZuneMusic', 'movies': 'ZuneVideo', 'sticky notes': 'MicrosoftStickyNotes',
};

function findApp(name, scanData) {
  if (!scanData?.apps?.length) return null;
  const nameLow = name.toLowerCase().trim();
  const q = nameLow.replace(/[^a-z0-9]/g, '');
  const apps = scanData.apps;

  // Alias lookup first
  const aliasFragment = APP_ALIASES[nameLow];
  if (aliasFragment) {
    const af = aliasFragment.toLowerCase();
    const aliasFound = apps.find(a => a.name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(af.replace(/[^a-z0-9]/g, '')));
    if (aliasFound) return aliasFound;
  }

  // Exact name match
  let found = apps.find(a => a.name.toLowerCase().replace(/[^a-z0-9]/g, '') === q);
  if (found) return found;

  // Contains match (handles "AppleInc.AppleMusic" when user says "apple music")
  found = apps.find(a => {
    const an = a.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    return an.includes(q) || q.includes(an);
  });
  if (found) return found;

  // Word-by-word match — all significant words must appear in app name
  const words = nameLow.split(/\s+/).filter(w => w.length > 2);
  if (words.length > 0) {
    found = apps.find(a => {
      const an = a.name.toLowerCase();
      return words.every(w => an.includes(w));
    });
    if (found) return found;

    // Any-word match as last resort
    found = apps.find(a => {
      const an = a.name.toLowerCase();
      return words.some(w => w.length > 3 && an.includes(w));
    });
  }
  return found || null;
}

// ── Launch app from scan data ──────────────────────────────────────
async function launchApp(name, scanData) {
  const found = findApp(name, scanData);
  if (!found) return { ok: false, error: 'Not found in scan. Try running PC Scan first.' };

  const appPath = found.path;
  if (!appPath) return { ok: false, error: 'No path found for ' + found.name };

  let cmd;
  if (PLT === 'win32') {
    if (found.type === 'msapp') {
      // Microsoft Store app — use Get-StartApps to get the correct AppUserModelId
      // (PackageFullName + "!App" is wrong for many apps like Apple Music, Spotify, etc.)
      const safeName = (found.name || name).replace(/['"\\]/g, '').replace(/\./g, ' ');
      const psLaunch = `powershell -NoProfile -NonInteractive -Command "$a=Get-StartApps|Where-Object{$_.Name -like '*${safeName}*'}|Select -First 1;if($a){Start-Process ('shell:AppsFolder\\'+$a.AppID)}else{Start-Process ('shell:AppsFolder\\${found.fullName}!App')}"`;
      return new Promise(resolve => {
        require('child_process').exec(psLaunch, { timeout: 6000 }, (err) => {
          if (!err) resolve({ ok: true, name: found.name, path: appPath });
          else {
            // Final fallback: try the install path directly
            const fb = appPath ? `start "" "${appPath}"` : null;
            if (fb) require('child_process').exec(fb, e2 => resolve({ ok: !e2, name: found.name }));
            else resolve({ ok: false, error: 'Could not launch MS Store app: ' + found.name });
          }
        });
      });
    } else if (found.type === 'shortcut') {
      cmd = `start "" "${appPath}"`;
    } else if (appPath.endsWith('.exe')) {
      cmd = `start "" "${appPath}"`;
    } else if (found.type === 'game' && found.source === 'steam') {
      // Try to find .exe inside steam game folder
      const exes = findExesInDir(appPath, 2);
      const mainExe = exes.find(e => e.toLowerCase().includes(name.toLowerCase().replace(/\s/g, ''))) || exes[0];
      if (mainExe) cmd = `start "" "${mainExe}"`;
      else cmd = `explorer "${appPath}"`;
    } else {
      cmd = `start "" "${appPath}"`;
    }
  } else if (PLT === 'darwin') {
    cmd = appPath.endsWith('.app') ? `open "${appPath}"` : `open -a "${found.name}"`;
  } else {
    cmd = appPath;
  }

  return new Promise(resolve => {
    require('child_process').exec(cmd, err => {
      if (err) resolve({ ok: false, error: err.message, cmd });
      else resolve({ ok: true, name: found.name, path: appPath, cmd });
    });
  });
}

function findExesInDir(dir, depth) {
  const results = [];
  if (depth < 0) return results;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.exe')) results.push(path.join(dir, e.name));
      else if (e.isDirectory() && depth > 0) results.push(...findExesInDir(path.join(dir, e.name), depth - 1));
    }
  } catch {}
  return results;
}

module.exports = { scanPC, findApp, launchApp, loadCachedScan, getScanFile };
