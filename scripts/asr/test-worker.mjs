// End-to-end protocol and resilience tests for the real worker + Node client.
// Usage: node scripts/asr/test-worker.mjs [--model vendor/asr/models/Qwen3-ASR-0.6B-Q8_0.gguf]
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { AsrWorker, AsrWorkerError } from '../../asr/client.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const MODEL = path.resolve(ROOT, opt('--model', 'vendor/asr/models/Qwen3-ASR-0.6B-Q8_0.gguf'));
const JFK = await readFile(path.join(ROOT, 'artifacts/asr/jfk.wav'));
const ZH_LONG = await readFile(path.join(ROOT, 'artifacts/asr/audio/zh_long.wav'));
const GUARD = path.join(ROOT, 'scripts/asr/offline_guard.py');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function wavPcm16ToFloat32(buf) {
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
  let pos = 12, fmt = null, data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const start = pos + 8;
    if (id === 'fmt ') fmt = { tag: buf.readUInt16LE(start), channels: buf.readUInt16LE(start + 2), rate: buf.readUInt32LE(start + 4), bits: buf.readUInt16LE(start + 14) };
    if (id === 'data') data = buf.subarray(start, start + size);
    pos = start + size + (size & 1);
  }
  assert.ok(fmt && data && fmt.tag === 1 && fmt.channels === 1 && fmt.rate === 16000 && fmt.bits === 16);
  const out = new Float32Array(data.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = data.readInt16LE(i * 2) / 32768;
  return out;
}

const results = [];
let failed = 0;
async function test(name, fn) {
  const t0 = performance.now();
  try {
    const detail = await fn();
    results.push({ name, pass: true, ms: Math.round(performance.now() - t0), detail });
    console.log('PASS', name, JSON.stringify(detail));
  } catch (err) {
    failed++;
    results.push({ name, pass: false, ms: Math.round(performance.now() - t0), error: `${err.name || ''} ${err.code || ''} ${err.message}` });
    console.log('FAIL', name, '-', err.code || '', err.message);
  }
}
async function rejectsWith(promise, predicate, label) {
  try {
    await promise;
  } catch (err) {
    assert.ok(predicate(err), `${label}: unexpected error ${err.code || err.name}: ${err.message}`);
    return err;
  }
  assert.fail(`${label}: expected rejection`);
}

// 1) Missing model must produce a clear fatal error.
await test('startup_missing_model_reports_MODEL_NOT_FOUND', async () => {
  const w = new AsrWorker({ model: path.join(ROOT, 'vendor/asr/models/does-not-exist.gguf') });
  const err = await rejectsWith(w.start(), (e) => e instanceof AsrWorkerError && e.code === 'MODEL_NOT_FOUND', 'missing model');
  await w.close();
  return { code: err.code, message: err.message.slice(0, 120) };
});

// 2) Oversize segment is rejected without killing the resident worker.
await test('oversize_segment_reports_AUDIO_TOO_LONG_and_survives', async () => {
  const w = new AsrWorker({ model: MODEL, maxAudioMs: 3000 });
  try {
    await w.start();
    const err = await rejectsWith(w.transcribeWav(JFK), (e) => e.code === 'AUDIO_TOO_LONG', 'oversize');
    const pong = await w.ping();
    return { rejected: err.code, workerStillAlive: pong.pid === w.readyInfo.pid, message: err.message.slice(0, 120) };
  } finally { await w.close(); }
});

// 3) Main protocol suite on one resident worker.
const worker = new AsrWorker({ model: MODEL, backend: 'cuda' });
let wavText = '';
const exitEvents = [];
worker.on('exit', (info) => exitEvents.push({ code: info.code, signal: info.signal, expected: info.expected }));

