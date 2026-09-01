// ════════════════════════════════════════════════════════════════════
// O-AI Voice & Audio System (Vol 11) — unit + integration + bench
// Covers: VAD/noise-gate DSP + segmentation, STT manager + transcript
// normalization, model-agnostic TTS, audio output manager (queue + barge-in),
// speaker recognition (cosine + diarization), voice command framework, the
// streaming conversation session (barge-in), and the VoiceService + tools.
// Run: node test/voice_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { AudioInputPipeline, VAD, NoiseGate, rms } = require('../core/voice/audio-pipeline');
const { STTManager, TranscriptNormalizer, MockSTTProvider } = require('../core/voice/stt');
const { TTSManager, UtterancePlanner, DelegatingTTSProvider, KokoroTTSProvider, splitSentences } = require('../core/voice/tts');
const { AudioOutputManager } = require('../core/voice/output-manager');
const { SpeakerRegistry, cosine } = require('../core/voice/speaker');
const { VoiceCommandFramework } = require('../core/voice/command-framework');
const { VoiceConversation } = require('../core/voice/conversation');
const { VoiceService } = require('../core/voice/voice-service');
const { ToolRegistry } = require('../core/tool-registry');

const frame = (amp, n = 256) => new Array(n).fill(amp);
const silence = frame(0), speech = frame(0.5);

