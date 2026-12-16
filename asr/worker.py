#!/usr/bin/env python3
"""Local offline ASR worker for note++.

Launches a resident Qwen3-ASR model through the vendored transcribe.cpp 0.6.0
CUDA provider and speaks newline-delimited JSON on stdin/stdout. Native logs
go to stderr. See asr/README.md for the protocol.
"""
from __future__ import annotations

import argparse
import array
import base64
import binascii
import json
import os
import queue
import struct
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE_PACKAGES = ROOT / "vendor" / "asr" / "site-packages"
DEFAULT_MODEL = ROOT / "vendor" / "asr" / "models" / "Qwen3-ASR-1.7B-Q8_0.gguf"
SAMPLE_RATE = 16000
PROTOCOL = "note-asr/1"

# Keep stdout strictly for protocol frames: save the real stdout, then point
# fd 1 at stderr so native/ggml or accidental Python prints cannot corrupt it.
_PROTO_FD = os.dup(1)
os.dup2(2, 1)
_PROTO_OUT = os.fdopen(_PROTO_FD, "w", encoding="utf-8", newline="\n", buffering=1)
_EMIT_LOCK = threading.Lock()


def log(message: str) -> None:
    print(f"[asr-worker] {message}", file=sys.stderr, flush=True)


def emit(frame: dict) -> None:
    line = json.dumps(frame, ensure_ascii=False, separators=(",", ":")) + "\n"
    with _EMIT_LOCK:
        try:
            _PROTO_OUT.write(line)
            _PROTO_OUT.flush()
        except (BrokenPipeError, OSError, ValueError):
            pass


class WorkerError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _to_float32_array(raw: bytes) -> array.array:
    if len(raw) == 0:
        raise WorkerError("EMPTY_AUDIO", "Audio contains no samples")
    if len(raw) % 4:
        raise WorkerError("INVALID_AUDIO", f"float32 PCM byte length {len(raw)} is not divisible by 4")
    pcm = array.array("f")
    pcm.frombytes(raw)
    if sys.byteorder != "little":
        pcm.byteswap()
    return pcm


def decode_f32le(raw: bytes) -> array.array:
    return _to_float32_array(raw)


