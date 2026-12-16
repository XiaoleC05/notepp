#!/usr/bin/env python3
"""Verify local model/runtime hashes and write artifacts/asr/model-info.json."""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import platform
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

MODELS = [
    {
        "id": "qwen3-asr-1.7b-q8_0",
        "displayName": "Qwen3-ASR-1.7B Q8_0",
        "repo": "handy-computer/Qwen3-ASR-1.7B-gguf",
        "commit": "0e0a596e3959c3f3f2ab7d443a5b6f0f4a4bba6f",
        "upstreamUrl": "https://huggingface.co/handy-computer/Qwen3-ASR-1.7B-gguf",
        "downloadUrl": "https://huggingface.co/handy-computer/Qwen3-ASR-1.7B-gguf/resolve/main/Qwen3-ASR-1.7B-Q8_0.gguf",
        "mirrorUsed": "https://hf-mirror.net/handy-computer/Qwen3-ASR-1.7B-gguf/resolve/main/Qwen3-ASR-1.7B-Q8_0.gguf",
        "path": "vendor/asr/models/Qwen3-ASR-1.7B-Q8_0.gguf",
        "sizeBytes": 2185030624,
        "sha256": "9a0d81792dfea2d5f278b8a63deb3ea6e02139ce42c2301f32ea19c4f77526b7",
        "quantization": "Q8_0",
        "license": "Apache-2.0",
        "upstreamModel": "Qwen/Qwen3-ASR-1.7B (handy-computer GGUF conversion; weights not retrained)",
        "licenseFiles": ["artifacts/asr/licenses/Qwen3-ASR-1.7B-LICENSE.txt", "artifacts/asr/licenses/Qwen3-ASR-1.7B-NOTICE.txt"],
        "role": "Primary candidate / default selection",
    },
    {
        "id": "qwen3-asr-0.6b-q8_0",
        "displayName": "Qwen3-ASR-0.6B Q8_0",
        "repo": "handy-computer/Qwen3-ASR-0.6B-gguf",
        "commit": "7e7c69a577fa2725dfedbe34b5e999336e30a19b",
        "upstreamUrl": "https://huggingface.co/handy-computer/Qwen3-ASR-0.6B-gguf",
        "downloadUrl": "https://huggingface.co/handy-computer/Qwen3-ASR-0.6B-gguf/resolve/main/Qwen3-ASR-0.6B-Q8_0.gguf",
        "mirrorUsed": "https://hf-mirror.net/handy-computer/Qwen3-ASR-0.6B-gguf/resolve/main/Qwen3-ASR-0.6B-Q8_0.gguf",
        "path": "vendor/asr/models/Qwen3-ASR-0.6B-Q8_0.gguf",
        "sizeBytes": 850423456,
        "sha256": "f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8",
        "quantization": "Q8_0",
        "license": "Apache-2.0",
        "upstreamModel": "Qwen/Qwen3-ASR-0.6B (handy-computer GGUF conversion; weights not retrained)",
        "licenseFiles": ["artifacts/asr/licenses/Qwen3-ASR-1.7B-LICENSE.txt", "artifacts/asr/licenses/Qwen3-ASR-1.7B-NOTICE.txt"],
        "role": "Smaller control / lower-memory fallback",
    },
]

WHEELS = [
    {
        "name": "transcribe_cpp-0.6.0-py3-none-any.whl",
        "role": "Python binding (pure Python)",
        "url": "https://files.pythonhosted.org/packages/a0/92/2350316ca99dde116d9e596161ad06df46899e982db027a5da379b22cb34/transcribe_cpp-0.6.0-py3-none-any.whl",
        "sizeBytes": 53215,
        "sha256": "332a5bd73a62b6d63d6b2f06e4b52d9b3c2322de3674ba34609e75947cfae6b1",
        "upstreamSha256": "332a5bd73a62b6d63d6b2f06e4b52d9b3c2322de3674ba34609e75947cfae6b1",
        "license": "MIT",
    },
    {
        "name": "transcribe_cpp_native_cu12-0.6.0-py3-none-win_amd64.whl",
        "role": "Native provider: transcribe.dll + ggml CUDA/Vulkan/CPU DLLs",
        "url": "https://github.com/handy-computer/transcribe.cpp/releases/download/v0.6.0/transcribe_cpp_native_cu12-0.6.0-py3-none-win_amd64.whl",
        "sizeBytes": 260936395,
        "sha256": "7dc835d3bc2225746e726c6b5b9e71158e86276e80ee2fee93019363e07b7bbc",
        "upstreamSha256": "7dc835d3bc2225746e726c6b5b9e71158e86276e80ee2fee93019363e07b7bbc",
        "license": "MIT (bundles ggml, miniz, silero_vad licenses)",
    },
    {
        "name": "transcribe_cpp_native-0.6.0-py3-none-win_amd64.whl",
        "role": "CPU/Vulkan native provider kept for offline fallback testing",
        "url": "https://files.pythonhosted.org/packages/c1/f5/ec28c26e2b922bf108620beff7526b222820f6ed9608ab3216de38f7cb8f/transcribe_cpp_native-0.6.0-py3-none-win_amd64.whl",
        "sizeBytes": 18283895,
        "sha256": "962831b15077339d2b2fbf3a70d8ade163e67941577f5ffbee3797e5a7d20d4f",
        "upstreamSha256": "962831b15077339d2b2fbf3a70d8ade163e67941577f5ffbee3797e5a7d20d4f",
        "license": "MIT",
    },
    {
        "name": "nvidia_cuda_runtime_cu12-12.9.79-py3-none-win_amd64.whl",
        "role": "CUDA 12 runtime (cudart64_12.dll) required by ggml-cuda.dll",
        "url": "https://files.pythonhosted.org/packages/59/df/e7c3a360be4f7b93cee39271b792669baeb3846c58a4df6dfcf187a7ffab/nvidia_cuda_runtime_cu12-12.9.79-py3-none-win_amd64.whl",
        "sizeBytes": 3591604,
        "sha256": "8e018af8fa02363876860388bd10ccb89eb9ab8fb0aa749aaf58430a9f7c4891",
        "upstreamSha256": "8e018af8fa02363876860388bd10ccb89eb9ab8fb0aa749aaf58430a9f7c4891",
        "license": "LicenseRef-NVIDIA-Proprietary",
    },
    {
        "name": "nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl",
        "role": "cuBLAS 12 DLLs (cublas64_12.dll, cublasLt64_12.dll) required by ggml-cuda.dll",
        "url": "https://files.pythonhosted.org/packages/20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl",
        "sizeBytes": 553162896,
        "sha256": "623f43027d40d44ceadf0043f002bd25cf353e8f13ce90b9a87057019f560661",
        "upstreamSha256": "623f43027d40d44ceadf0043f002bd25cf353e8f13ce90b9a87057019f560661",
        "license": "LicenseRef-NVIDIA-Proprietary",
    },
]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            block = fh.read(16 * 1024 * 1024)
            if not block:
                break
            h.update(block)
    return h.hexdigest()


