import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { VoiceBusEvent } from '../../shared/api';
import type { VoiceStatusEvent } from '../../shared/types';

export interface VoiceHost {
  send(event: VoiceBusEvent): void;
  /** Directory that contains asr/worker.py and vendor/asr/. */
  resourceDir(): string;
  dataDir(): string;
}

export interface VoiceController {
  getState(): VoiceStatusEvent;
  start(): Promise<VoiceStatusEvent>;
  stop(): Promise<void>;
  pushAudio(chunk: Float32Array): void;
  dispose(): void;
}

const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 1600; // 100 ms analysis frames
const PRE_ROLL_FRAMES = 3;
const MIN_SPEECH_FRAMES = 2;
// 停顿不是句号：正常说话中的停顿保留在同一段音频里，让 ASR 按整句上下文给标点。
// 只有约 6 秒静默、用户点击停止或到达 120 秒上限才收段。
const SILENCE_FINALIZE_FRAMES = 60;
const MAX_SEGMENT_FRAMES = 1200;
const PARTIAL_MIN_FRAMES = 14;
const PARTIAL_STEP_FRAMES = 11;

interface WorkerFrame {
  type: string;
  id?: string;
  text?: string;
  language?: string | null;
  code?: string;
  message?: string;
  reason?: string;
}

class WorkerRequestError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'WorkerRequestError';
    this.code = code;
  }
}

interface PendingRequest {
  kind: 'final' | 'partial';
  resolve(frame: WorkerFrame): void;
  reject(error: Error): void;
}

interface PartialRequest {
  id: string;
  segmentNo: number;
  segmentId: string;
}

function concatFrames(frames: Float32Array[]): Float32Array {
  let length = 0;
  for (const frame of frames) length += frame.length;
  const result = new Float32Array(length);
  let offset = 0;
  for (const frame of frames) {
    result.set(frame, offset);
    offset += frame.length;
  }
  return result;
}

function bufferToBase64(pcm: Float32Array): string {
  const buffer = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return buffer.toString('base64');
}

function pcmOf(frames: Float32Array[]): string {
  return bufferToBase64(concatFrames(frames));
}

