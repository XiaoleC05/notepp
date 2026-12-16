#!/usr/bin/env python3
"""Benchmark resident Qwen3-ASR workers on this Windows/CUDA machine.

Runs each quantized model in a fresh asr/worker.py process, sends WAV clips over
the real JSON-lines protocol, scores outputs against public/synthetic references,
and records latency, RTF, device VRAM snapshots and nvidia-smi totals.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import os
import platform
import re
import statistics
import subprocess
import sys
import threading
import time
import unicodedata
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ASR_DIR = ROOT / "artifacts" / "asr"
WORKER = ROOT / "asr" / "worker.py"
MANIFEST = ASR_DIR / "benchmark-manifest.json"

MODELS = [
    {
        "id": "qwen3-asr-1.7b-q8_0",
        "displayName": "Qwen3-ASR-1.7B Q8_0",
        "path": "vendor/asr/models/Qwen3-ASR-1.7B-Q8_0.gguf",
        "quantization": "Q8_0",
        "license": "Apache-2.0",
    },
    {
        "id": "qwen3-asr-0.6b-q8_0",
        "displayName": "Qwen3-ASR-0.6B Q8_0",
        "path": "vendor/asr/models/Qwen3-ASR-0.6B-Q8_0.gguf",
        "quantization": "Q8_0",
        "license": "Apache-2.0",
    },
]

# The brief asks to stay within speed/VRAM/latency/stability gates but did not
# give numbers. These conservative product gates are adopted for this report.
THRESHOLDS = {
    "note": "Proposed gates for this evaluation; not user-supplied numbers.",
    "readyTimeoutMs": 30000,
    "chunkFinalRtfMax": 0.25,
    "chunkFinalLatencyMsMaxFor10sClip": 2500,
    "workerVramUsedMaxMiB": 10240,
    "totalGpuUsedMaxMiB": 12000,
    "longClipMinDurationSec": 30,
    "longClipMaxCer": 0.25,
    "requireCudaBackend": "cuda",
    "requireAllInferencesCompleted": True,
}


def now_ms() -> float:
    return time.perf_counter() * 1000.0


def run_text(cmd: list[str], timeout: float = 20.0) -> str:
    return subprocess.check_output(cmd, text=True, encoding="utf-8", errors="replace", timeout=timeout).strip()


def nvidia_query(fields: str) -> list[str] | None:
    try:
        out = run_text(["nvidia-smi", f"--query-gpu={fields}", "--format=csv,noheader,nounits"])
    except Exception:
        return None
    return [v.strip() for v in out.splitlines()[0].split(",")] if out else None


def normalize_chars(text: str) -> str:
    text = text.lower()
    out = []
    for ch in text:
        cat = unicodedata.category(ch)
        if cat[0] in ("P", "Z", "C", "S"):
            continue
        out.append(ch)
    return "".join(out)


def normalize_words(text: str) -> list[str]:
    text = text.lower().replace("’", "'")
    return re.findall(r"[a-z0-9]+(?:'[a-z0-9]+)?", text)


def edit_distance(a, b) -> int:
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def char_cer(ref: str, hyp: str) -> dict:
    r, h = normalize_chars(ref), normalize_chars(hyp)
    dist = edit_distance(r, h)
    return {"edits": dist, "refChars": len(r), "hypChars": len(h), "cer": round(dist / len(r), 4) if r else None}


def word_wer(ref: str, hyp: str) -> dict:
    r, h = normalize_words(ref), normalize_words(hyp)
    dist = edit_distance(r, h)
    return {"edits": dist, "refWords": len(r), "hypWords": len(h), "wer": round(dist / len(r), 4) if r else None}


def english_terms(ref: str, hyp: str) -> dict:
    expected = re.findall(r"[A-Za-z][A-Za-z0-9.+#]*", ref)
    compact = re.sub(r"[^a-z0-9]", "", hyp.lower())
    seen = []
    for term in expected:
        key = re.sub(r"[^a-z0-9]", "", term.lower())
        seen.append({"term": term, "present": key in compact})
    found = sum(1 for x in seen if x["present"])
    return {"found": found, "total": len(seen), "recall": round(found / len(seen), 4) if seen else None, "terms": seen}


class GpuPoller(threading.Thread):
    def __init__(self, interval: float = 0.05):
        super().__init__(daemon=True)
        self.interval = interval
        self.stop_event = threading.Event()
        self.samples: list[dict] = []
        self.t0 = time.monotonic()

    def run(self) -> None:
        while not self.stop_event.is_set():
            vals = nvidia_query("memory.used,memory.free,utilization.gpu")
            if vals and len(vals) >= 3:
                self.samples.append({
                    "tMs": round((time.monotonic() - self.t0) * 1000.0, 1),
                    "usedMiB": float(vals[0]),
                    "freeMiB": float(vals[1]),
                    "utilizationPct": float(vals[2]),
                })
            self.stop_event.wait(self.interval)


class WorkerSession:
    def __init__(self, model_path: Path, backend: str, warmup_ms: int):
        self.model_path = model_path
        self.backend = backend
        self.warmup_ms = warmup_ms
        self.proc: subprocess.Popen | None = None
        self.stderr_lines: list[str] = []
        self._stderr_lock = threading.Lock()
        self.ready: dict | None = None

    def _drain_stderr(self) -> None:
        assert self.proc and self.proc.stderr
        for line in self.proc.stderr:
            with self._stderr_lock:
                self.stderr_lines.append(line.rstrip("\r\n"))

    def stderr_snapshot(self) -> list[str]:
        with self._stderr_lock:
            return list(self.stderr_lines)

    def start(self) -> tuple[dict, float]:
        args = [sys.executable, "-u", str(WORKER), "--model", str(self.model_path), "--backend", self.backend, "--warmup-ms", str(self.warmup_ms)]
        t0 = now_ms()
        self.proc = subprocess.Popen(args, cwd=str(ROOT), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", bufsize=1)
        threading.Thread(target=self._drain_stderr, daemon=True).start()
        while True:
            line = self.proc.stdout.readline()
            if not line:
                raise RuntimeError("worker exited before ready:\n" + "\n".join(self.stderr_snapshot()[-15:]))
            frame = json.loads(line)
            if frame.get("type") == "fatal":
                raise RuntimeError(f"worker fatal {frame.get('code')}: {frame.get('message')}")
            if frame.get("type") == "ready":
                self.ready = frame
                return frame, round(now_ms() - t0, 2)

    def request(self, frame: dict, timeout: float = 600.0) -> tuple[dict, float]:
        assert self.proc and self.proc.stdin and self.proc.stdout
        t0 = now_ms()
        self.proc.stdin.write(json.dumps(frame, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            tail = "\n".join(self.stderr_snapshot()[-15:])
            raise RuntimeError(f"worker exited during request {frame.get('id')}; rc={self.proc.poll()}:\n{tail}")
        return json.loads(line), round(now_ms() - t0, 2)

    def close(self) -> float:
        if not self.proc:
            return 0.0
        t0 = now_ms()
        try:
            if self.proc.poll() is None and self.proc.stdin:
                self.proc.stdin.write('{"type":"shutdown"}\n')
                self.proc.stdin.flush()
            self.proc.wait(timeout=10)
        except Exception:
            try:
                self.proc.kill()
            except Exception:
                pass
            self.proc.wait(timeout=5)
        return round(now_ms() - t0, 2)


def median(vals: list[float]) -> float | None:
    return round(statistics.median(vals), 3) if vals else None


def benchmark_model(meta: dict, manifest: dict, runs: int, backend: str, warmup_ms: int, baseline: dict) -> dict:
    model_path = ROOT / meta["path"]
    model_info = {"id": meta["id"], "displayName": meta["displayName"], "path": meta["path"], "quantization": meta["quantization"], "license": meta["license"], "fileSizeBytes": model_path.stat().st_size}
    log_dir = ASR_DIR / "logs"
    log_dir.mkdir(exist_ok=True)
    session = WorkerSession(model_path, backend, warmup_ms)
    poller = GpuPoller(interval=0.05)
    poller.start()
    print(f"[{meta['id']}] starting worker...", flush=True)
    try:
        ready, ready_wall_ms = session.start()
    except Exception:
        poller.stop_event.set()
        poller.join(timeout=2)
        raise
    print(f"[{meta['id']}] ready in {ready_wall_ms:.0f} ms wall, backend={ready.get('modelBackend')}", flush=True)
    model_info["startup"] = {
        "readyWallMs": ready_wall_ms,
        "startupMs": ready.get("startupMs"),
        "modelLoadMs": ready.get("modelLoadMs"),
        "warmupMs": ready.get("warmupMs"),
        "modelBackend": ready.get("modelBackend"),
        "device": ready.get("device"),
        "runtime": ready.get("runtime"),
        "limits": ready.get("limits"),
        "vram": ready.get("vram"),
        "workerPid": ready.get("pid"),
    }
    samples_out = []
    for sample in manifest["samples"]:
        raw = (ROOT / sample["file"]).read_bytes()
        b64 = base64.b64encode(raw).decode("ascii")
        runs_out = []
        for run_idx in range(1, runs + 1):
            rid = f"{sample['id']}-r{run_idx}"
            frame = {"type": "transcribe", "id": rid, "format": "wav", "audioBase64": b64}
            resp, rtt_ms = session.request(frame)
            if resp.get("type") != "result":
                runs_out.append({"run": run_idx, "roundTripMs": rtt_ms, "error": resp})
                print(f"  {sample['id']} run {run_idx}: ERROR {resp.get('code')} {resp.get('message')}", flush=True)
                continue
            runs_out.append({
                "run": run_idx,
                "roundTripMs": rtt_ms,
                "workerElapsedMs": resp["elapsedMs"],
                "rtfWorker": resp["rtf"],
                "rtfRoundTrip": round(rtt_ms / resp["audioMs"], 4),
                "text": resp["text"],
                "language": resp.get("language"),
                "audioDecodeMs": resp.get("audioDecodeMs"),
                "timings": resp.get("timings"),
                "vram": resp.get("vram"),
                "queueMs": resp.get("queueMs"),
            })
            print(f"  {sample['id']} r{run_idx}: rtt={rtt_ms:.0f}ms rtf={rtt_ms / resp['audioMs']:.3f} lang={resp.get('language')} text={resp['text'][:48]!r}", flush=True)
        ok = [r for r in runs_out if "error" not in r]
        texts = [r["text"] for r in ok]
        outputs_consistent = len(set(texts)) == 1 and len(ok) == runs
        chosen_text = Counter(texts).most_common(1)[0][0] if texts else ""
        entry = {
            "id": sample["id"],
            "category": sample["category"],
            "file": sample["file"],
            "audioMs": sample["audioMs"],
            "reference": sample["reference"],
            "source": sample["source"],
            "runs": runs_out,
            "outputText": chosen_text,
            "outputsIdenticalAcrossRuns": outputs_consistent,
        }
        if sample["category"] == "english":
            entry["score"] = word_wer(sample["reference"], chosen_text)
        else:
            entry["score"] = char_cer(sample["reference"], chosen_text)
            if sample["category"] in ("mixed", "mixed_spliced"):
                entry["englishTerms"] = english_terms(sample["reference"], chosen_text)
        good_runs = ok
        entry["summary"] = {
            "completedRuns": len(ok),
            "requestedRuns": runs,
            "medianRoundTripMs": median([r["roundTripMs"] for r in good_runs]),
            "minRoundTripMs": min([r["roundTripMs"] for r in good_runs], default=None),
            "maxRoundTripMs": max([r["roundTripMs"] for r in good_runs], default=None),
            "medianWorkerElapsedMs": median([r["workerElapsedMs"] for r in good_runs]),
            "medianRtfRoundTrip": median([r["rtfRoundTrip"] for r in good_runs]),
            "medianRtfWorker": median([r["rtfWorker"] for r in good_runs]),
            "languages": sorted(set(r["language"] or "unknown" for r in good_runs)),
        }
        samples_out.append(entry)

    shutdown_ms = session.close()
    poller.stop_event.set()
    poller.join(timeout=3)
    stderr_lines = session.stderr_snapshot()
    (log_dir / f"worker-{meta['id']}.stderr.log").write_text("\n".join(stderr_lines) + "\n", encoding="utf-8")
    gpu_evidence = []
    for line in stderr_lines:
        if re.search(r"using selected cuda device|weights copied|ggml_cuda_init|loaded CUDA backend|sched buffer CUDA0", line):
            if line.strip() and line.strip() not in gpu_evidence:
                gpu_evidence.append(line.strip())

    samples_by_id = {s["id"]: s for s in samples_out}
    def aggregate_cer(ids: list[str]) -> dict:
        edits = sum(samples_by_id[i]["score"]["edits"] for i in ids)
        ref_chars = sum(samples_by_id[i]["score"]["refChars"] for i in ids)
        return {"edits": edits, "refChars": ref_chars, "cer": round(edits / ref_chars, 4) if ref_chars else None}

    zh_ids = [i for i in samples_by_id if samples_by_id[i]["category"] == "chinese"]
    mixed_ids = [i for i in samples_by_id if samples_by_id[i]["category"] == "mixed"]
    primary_ids = zh_ids + mixed_ids
    all_metrics = []
    for s in samples_out:
        m = s["summary"]["medianRtfRoundTrip"]
        if m is not None:
            all_metrics.append(m)
    peak_rtt_primary = max((s["summary"]["maxRoundTripMs"] or 0) for s in samples_out if s["id"] in primary_ids)
    worker_vram_peak_mib = max(
        [ready.get("vram", {}).get("usedByWorkerIdleBytes", 0) / (1024 * 1024)]
        + [r["vram"]["peakUsedBytes"] / (1024 * 1024) for s in samples_out for r in s["runs"] if "vram" in r]
    )
    poll_samples = poller.samples
    peak_total = max((x["usedMiB"] for x in poll_samples), default=None)
    peak_delta = (peak_total - baseline["usedMiB"]) if peak_total is not None else None
    (ASR_DIR / "gpu-samples").mkdir(exist_ok=True)
    (ASR_DIR / "gpu-samples" / f"nvidia-smi-{meta['id']}.json").write_text(json.dumps(poll_samples, indent=1), encoding="utf-8")

    long_ids = [i for i in ("zh_long", "long_concat_60s") if i in samples_by_id]
    long_completed = all(samples_by_id[i]["summary"]["completedRuns"] == runs for i in long_ids)
    long_max_cer = max((samples_by_id[i]["score"]["cer"] or 0) for i in long_ids)
    primary_mixed_cer = aggregate_cer(mixed_ids)["cer"] or 0
    mixed_terms = []
    for i in mixed_ids:
        mixed_terms.append(samples_by_id[i].get("englishTerms", {}))
    term_found = sum(t.get("found", 0) for t in mixed_terms)
    term_total = sum(t.get("total", 0) for t in mixed_terms)
    all_completed = all(s["summary"]["completedRuns"] == runs for s in samples_out)
    median_rtt_10s = samples_by_id["mixed_meeting"]["summary"]["medianRoundTripMs"]
    gates = {
        "cudaBackendConfirmed": ready.get("modelBackend") == "cuda" and ready.get("device", {}).get("kind") == "cuda",
        "startupWithin30s": ready_wall_ms <= THRESHOLDS["readyTimeoutMs"],
        "chunkMedianRtfWithinGate": (median(all_metrics) or 1) <= THRESHOLDS["chunkFinalRtfMax"],
        "tenSecondClipMedianLatencyWithinGate": (median_rtt_10s or 1e9) <= THRESHOLDS["chunkFinalLatencyMsMaxFor10sClip"],
        "workerVramWithinGate": worker_vram_peak_mib <= THRESHOLDS["workerVramUsedMaxMiB"],
        "totalGpuUsedWithinGate": (peak_total or 1e9) <= THRESHOLDS["totalGpuUsedMaxMiB"],
        "allInferencesCompleted": all_completed,
        "longAudioStable": long_completed and long_max_cer <= THRESHOLDS["longClipMaxCer"],
    }
    model_info.update({
        "throughputSummary": {
            "medianRtfAcrossSamples": median(all_metrics),
            "maxRtfAcrossSamples": max(all_metrics) if all_metrics else None,
            "maxPrimarySampleRoundTripMs": peak_rtt_primary,
            "shutdownMs": shutdown_ms,
        },
        "vram": {
            "workerInternal": {
                "totalBytes": ready.get("vram", {}).get("totalBytes"),
                "freeBeforeLoadBytes": ready.get("vram", {}).get("freeBeforeLoadBytes"),
                "freeIdleBytes": ready.get("vram", {}).get("freeIdleBytes"),
                "usedIdleMiB": round(ready.get("vram", {}).get("usedByWorkerIdleBytes", 0) / (1024 * 1024), 1),
                "peakUsedMiB": round(worker_vram_peak_mib, 1),
                "how": "transcribe_cpp.backends()/Model.device CUDA free-memory snapshots: free_before_load - min(free observed after load and after each inference)",
            },
            "nvidiaSmiTotal": {
                "baselineUsedMiB": baseline["usedMiB"],
                "baselineFreeMiB": baseline["freeMiB"],
                "peakTotalUsedMiB": peak_total,
                "minFreeMiB": min((x["freeMiB"] for x in poll_samples), default=None),
                "peakDeltaFromBaselineMiB": round(peak_delta, 1) if peak_delta is not None else None,
                "peakUtilizationPct": max((x["utilizationPct"] for x in poll_samples), default=None),
                "samples": len(poll_samples),
                "how": "nvidia-smi --query-gpu=memory.used,memory.free,utilization.gpu polled every ~50-150 ms (system-wide; includes desktop apps)",
            },
        },
        "gpuLogEvidence": gpu_evidence[:16],
        "aggregate": {
            "englishWerJfk": samples_by_id["jfk"]["score"]["wer"],
            "chineseCer": aggregate_cer(zh_ids),
            "mixedCer": aggregate_cer(mixed_ids),
            "primaryCharsCer": aggregate_cer(primary_ids),
            "mixedEnglishTermRecall": {"found": term_found, "total": term_total, "recall": round(term_found / term_total, 4) if term_total else None},
            "longClips": {i: {"audioMs": samples_by_id[i]["audioMs"], "cer": samples_by_id[i]["score"]["cer"], "englishTermRecall": samples_by_id[i].get("englishTerms", {}).get("recall"), "identicalAcrossRuns": samples_by_id[i]["outputsIdenticalAcrossRuns"], "medianRoundTripMs": samples_by_id[i]["summary"]["medianRoundTripMs"]} for i in long_ids},
        },
        "gates": gates,
        "gatesPassed": all(gates.values()),
        "samples": samples_out,
    })
    print(f"[{meta['id']}] gates={gates} aggregate={model_info['aggregate']}", flush=True)
    return model_info


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", nargs="+", default=[m["id"] for m in MODELS], choices=[m["id"] for m in MODELS])
    ap.add_argument("--runs", type=int, default=2)
    ap.add_argument("--backend", default="cuda")
    ap.add_argument("--warmup-ms", type=int, default=300)
    ap.add_argument("--out", default=str(ASR_DIR / "benchmark.json"))
    args = ap.parse_args()
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    gpu0 = nvidia_query("name,driver_version,memory.total,memory.used,memory.free") or []
    baseline = {"usedMiB": float(gpu0[3]) if len(gpu0) > 3 else 0.0, "freeMiB": float(gpu0[4]) if len(gpu0) > 4 else 0.0}
    cpu_name = os.environ.get("PROCESSOR_IDENTIFIER", "")
    try:
        cpu_name = run_text(["powershell.exe", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor | Select-Object -First 1).Name"])
    except Exception:
        pass
    result = {
        "schemaVersion": 1,
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "host": {
            "os": platform.platform(),
            "cpu": cpu_name,
            "cpuThreads": os.cpu_count(),
            "ramGiB": round(run_memory_gib(), 1),
            "gpu": gpu0[0] if gpu0 else None,
            "nvidiaDriver": gpu0[1] if len(gpu0) > 1 else None,
            "gpuTotalMiB": float(gpu0[2]) if len(gpu0) > 2 else None,
            "python": sys.version.split()[0],
            "node": run_text(["node", "--version"]).lstrip("v"),
            "worker": "asr/worker.py via JSON lines; transcribe_cpp 0.6.0 Python binding + native cu12 provider",
        },
        "method": {
            "fixtures": "artifacts/asr/benchmark-manifest.json (public jfk.wav + Windows SAPI synthetic Chinese/mixed + spliced stress clip)",
            "audio": "16 kHz mono 16-bit PCM WAV, base64 inside JSON-lines transcribe requests",
            "runsPerSample": args.runs,
            "backend": args.backend,
            "warmupMs": args.warmup_ms,
            "rtfRoundTrip": "round-trip wall ms / audio ms (includes protocol, base64/WAV decode, inference)",
            "rtfWorker": "worker-reported elapsed ms / audio ms",
            "cerNormalization": "Unicode lowercasing; remove punctuation, symbols, separators and whitespace; character-level Levenshtein",
            "werNormalization": "lowercase; tokens [a-z0-9]+ with internal apostrophes; word-level Levenshtein",
            "limitations": "Single machine, short synthetic TTS plus one public English clip; TTS is easier than noisy real speech and Huihui's English pronunciation may be non-native. Not a general WER benchmark.",
        },
        "baselineGpuBeforeBenchmark": baseline,
        "thresholdsAdopted": THRESHOLDS,
        "models": [],
    }
    for meta in MODELS:
        if meta["id"] in args.models:
            result["models"].append(benchmark_model(meta, manifest, args.runs, args.backend, args.warmup_ms, baseline))
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {out}", flush=True)
    return 0


def run_memory_gib() -> float:
    try:
        out = run_text(["powershell.exe", "-NoProfile", "-Command", "[math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory/1GB,2)"])
        return float(out)
    except Exception:
        return 0.0


if __name__ == "__main__":
    sys.exit(main())
