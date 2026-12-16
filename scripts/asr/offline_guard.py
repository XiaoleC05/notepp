#!/usr/bin/env python3
"""Acceptance-only launcher: run asr/worker.py with Python network APIs disabled.

Proves the worker needs no Python-side network access. Native CUDA/CPU inference
only touches local files and devices.
"""
from __future__ import annotations

import runpy
import socket
import sys
from pathlib import Path


def _deny(*_args, **_kwargs):
    raise RuntimeError("network access denied by offline acceptance guard")


socket.socket.connect = _deny  # type: ignore[method-assign]
socket.socket.connect_ex = _deny  # type: ignore[method-assign]
socket.create_connection = _deny  # type: ignore[assignment]
socket.getaddrinfo = _deny  # type: ignore[assignment]
socket.gethostbyname = _deny  # type: ignore[assignment]

worker = Path(__file__).resolve().parents[2] / "asr" / "worker.py"
sys.argv[0] = str(worker)
runpy.run_path(str(worker), run_name="__main__")
