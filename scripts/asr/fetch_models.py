#!/usr/bin/env python3
"""Resumable chunked downloader for the ASR GGUF files (stdlib only).

Single long-lived HTTP transfers from the Hugging Face mirror stalled on this
host, so each file is fetched as independent ranged chunks written in place,
with a hard per-chunk deadline and a sidecar list of completed chunks.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import os
import sys
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODELS_DIR = ROOT / "vendor" / "asr" / "models"
# hf-mirror.com redirects to a Xet CAS endpoint that stalled this host; the
# .net mirror serves ranged bytes directly. Override with NOTE_ASR_MIRROR.
MIRROR = os.environ.get("NOTE_ASR_MIRROR", "https://hf-mirror.net")

# size and upstream LFS SHA-256 (Hugging Face API, verified through mirror)
MODELS = {
    "Qwen3-ASR-1.7B-Q8_0.gguf": {
        "repo": "handy-computer/Qwen3-ASR-1.7B-gguf",
        "url": "https://huggingface.co/handy-computer/Qwen3-ASR-1.7B-gguf/resolve/main/Qwen3-ASR-1.7B-Q8_0.gguf",
        "size": 2185030624,
        "sha256": "9a0d81792dfea2d5f278b8a63deb3ea6e02139ce42c2301f32ea19c4f77526b7",
    },
    "Qwen3-ASR-0.6B-Q8_0.gguf": {
        "repo": "handy-computer/Qwen3-ASR-0.6B-gguf",
        "url": "https://huggingface.co/handy-computer/Qwen3-ASR-0.6B-gguf/resolve/main/Qwen3-ASR-0.6B-Q8_0.gguf",
        "size": 850423456,
        "sha256": "f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8",
    },
}

_print_lock = threading.Lock()


def log(msg: str) -> None:
    with _print_lock:
        print(time.strftime("%H:%M:%S"), msg, flush=True)


def fetch_range(request_url: str, start: int, end: int, attempts: int = 15, deadline: float = 22.0) -> bytes:
    want = end - start + 1
    last_err: Exception | None = None
    for attempt in range(1, attempts + 1):
        try:
            req = urllib.request.Request(
                request_url,
                headers={
                    "User-Agent": "notepp-asr-fetch/1.0",
                    "Range": f"bytes={start}-{end}",
                    "Accept-Encoding": "identity",
                    "Connection": "close",
                },
            )
            started = time.monotonic()
            with urllib.request.urlopen(req, timeout=10) as resp:
                if resp.status != 206:
                    raise RuntimeError(f"HTTP {resp.status}, expected 206 for range")
                cr = resp.headers.get("Content-Range", "")
                if not cr.startswith(f"bytes {start}-{end}/"):
                    raise RuntimeError(f"unexpected Content-Range {cr!r}")
                buf = bytearray()
                while len(buf) < want:
                    if time.monotonic() - started > deadline:
                        raise TimeoutError(f"chunk exceeded {deadline:.0f}s deadline at {len(buf)}/{want} bytes")
                    part = resp.read(min(262144, want - len(buf)))
                    if not part:
                        raise RuntimeError(f"short body {len(buf)} != {want}")
                    buf.extend(part)
                extra = resp.read(1)
                if extra:
                    raise RuntimeError("server returned more bytes than requested")
            if len(buf) != want:
                raise RuntimeError(f"short body {len(buf)} != {want}")
            return bytes(buf)
        except Exception as exc:  # noqa: BLE001 - retry any transport error
            last_err = exc
            log(f"  retry range {start}-{end} attempt {attempt}/{attempts}: {type(exc).__name__}: {exc}")
            time.sleep(min(5, 0.3 * attempt))
    raise RuntimeError(f"range {start}-{end} failed after {attempts} attempts: {last_err}")


def download(name: str, chunk_mib: int, workers: int) -> None:
    meta = MODELS[name]
    target = MODELS_DIR / name
    state_path = MODELS_DIR / (name + ".chunks")
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    total = meta["size"]
    chunk = chunk_mib * 1024 * 1024
    ranges = [(s, min(total - 1, s + chunk - 1)) for s in range(0, total, chunk)]
    url = f"{MIRROR}/{meta['repo']}/resolve/main/{name}"

    done: set[int] = set()
    if state_path.exists() and target.exists() and target.stat().st_size == total:
        for line in state_path.read_text(encoding="ascii").splitlines():
            if line.strip().isdigit():
                done.add(int(line))
        done = {i for i in done if 0 <= i < len(ranges)}
        log(f"{name}: resuming with {len(done)}/{len(ranges)} chunks recorded")
    else:
        with open(target, "wb") as fh:
            fh.truncate(total)
        state_path.write_text("", encoding="ascii")
        done = set()
    log(f"{name}: {len(ranges)} chunks of {chunk_mib} MiB, {workers} workers, {len(ranges) - len(done)} to fetch")

    state_fh = open(state_path, "a", encoding="ascii")
    write_lock = threading.Lock()
    done_bytes = sum(e - s + 1 for i, (s, e) in enumerate(ranges) if i in done)
    fetched = 0
    t0 = time.monotonic()
    last_log = 0.0

    def work(index_range: tuple[int, int, int]) -> None:
        nonlocal done_bytes, fetched, last_log
        idx, start, end = index_range
        data = fetch_range(url, start, end)
        flags = os.O_WRONLY | (os.O_BINARY if os.name == "nt" else 0)
        fd = os.open(target, flags)
        try:
            os.lseek(fd, start, os.SEEK_SET)
            view = memoryview(data)
            while view:
                n = os.write(fd, view)
                view = view[n:]
        finally:
            os.close(fd)
        with write_lock:
            state_fh.write(f"{idx}\n")
            state_fh.flush()
            fetched += 1
            done_bytes += len(data)
            now = time.monotonic()
            if now - last_log >= 4.0 or fetched == len(ranges) - len(done):
                last_log = now
                rate = done_bytes / (now - t0) / (1024 * 1024)
                log(f"{name}: {len(done) + fetched}/{len(ranges)} chunks, {done_bytes / (1024 * 1024):.0f} MiB written, {rate:.1f} MiB/s avg")
        time.sleep(0.02)

    jobs = [(i, s, e) for i, (s, e) in enumerate(ranges) if i not in done]
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(work, job) for job in jobs]
        try:
            for fut in concurrent.futures.as_completed(futures):
                fut.result()
        except BaseException:
            for f in futures:
                f.cancel()
            raise
        finally:
            state_fh.close()

    log(f"{name}: chunks complete, verifying SHA-256")
    h = hashlib.sha256()
    with open(target, "rb") as fh:
        while True:
            block = fh.read(16 * 1024 * 1024)
            if not block:
                break
            h.update(block)
    digest = h.hexdigest()
    if digest != meta["sha256"]:
        raise SystemExit(f"SHA-256 MISMATCH for {name}: got {digest}, expected {meta['sha256']}")
    log(f"{name}: SHA-256 OK {digest}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("models", nargs="+", choices=list(MODELS))
    ap.add_argument("--chunk-mib", type=int, default=4)
    ap.add_argument("--workers", type=int, default=10)
    args = ap.parse_args()
    for name in args.models:
        download(name, args.chunk_mib, args.workers)
    return 0


if __name__ == "__main__":
    sys.exit(main())
