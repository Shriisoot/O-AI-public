// ════════════════════════════════════════════════════════════════════
// O-AI Voice — Interface Contracts (DIP foundation)
// Spec: Volume 11 Ch3/Ch4/Ch6; MEP Part 5 (SOLID/DIP), Part 15 (privacy). The
// managers depend ONLY on these abstractions — the renderer's real Whisper/TTS
// and a mock are interchangeable without touching the pipeline/output/command
// logic (GR7, OCP). Model-agnostic TTS is a Vol 11 Ch4 requirement.
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface ISTTProvider — speech → structured transcript (Ch3).
 *   id: string
 *   transcribe(audio, opts): Promise<{ text, words?, lang?, confidence?, partial? }>
 */
const ISTTProvider = ['id', 'transcribe'];

/**
 * @interface ITTSProvider — text → utterance (model-agnostic, Ch4).
 *   id: string
 *   synthesize(text, opts): Promise<{ id, segments, voice, speed, lang }>
 */
const ITTSProvider = ['id', 'synthesize'];

/**
 * @interface ISpeakerRecognizer — audio → voice embedding (Ch6).
 *   id: string
 *   embed(audio): Promise<number[]>
 */
const ISpeakerRecognizer = ['id', 'embed'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { ISTTProvider, ITTSProvider, ISpeakerRecognizer, assertImplements };