def main() -> None:
    for m in MODELS:
        p = ROOT / m["path"]
        actual = sha256_file(p)
        if actual != m["sha256"] or p.stat().st_size != m["sizeBytes"]:
            raise SystemExit(f"Model verification failed for {p}: {actual} size={p.stat().st_size}")
        m["localSha256"] = actual
        m["sha256Verified"] = True
        m["sha256Source"] = "Hugging Face LFS API (hf-mirror.com/api/models); downloaded file re-hashed locally"
        m["licenseSource"] = "Hugging Face model card metadata (apache-2.0) + repo LICENSE/NOTICE"
    for w in WHEELS:
        p = ROOT / "vendor" / "asr" / "wheels" / w["name"]
        actual = sha256_file(p)
        if actual != w["sha256"] or p.stat().st_size != w["sizeBytes"]:
            raise SystemExit(f"Wheel verification failed for {p}: {actual} size={p.stat().st_size}")
        w["localSha256"] = actual
        w["sha256Verified"] = actual == w["upstreamSha256"]
    info = {
        "schemaVersion": 1,
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "finalSelection": {
            "model": "Qwen3-ASR-1.7B Q8_0",
            "quantization": "Q8_0",
            "modelPath": "vendor/asr/models/Qwen3-ASR-1.7B-Q8_0.gguf",
            "runtime": "transcribe.cpp 0.6.0 Python binding + transcribe-cpp-native-cu12 0.6.0 on CUDA 12 runtime wheels",
            "basis": "1.7B passed every speed/VRAM/latency/stability gate, so it is the default under the task rule. Local synthetic accuracy did NOT favor 1.7B (primary CER 1.82% vs 0.6B 0.0%); see artifacts/asr/report.md for the caveat and 0.6B fallback.",
        },
        "models": MODELS,
        "runtime": {
            "engine": "transcribe.cpp (handy-computer)",
            "releaseTag": "v0.6.0",
            "releaseUrl": "https://github.com/handy-computer/transcribe.cpp/releases/tag/v0.6.0",
            "pythonBindingVersion": "0.6.0",
            "nativeVersion": "0.6.0",
            "provider": "transcribe-cpp-native-cu12",
            "installPath": "vendor/asr/site-packages",
            "wheelDir": "vendor/asr/wheels",
            "python": platform.python_version(),
            "invocation": "python asr/worker.py --model vendor/asr/models/Qwen3-ASR-1.7B-Q8_0.gguf --backend cuda",
            "wheels": WHEELS,
            "cuda": {
                "driver": "621.40",
                "gpu": "NVIDIA GeForce RTX 4070 SUPER 12GB",
                "runtimeWheelVersion": "12.9.79",
                "cublasWheelVersion": "12.9.2.10",
                "systemToolkitPresent": "CUDA 13.3 installed separately; worker uses vendored CUDA 12 wheels, not the system toolkit",
            },
            "notes": [
                "CLI tar.gz release archives were not needed: the win_amd64 cu12 wheel bundles transcribe.dll and ggml CUDA/Vulkan/CPU DLLs. No Rust/MSVC/ffmpeg required.",
                "The CUDA native wheel does not vendor CUDA runtime files; nvidia-cuda-runtime-cu12 and nvidia-cublas-cu12 wheels are installed into vendor/asr/site-packages/nvidia and preloaded by the provider.",
                "Models were downloaded through https://hf-mirror.net after direct huggingface.co timed out and hf-mirror.com's Xet redirect stalled; both files match the upstream LFS SHA-256.",
            ],
        },
    }
    out = ROOT / "artifacts" / "asr" / "model-info.json"
    out.write_text(json.dumps(info, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"verified {len(MODELS)} models and {len(WHEELS)} wheels; wrote {out}")


if __name__ == "__main__":
    main()