class ResidentVoiceController implements VoiceController {
  private readonly host: VoiceHost;
  private readonly runtimeRoot: string;
  private readonly modelPath: string;
  private readonly pythonPath: string;
  private readonly disabled: boolean;
  private state: VoiceStatusEvent = { status: 'loading' };
  private child: ChildProcessWithoutNullStreams | null = null;
  private readyInfo: WorkerFrame | null = null;
  private readyPromise: Promise<WorkerFrame> | null = null;
  private resolveReady: ((frame: WorkerFrame) => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private readyTimer: NodeJS.Timeout | null = null;
  private stdoutBuffer = '';
  private stderrTail = '';
  private pending = new Map<string, PendingRequest>();
  private nextId = 1;

  private recording = false;
  private disposed = false;
  private frameCarry = new Float32Array(0);
  private noiseFloor = 0.003;
  private preRoll: Float32Array[] = [];
  private speechStreak = 0;
  private inSpeech = false;
  private segmentFrames: Float32Array[] = [];
  private segmentSpeechFrames = 0;
  private silenceFrames = 0;
  private segmentNo = 0;
  private segmentId: string | null = null;
  private lastPartialFrameCount = 0;
  private partialRequest: PartialRequest | null = null;
  private pendingFinals = 0;
  private firstPartialDelayUntil = 0;
  private frameIndex = 0;
  private candidateSpeechStartFrame = -1;
  private segmentLastSpeechFrame = -1;
  private segmentPauseBeforeMs: number | undefined;
  private lastFinalSpeechFrame = -1;

  constructor(host: VoiceHost) {
    this.host = host;
    this.runtimeRoot = host.resourceDir();
    this.disabled = process.env.NOTEPP_DISABLE_VOICE === '1';
    const selectedModel = process.env.NOTEPP_ASR_MODEL
      ? path.resolve(process.env.NOTEPP_ASR_MODEL)
      : path.join(this.runtimeRoot, 'vendor', 'asr', 'models', 'Qwen3-ASR-0.6B-Q8_0.gguf');
    this.modelPath = selectedModel;
    const bundledPython = path.join(this.runtimeRoot, 'python-embed', 'python.exe');
    this.pythonPath =
      process.env.NOTE_ASR_PYTHON ||
      (fs.existsSync(bundledPython) ? bundledPython : 'python');

    if (this.disabled) {
      this.state = { status: 'error', message: '离线语音在测试模式下已关闭' };
      return;
    }
    // Preload in the background so the first click on the mic does not pay model load time.
    const timer = setTimeout(() => {
      if (!this.disposed && !this.readyPromise) this.ensureWorker();
    }, 80);
    timer.unref();
  }

  getState(): VoiceStatusEvent {
    return { ...this.state };
  }

  private setStatus(status: VoiceStatusEvent['status'], message?: string): void {
    this.state = message ? { status, message } : { status };
    this.host.send({ type: 'status', status, message });
  }

  private workerScript(): string {
    return path.join(this.runtimeRoot, 'asr', 'worker.py');
  }

  private ensureWorker(): Promise<WorkerFrame> {
    if (this.readyPromise) return this.readyPromise;
    const promise = new Promise<WorkerFrame>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
      const script = this.workerScript();
      if (!fs.existsSync(script)) {
        this.fail(`找不到本地语音服务：${script}`);
        return;
      }
      if (!fs.existsSync(this.modelPath)) {
        this.fail(`找不到本地语音模型：${this.modelPath}`);
        return;
      }
      this.state = { status: 'loading' };
      const args = [
        '-u',
        script,
        '--model',
        this.modelPath,
        '--backend',
        process.env.NOTEPP_ASR_BACKEND || 'cuda',
        '--max-audio-ms',
        '120000',
        '--warmup-ms',
        '300',
      ];
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(this.pythonPath, args, {
          cwd: this.runtimeRoot,
          env: {
            ...process.env,
            PYTHONUNBUFFERED: '1',
            PYTHONIOENCODING: 'utf-8',
            NOTE_ASR_PYTHON: this.pythonPath,
          },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (error) {
        this.fail(`无法启动本地语音进程：${(error as Error).message}`);
        return;
      }
      this.child = child;
      this.stdoutBuffer = '';
      this.stderrTail = '';
      this.readyTimer = setTimeout(() => {
        this.fail('本地语音模型加载超时');
      }, 120_000);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => this.onStdout(chunk));
      child.stderr.on('data', (chunk: string) => {
        this.stderrTail = `${this.stderrTail}${chunk}`.slice(-4000);
      });
      child.on('error', (error) => {
        this.fail(`本地语音进程错误：${error.message}`);
      });
      child.on('exit', (code, signal) => {
        if (this.disposed) return;
        const tail = this.stderrTail.trim().split(/\r?\n/).slice(-3).join('；');
        this.fail(`本地语音进程已退出（${code ?? signal ?? '未知'}）${tail ? `：${tail}` : ''}`);
      });
      child.stdin.on('error', () => {
        // EPIPE is reported through the exit handler with a clearer message.
      });
    });
    this.readyPromise = promise;
    // Callers may only await later; prevent an unhandled rejection when preload fails.
    promise.catch(() => undefined);
    return promise;
  }

