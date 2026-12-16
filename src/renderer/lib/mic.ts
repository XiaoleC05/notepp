export interface MicCaptureHandle {
  stop(): Promise<void>;
}

export interface MicCaptureCallbacks {
  onChunk(chunk: Float32Array): void;
  onLevel(level: number): void;
}

/**
 * Captures the default microphone as 16 kHz mono float PCM.
 * Chromium normally honours the requested rate; a small resampler covers devices that do not.
 */
export async function startMicCapture(callbacks: MicCaptureCallbacks): Promise<MicCaptureHandle> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('没有可用的麦克风接口');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });

  const AudioContextClass: typeof AudioContext =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  let context: AudioContext;
  try {
    context = new AudioContextClass({ sampleRate: 16000, latencyHint: 'interactive' });
  } catch {
    context = new AudioContextClass();
  }
  if (context.state === 'suspended') {
    try {
      await context.resume();
    } catch {
      // The autoplay policy switch and the click gesture normally make this unnecessary.
    }
  }

  const inputRate = context.sampleRate;
  const ratio = inputRate / 16000;
  let carry = new Float32Array(0);
  const emit = (samples: Float32Array): void => {
    const merged = new Float32Array(carry.length + samples.length);
    merged.set(carry, 0);
    merged.set(samples, carry.length);
    if (Math.abs(ratio - 1) < 0.0001) {
      carry = new Float32Array(0);
      callbacks.onChunk(merged.slice());
      return;
    }
    const outputLength = Math.floor((merged.length - 1) / ratio);
    if (outputLength <= 0) {
      carry = merged;
      return;
    }
    const output = new Float32Array(outputLength);
    for (let index = 0; index < outputLength; index += 1) {
      const position = index * ratio;
      const left = Math.floor(position);
      const fraction = position - left;
      output[index] = merged[left] * (1 - fraction) + (merged[left + 1] ?? merged[left]) * fraction;
    }
    const consumed = Math.floor(outputLength * ratio);
    carry = merged.slice(consumed);
    callbacks.onChunk(output);
  };

  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(2048, 1, 1);
  const silence = context.createGain();
  silence.gain.value = 0;

  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    const samples = new Float32Array(input.length);
    samples.set(input);
    let energy = 0;
    for (let index = 0; index < samples.length; index += 1) {
      energy += samples[index] * samples[index];
    }
    const rms = Math.sqrt(energy / samples.length);
    callbacks.onLevel(Math.min(1, Math.max(0, rms * 7.5)));
    emit(samples);
  };

  source.connect(processor);
  processor.connect(silence);
  silence.connect(context.destination);

  let stopped = false;
  return {
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      processor.onaudioprocess = null;
      try {
        source.disconnect();
        processor.disconnect();
        silence.disconnect();
      } catch {
        // Nodes may already be torn down if the device disappeared.
      }
      for (const track of stream.getTracks()) track.stop();
      try {
        await context.close();
      } catch {
        // Closing a suspended context can reject; the device tracks are already stopped.
      }
      carry = new Float32Array(0);
      callbacks.onLevel(0);
    },
  };
}
