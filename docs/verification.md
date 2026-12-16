# Verification summary

本项目的本地验收于 2026-12-17 在 Windows 11 x64（Intel Core i7-14700KF、NVIDIA GeForce RTX 4070 SUPER 12 GB、32 GB RAM、100% 显示缩放）上完成。下面是测试结论；原始测试脚本都在 `tests/`，公开仓库不包含本机日志、安装产物或模型二进制。

## Checks

| Check | Result | How to reproduce |
| --- | --- | --- |
| TypeScript strict check | Pass | `npm run typecheck` |
| Unit and integration tests | 39 / 39 | `npm test` |
| Core Electron E2E | 29 / 29 | `npm run test:e2e` |
| Title-input Electron E2E | 7 / 7 | `npm run test:title` |
| History note management Electron E2E | 14 / 14 | `npm run test:manage` |
| Real OS mouse window test | 5 / 5 | `npm run test:os-window` after `npm run build` |
| Voice E2E with fake microphone | 3 / 3 | `npm run test:voice` (needs local ASR runtime below) |
| Long-run speech soak | 120 / 120 requests, 119.2 audio minutes | `npm run test:soak` (needs local ASR runtime + audio) |
| Packaged and installed smoke | Pass | `npm run test:packaged` after building/installing |
| Path config | Pass | `npm test`, then the installed-path check described in the README |
| Win11 modern context-menu command | Pass on Windows 11 26H2 (26300.10251) | `context-menu/install.ps1`, real desktop/folder right-click and uninstall/reinstall; details under “Desktop context menu” |

The core E2E covers: autosave and frontmatter timestamps, the topbar's labelled order and 32 × 32 minimize/close buttons at the right edge, clicking minimize reaching the native Windows taskbar minimized state (`isMinimized=true`, `visible=false`) and restoring the same 720 × 640 bounds, the custom close button flushing a typed marker still inside the autosave debounce and exiting with code 0, the bottom-right save button flushing a typed marker before the autosave debounce and confirming saved without rewriting an already clean file, a blocked write turning the button into a retryable error while keeping the edit pending and succeeding on retry, blank drafts disabling explicit save, a full-workspace editor, caret locked to the window midpoint while typing on the first, moved and last lines, frame-sampled eased recentering for an arrow-key line move, a 1,910 px jump across the note, and Enter revealing a new line (each passes through intermediate monotonic frames, never overshoots, and settles within 1 px of the window midpoint), zero viewport drift while typing a sentence on the new line, a wheel gesture interrupting an in-flight glide without rebound or delayed recentering, wheel browsing up and down across the whole window without half-line clipping, the final line clearing the bottom controls, clicking a lower-half reading line to resume centred typing, double-clicking a lower-half word 460 ms apart to select it before recentering, wheel input after a reading click cancelling the pending recenter, a wrapped active line staying centred, centred column, copy-exact Markdown, history drawer with day groups and title/date-only rows, body search, settings persistence, MD/TXT/PDF/DOCX export, blank-note exclusion, full-workspace layout with centred typing and clear bottom reading at 1000 × 800 and 400 × 300, a complete H1 caret at the 400 × 240 minimum expanded height, plus a relaunch at 660 × 560, native always-on-top, collapse to a 224 × 40 bar, restore, relaunch bounds, and closing while collapsed. The title E2E covers: initial focus on the title input, title-only note creation, Enter-to-body handoff, explicit-title search, clearing back to the body-derived title, relaunch restoration, and title-only Markdown export. Legacy auto titles and old frontmatter round trips are covered by unit tests.

The history note management E2E covers: edit/delete icons revealed on hover and keyboard focus, Edit opening the chosen note with focus in the body, saving both body and title edits, inline confirmation focus, cancel/Esc leaving files untouched, confirming deletion of an older note while the current note stays open, confirming deletion of the current note falling back to the most recent remaining note, typing into the old editor and sending late IPC edits right after the file is unlinked without resurrecting the deleted note, a failed disk deletion showing the error while keeping the note searchable and focus on confirmation, deleting the last note leaving an empty draft with no file behind after debounce and relaunch, writing a new note afterwards, and a 380 px-wide layout for both normal rows and the inline confirmation without overlap. Unit tests cover permanent file removal, pending debounce cleanup, structured flush results reporting a failed write while keeping the note dirty and succeeding on retry, failed unlink keeping the note searchable, rejecting invalid ids, and ignoring late change/title edits for a removed id while other notes stay editable.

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

