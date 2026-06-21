// O-AI Launcher — downloads Electron directly, no npm needed
'use strict';
const cp   = require('child_process');
const fs   = require('fs');
const path = require('path');
const https = require('https');
const http  = require('http');
const os    = require('os');

const DIR     = __dirname;
const LOG     = path.join(DIR, 'oai-debug.log');
const EBIN_DIR = path.join(DIR, 'electron-bin');
const EBIN     = path.join(EBIN_DIR, 'electron.exe');   // Windows
const EBIN_MAC = path.join(EBIN_DIR, 'Electron.app', 'Contents', 'MacOS', 'Electron');
const EBIN_LIN = path.join(EBIN_DIR, 'electron');

const ELECTRON_VER  = 'v31.7.7';
const ELECTRON_URL_WIN = `https://github.com/electron/electron/releases/download/${ELECTRON_VER}/electron-${ELECTRON_VER}-win32-x64.zip`;
const ELECTRON_URL_MAC = `https://github.com/electron/electron/releases/download/${ELECTRON_VER}/electron-${ELECTRON_VER}-darwin-x64.zip`;
const ELECTRON_URL_LIN = `https://github.com/electron/electron/releases/download/${ELECTRON_VER}/electron-${ELECTRON_VER}-linux-x64.zip`;

function log(msg) {
  const line = new Date().toISOString().slice(11,19) + ' ' + msg;
  console.log(msg);
  try { fs.appendFileSync(LOG, line + '\n'); } catch {}
}

function getElectronBin() {
  const plat = process.platform;
  if (plat === 'win32')    return fs.existsSync(EBIN)     ? EBIN     : null;
  if (plat === 'darwin')   return fs.existsSync(EBIN_MAC) ? EBIN_MAC : null;
  if (plat === 'linux')    return fs.existsSync(EBIN_LIN) ? EBIN_LIN : null;
  return null;
}

function getDownloadUrl() {
  const plat = process.platform;
  if (plat === 'win32')  return ELECTRON_URL_WIN;
  if (plat === 'darwin') return ELECTRON_URL_MAC;
  return ELECTRON_URL_LIN;
}

// Download a file following redirects
function download(url, dest) {
  return new Promise((resolve, reject) => {
    const proto = url.startsWith('https') ? https : http;
    const req = proto.get(url, { headers: { 'User-Agent': 'O-AI-Launcher/1.0' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(download(res.headers.location, dest));
      }
      if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let done = 0;
      const file = fs.createWriteStream(dest);
      res.on('data', chunk => {
        done += chunk.length;
        if (total > 0) {
          const pct = Math.round((done / total) * 100);
          process.stdout.write('\r  Downloading... ' + pct + '%  (' + Math.round(done/1024/1024) + ' / ' + Math.round(total/1024/1024) + ' MB)');
        }
      });
      res.pipe(file);
      file.on('finish', () => { file.close(); console.log(''); resolve(); });
      file.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(300000, () => { req.destroy(); reject(new Error('Download timeout')); });
  });
}

// Extract zip using PowerShell (Windows) or unzip (Mac/Linux)
function extractZip(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    let cmd, args;
    if (process.platform === 'win32') {
      cmd  = 'powershell';
      args = ['-NoProfile', '-Command',
        `Expand-Archive -Path "${zipPath}" -DestinationPath "${destDir}" -Force`];
    } else {
      cmd  = 'unzip';
      args = ['-o', zipPath, '-d', destDir];
    }
    log('Extracting...');
    const proc = cp.spawn(cmd, args, { stdio: 'inherit' });
    proc.on('close', code => code === 0 ? resolve() : reject(new Error('Extract failed: code ' + code)));
    proc.on('error', reject);
  });
}

async function downloadElectron() {
  const url  = getDownloadUrl();
  const zip  = path.join(DIR, 'electron-download.zip');
  log('Downloading Electron ' + ELECTRON_VER + ' from GitHub...');
  console.log('  URL: ' + url);
  console.log('  This is a one-time download (~90 MB)');
  console.log();
  await download(url, zip);
  log('Download complete. Extracting...');
  await extractZip(zip, EBIN_DIR);
  try { fs.unlinkSync(zip); } catch {}
  log('Electron ready at: ' + EBIN_DIR);
}

// Also try to find electron from npm install as backup
function findFromNpm() {
  const paths = [
    path.join(DIR, 'node_modules', 'electron', 'dist', 'electron.exe'),
    path.join(DIR, 'node_modules', 'electron', 'dist', 'electron'),
  ];
  for (const p of paths) if (fs.existsSync(p)) return p;
  try {
    const p = require(path.join(DIR, 'node_modules', 'electron'));
    if (p && fs.existsSync(p)) return p;
  } catch {}
  return null;
}

async function main() {
  fs.writeFileSync(LOG, '');
  log('=== O-AI Launcher ===');
  log('Node: ' + process.version + ' | Platform: ' + process.platform + ' | Dir: ' + DIR);
  console.log('\n  O-AI Intelligence System');
  console.log('  ─────────────────────────\n');

  // Check if electron is available
  let ebin = getElectronBin() || findFromNpm();

  if (!ebin) {
    log('Electron not found, downloading directly from GitHub...');
    console.log('  First-time setup: Downloading Electron...');
    try {
      await downloadElectron();
      ebin = getElectronBin();
    } catch (e) {
      log('Direct download failed: ' + e.message);
      console.log('\n  Direct download failed: ' + e.message);
      console.log('\n  Trying npm install as fallback...');
      // Fallback: try npm install
      await new Promise(r => {
        const proc = cp.spawn(
          process.platform === 'win32' ? 'npm.cmd' : 'npm',
          ['install', '--omit=optional', '--no-fund'],
          { cwd: DIR, stdio: 'inherit', shell: true }
        );
        proc.on('close', r);
        proc.on('error', r);
      });
      ebin = findFromNpm() || getElectronBin();
    }
  }

  if (!ebin) {
    console.error('\n  ✗ Could not find or download Electron.');
    console.error('  Check your internet connection and try again.');
    console.error('  Log saved to: ' + LOG);
    process.exit(1);
  }

  log('Launching: ' + ebin);
  console.log('  Launching O-AI...');
  console.log('  (Window appears in 5–15 seconds)\n');

  const child = cp.spawn(ebin, [DIR], {
    detached: false,
    cwd: DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' }
  });

  child.stdout.on('data', d => { const s = d.toString().trim(); if (s) log('[out] ' + s); });
  child.stderr.on('data', d => { const s = d.toString().trim(); if (s) log('[err] ' + s); });

  child.on('error', err => {
    log('Spawn error: ' + err.message);
    console.error('\n  Failed to launch: ' + err.message);
  });

  await new Promise(resolve => {
    child.on('close', code => {
      log('Electron exited: ' + code);
      if (code !== 0) {
        console.log('\n  O-AI closed with code ' + code + '.');
        console.log('  Check oai-debug.log for details.');
      }
      resolve();
    });
  });
}

main().catch(err => {
  log('Fatal: ' + err.stack || err.message);
  console.error('\n  Fatal: ' + err.message);
  process.exit(1);
});
