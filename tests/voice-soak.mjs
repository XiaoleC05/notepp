// Two-hour-equivalent offline ASR soak: 120 × 60 s through one resident worker.
import { AsrWorker } from '../asr/client.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iterations = Number(process.env.SOAK_ITERATIONS || 120);
const audioPath = path.join(root, 'artifacts', 'asr', 'audio', 'long_concat_60s.wav');
const wav = fs.readFileSync(audioPath);
const worker = new AsrWorker({
  python: path.join(root, 'artifacts', 'packaging', 'python-embed', 'python.exe'),
  workerPath: path.join(root, 'asr', 'worker.py'),
  model: path.join(root, 'vendor', 'asr', 'models', 'Qwen3-ASR-0.6B-Q8_0.gguf'),
  backend: 'cuda',
  maxAudioMs: 120000,
  warmupMs: 300,
  cwd: root,
});
const started = Date.now();
const ready = await worker.start();
console.log(`worker ready in ${Math.round(Date.now() - started)}ms; ${ready.model.variant} on ${ready.device.name}; runs=${iterations}`);
const results = [];
const failures = [];
let lastLog = 0;
for (let index = 0; index < iterations; index += 1) {
  try {
    const frame = await worker.transcribeWav(wav, { timeoutMs: 30000 });
    results.push({
      index,
      rtf: frame.rtf,
      elapsedMs: frame.elapsedMs,
      audioMs: frame.audioMs,
      textLength: (frame.text || '').length,
      text: frame.text || '',
      peakUsedBytes: frame.vram?.peakUsedBytes,
    });
  } catch (error) {
    failures.push({ index, code: error.code, message: error.message });
    if ((error.code || '').startsWith('WORKER_')) break;
  }
  if (index === 0 || (index + 1) % 10 === 0 || index === iterations - 1) {
    const progressElapsed = Date.now() - started;
    console.log(`progress ${index + 1}/${iterations}; wall=${(progressElapsed / 1000).toFixed(1)}s`);
    lastLog = progressElapsed;
  }
}
await worker.close();
const elapsedMs = Date.now() - started;
const rtfs = results.map((item) => item.rtf).filter((value) => typeof value === 'number').sort((a, b) => a - b);
const median = rtfs.length ? rtfs[Math.floor(rtfs.length / 2)] : null;
const p95 = rtfs.length ? rtfs[Math.min(rtfs.length - 1, Math.floor(rtfs.length * 0.95))] : null;
const totalAudioMs = results.reduce((sum, item) => sum + (item.audioMs || 0), 0);
const totalInferenceMs = results.reduce((sum, item) => sum + (item.elapsedMs || 0), 0);
const textSet = new Set(results.map((item) => item.text));
const summary = {
  generatedAt: new Date().toISOString(),
  model: ready.model.variant,
  backend: ready.modelBackend,
  device: ready.device.name,
  runtime: ready.runtime,
  iterationsRequested: iterations,
  iterationsCompleted: results.length,
  failures,
  totalAudioSeconds: Number((totalAudioMs / 1000).toFixed(1)),
  totalElapsedSeconds: Number((elapsedMs / 1000).toFixed(1)),
  totalInferenceMs: Number(totalInferenceMs.toFixed(1)),
  medianRtf: median,
  p95Rtf: p95,
  maxRtf: rtfs.length ? rtfs[rtfs.length - 1] : null,
  minRtf: rtfs.length ? rtfs[0] : null,
  peakUsedBytesByWorker: Math.max(0, ...results.map((item) => item.peakUsedBytes || 0)),
  uniqueTranscripts: textSet.size,
  transcriptSample: results[0]?.text ?? '',
  allSucceeded: failures.length === 0 && results.length === iterations,
  minutesEquivalent: Number((totalAudioMs / 60000).toFixed(1)),
};
const outputPath = path.join(root, 'artifacts', 'acceptance', 'voice-soak.json');
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify({ summary, results: results.map(({ text, ...rest }) => rest) }, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));
if (!summary.allSucceeded) process.exitCode = 1;