await test('startup_cuda_ready', async () => {
  const ready = await worker.start();
  assert.equal(ready.modelBackend, 'cuda');
  assert.equal(ready.device.kind, 'cuda');
  assert.equal(ready.device.name, 'CUDA0');
  assert.equal(ready.runtime.provider, 'transcribe-cpp-native-cu12');
  assert.equal(ready.limits.sampleRate, 16000);
  return { modelBackend: ready.modelBackend, device: ready.device.name, provider: ready.runtime.provider, modelLoadMs: ready.modelLoadMs, startupMs: ready.startupMs };
});
await test('wav_jfk_returns_english_transcript', async () => {
  const r = await worker.transcribeWav(JFK);
  wavText = r.text;
  assert.match(r.text, /fellow Americans/i);
  assert.equal(r.language, 'en');
  assert.equal(r.audioMs, 11000);
  assert.ok(r.rtf > 0 && r.rtf < 1);
  return { id: r.id, language: r.language, elapsedMs: r.elapsedMs, rtf: r.rtf, text: r.text };
});
await test('raw_f32le_pcm_matches_wav_result', async () => {
  const pcm = wavPcm16ToFloat32(JFK);
  assert.equal(pcm.length, 176000);
  const r = await worker.transcribePcm(pcm);
  assert.equal(r.text.replace(/[.,;]/g, ''), wavText.replace(/[.,;]/g, ''));
  assert.equal(r.audioMs, 11000);
  return { samples: pcm.length, language: r.language, elapsedMs: r.elapsedMs, rtf: r.rtf, text: r.text };
});
await test('invalid_audio_returns_error_and_worker_recovers', async () => {
  const err = await rejectsWith(worker.transcribeWav(Buffer.from('this is not a wav')), (e) => e.code === 'INVALID_AUDIO', 'invalid audio');
  const pong = await worker.ping();
  const r = await worker.transcribeWav(JFK);
  assert.match(r.text, /fellow Americans/i);
  return { errorCode: err.code, activeBeforeFollowup: pong.activeId, followupOk: true, followupId: r.id };
});
await test('cancel_active_request_aborts_fast_and_worker_stays_usable', async () => {
  const t0 = performance.now();
  const p = worker.transcribeWav(ZH_LONG, { id: 'cancel-active' });
  await sleep(150);
  worker.cancel('cancel-active');
  const err = await rejectsWith(p, (e) => e.code === 'CANCELLED' && e.requestId === 'cancel-active', 'active cancel');
  const cancelMs = Math.round(performance.now() - t0);
  assert.ok(cancelMs < 3000, `cancel took too long: ${cancelMs}`);
  const r = await worker.transcribeWav(JFK);
  assert.match(r.text, /fellow Americans/i);
  return { cancelElapsedMs: cancelMs, rejectedWith: err.code, reason: err.message, followupOk: true };
});
await test('abort_signal_ignores_stale_result_and_next_request_works', async () => {
  const ac = new AbortController();
  const t0 = performance.now();
  const p = worker.transcribeWav(ZH_LONG, { id: 'abort-stale', signal: ac.signal });
  await sleep(150);
  ac.abort();
  const err = await rejectsWith(p, (e) => e.name === 'AbortError' && e.code === 'ABORTED', 'abort signal');
  const abortedMs = Math.round(performance.now() - t0);
  const r = await worker.transcribeWav(JFK, { id: 'after-abort' });
  assert.equal(r.id, 'after-abort');
  assert.match(r.text, /fellow Americans/i);
  return { abortedMs, errorName: err.name, followupId: r.id, followupLanguage: r.language };
});
await test('cancel_queued_request_does_not_run_it', async () => {
  const pActive = worker.transcribeWav(ZH_LONG, { id: 'queue-active' });
  const pQueued = worker.transcribeWav(JFK, { id: 'queue-queued' });
  const settledQueued = pQueued.then(() => null, (e) => e);
  const settledActive = pActive.then(() => null, (e) => e);
  await sleep(60);
  // Cancel both before awaiting: the queued request only sees its cancel when
  // it is dequeued, while the active one aborts independently.
  worker.cancel('queue-queued');
  worker.cancel('queue-active');
  const eActive = await settledActive;
  const eQueued = await settledQueued;
  assert.ok(eActive && eActive.code === 'CANCELLED', `active error was ${eActive?.code}`);
  assert.ok(eQueued && eQueued.code === 'CANCELLED', `queued error was ${eQueued?.code}`);
  assert.match(eQueued.message, /before start/i, `queued should never start, got: ${eQueued.message}`);
  const r = await worker.transcribeWav(JFK, { id: 'after-queue-cancel' });
  assert.equal(r.id, 'after-queue-cancel');
  return { queuedReason: eQueued.message, activeReason: eActive.message, followupOk: true };
});
await test('graceful_shutdown_exits_cleanly', async () => {
  const pong = await worker.ping();
  assert.equal(pong.pid, worker.readyInfo.pid);
  await worker.close();
  assert.equal(worker.running, false);
  assert.equal(exitEvents.length, 1);
  assert.equal(exitEvents[0].expected, true);
  assert.equal(exitEvents[0].code, 0);
  return exitEvents[0];
});

// 4) Hard-killed worker: pending request and later calls get clear errors.
await test('worker_crash_rejects_pending_with_WORKER_EXITED', async () => {
  const w = new AsrWorker({ model: MODEL, backend: 'cuda' });
  await w.start();
  const pending = w.transcribeWav(ZH_LONG, { id: 'crash-probe', timeoutMs: 30000 });
  await sleep(180);
  process.kill(w.readyInfo.pid);
  const err = await rejectsWith(pending, (e) => e instanceof AsrWorkerError && e.code === 'WORKER_EXITED', 'crash pending');
  assert.ok(err.exitCode !== 0 || err.signal !== null, 'expected non-clean exit info');
  assert.match(err.message, /ASR worker exited unexpectedly/);
  const after = await rejectsWith(w.transcribeWav(JFK), (e) => e.code === 'WORKER_NOT_RUNNING', 'after crash');
  return { exitCode: err.exitCode, signal: err.signal, pendingCode: err.code, afterCrashCode: after.code, stderrTailChars: (err.stderrTail || '').length, messageFirstLine: err.message.split('\n')[0] };
});

// 5) Offline acceptance: worker runs with Python socket entry points blocked.
await test('offline_guard_transcribes_with_network_disabled', async () => {
  const w = new AsrWorker({ model: MODEL, backend: 'cuda', workerPath: GUARD });
  try {
    const ready = await w.start();
    const r = await w.transcribeWav(JFK);
    assert.match(r.text, /fellow Americans/i);
    return { modelBackend: ready.modelBackend, provider: ready.runtime.provider, language: r.language, elapsedMs: r.elapsedMs, text: r.text, guard: 'socket.connect/connect_ex/create_connection/getaddrinfo/gethostbyname raise RuntimeError' };
  } finally { await w.close(); }
});

const summary = {
  generatedAt: new Date().toISOString(),
  model: path.relative(ROOT, MODEL).replaceAll('\\', '/'),
  backend: 'cuda',
  node: process.version,
  passed: results.filter((r) => r.pass).length,
  failed,
  total: results.length,
  results,
};
await writeFile(path.join(ROOT, 'artifacts/asr/worker-tests.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(`SUMMARY passed=${summary.passed}/${summary.total} failed=${failed}`);
process.exitCode = failed ? 1 : 0;
