// Helper: outputs the electron binary path, used by install-and-run.bat
try {
  const p = require('electron');
  process.stdout.write(p);
} catch(e) {
  // not installed
}