Verified on 2026-12-17 on Windows 11 26H2 build 26300.10251 (x64, 1920 × 1080, 100% scaling). The earlier per-user classic verbs and classic-menu override were removed. The shipped optional command is now a packaged `IExplorerCommand` delivered through a sparse MSIX.

- `context-menu/install.ps1` builds the x64 DLL with MinGW-w64 `g++.exe`, embeds the generated package-identity manifest with `windres.exe`, packs and signs the per-user sparse package `notepp.ContextMenu` (version 1.0.0.0, status `Ok`, `SignatureKind=Developer`, MSIX signature `Valid`), and removes legacy HKCU verbs/CLSID. The classic override is removed only when `-RestoreWindows11Menu` is passed; the final verification run passed that switch and confirmed the override key is absent. Explorer restart is the default and closes open Explorer windows unless `-NoExplorerRestart` is used. The generated Build Tools path was Windows SDK BuildTools 10.0.26100.7705.
- The package manifest registers `com:SurrogateServer` and one `desktop5:ItemType Type="Directory\Background"` verb `OpenNotePP` for CLSID `AF500E63-AF74-4243-ADAB-CD02535C60DF`. On this build that single registration appears in the modern first-level menu for **both** desktop and folder backgrounds. Registering `desktop10:DesktopBackground` in addition was tested and rejected: it produces two desktop commands grouped into an app-named secondary flyout.
- The sparse package's external location must also contain `NotePPContextMenu.dll` and its adjacent icon `notepp-menu.ico`. A package whose DLL existed only in the staged `WindowsApps` copy installed and registered without errors but was silently absent from the menu; adding the files to the external `app` directory fixed it.
- The public certificate is in `LocalMachine\TrustedPeople` and the private key stays in `CurrentUser\My`. Putting the public certificate only in `CurrentUser\TrustedPeople` failed package installation with `0x800B0109`; temporary Root-store copies used during diagnosis were removed, and the final install and menu checks passed with no note++ certificate in either Root store. `certutil -user -store TrustedPeople` does not list the certificate; PowerShell 7's `Cert:\CurrentUser` view merges machine certificates, so it is not evidence of a per-user copy. First-time trust import needs elevation; package registration itself is per-user.
- Real OS mouse right-click on a normal folder background and on the desktop both showed a notebook icon and “打开 note++” directly in the first-level compact Win11 menu, with no “显示更多选项” or secondary submenu. Clicking either entry brought the already-running `note++` window to the foreground with the same PID and start time (single-instance wake). Screenshots are kept only in the local ignored `artifacts/ui/` directory because the desktop capture contains personal wallpaper.
- Reinstall succeeded while a packaged `DllHost.exe` held the external DLL. `install.ps1 -Uninstall` exited 0 while a packaged surrogate held the DLL and removed the package, legacy registry entries, and external DLL/icon; it left a sentinel file in an unrelated `app\context-menu` directory untouched, and that sentinel directory was then removed manually. Reinstall restored the menu and both entries were exercised again.
- Uninstall safety checks were exercised negatively: passing the repository root, `.`, `context-menu`, its parent, an unrelated `artifacts` directory, or a nonexistent directory exited 1 before changing package, registry, or files; `-RemoveDeveloperCertificate` without `-Uninstall` also exited 1. The legitimate recorded install directory still uninstalled successfully. PowerShell Parser reported zero syntax errors.
- Not verified: cold start from a stopped note++ process. An existing user instance was intentionally left running; both invocations use the tested `Invoke → ShellExecuteW(app\notepp.exe)` path to wake it. There is also no automated regression test for Explorer rendering; the manifest shape is guarded by comments and the recorded real-UI procedure.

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
