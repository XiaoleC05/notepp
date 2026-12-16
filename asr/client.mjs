// Node 22 ESM client for asr/worker.py (stdlib only, no npm dependencies).
// Usage:
//   import { AsrWorker } from './asr/client.mjs';
//   const worker = new AsrWorker();
//   const ready = await worker.start();
//   const { text, language, elapsedMs } = await worker.transcribeWav(wavBuffer);
//   await worker.close();
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKER = path.join(HERE, 'worker.py');
const DEFAULT_MODEL = path.join(HERE, '..', 'vendor', 'asr', 'models', 'Qwen3-ASR-1.7B-Q8_0.gguf');

export class AsrWorkerError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AsrWorkerError';
    this.code = code;
    for (const [k, v] of Object.entries(details)) {
      if (v !== undefined) this[k] = v;
    }
  }
}

function abortError() {
  const err = new Error('Transcription request was aborted');
  err.name = 'AbortError';
  err.code = 'ABORTED';
  return err;
}

export class AsrWorker extends EventEmitter {
  #options;
  #child = null;
  #readyInfo = null;
  #startPromise = null;
  #pending = new Map();
  #nextId = 0;
  #stderr = '';
  #stderrPartial = '';
  #exited = null;
  #closing = false;

  constructor(options = {}) {
    super();
    this.#options = {
      python: options.python ?? process.env.NOTE_ASR_PYTHON ?? 'python',
      workerPath: options.workerPath ?? DEFAULT_WORKER,
      model: options.model ?? DEFAULT_MODEL,
      backend: options.backend ?? 'cuda',
      device: options.device,
      threads: options.threads,
      maxAudioMs: options.maxAudioMs ?? 120000,
      warmupMs: options.warmupMs ?? 300,
      cwd: options.cwd ?? path.resolve(HERE, '..'),
      env: options.env ?? {},
    };
  }

  get readyInfo() {
    return this.#readyInfo;
  }

  get running() {
    return Boolean(this.#child && !this.#exited && !this.#closing);
  }

  stderrTail(maxChars = 2000) {
    return this.#stderr.slice(-maxChars).trim();
  }

  start(timeoutMs = 300000) {
    if (this.#startPromise) return this.#startPromise;
    const o = this.#options;
    const args = ['-u', o.workerPath, '--model', o.model, '--backend', o.backend, '--max-audio-ms', String(o.maxAudioMs), '--warmup-ms', String(o.warmupMs)];
    if (o.device) args.push('--device', o.device);
    if (o.threads !== undefined && o.threads !== null) args.push('--threads', String(o.threads));

    this.#startPromise = new Promise((resolve, reject) => {
      let settled = false;
      const finishStart = (err, info) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(info);
      };
      let child;
      try {
        child = spawn(o.python, args, {
          cwd: o.cwd,
          env: { ...process.env, ...o.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (err) {
        this.#startPromise = null;
        reject(new AsrWorkerError('SPAWN_FAILED', `Could not spawn ASR worker: ${err.message}`));
        return;
      }
      this.#child = child;
      const timer = setTimeout(() => {
        const err = new AsrWorkerError('START_TIMEOUT', `ASR worker was not ready within ${timeoutMs} ms`, { stderrTail: this.stderrTail() });
        finishStart(err);
        try { child.kill(); } catch { /* already gone */ }
      }, timeoutMs);

      child.stdin.on('error', () => { /* EPIPE is surfaced through the exit handler */ });
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');

      let stdoutBuf = '';
      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk;
        let nl;
        while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, nl).trim();
          stdoutBuf = stdoutBuf.slice(nl + 1);
          if (line) this.#onLine(line, finishStart);
        }
      });

      child.stderr.on('data', (chunk) => {
        this.#stderr += chunk;
        if (this.#stderr.length > 65536) this.#stderr = this.#stderr.slice(-32768);
        const text = this.#stderrPartial + chunk;
        const lines = text.split(/\r?\n/);
        this.#stderrPartial = lines.pop() ?? '';
        for (const line of lines) if (line) this.emit('log', line);
      });

      child.on('error', (err) => {
        const wrapped = new AsrWorkerError('SPAWN_FAILED', `ASR worker process error: ${err.message}`, { cause: err });
        finishStart(wrapped);
        this.#rejectPending(wrapped);
      });

      child.on('exit', (code, signal) => {
        this.#exited = { code, signal };
        const tail = this.stderrTail();
        const err = new AsrWorkerError(
          'WORKER_EXITED',
          `ASR worker exited unexpectedly (code=${code}, signal=${signal})${tail ? `\nstderr tail:\n${tail}` : ''}`,
          { exitCode: code, signal, stderrTail: tail },
        );
        finishStart(err);
        this.#rejectPending(err);
        this.emit('exit', { code, signal, expected: this.#closing, stderrTail: tail });
      });
    });
    return this.#startPromise;
  }

  #onLine(line, finishStart) {
    let frame;
    try {
      frame = JSON.parse(line);
    } catch (err) {
      const wrapped = new AsrWorkerError('PROTOCOL_ERROR', `Invalid JSON frame from ASR worker: ${line.slice(0, 200)}`, { cause: err });
      finishStart(wrapped);
      this.#rejectPending(wrapped);
      return;
    }
    switch (frame.type) {
      case 'ready':
        this.#readyInfo = frame;
        this.emit('ready', frame);
        finishStart(null, frame);
        break;
      case 'fatal': {
        const err = new AsrWorkerError(frame.code || 'STARTUP_FAILED', frame.message || 'ASR worker failed to start', { stderrTail: this.stderrTail() });
        finishStart(err);
        break;
      }
      case 'result': {
        const p = this.#takePending(frame.id);
        if (p) p.resolve(frame);
        break;
      }
      case 'error': {
        const p = this.#takePending(frame.id);
        if (p) p.reject(new AsrWorkerError(frame.code || 'WORKER_ERROR', frame.message || 'Transcription failed', { requestId: frame.id, partialText: frame.partialText }));
        else this.emit('worker-error', frame);
        break;
      }
      case 'cancelled': {
        const p = this.#takePending(frame.id);
        if (p) p.reject(new AsrWorkerError('CANCELLED', frame.reason || 'Transcription cancelled', { requestId: frame.id, partialText: frame.partialText }));
        break;
      }
      case 'pong': {
        const p = this.#takePending(frame.id);
        if (p) p.resolve(frame);
        break;
      }
      case 'cancel-ack':
        this.emit('cancel-ack', frame);
        break;
      case 'bye':
        this.emit('bye', frame);
        break;
      default:
        this.emit('worker-frame', frame);
    }
  }

  #takePending(id) {
    if (id === undefined || id === null) return null;
    const entry = this.#pending.get(id);
    if (!entry) return null;
    this.#pending.delete(id);
    entry.cleanup();
    return entry;
  }

  #rejectPending(err) {
    const entries = [...this.#pending.values()];
    this.#pending.clear();
    for (const entry of entries) {
      entry.cleanup();
      entry.reject(err);
    }
  }

  #write(frame) {
    if (!this.running || !this.#child?.stdin?.writable) {
      throw new AsrWorkerError('WORKER_NOT_RUNNING', 'ASR worker is not running');
    }
    this.#child.stdin.write(`${JSON.stringify(frame)}\n`, 'utf8');
  }

  #request(frame, options = {}) {
    const { signal, timeoutMs = 0, id: requestedId } = options;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      if (!this.running) {
        reject(new AsrWorkerError('WORKER_NOT_RUNNING', 'ASR worker is not running'));
        return;
      }
      const id = requestedId !== undefined ? String(requestedId) : `req-${++this.#nextId}`;
      if (this.#pending.has(id)) {
        reject(new AsrWorkerError('DUPLICATE_ID', `Request id ${id} is already pending`));
        return;
      }
      let timer = null;
      const onAbort = () => {
        const entry = this.#pending.get(id);
        if (!entry) return;
        this.#pending.delete(id);
        entry.cleanup();
        if (this.running) {
          try { this.cancel(id); } catch { /* exit race: nothing to cancel */ }
        }
        reject(abortError());
      };
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      this.#pending.set(id, { resolve, reject, cleanup });
      signal?.addEventListener('abort', onAbort, { once: true });
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          const entry = this.#pending.get(id);
          if (!entry) return;
          this.#pending.delete(id);
          entry.cleanup();
          if (this.running) {
            try { this.cancel(id); } catch { /* ignore */ }
          }
          reject(new AsrWorkerError('REQUEST_TIMEOUT', `Transcription request ${id} timed out after ${timeoutMs} ms`, { requestId: id }));
        }, timeoutMs);
      }
      try {
        this.#write({ ...frame, id });
      } catch (err) {
        const entry = this.#pending.get(id);
        if (entry) {
          this.#pending.delete(id);
          entry.cleanup();
        }
        reject(err);
      }
    });
  }

  async transcribeWav(wavBytes, options = {}) {
    const bytes = Buffer.isBuffer(wavBytes) ? wavBytes : Buffer.from(wavBytes);
    const { language } = options;
    const frame = { type: 'transcribe', format: 'wav', audioBase64: bytes.toString('base64') };
    if (language) frame.language = language;
    return this.#request(frame, options);
  }

  // pcm: Float32Array (16 kHz mono, one second = 16000 samples).
  async transcribePcm(pcm, options = {}) {
    if (!(pcm instanceof Float32Array)) throw new AsrWorkerError('INVALID_ARGUMENT', 'transcribePcm expects a Float32Array');
    const bytes = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const { language } = options;
    const frame = { type: 'transcribe', format: 'f32le', sampleRate: 16000, channels: 1, audioBase64: bytes.toString('base64') };
    if (language) frame.language = language;
    return this.#request(frame, options);
  }

  cancel(id) {
    this.#write({ type: 'cancel', id: String(id) });
  }

  async ping(timeoutMs = 5000) {
    const frame = await this.#request({ type: 'ping' }, { timeoutMs });
    return { pid: frame.pid, activeId: frame.activeId };
  }

  async close({ timeoutMs = 8000 } = {}) {
    const child = this.#child;
    if (!child || this.#exited) return;
    this.#closing = true;
    this.#startPromise?.catch(() => {});
    const exited = new Promise((resolve) => {
      if (this.#exited) resolve(true);
      else child.once('exit', () => resolve(true));
    });
    try { if (child.stdin.writable) child.stdin.write('{"type":"shutdown"}\n'); } catch { /* ignore */ }
    const wait = (ms) => new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), ms);
      exited.then(() => { clearTimeout(t); resolve(true); });
    });
    if (await wait(timeoutMs)) return;
    // Graceful shutdown timed out (e.g. wedged native call): terminate this worker only.
    try { child.kill(); } catch { /* ignore */ }
    await wait(2000);
    if (!this.#exited) {
      // Windows can leave a console child alive after SIGTERM; taskkill targets this PID only.
      try {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } catch { /* ignore */ }
      await wait(2000);
    }
    if (!this.#exited) {
      throw new AsrWorkerError('SHUTDOWN_TIMEOUT', `ASR worker PID ${child.pid} did not exit after shutdown`);
    }
  }
}
