# Third-party notices

This repository contains source code only. It does not redistribute the offline model weights, NVIDIA CUDA runtime DLLs, transcribe.cpp native binaries, or embeddable Python. Those assets are downloaded separately and are subject to their own licenses.

| Component | Use | License / source |
| --- | --- | --- |
| Electron | Desktop shell | MIT · https://github.com/electron/electron |
| React / React DOM | Interface | MIT · https://github.com/facebook/react |
| CodeMirror 6 and Lezer | Markdown editor | MIT · https://github.com/codemirror/dev |
| marked | Markdown parsing and conversion | MIT · https://github.com/markedjs/marked |
| docx | DOCX generation | MIT · https://github.com/dolanmiu/docx |
| Vite / esbuild / Vitest / Playwright | Build and test tooling | MIT / Apache-2.0; see package lock and project licenses |
| transcribe.cpp 0.6.0 | Native speech-to-text runtime | MIT · https://github.com/handy-computer/transcribe.cpp |
| Qwen3-ASR 0.6B / 1.7B GGUF | Offline speech recognition weights | Apache-2.0 model; see https://huggingface.co/Qwen/Qwen3-ASR-1.7B and GGUF conversion notes at https://huggingface.co/handy-computer/Qwen3-ASR-1.7B-gguf |
| NVIDIA CUDA runtime and cuBLAS wheels | CUDA inference dependencies | NVIDIA proprietary license; not included in this repository |
| Python 3.13 embeddable package | Runtime for the local ASR worker | PSF License; not included in this repository |

The `note++` application source is licensed under the MIT License in [LICENSE](LICENSE). Model outputs and third-party benchmarks remain subject to their respective upstream terms.
