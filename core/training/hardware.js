// ════════════════════════════════════════════════════════════════════
// O-AI Training — HardwareDetector (IHardwareDetector)
// Spec: _SPEC_Training_M21.md §5 + Decision 1. Detects the host (CPU cores, RAM,
// GPU/VRAM, free disk) and estimates the VRAM / memory / disk / time / cost a
// given training plan needs. This is what lets the orchestrator HONESTLY decide
// whether this machine can train at all (the 4GB/no-GPU reality) and auto-select
// a provider. GPU probing is a seam (`gpuProbe`) — default best-effort returns
// none on a plain Node host, so we never over-claim a GPU we can't see.
// ════════════════════════════════════════════════════════════════════
'use strict';
const os = require('os');

// Rough per-method VRAM multipliers vs. model size (GB of params @ fp16).
// These are planning heuristics, not promises — the real trainer reports actuals.
const METHOD_VRAM = { full: 16, 'continued-pretrain': 14, sft: 12, dpo: 12, orpo: 12, lora: 2.2, qlora: 1.2, adapter: 1.8 };
const PRECISION_BYTES = { fp32: 4, fp16: 2, bf16: 2, int8: 1, int4: 0.5 };

class HardwareDetector {
  /** @param {{gpuProbe?:Function, diskProbe?:Function, now?:Function}} cfg */
  constructor(cfg = {}) {
    this._gpuProbe = typeof cfg.gpuProbe === 'function' ? cfg.gpuProbe : null;
    this._diskProbe = typeof cfg.diskProbe === 'function' ? cfg.diskProbe : null;
  }

  /** Detect the host. GPU absent unless a probe reports one (honest default). */
  detect() {
    let cpus = []; try { cpus = os.cpus() || []; } catch (_) {}
    const ramGb = round((() => { try { return os.totalmem() / 1e9; } catch (_) { return 0; } })());
    const freeRamGb = round((() => { try { return os.freemem() / 1e9; } catch (_) { return 0; } })());
    let gpu = { present: false, name: null, vramGb: 0, count: 0 };
    if (this._gpuProbe) { try { const g = this._gpuProbe() || {}; gpu = { present: !!g.present, name: g.name || null, vramGb: +g.vramGb || 0, count: +g.count || (g.present ? 1 : 0) }; } catch (_) {} }
    let diskFreeGb = 0; if (this._diskProbe) { try { diskFreeGb = +this._diskProbe() || 0; } catch (_) {} }
    return {
      platform: (() => { try { return os.platform(); } catch (_) { return 'unknown'; } })(),
      cpuCores: cpus.length || 0,
      cpuModel: (cpus[0] && cpus[0].model) ? String(cpus[0].model).trim() : 'unknown',
      ramGb, freeRamGb, diskFreeGb, gpu,
      detectedAt: new Date().toISOString(),
    };
  }

  /** Estimate resources a plan needs on given hardware. Returns feasibility per requirement. */
  estimate(plan, hardware) {
    const hw = hardware || this.detect();
    const paramB = +(plan && plan.modelSizeB) || 3; // billions of params (default 3B)
    const method = (plan && plan.method) || 'qlora';
    const precision = (plan && plan.config && plan.config.precision) || 'int4';
    const examples = +(plan && plan.datasetExamples) || 10000;
    const epochs = +(plan && plan.config && plan.config.epochs) || 3;

    const paramGbFp16 = paramB * 2; // GB at fp16
    const vramGb = round((METHOD_VRAM[method] || 2) * (paramB / 7) + paramGbFp16 * (PRECISION_BYTES[precision] || 2) / 16 + 1.5);
    const memoryGb = round(vramGb + 2 + paramGbFp16 * 0.25);
    const diskGb = round(paramGbFp16 + examples * 0.0008 / 1000 + 2); // weights + dataset + checkpoints
    // Very rough wall-clock: tokens ≈ examples*512; throughput scales with VRAM/GPU.
    const gpuFactor = hw.gpu && hw.gpu.present ? Math.max(0.2, 8 / Math.max(4, hw.gpu.vramGb)) : 40; // no-GPU ⇒ ~40× slower
    const timeSec = Math.round((examples * epochs * 0.02) * gpuFactor);
    const costUsd = 0; // local = free; cloud/colab providers override in their own estimate()

    return {
      vramGb, memoryGb, diskGb, timeSec, costUsd,
      requires: { vramGb, memoryGb, diskGb },
      fits: {
        vram: !!(hw.gpu && hw.gpu.present && hw.gpu.vramGb >= vramGb),
        memory: hw.ramGb >= memoryGb,
        disk: !hw.diskFreeGb || hw.diskFreeGb >= diskGb,
      },
    };
  }

  /** Can THIS host plausibly run a real fine-tune of `plan`? Honest, GPU-gated. */
  canTrainLocally(plan, hardware) {
    const hw = hardware || this.detect();
    const est = this.estimate(plan, hw);
    const reasons = [];
    if (!hw.gpu || !hw.gpu.present) reasons.push('no GPU detected — real fine-tuning needs a CUDA/ROCm GPU');
    else if (!est.fits.vram) reasons.push(`insufficient VRAM: need ~${est.vramGb}GB, have ${hw.gpu.vramGb}GB`);
    if (!est.fits.memory) reasons.push(`insufficient RAM: need ~${est.memoryGb}GB, have ${round(hw.ramGb)}GB`);
    if (!est.fits.disk) reasons.push(`insufficient disk: need ~${est.diskGb}GB free`);
    return { ok: reasons.length === 0, reasons, estimate: est, hardware: hw };
  }
}

function round(n) { return Math.round((+n || 0) * 100) / 100; }

module.exports = { HardwareDetector, METHOD_VRAM };