def decode_wav(data: bytes) -> array.array:
    if len(data) < 12 or data[0:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise WorkerError("INVALID_AUDIO", "Expected a RIFF/WAVE file")
    pos = 12
    fmt: bytes | None = None
    payload: bytes | None = None
    while pos + 8 <= len(data):
        chunk_id = data[pos : pos + 4]
        size = struct.unpack_from("<I", data, pos + 4)[0]
        start = pos + 8
        end = start + size
        if end > len(data):
            if chunk_id == b"data":
                # Some streamed WAV writers leave the size at 0 or 0xFFFFFFFF.
                end = len(data)
            else:
                raise WorkerError("INVALID_AUDIO", f"Truncated WAV chunk {chunk_id!r}")
        if chunk_id == b"fmt ":
            fmt = data[start:end]
        elif chunk_id == b"data" and payload is None:
            payload = data[start:end]
        pos = end + (size & 1)
    if fmt is None or payload is None or len(fmt) < 16:
        raise WorkerError("INVALID_AUDIO", "WAV is missing a fmt or data chunk")

    tag, channels, rate, _, block_align, bits = struct.unpack_from("<HHIIHH", fmt, 0)
    if tag == 0xFFFE and len(fmt) >= 26:
        tag = struct.unpack_from("<H", fmt, 24)[0]
    if rate != SAMPLE_RATE:
        raise WorkerError("UNSUPPORTED_AUDIO", f"WAV sample rate is {rate} Hz; send 16000 Hz mono")
    if channels != 1:
        raise WorkerError("UNSUPPORTED_AUDIO", f"WAV has {channels} channels; downmix to mono first")
    if not payload:
        raise WorkerError("EMPTY_AUDIO", "WAV data chunk contains no samples")

    if tag == 3 and bits == 32:
        return _to_float32_array(payload)
    if tag == 1 and bits == 16:
        pcm16 = array.array("h")
        pcm16.frombytes(payload[: len(payload) - (len(payload) % 2)])
        if sys.byteorder != "little":
            pcm16.byteswap()
        return array.array("f", (s / 32768.0 for s in pcm16))
    if tag == 1 and bits == 32:
        pcm32 = array.array("i")
        pcm32.frombytes(payload[: len(payload) - (len(payload) % 4)])
        if sys.byteorder != "little":
            pcm32.byteswap()
        return array.array("f", (s / 2147483648.0 for s in pcm32))
    if tag == 1 and bits == 24:
        out = array.array("f")
        n = len(payload) // 3
        for i in range(n):
            b0, b1, b2 = payload[3 * i], payload[3 * i + 1], payload[3 * i + 2]
            v = b0 | (b1 << 8) | (b2 << 16)
            if v & 0x800000:
                v -= 0x1000000
            out.append(v / 8388608.0)
        return out
    if tag == 1 and bits == 8:
        return array.array("f", ((b - 128) / 128.0 for b in payload))
    raise WorkerError("UNSUPPORTED_AUDIO", f"Unsupported WAV encoding tag={tag} bits={bits}; use PCM16 or float32")


def decode_audio(msg: dict, max_audio_ms: int) -> array.array:
    fmt = msg.get("format")
    if fmt not in ("wav", "f32le"):
        raise WorkerError("INVALID_REQUEST", "format must be 'wav' or 'f32le'")
    encoded = msg.get("audioBase64")
    if not isinstance(encoded, str):
        raise WorkerError("INVALID_REQUEST", "audioBase64 must be a base64 string")
    if fmt == "f32le":
        rate = msg.get("sampleRate", SAMPLE_RATE)
        channels = msg.get("channels", 1)
        if rate != SAMPLE_RATE or channels != 1:
            raise WorkerError("UNSUPPORTED_AUDIO", "f32le input must be 16000 Hz mono float32 little-endian")
    # Bound base64 decoding before allocating: 16 kHz mono float32 = 64 kB/s.
    if len(encoded) > int(max_audio_ms / 1000 * SAMPLE_RATE * 4 * 4 / 3) + 65536:
        raise WorkerError("AUDIO_TOO_LONG", f"Encoded audio exceeds the {max_audio_ms} ms limit; split into chunks")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise WorkerError("INVALID_AUDIO", f"audioBase64 is not valid base64: {exc}") from exc
    pcm = decode_wav(raw) if fmt == "wav" else decode_f32le(raw)
    if len(pcm) == 0:
        raise WorkerError("EMPTY_AUDIO", "Audio contains no samples")
    audio_ms = len(pcm) * 1000.0 / SAMPLE_RATE
    if audio_ms > max_audio_ms:
        raise WorkerError(
            "AUDIO_TOO_LONG",
            f"Audio is {audio_ms:.0f} ms; limit is {max_audio_ms} ms. Split long dictation into chunks in the parent process.",
        )
    return pcm


class Engine:
    def __init__(self, args: argparse.Namespace):
        self.args = args
        if not args.model.is_file():
            raise WorkerError("MODEL_NOT_FOUND", f"Model file not found: {args.model}")
        if str(SITE_PACKAGES) not in sys.path:
            sys.path.insert(0, str(SITE_PACKAGES))
        os.environ.setdefault("TRANSCRIBE_NATIVE_PROVIDER", "cu12")
        import transcribe_cpp  # noqa: PLC0415 - local vendored import

        self.tc = transcribe_cpp
        requested = args.backend.lower()
        devices = transcribe_cpp.backends()
        baseline_free = None
        model_t0 = time.perf_counter()
        if requested == "auto":
            self.model = transcribe_cpp.Model(str(args.model), backend="auto")
        else:
            candidates = [d for d in devices if d.kind == requested]
            if args.device:
                wanted = args.device.lower()
                candidates = [d for d in candidates if d.name.lower() == wanted or (d.device_uuid or "").lower() == wanted]
            if not candidates:
                available = ", ".join(f"{d.name}({d.kind})" for d in devices) or "(none)"
                raise WorkerError(
                    "BACKEND_UNAVAILABLE",
                    f"No usable {requested!r} device" + (f" matching {args.device!r}" if args.device else "") + f". Available: {available}",
                )
            baseline_free = int(candidates[0].memory_free)
            # Passing an exact device disables silent fallback to another backend.
            self.model = transcribe_cpp.Model(str(args.model), device=candidates[0])
        actual_device = self.model.device
        # Native Model.backend returns the device name ("CUDA0"); expose the
        # backend kind separately from the raw native string.
        self.backend_raw = self.model.backend
        self.backend = actual_device.kind
        if requested not in ("auto",) and actual_device.kind != requested:
            raise WorkerError("BACKEND_MISMATCH", f"Requested backend {requested!r} but model resolved to {actual_device.kind!r}")
        caps = self.model.capabilities
        self.session = self.model.session(n_threads=args.threads)
        limits = self.session.limits
        self.model_load_ms = (time.perf_counter() - model_t0) * 1000.0
        self.warmup_ms = 0.0
        if args.warmup_ms > 0:
            warm_t0 = time.perf_counter()
            samples = SAMPLE_RATE * args.warmup_ms // 1000
            self.session.run(array.array("f", [0.0]) * samples)
            self.warmup_ms = (time.perf_counter() - warm_t0) * 1000.0
        loaded_device = self.model.device
        self.vram_total_bytes = int(loaded_device.memory_total)
        self.vram_baseline_free_bytes = baseline_free if baseline_free is not None else int(loaded_device.memory_free)
        self.vram_idle_free_bytes = int(loaded_device.memory_free)
        self.vram_min_free_bytes = min(self.vram_baseline_free_bytes, self.vram_idle_free_bytes)
        self.info = {
            "arch": self.model.arch,
            "variant": self.model.variant,
            "modelBackend": self.backend,
            "nativeBackend": self.backend_raw,
            "device": {
                "name": loaded_device.name,
                "kind": loaded_device.kind,
                "description": loaded_device.description,
                "deviceId": loaded_device.device_id,
                "memoryTotalBytes": self.vram_total_bytes,
            },
            "runtime": {
                "transcribeCpp": transcribe_cpp.__version__,
                "nativeVersion": transcribe_cpp.native_version(),
                "provider": transcribe_cpp.selected_provider(),
            },
            "nativeMaxAudioMs": int(caps.max_audio_ms),
            "sessionMaxAudioMs": int(limits.effective_max_audio_ms),
        }

    def close(self) -> None:
        for obj_name in ("session", "model"):
            obj = getattr(self, obj_name, None)
            if obj is not None:
                try:
                    obj.close()
                except Exception as exc:  # noqa: BLE001 - best-effort shutdown
                    log(f"closing {obj_name}: {exc}")
                setattr(self, obj_name, None)


def run_worker(args: argparse.Namespace) -> int:
    started = time.monotonic()
    try:
        engine = Engine(args)
    except WorkerError as exc:
        emit({"type": "fatal", "protocol": PROTOCOL, "code": exc.code, "message": exc.message})
        log(f"fatal: {exc.code}: {exc.message}")
        return 2
    except Exception as exc:  # noqa: BLE001 - startup failures must be visible to the parent
        emit({"type": "fatal", "protocol": PROTOCOL, "code": "STARTUP_FAILED", "message": f"{type(exc).__name__}: {exc}"})
        log(f"fatal startup: {type(exc).__name__}: {exc}")
        return 2

    max_audio_ms = min(args.max_audio_ms, int(engine.info["sessionMaxAudioMs"])) if engine.info["sessionMaxAudioMs"] > 0 else args.max_audio_ms
    ready = {
        "type": "ready",
        "protocol": PROTOCOL,
        "pid": os.getpid(),
        "model": {
            "path": str(args.model.resolve()),
            "arch": engine.info["arch"],
            "variant": engine.info["variant"],
        },
        "runtime": engine.info["runtime"],
        "device": engine.info["device"],
        "modelBackend": engine.info["modelBackend"],
        "nativeBackend": engine.info["nativeBackend"],
        "modelLoadMs": round(engine.model_load_ms, 2),
        "warmupMs": round(engine.warmup_ms, 2),
        "startupMs": round((time.monotonic() - started) * 1000.0, 2),
        "limits": {"sampleRate": SAMPLE_RATE, "channels": 1, "maxAudioMs": max_audio_ms},
        "vram": {
            "totalBytes": engine.vram_total_bytes,
            "freeBeforeLoadBytes": engine.vram_baseline_free_bytes,
            "freeIdleBytes": engine.vram_idle_free_bytes,
            "usedByWorkerIdleBytes": engine.vram_baseline_free_bytes - engine.vram_idle_free_bytes,
        },
    }
    emit(ready)

    jobs: queue.Queue = queue.Queue()
    lock = threading.Lock()
    state = {"active": None, "pending": set(), "cancelled": set(), "stopping": False}
    tc = engine.tc
    session = engine.session

    def safe_cancel() -> None:
        try:
            session.cancel()
        except Exception as exc:  # noqa: BLE001 - cancellation is best-effort
            log(f"cancel: {exc}")

    def finish(rid: str) -> None:
        with lock:
            if state["active"] == rid:
                state["active"] = None
            state["pending"].discard(rid)
            state["cancelled"].discard(rid)

    def worker_loop() -> None:
        while True:
            msg = jobs.get()
            if msg is None:
                return
            rid = msg["id"]
            with lock:
                already_cancelled = rid in state["cancelled"] or state["stopping"]
                if not already_cancelled:
                    state["active"] = rid
            if already_cancelled:
                finish(rid)
                emit({"type": "cancelled", "id": rid, "reason": "cancelled before start"})
                continue
            queued_t0 = msg.pop("_queuedAt", None)
            t0 = time.perf_counter()
            try:
                pcm = decode_audio(msg, max_audio_ms)
                decode_ms = (time.perf_counter() - t0) * 1000.0
                with lock:
                    cancelled_now = rid in state["cancelled"]
                if cancelled_now:
                    emit({"type": "cancelled", "id": rid, "reason": "cancelled during decode"})
                    continue
                language = msg.get("language")
                result = session.run(pcm, language=language if language else None)
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                free_after = int(engine.model.device.memory_free)
                engine.vram_min_free_bytes = min(engine.vram_min_free_bytes, free_after)
                with lock:
                    cancelled_now = rid in state["cancelled"]
                if cancelled_now:
                    emit({"type": "cancelled", "id": rid, "reason": "cancelled; result discarded"})
                    continue
                audio_ms = len(pcm) * 1000.0 / SAMPLE_RATE
                tm = result.timings
                emit({
                    "type": "result",
                    "id": rid,
                    "text": result.text.strip(),
                    "language": result.language or None,
                    "audioMs": round(audio_ms, 2),
                    "elapsedMs": round(elapsed_ms, 2),
                    "rtf": round(elapsed_ms / audio_ms, 4) if audio_ms > 0 else None,
                    "queueMs": round((t0 - queued_t0) * 1000.0, 2) if queued_t0 else 0.0,
                    "audioDecodeMs": round(decode_ms, 2),
                    "timings": {
                        "melMs": round(tm.mel_ms, 2),
                        "encodeMs": round(tm.encode_ms, 2),
                        "decodeMs": round(tm.decode_ms, 2),
                        "nativeLoadMs": round(tm.load_ms, 2),
                    },
                    "vram": {
                        "freeAfterBytes": free_after,
                        "peakUsedBytes": engine.vram_baseline_free_bytes - engine.vram_min_free_bytes,
                    },
                })
            except tc.Aborted as exc:
                partial = getattr(exc, "partial_result", None)
                emit({
                    "type": "cancelled",
                    "id": rid,
                    "reason": "aborted by session.cancel()",
                    "partialText": (partial.text.strip() if partial is not None else None),
                })
            except WorkerError as exc:
                emit({"type": "error", "id": rid, "code": exc.code, "message": exc.message})
            except tc.InputTooLong as exc:
                emit({"type": "error", "id": rid, "code": "AUDIO_TOO_LONG", "message": str(exc)})
            except tc.OutputTruncated as exc:
                partial = getattr(exc, "partial_result", None)
                emit({
                    "type": "error",
                    "id": rid,
                    "code": "OUTPUT_TRUNCATED",
                    "message": str(exc),
                    "partialText": (partial.text.strip() if partial is not None else None),
                })
            except Exception as exc:  # noqa: BLE001 - one bad request must not kill the worker
                emit({"type": "error", "id": rid, "code": "TRANSCRIBE_FAILED", "message": f"{type(exc).__name__}: {exc}"})
                log(f"request {rid} failed: {type(exc).__name__}: {exc}")
            finally:
                finish(rid)

    worker = threading.Thread(target=worker_loop, name="asr-inference", daemon=True)
    worker.start()

    def accept_cancel(rid: str) -> None:
        was_active = False
        with lock:
            if rid not in state["pending"]:
                emit({"type": "cancel-ack", "id": rid, "accepted": False, "reason": "not_pending"})
                return
            state["cancelled"].add(rid)
            was_active = state["active"] == rid
        if was_active:
            safe_cancel()
            # Cover the short gap between decode completion and native run entry.
            threading.Timer(0.05, lambda: safe_cancel() if state["active"] == rid else None).start()
        emit({"type": "cancel-ack", "id": rid, "accepted": True, "wasActive": was_active})

    def initiate_stop() -> None:
        with lock:
            state["stopping"] = True
            active = state["active"]
            if active:
                state["cancelled"].add(active)
        if active:
            safe_cancel()
        jobs.put(None)

    try:
        for raw_line in sys.stdin.buffer:
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                emit({"type": "error", "id": None, "code": "INVALID_JSON", "message": str(exc)})
                continue
            if not isinstance(msg, dict):
                emit({"type": "error", "id": None, "code": "INVALID_REQUEST", "message": "Top-level JSON must be an object"})
                continue
            mtype = msg.get("type")
            if mtype == "transcribe":
                rid = msg.get("id")
                if not isinstance(rid, str) or not rid:
                    emit({"type": "error", "id": rid if isinstance(rid, str) else None, "code": "INVALID_REQUEST", "message": "transcribe requires a non-empty string id"})
                    continue
                with lock:
                    if rid in state["pending"]:
                        emit({"type": "error", "id": rid, "code": "DUPLICATE_ID", "message": f"Request id {rid!r} is already pending"})
                        continue
                    state["pending"].add(rid)
                msg["_queuedAt"] = time.perf_counter()
                jobs.put(msg)
            elif mtype == "cancel":
                rid = msg.get("id")
                if not isinstance(rid, str) or not rid:
                    emit({"type": "error", "id": None, "code": "INVALID_REQUEST", "message": "cancel requires a non-empty string id"})
                else:
                    accept_cancel(rid)
            elif mtype == "ping":
                with lock:
                    active = state["active"]
                emit({"type": "pong", "id": msg.get("id"), "pid": os.getpid(), "activeId": active})
            elif mtype == "shutdown":
                break
            else:
                emit({"type": "error", "id": msg.get("id") if isinstance(msg.get("id"), str) else None, "code": "UNKNOWN_MESSAGE", "message": f"Unknown message type: {mtype!r}"})
    finally:
        initiate_stop()
        worker.join(timeout=30)
        if worker.is_alive():
            log("inference thread did not stop within 30s; exiting without native cleanup")
            os._exit(3)
        engine.close()
        emit({"type": "bye", "protocol": PROTOCOL})
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="note++ resident offline ASR worker (JSON lines over stdio)")
    ap.add_argument("--model", type=Path, default=DEFAULT_MODEL)
    ap.add_argument("--backend", default="cuda", choices=["cuda", "vulkan", "cpu", "auto"], help="Exact device kind; no silent fallback")
    ap.add_argument("--device", default=None, help="Optional exact device name/UUID, e.g. CUDA0")
    ap.add_argument("--threads", type=int, default=0, help="CPU threads (0 = runtime default)")
    ap.add_argument("--max-audio-ms", type=int, default=120000, help="Per-request limit; parent splits long dictation")
    ap.add_argument("--warmup-ms", type=int, default=300, help="Silent warm-up before ready (0 disables)")
    args = ap.parse_args()
    args.model = args.model.expanduser()
    try:
        return run_worker(args)
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