createSuite('voice').run(async (s) => {
  // ════════════════ Audio pipeline (VAD / noise gate / segmentation) ════════════════
  {
    s.ok('dsp: rms of constant frame', Math.abs(rms(frame(0.5)) - 0.5) < 1e-9 && rms(silence) === 0);
    s.ok('dsp: noise gate zeroes below floor', rms(new NoiseGate({ floor: 0.1 }).process(frame(0.01))) === 0);
    s.ok('dsp: noise gate passes above floor', rms(new NoiseGate({ floor: 0.1 }).process(frame(0.5))) === 0.5);

    const vad = new VAD({ threshold: 0.1, hangoverFrames: 1 });
    s.ok('vad: silence → no speech', vad.feed(silence).speech === false);
    const start = vad.feed(speech); s.ok('vad: onset → start event', start.event === 'start' && start.speech === true);
    s.ok('vad: sustained → no event', vad.feed(speech).event === null);
    const end = vad.feed(silence); s.ok('vad: offset (after hangover) → end event', end.event === 'end' && end.speech === false);

    const pipe = new AudioInputPipeline({ vad: new VAD({ threshold: 0.1, hangoverFrames: 1 }) });
    const r = pipe.process([silence, speech, speech, silence, silence]);
    s.ok('pipeline: one speech segment detected', r.segments.length === 1 && r.segments[0].start === 1 && r.segments[0].end === 3);
    s.ok('pipeline: segment has 2 voiced frames + durationMs', r.segments[0].frames.length === 2 && r.segments[0].durationMs > 0);
    s.ok('pipeline: start + end events emitted', r.events.some(e => e.type === 'speech-start') && r.events.some(e => e.type === 'speech-end'));
    const two = new AudioInputPipeline({ vad: new VAD({ threshold: 0.1, hangoverFrames: 1 }) }).process([speech, silence, silence, speech, silence]);
    s.ok('pipeline: two bursts → two segments', two.segments.length === 2);
  }

  // ════════════════ STT + transcript normalization ════════════════
  {
    const n = TranscriptNormalizer.normalize({ text: 'hello world', confidence: 0.8 });
    s.ok('stt: normalize capitalizes + punctuates', n.text === 'Hello world.' && n.confidence === 0.8);
    s.ok('stt: partial transcript not force-punctuated', TranscriptNormalizer.normalize({ text: 'open the', partial: true }).text === 'Open the');

    const mgr = new STTManager({ providers: [new MockSTTProvider({ text: 'turn on the lights' })] });
    const t = await mgr.transcribe(Buffer.from([1, 2, 3]));
    s.ok('stt: manager transcribes via provider', t.text === 'Turn on the lights.' && t.provider === 'mock' && t.lang === 'en');
    s.throws('stt: rejects non-ISTTProvider', () => mgr.register({ id: 'x' }));
  }

  // ════════════════ Anti-hallucination speech gate (Hazel §2) ════════════════
  {
    const { SpeechGate, transcriptRepetitionRatio } = require('../core/voice/stt');
    const drop = (x) => SpeechGate.check(x).drop, keep = (x) => !SpeechGate.check(x).drop;
    // Real commands must ALWAYS survive — a false drop = the user talks and nothing happens.
    s.ok('gate: keeps a real short command', keep('open notepad'));
    s.ok('gate: keeps a real question', keep('what is the weather today'));
    s.ok('gate: keeps command that contains an artifact phrase', keep('thanks for watching, now open notepad'));
    s.ok('gate: keeps a normal sentence with a repeated word', keep('please please open the file for me'));
    // Whisper hallucinations must be dropped silently.
    s.ok('gate: drops empty', drop('') && SpeechGate.check('').reason === 'empty');
    s.ok('gate: drops [BLANK_AUDIO] tag', drop('[BLANK_AUDIO]') && SpeechGate.check('[BLANK_AUDIO]').reason === 'nonspeech-tag');
    s.ok('gate: drops (silence) tag', drop('(silence)'));
    s.ok('gate: drops bare "thanks for watching"', drop('Thanks for watching!'));
    s.ok('gate: drops bare "thank you."', drop('Thank you.'));
    s.ok('gate: drops single-token loop', drop('you you you you you'));
    s.ok('gate: drops repeated-phrase hallucination', drop('the the the the the the the the'));
    s.ok('gate: reason is repetition or single-token-loop', ['repetition', 'single-token-loop'].includes(SpeechGate.check('go go go go go go go').reason));
    // Repetition ratio behaves.
    s.ok('gate: ratio 0 for all-unique', transcriptRepetitionRatio('one two three four five') === 0);
    s.ok('gate: ratio high for looped', transcriptRepetitionRatio('yes yes yes yes yes') > 0.6);
    s.ok('gate: kept text is trimmed original', SpeechGate.check('  open notepad  ').text === 'open notepad');
    // Precision: ambiguous short words a user really might say must NOT be dropped.
    s.ok('gate: keeps bare "okay"', keep('okay'));
    s.ok('gate: keeps bare "bye"', keep('bye'));
    s.ok('gate: keeps "the end"', keep('the end'));
    s.ok('gate: keeps "yes"', keep('yes') && keep('no') && keep('stop'));
  }

  // ════════════════ TTS (model-agnostic) ════════════════
  {
    s.eq('tts: splitSentences', splitSentences('Hi there. How are you?').map(x => x.trim()), ['Hi there.', 'How are you?']);
    const mgr = new TTSManager({ providers: [new UtterancePlanner()] });
    const u = await mgr.synthesize('Hello. World.', { voice: 'en-GB', speed: 1.2, lang: 'en' });
    s.ok('tts: utterance has id + segments', !!u.id && u.segments.length === 2 && u.voice === 'en-GB' && u.speed === 1.2);
    let seen = '';
    const del = new TTSManager({ providers: [new DelegatingTTSProvider({ synthesize: async (text) => { seen = text; return { voice: 'neural' }; } })] });
    const u2 = await del.synthesize('hey');
    s.ok('tts: delegating provider wraps renderer fn', seen === 'hey' && u2.voice === 'neural' && !!u2.id);
    // Kokoro neural TTS (offline) — synth seam returns wav audio
    const kok = new TTSManager({ providers: [new KokoroTTSProvider({ synth: async (text, o) => ({ wav: 'BASE64WAV', sampleRate: 24000, voice: o.voice }) })] });
    const u3 = await kok.synthesize('hi there', { voice: 'bm_george' });
    s.ok('tts: kokoro synthesizes wav audio with the chosen voice', u3.ok && u3.audio === 'BASE64WAV' && u3.voice === 'bm_george' && u3.format === 'wav' && u3.sampleRate === 24000);
    s.eq('tts: kokoro falls back to default voice for an unknown voice', (await kok.synthesize('hi', { voice: 'nope' })).voice, 'af_heart');
    s.throws('tts: kokoro requires a synth seam', () => new KokoroTTSProvider({}));
  }

  // ════════════════ Audio output manager (queue + barge-in) ════════════════
  {
    const out = new AudioOutputManager();
    const a = { id: 'u1' }, b = { id: 'u2' };
    out.enqueue(a); s.ok('output: enqueue idle → speaking', out.isSpeaking() && out.current.id === 'u1');
    out.enqueue(b); s.eq('output: second utterance queued', out.pending(), ['u2']);
    s.ok('output: next advances to queued', out.next().current === 'u2');
    s.ok('output: next on empty → idle', out.next().state === 'idle');
    out.enqueue(a); out.enqueue(b);
    const it = out.interrupt();
    s.ok('output: interrupt (barge-in) clears all', it.interrupted.length === 2 && out.state === 'idle' && out.pending().length === 0);
    out.route('headphones').setVolume(2);
    s.ok('output: route + volume normalize', out.device === 'headphones' && out.volume === 1);
    s.throws('output: enqueue requires id', () => out.enqueue({}));
  }

  // ════════════════ Speaker recognition ════════════════
  {
    s.ok('speaker: cosine identical = 1', Math.abs(cosine([1, 2, 3], [1, 2, 3]) - 1) < 1e-9);
    const reg = new SpeakerRegistry({ threshold: 0.75 });
    reg.enroll('alice', [1, 0, 0], { label: 'Alice' });
    reg.enroll('bob', [0, 1, 0]);
    s.ok('speaker: identify matches enrolled profile', reg.identify([0.95, 0.1, 0]).speakerId === 'alice');
    s.ok('speaker: below threshold → unknown', reg.identify([0, 0, 1]).speakerId === null);
    const di = reg.diarize([{ embedding: [0.9, 0.1, 0] }, { embedding: [0.1, 0.95, 0] }]);
    s.ok('speaker: diarize assigns speakers', di[0].speakerId === 'alice' && di[1].speakerId === 'bob');
    s.ok('speaker: list (no raw embeddings leaked as profiles)', reg.list().length === 2 && reg.list()[0].label === 'Alice');
  }

  // ════════════════ Voice command framework ════════════════
  {
    const cf = new VoiceCommandFramework();
    const w = cf.detectWake('Hey O, open notepad');
    s.ok('command: detect wake + strip', w.matched && w.command === 'open notepad');
    s.ok('command: no wake + not continuous → not handled', cf.handle('open notepad').handled === false);
    s.ok('command: wake → handled with intent', cf.handle('hey oai, what time is it?').intent.type === 'question');
    cf.setContinuous(true);
    s.ok('command: continuous mode handles without wake', cf.handle('play music').handled === true && cf.handle('play music').intent.type === 'command');
  }

  // ════════════════ Streaming conversation (barge-in) ════════════════
  {
    const out = new AudioOutputManager();
    const conv = new VoiceConversation({ output: out });
    s.ok('conv: start → listening', conv.start().state === 'listening');
    conv.onFinal('what is the weather'); s.ok('conv: final transcript → thinking + turn', conv.state === 'thinking' && conv.history()[0].role === 'user');
    conv.speak({ id: 'utt1', segments: [] }); s.ok('conv: speak → speaking + output queued', conv.state === 'speaking' && out.isSpeaking());
    const bi = conv.onSpeechStart(); s.ok('conv: user speech during output → barge-in interrupts', bi.interrupted.includes('utt1') && conv.state === 'listening');
    conv.speak({ id: 'utt2', segments: [] }); conv.onPartial('stop');
    s.ok('conv: partial transcript also triggers barge-in', conv.state === 'listening' && !out.isSpeaking());
    s.ok('conv: stop → idle', conv.stop().state === 'idle');
  }

  // ════════════════ VoiceService (integration + tools) ════════════════
  {
    const svc = new VoiceService({
      pipeline: new AudioInputPipeline({ vad: new VAD({ threshold: 0.1, hangoverFrames: 1 }) }),
      stt: new STTManager({ providers: [new MockSTTProvider({ text: 'hello there' })] }),
      tts: new TTSManager({ providers: [new UtterancePlanner()] }),
      output: new AudioOutputManager(),
      speaker: new SpeakerRegistry({ threshold: 0.7 }),
      command: new VoiceCommandFramework(),
    });

    s.ok('service: transcribe', (await svc.transcribe(Buffer.from([1]))).text === 'Hello there.');
    const sp = await svc.speak('Hi.'); s.ok('service: speak queues utterance', sp.ok && !!sp.utterance.id);
    s.ok('service: interrupt', svc.interrupt().ok === true);
    svc.enrollSpeaker('me', [1, 0, 0]); s.ok('service: detectSpeaker', svc.detectSpeaker([0.9, 0.1, 0]).speakerId === 'me');
    s.ok('service: startListening → session', svc.startListening().state === 'listening' && !!svc.session());
    s.ok('service: stopListening → idle', svc.stopListening().state === 'idle');
    s.ok('service: processAudio segments', svc.processAudio([silence, speech, speech, silence]).segments.length === 1);
    s.ok('service: handleCommand', svc.handleCommand('hey o, open mail').command === 'open mail');

    const tools = new ToolRegistry();
    svc.registerTools(tools);
    s.ok('service: registers planner tools', tools.has('voice_speak') && tools.has('voice_transcribe'));
    const ex = await tools.execute('voice_speak', { text: 'Hello world' }, { permissions: ['audio:speaker'] });
    s.ok('service: voice_speak tool runs end-to-end', ex.ok && !!ex.result.utterance.id);
    const denied = await tools.execute('voice_transcribe', { audio: Buffer.from([1]) }, { permissions: [] });
    s.ok('service: tool permission-gated (audio:microphone)', denied.ok === false && /Permission denied/.test(denied.error));
  }

  // ════════════════ Benchmark — pipeline throughput ════════════════
  {
    const pipe = new AudioInputPipeline({ vad: new VAD({ threshold: 0.1, hangoverFrames: 2 }) });
    const frames = []; for (let i = 0; i < 2000; i++) frames.push(i % 5 === 0 ? silence : speech);
    const t0 = Date.now(); const r = pipe.process(frames); const ms = Date.now() - t0;
    console.log('   ⏱  bench: VAD over ' + frames.length + ' frames in ' + ms + 'ms (' + (ms / frames.length).toFixed(4) + 'ms/frame, ' + r.segments.length + ' segments)');
    s.ok('bench: VAD overhead within budget (<0.2ms/frame)', (ms / frames.length) < 0.2);
  }
});
