#!/usr/bin/env python3
"""Build the benchmark manifest and a spliced ~60 s mixed-language stress clip.

Inputs: public jfk.wav from transcribe.cpp + SAPI WAVs from make_tts.ps1.
Output: artifacts/asr/audio/long_concat_60s.wav and benchmark-manifest.json
"""
from __future__ import annotations

import array
import json
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ASR_DIR = ROOT / "artifacts" / "asr"
AUDIO_DIR = ASR_DIR / "audio"
JFK_REFERENCE = "And so my fellow Americans ask not what your country can do for you ask what you can do for your country"


def read_pcm16(path: Path) -> array.array:
    with wave.open(str(path), "rb") as w:
        assert w.getnchannels() == 1 and w.getsampwidth() == 2 and w.getframerate() == 16000, path
        pcm = array.array("h")
        pcm.frombytes(w.readframes(w.getnframes()))
        return pcm


def write_pcm16(path: Path, samples: list[int] | array.array) -> None:
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(array.array("h", samples).tobytes())


def main() -> None:
    tts = json.loads((AUDIO_DIR / "tts-manifest.json").read_text(encoding="utf-8-sig"))
    by_id = {row["id"]: row for row in tts}
    gap = array.array("h", [0]) * int(0.4 * 16000)
    order = ["zh_daily", "mixed_meeting", "zh_dictation", "mixed_meeting", "zh_daily"]
    spliced: list[int] = []
    for i, sid in enumerate(order):
        if i:
            spliced.extend(gap)
        spliced.extend(read_pcm16(ROOT / by_id[sid]["file"]))
    concat_path = AUDIO_DIR / "long_concat_60s.wav"
    write_pcm16(concat_path, spliced)
    concat_ref = "".join(by_id[sid]["text"] for sid in order)

    entries = [
        {
            "id": "jfk",
            "file": "artifacts/asr/jfk.wav",
            "category": "english",
            "reference": JFK_REFERENCE,
            "referenceStyle": "word-normalized (case/punctuation removed)",
            "source": "transcribe.cpp v0.6.0 samples/jfk.wav (public domain JFK inaugural excerpt)",
            "license": "public domain / repo sample",
        }
    ]
    for row in tts:
        entries.append({
            "id": row["id"],
            "file": row["file"],
            "category": "mixed" if row["id"].startswith("mixed_") else "chinese",
            "reference": row["text"],
            "source": row["engine"] + " voice=" + row["voice"],
            "license": row["license"],
        })
    entries.append({
        "id": "long_concat_60s",
        "file": "artifacts/asr/audio/long_concat_60s.wav",
        "category": "mixed_spliced",
        "reference": concat_ref,
        "source": "spliced from " + " + ".join(order) + " with 0.4 s digital silence between clips",
        "license": "synthetic; project-generated",
    })
    for entry in entries:
        p = ROOT / entry["file"]
        with wave.open(str(p), "rb") as w:
            entry["audioMs"] = round(w.getnframes() * 1000.0 / w.getframerate(), 2)
            entry["format"] = f"{w.getframerate()} Hz, {w.getnchannels()} ch, {w.getsampwidth() * 8}-bit PCM"
            entry["bytes"] = p.stat().st_size
    manifest = {"generatedFor": "note++ offline ASR selection", "note": "Synthetic TTS is public-style and small; not a substitute for a large natural-speech evaluation.", "samples": entries}
    (ASR_DIR / "benchmark-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for e in entries:
        print(f"{e['id']:18s} {e['audioMs']/1000:6.2f}s  {e['category']}")


if __name__ == "__main__":
    main()