  private onStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newline = this.stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line) this.onWorkerFrame(line);
      newline = this.stdoutBuffer.indexOf('\n');
    }
  }

  private onWorkerFrame(line: string): void {
    let frame: WorkerFrame;
    try {
      frame = JSON.parse(line) as WorkerFrame;
    } catch {
      return;
    }
    if (!frame || typeof frame.type !== 'string') return;
    switch (frame.type) {
      case 'ready': {
        if (this.readyTimer) {
          clearTimeout(this.readyTimer);
          this.readyTimer = null;
        }
        this.readyInfo = frame;
        const resolve = this.resolveReady;
        this.resolveReady = null;
        this.rejectReady = null;
        resolve?.(frame);
        if (!this.disposed && !this.recording) this.setStatus('ready');
        break;
      }
      case 'fatal': {
        this.fail(`本地语音模型无法启动：${frame.message || frame.code || '未知错误'}`);
        break;
      }
      case 'result':
      case 'error':
      case 'cancelled': {
        if (!frame.id) break;
        const pending = this.pending.get(frame.id);
        if (!pending) break;
        this.pending.delete(frame.id);
        if (frame.type === 'result') {
          pending.resolve(frame);
        } else if (frame.type === 'cancelled') {
          pending.reject(new WorkerRequestError('CANCELLED', frame.reason || 'cancelled'));
        } else {
          pending.reject(
            new WorkerRequestError(frame.code || 'WORKER_ERROR', frame.message || '本地转写失败'),
          );
        }
        break;
      }
      case 'bye':
        break;
      default:
        break;
    }
  }

  private fail(message: string): void {
    if (this.disposed) return;
    const alreadyError = this.state.status === 'error';
    this.recording = false;
    this.resetAudio();
    this.clearReadyTimer();
    const reject = this.rejectReady;
    this.rejectReady = null;
    this.resolveReady = null;
    reject?.(new Error(message));
    const pending = Array.from(this.pending.entries());
    this.pending.clear();
    for (const [, request] of pending) request.reject(new Error(message));
    this.partialRequest = null;
    this.pendingFinals = 0;
    this.state = { status: 'error', message };
    if (!alreadyError) this.host.send({ type: 'status', status: 'error', message });
  }

  private clearReadyTimer(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
  }

  private write(frame: Record<string, unknown>): void {
    if (!this.child || !this.child.stdin.writable) {
      throw new Error('本地语音进程尚未就绪');
    }
    this.child.stdin.write(`${JSON.stringify(frame)}\n`, 'utf8');
  }

  private requestFinal(pcm: Float32Array): Promise<WorkerFrame> {
    const id = `final-${this.nextId++}`;
    return this.enqueueRequest(id, {
      type: 'transcribe',
      id,
      format: 'f32le',
      sampleRate: SAMPLE_RATE,
      channels: 1,
      audioBase64: bufferToBase64(pcm),
    });
  }

  private enqueueRequest(id: string, frame: Record<string, unknown>): Promise<WorkerFrame> {
    return new Promise<WorkerFrame>((resolve, reject) => {
      if (this.state.status === 'error' || !this.child) {
        reject(new WorkerRequestError('NOT_READY', this.state.message || '本地语音引擎未就绪'));
        return;
      }
      this.pending.set(id, { kind: 'final', resolve, reject });
      try {
        this.write(frame);
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private appendFrame(frame: Float32Array): void {
    const merged = new Float32Array(this.frameCarry.length + frame.length);
    merged.set(this.frameCarry, 0);
    merged.set(frame, this.frameCarry.length);
    let offset = 0;
    while (offset + FRAME_SAMPLES <= merged.length) {
      this.processFrame(merged.slice(offset, offset + FRAME_SAMPLES));
      offset += FRAME_SAMPLES;
    }
    this.frameCarry = merged.slice(offset);
  }

  private processFrame(frame: Float32Array): void {
    const frameAt = this.frameIndex;
    this.frameIndex += 1;
    let energy = 0;
    for (let index = 0; index < frame.length; index += 1) {
      energy += frame[index] * frame[index];
    }
    const rms = Math.sqrt(energy / frame.length);
    const threshold = Math.max(0.0065, this.noiseFloor * 2.8);
    const isSpeech = rms > threshold && rms > 0.0025;

    if (!this.inSpeech) {
      if (isSpeech) {
        if (this.speechStreak === 0) this.candidateSpeechStartFrame = frameAt;
        this.speechStreak += 1;
      } else {
        this.speechStreak = 0;
        this.noiseFloor = Math.min(0.02, Math.max(0.0008, this.noiseFloor * 0.96 + rms * 0.04));
      }
      this.preRoll.push(frame);
      if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();
      if (this.speechStreak >= MIN_SPEECH_FRAMES) {
        this.inSpeech = true;
        this.segmentFrames = this.preRoll.slice();
        this.preRoll = [];
        this.speechStreak = 0;
        this.segmentSpeechFrames = MIN_SPEECH_FRAMES;
        this.silenceFrames = 0;
        this.segmentNo += 1;
        this.segmentId = `segment-${this.segmentNo}`;
        this.lastPartialFrameCount = 0;
        this.firstPartialDelayUntil = Date.now() + 0;
        this.segmentLastSpeechFrame = frameAt;
        this.segmentPauseBeforeMs = this.lastFinalSpeechFrame >= 0 && this.candidateSpeechStartFrame >= 0
          ? Math.max(0, this.candidateSpeechStartFrame - this.lastFinalSpeechFrame - 1) * 100
          : undefined;
      }
      return;
    }

    this.segmentFrames.push(frame);
    if (isSpeech) {
      this.silenceFrames = 0;
      this.segmentSpeechFrames += 1;
      this.segmentLastSpeechFrame = frameAt;
    } else {
      this.silenceFrames += 1;
    }

    if (this.silenceFrames >= SILENCE_FINALIZE_FRAMES) {
      this.finalizeCurrentSegment();
      return;
    }
    if (this.segmentFrames.length >= MAX_SEGMENT_FRAMES) {
      this.finalizeCurrentSegment();
      return;
    }
    this.maybeRequestPartial();
  }

  private maybeRequestPartial(): void {
    if (!this.recording || !this.inSpeech || this.partialRequest || this.pendingFinals > 0) return;
    if (!this.segmentId) return;
    if (this.segmentFrames.length < PARTIAL_MIN_FRAMES) return;
    // 22 秒内保持约 1.1 秒一次的快速预览；更长的句子逐步拉长间隔，避免反复挤占识别队列。
    const partialStep = this.segmentFrames.length < 220
      ? PARTIAL_STEP_FRAMES
      : Math.max(PARTIAL_STEP_FRAMES, Math.ceil(this.segmentFrames.length * 0.22));
    if (this.segmentFrames.length - this.lastPartialFrameCount < partialStep) return;
    const id = `partial-${this.nextId++}`;
    const segmentNo = this.segmentNo;
    const segmentId = this.segmentId;
    this.lastPartialFrameCount = this.segmentFrames.length;
    this.partialRequest = { id, segmentNo, segmentId };
    const pcm = concatFrames(this.segmentFrames);
    this.pending.set(id, {
      kind: 'partial',
      resolve: (frame) => {
        if (this.partialRequest?.id === id) this.partialRequest = null;
        if (
          this.recording &&
          this.inSpeech &&
          this.segmentNo === segmentNo &&
          this.state.status === 'recording' &&
          typeof frame.text === 'string' &&
          frame.text.trim()
        ) {
          this.host.send({ type: 'partial', text: frame.text.trim(), segmentId });
        }
        this.maybeRequestPartial();
      },
      reject: (error) => {
        if (this.partialRequest?.id === id) this.partialRequest = null;
        const code = (error as WorkerRequestError).code;
        if (code !== 'CANCELLED' && this.recording) {
          // Partial text is optional; keep listening and let the final request surface hard errors.
        }
        this.maybeRequestPartial();
      },
    });
    try {
      this.write({
        type: 'transcribe',
        id,
        format: 'f32le',
        sampleRate: SAMPLE_RATE,
        channels: 1,
        audioBase64: bufferToBase64(pcm),
      });
    } catch {
      this.pending.delete(id);
      if (this.partialRequest?.id === id) this.partialRequest = null;
    }
  }

  private cancelPartial(segmentNo?: number): void {
    const active = this.partialRequest;
    if (!active) return;
    if (segmentNo !== undefined && active.segmentNo !== segmentNo) return;
    this.partialRequest = null;
    try {
      this.write({ type: 'cancel', id: active.id });
    } catch {
      // Worker exit will reject the pending partial.
    }
  }

  private finalizeCurrentSegment(): void {
    const frames = this.segmentFrames;
    const segmentId = this.segmentId;
    const segmentNo = this.segmentNo;
    const hadSpeech = this.segmentSpeechFrames >= MIN_SPEECH_FRAMES;
    const pauseBeforeMs = this.segmentPauseBeforeMs;
    const lastSpeechFrame = this.segmentLastSpeechFrame;
    this.inSpeech = false;
    this.segmentFrames = [];
    this.segmentSpeechFrames = 0;
    this.silenceFrames = 0;
    this.speechStreak = 0;
    this.segmentId = null;
    this.preRoll = [];
    this.lastPartialFrameCount = 0;
    this.candidateSpeechStartFrame = -1;
    this.segmentLastSpeechFrame = -1;
    this.segmentPauseBeforeMs = undefined;
    if (segmentNo > 0) this.cancelPartial(segmentNo);
    if (hadSpeech && segmentId && frames.length > 0) {
      this.lastFinalSpeechFrame = lastSpeechFrame;
      this.submitFinal(frames, segmentId, pauseBeforeMs);
    } else {
      this.emitIdleIfDone();
    }
  }

  private submitFinal(frames: Float32Array[], segmentId: string, pauseBeforeMs?: number): void {
    this.pendingFinals += 1;
    const pcm = concatFrames(frames);
    void this.requestFinal(pcm)
      .then((frame) => {
        if (this.disposed || this.state.status === 'error') return;
        const text = (frame.text ?? '').trim();
        if (text) {
          this.host.send({
            type: 'final',
            text,
            segmentId,
            ...(pauseBeforeMs !== undefined ? { pauseMs: pauseBeforeMs } : {}),
          });
        }
      })
      .catch((error: Error) => {
        const code = (error as WorkerRequestError).code;
        if (this.disposed || code === 'CANCELLED') return;
        this.fail(`转写失败：${error.message}`);
      })
      .finally(() => {
        this.pendingFinals = Math.max(0, this.pendingFinals - 1);
        this.emitIdleIfDone();
        this.maybeRequestPartial();
      });
  }

  private emitIdleIfDone(): void {
    if (this.disposed) return;
    if (!this.recording && this.pendingFinals === 0 && this.state.status === 'finishing') {
      this.setStatus('idle');
    }
  }

  async start(): Promise<VoiceStatusEvent> {
    if (this.disabled) return this.getState();
    if (this.state.status === 'error') return this.getState();
    if (this.recording) return this.getState();
    try {
      await this.ensureWorker();
    } catch {
      return this.getState();
    }
    if (this.disposed) return this.getState();
    if (this.getState().status === 'error') return this.getState();
    this.resetAudio();
    this.recording = true;
    this.noiseFloor = 0.003;
    this.setStatus('recording');
    return this.getState();
  }

  pushAudio(chunk: Float32Array): void {
    if (!this.recording || this.disposed || chunk.length === 0) return;
    this.appendFrame(chunk);
  }

  async stop(): Promise<void> {
    if (!this.recording) return;
    if (this.frameCarry.length >= 800) {
      const last = this.frameCarry;
      this.frameCarry = new Float32Array(0);
      if (this.inSpeech) {
        this.segmentFrames.push(last);
      } else {
        this.preRoll.push(last);
      }
    }
    this.frameCarry = new Float32Array(0);
    this.recording = false;
    this.cancelPartial();
    if (this.inSpeech) {
      this.finalizeCurrentSegment();
    }
    if (this.pendingFinals > 0) {
      this.setStatus('finishing');
    } else {
      this.setStatus('idle');
    }
  }

  private resetAudio(): void {
    this.frameCarry = new Float32Array(0);
    this.frameIndex = 0;
    this.candidateSpeechStartFrame = -1;
    this.segmentLastSpeechFrame = -1;
    this.segmentPauseBeforeMs = undefined;
    this.lastFinalSpeechFrame = -1;
    this.preRoll = [];
    this.speechStreak = 0;
    this.inSpeech = false;
    this.segmentFrames = [];
    this.segmentSpeechFrames = 0;
    this.silenceFrames = 0;
    this.segmentId = null;
    this.lastPartialFrameCount = 0;
    this.partialRequest = null;
    this.pendingFinals = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.recording = false;
    this.clearReadyTimer();
    const reject = this.rejectReady;
    this.rejectReady = null;
    this.resolveReady = null;
    reject?.(new Error('应用正在退出'));
    for (const [, request] of this.pending) request.reject(new Error('应用正在退出'));
    this.pending.clear();
    this.partialRequest = null;
    const child = this.child;
    this.child = null;
    if (child) {
      try {
        if (child.stdin.writable) child.stdin.write('{"type":"shutdown"}\n');
      } catch {
        // Ignore a pipe that is already closed.
      }
      const timer = setTimeout(() => {
        try {
          if (child.exitCode === null && child.signalCode === null) child.kill();
        } catch {
          // Process may have exited concurrently.
        }
      }, 1400);
      timer.unref();
    }
  }
}

export function createVoiceController(host: VoiceHost): VoiceController {
  return new ResidentVoiceController(host);
}
