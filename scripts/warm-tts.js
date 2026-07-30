// Warms the Kokoro neural-voice model into @huggingface/transformers's default cache
// (node_modules/@huggingface/transformers/.cache), so electron-builder bundles it INTO the app
// and voice works fully offline on first launch — no ~80MB download on a tester's machine.
// Runs automatically before every packaging build (see the predist* hooks in package.json).
//
// IMPORTANT build-safety detail: onnxruntime-node (pulled in by transformers) throws a benign
// native "mutex lock failed" abort during PROCESS TEARDOWN, AFTER the model has already been
// downloaded and cached. That abort sets a non-zero exit code (134). If this script ran the
// download in-process, that 134 would fail the whole packaging build. So we run the actual
// download in a CHILD process and then, in the parent, decide success by CHECKING THE CACHE ON
// DISK — never by the child's exit code. The parent always exits 0: worst case (no network on
// the build machine) the model simply isn't bundled and the app downloads it once at runtime.

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const CACHE_MODEL = path.join(
  __dirname, '..', 'node_modules', '@huggingface', 'transformers',
  '.cache', 'onnx-community', 'Kokoro-82M-v1.0-ONNX', 'onnx', 'model_quantized.onnx'
);

function alreadyCached() {
  try { return fs.existsSync(CACHE_MODEL) && fs.statSync(CACHE_MODEL).size > 1_000_000; }
  catch { return false; }
}

// ── Child mode: do the actual download, then exit (teardown abort is fine, parent ignores it) ──
if (process.argv.includes('--child')) {
  (async () => {
    try {
      const { KokoroTTS } = require('kokoro-js');
      await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8' });
    } catch (e) {
      process.stdout.write('[warm-tts] child could not fetch model: ' + (e && e.message) + '\n');
    }
    process.exit(0);
  })();
  return;
}

// ── Parent mode ──
if (alreadyCached()) {
  process.stdout.write('[warm-tts] voice model already cached — will ship inside the app.\n');
  process.exit(0);
}

process.stdout.write('[warm-tts] fetching Kokoro voice model into the bundle cache (one-time)…\n');
try {
  spawnSync(process.execPath, [__filename, '--child'], { stdio: 'inherit', timeout: 300000 });
} catch (e) { /* ignore — verified by disk check below */ }

if (alreadyCached()) {
  process.stdout.write('[warm-tts] done — model cached and will ship inside the app (offline voice).\n');
} else {
  process.stdout.write('[warm-tts] WARNING: could not pre-cache the voice model (offline build machine?).\n');
  process.stdout.write('[warm-tts] Not fatal — the app downloads it once on first use instead.\n');
}
// Never fail the build, whatever happened above.
process.exit(0);
