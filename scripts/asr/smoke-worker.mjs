// Smoke-test the resident worker through the real Node client.
// Usage: node scripts/asr/smoke-worker.mjs [--model path] [--backend cuda] [--wav path]
import { readFile } from 'node:fs/promises';
import { AsrWorker } from '../../asr/client.mjs';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const model = opt('--model', 'vendor/asr/models/Qwen3-ASR-1.7B-Q8_0.gguf');
const backend = opt('--backend', 'cuda');
const wavPath = opt('--wav', 'artifacts/asr/jfk.wav');

const w = new AsrWorker({ model, backend });
w.on('log', (line) => {
  if (!/^(ggml_|load_backend|register_backend)/.test(line)) console.error('[native]', line);
});
try {
  const t0 = performance.now();
  const ready = await w.start();
  const readyWall = Math.round(performance.now() - t0);
  console.log('READY', JSON.stringify({
    wallMs: readyWall, modelBackend: ready.modelBackend, device: ready.device,
    runtime: ready.runtime, modelLoadMs: ready.modelLoadMs, warmupMs: ready.warmupMs,
    startupMs: ready.startupMs, limits: ready.limits,
  }));
  const wav = await readFile(wavPath);
  const r = await w.transcribeWav(wav);
  console.log('RESULT', JSON.stringify(r));
} catch (err) {
  console.error('ERROR', err.code, err.message);
  console.error(err.stack);
  process.exitCode = 1;
} finally {
  await w.close();
  const tail = w.stderrTail(500);
  if (process.exitCode) console.error('STDERR_TAIL', tail);
}
