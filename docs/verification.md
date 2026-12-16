# Verification summary

本项目的本地验收于 2026-12-17 在 Windows 11 x64（Intel Core i7-14700KF、NVIDIA GeForce RTX 4070 SUPER 12 GB、32 GB RAM、100% 显示缩放）上完成。下面是测试结论；原始测试脚本都在 `tests/`，公开仓库不包含本机日志、安装产物或模型二进制。

## Checks

| Check | Result | How to reproduce |
| --- | --- | --- |
| TypeScript strict check | Pass | `npm run typecheck` |
| Unit and integration tests | 38 / 38 | `npm test` |
| Core Electron E2E | 17 / 17 | `npm run test:e2e` |
| Title-input Electron E2E | 7 / 7 | `npm run test:title` |
| History note management Electron E2E | 14 / 14 | `npm run test:manage` |
| Real OS mouse window test | 5 / 5 | `npm run test:os-window` after `npm run build` |
| Voice E2E with fake microphone | 3 / 3 | `npm run test:voice` (needs local ASR runtime below) |
| Long-run speech soak | 120 / 120 requests, 119.2 audio minutes | `npm run test:soak` (needs local ASR runtime + audio) |
| Packaged and installed smoke | Pass | `npm run test:packaged` after building/installing |
| Path config | Pass | `npm test`, then the installed-path check described in the README |

The core E2E covers: autosave and frontmatter timestamps, fixed upper-half text viewport, centred column, copy-exact Markdown, history drawer with day groups and title/date-only rows, body search, settings persistence, MD/TXT/PDF/DOCX export, blank-note exclusion, layout at three window sizes, native always-on-top, collapse to a 224 × 40 bar, restore, relaunch bounds, and closing while collapsed. The title E2E covers: initial focus on the title input, title-only note creation, Enter-to-body handoff, explicit-title search, clearing back to the body-derived title, relaunch restoration, and title-only Markdown export. Legacy auto titles and old frontmatter round trips are covered by unit tests.

The history note management E2E covers: edit/delete icons revealed on hover and keyboard focus, Edit opening the chosen note with focus in the body, saving both body and title edits, inline confirmation focus, cancel/Esc leaving files untouched, confirming deletion of an older note while the current note stays open, confirming deletion of the current note falling back to the most recent remaining note, typing into the old editor and sending late IPC edits right after the file is unlinked without resurrecting the deleted note, a failed disk deletion showing the error while keeping the note searchable and focus on confirmation, deleting the last note leaving an empty draft with no file behind after debounce and relaunch, writing a new note afterwards, and a 380 px-wide layout for both normal rows and the inline confirmation without overlap. Unit tests cover permanent file removal, pending debounce cleanup, failed unlink keeping the note searchable, rejecting invalid ids, and ignoring late change/title edits for a removed id while other notes stay editable.

The same 7 title checks also passed against the installed `app\notepp.exe` copy: set `NOTEPP_TITLE_EXE` to that executable before running `node tests/e2e/title.mjs`. The normal profile stayed untouched because the test uses an isolated temporary data directory.

The real-mouse test uses Windows pointer input for: top-bar drag (+50, +30 px), right-edge resize (+65 px), bottom-edge resize (+45 px), inward resize below the threshold to collapse, and click-to-restore of the last expanded bounds.

The packaged and installed smoke checks launch the built executable, load the bundled 0.6B model through the embedded Python, perform a Chinese voice-to-note dictation, save, and export Markdown.

## Offline speech

The shipped model is **Qwen3-ASR-0.6B Q8_0**, run locally through `transcribe.cpp 0.6.0` and the native CUDA 12 provider. Microphone audio is kept in memory; long dictation is split by voice activity into bounded segments (28 s maximum) and saved after each final segment.

| Metric | Qwen3-ASR-1.7B Q8_0 | Qwen3-ASR-0.6B Q8_0 |
| --- | ---: | ---: |
| Ready time | 3362 ms | 1826 ms |
| Median / max RTF | 0.021 / 0.026 | 0.020 / 0.023 |
| 10.05 s mixed clip median round trip | 228.0 ms | 217.8 ms |
| 72.82 s Chinese clip round trip | 1385 ms | 1352 ms |
| Worker idle / peak VRAM | 2344 / 2386 MiB | 1070 / 1114 MiB |
| Chinese-related CER (494 chars) | 1.82% | 0.00% |
| Recall of 17 English terms | 88.24% | 100% |
| 59.61 s concatenated clip CER | 0.000% | 0.904% |

The 0.6B model was chosen because it passed every speed, VRAM, latency, and stability gate and had the lower error on this machine's mixed-language set. The 1.7B output is useful as a fallback for real-world noise testing; see `asr/README.md` for how the app selects a model.

During the 119.2-minute-equivalent soak, 120 resident-worker requests all succeeded: median RTF 0.0167, p95 RTF 0.0205, max RTF 0.0267, peak worker memory about 1112 MiB, and all 120 transcripts were identical.

![Voice recording in progress](images/voice-recording.png)

## Desktop context menu

The optional native `IExplorerCommand` command was compiled with 64-bit MinGW-w64 and registered per-user for `DesktopBackground` and `Directory\Background`.

- In Windows 11's default menu it appeared under “显示更多选项” and a real OS mouse click launched the installed `notepp.exe` main window.
- After enabling the classic full context menu and restarting Explorer, “打开 note++” appeared directly in the first-level desktop menu with its icon; a real OS mouse click launched `notepp.exe` and closing it exited cleanly.
- The modern sparse-MSIX path was investigated but not shipped: `makeappx` from Windows SDK BuildTools 10.0.28000 rejects `DesktopBackground` for `desktop5:ItemType`, matching the documented limitation that only files, directories, and folder backgrounds are supported.

## Coverage limits

- Accuracy was measured on only seven synthetic SAPI clips (about 206 s total), not on real meetings, noise, accents, or multiple speakers.
- Automated voice tests use Chromium's fake microphone device. They exercise `getUserMedia → AudioContext → IPC → VAD → CUDA worker → editor → autosave`, but not a physical microphone or room acoustics.
- The long-run soak sends 120 × 59.61 s clips through the resident worker sequentially; it is not two hours of real-time microphone recording. The real-time VAD path is covered by the short voice E2E runs.
- PDF output was generated by Chromium's `printToPDF` and inspected with PyMuPDF (selectable Chinese text, embedded fonts, timestamps, rendered sample). DOCX output was checked as OOXML and opened with python-docx; Microsoft Word or LibreOffice visual comparison was not available on this machine.
- Tray menu creation and hide/show paths were tested programmatically; physical clicking of the notification-area icon was not automated.
- The installer is unsigned; Windows SmartScreen may show an “Unknown publisher” warning.
- Only Windows 11 x64 was tested. Without a supported CUDA device the voice worker reports a clear error instead of silently falling back to CPU.

## Screenshots

| Writing | History |
| --- | --- |
| ![Writing](images/writing.png) | ![History](images/history.png) |

| Settings | Compact bar |
| --- | --- |
| ![Settings](images/settings.png) | ![Compact bar](images/compact-bar.png) |

PDF sample: [images/pdf-export.png](images/pdf-export.png).
