# Verification summary

本项目的本地验收于 2026-12-17 至 2026-12-18 在 Windows 11 x64（Intel Core i7-14700KF、NVIDIA GeForce RTX 4070 SUPER 12 GB、32 GB RAM、100% 显示缩放）上完成。下面是测试结论；原始测试脚本都在 `tests/`，公开仓库不包含本机日志、安装产物或模型二进制。

## Checks

| Check | Result | How to reproduce |
| --- | --- | --- |
| TypeScript strict check | Pass | `npm run typecheck` |
| Unit and integration tests | 56 / 56 | `npm test` |
| Core Electron E2E | 31 / 31 | `npm run test:e2e` |
| Title-input Electron E2E | 7 / 7 | `npm run test:title` |
| History note management Electron E2E | 14 / 14 | `npm run test:manage` |
| Clear body/title and undo Electron E2E | 8 / 8 | `npm run test:clear` |
| Real OS mouse window test | 5 / 5 | `npm run test:os-window` after `npm run build` |
| Voice E2E with fake microphone | 6 / 6 | `npm run test:voice` (needs local ASR runtime below) |
| Voice smoothing over real IPC events | 6 / 6 | `npm run test:voice-smooth` (no ASR runtime needed) |
| Long-run speech soak | 120 / 120 requests, 119.2 audio minutes | `npm run test:soak` (needs local ASR runtime + audio) |
| Packaged and installed smoke | Pass | `npm run test:packaged` after building/installing |
| Path config | Pass | `npm test`, then the installed-path check described in the README |
| Win11 modern context-menu command | Pass on Windows 11 26H2 (26300.10251) | `context-menu/install.ps1`, real desktop/folder right-click and uninstall/reinstall; details under “Desktop context menu” |

The core E2E covers: autosave and frontmatter timestamps, the topbar's labelled order and 32 × 32 minimize/close buttons at the right edge, clicking minimize reaching the native Windows taskbar minimized state (`isMinimized=true`, `visible=false`) and restoring the same 720 × 640 bounds, the custom close button flushing a typed marker still inside the autosave debounce and exiting with code 0, the bottom-right save button flushing a typed marker before the autosave debounce and confirming saved without rewriting an already clean file, a blocked write turning the button into a retryable error while keeping the edit pending and succeeding on retry, blank drafts disabling explicit save, a full-workspace editor, caret locked to the window midpoint while typing on the first, moved and last lines, frame-sampled eased recentering for an arrow-key line move, a 1,910 px jump across the note, and Enter revealing a new line (each passes through intermediate monotonic frames, never overshoots, and settles within 1 px of the window midpoint), zero viewport drift while typing a sentence on the new line, a wheel gesture interrupting an in-flight glide without rebound or delayed recentering, wheel browsing up and down across the whole window without half-line clipping, the final line clearing the bottom controls, clicking a lower-half reading line to resume centred typing, double-clicking a lower-half word 460 ms apart to select it before recentering, wheel input after a reading click cancelling the pending recenter, a wrapped active line staying centred, centred column, copy-exact Markdown, history drawer with day groups and title/date-only rows, body search, settings persistence, MD/TXT/PDF/DOCX export, blank-note exclusion, full-workspace layout with centred typing and clear bottom reading at 1000 × 800 and 400 × 300, a complete H1 caret at the 400 × 240 minimum expanded height, plus a relaunch at 660 × 560, native always-on-top, collapse to a 224 × 40 bar, restore, relaunch bou... (line truncated to 2000 chars)

The history note management E2E covers: edit/delete icons revealed on hover and keyboard focus, Edit opening the chosen note with focus in the body, saving both body and title edits, inline confirmation focus, cancel/Esc leaving files untouched, confirming deletion of an older note while the current note stays open, confirming deletion of the current note falling back to the most recent remaining note, typing into the old editor and sending late IPC edits right after the file is unlinked without resurrecting the deleted note, a failed disk deletion showing the error while keeping the note searchable and focus on confirmation, deleting the last note leaving an empty draft with no file behind after debounce and relaunch, writing a new note afterwards, and a 380 px-wide layout for both normal rows and the inline confirmation without overlap. Unit tests cover permanent file removal, pending debounce cleanup, structured flush results reporting a failed write while keeping the note dirty and succeeding on retry, failed unlink keeping the note searchable, rejecting invalid ids, and ignoring late change/title edits for a removed id while other notes stay editable.

The same 7 title checks also passed against the installed `app\notepp.exe` copy: set `NOTEPP_TITLE_EXE` to that executable before running `node tests/e2e/title.mjs`. The normal profile stayed untouched because the test uses an isolated temporary data directory.

The real-mouse test uses Windows pointer input for: top-bar drag (+50, +30 px), right-edge resize (+65 px), bottom-edge resize (+45 px), inward resize below the threshold to collapse, and click-to-restore of the last expanded bounds.

The packaged and installed smoke checks launch the built executable, load the bundled 0.6B model through the embedded Python, perform a Chinese voice-to-note dictation, save, and export Markdown.

## Offline speech

The shipped model is **Qwen3-ASR-0.6B Q8_0**, run locally through `transcribe.cpp 0.6.0` and the native CUDA 12 provider. Microphone audio is kept in memory; normal pauses stay inside one utterance so the model can punctuate by sentence context. A segment is finalized after about 6 s of silence, when the user stops the microphone, or at the 120 s audio cap.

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


### 2026-12-18 feature checks

- **Clear body/title (f81ae3e, #5):** `npm run test:clear` passed 8/8 on a real Electron window: clear body only (title stays), toast undo restores the exact previous body, editor Ctrl+Z also restores it, clear title only (body stays; title clear control disappears while empty), undo restores the exact title, geometry puts the title clear button at the right edge of the title row and the body clear button in the bottom-right dock, and clearing both fields persists across relaunch with the appropriate disabled/hidden controls. `npm run typecheck`, unit tests, title E2E 7/7 and the core E2E also passed on that revision.
- **Save indicator (aae68c4, #6):** the visible `.save-orb` and its `save-breathe`/`save-settle` animations are gone; the core E2E asserts no such element and no running brand animation after saving, while `.brand[data-save-state]` and the sr-only live region still report saving/saved. Core E2E 30/30 passed on that revision.
- **Centered caret handoff (68ec6d7, #7):** the frame-sampled core E2E clicks a lower-half reading line and records that line's bounding box every rAF. Before the fix the line jumped 193px in one frame when padding changed (385.44→578.44px); after the fix the handoff jump is 0px with +193px scroll compensation, largest frame step 3px, travel −63px, 40 intermediate frames, and it settles at caret center 320.3 (window midpoint 320). Typing directly after wheel-browsing also hands off with 0px jump and a 3px max frame step. Core E2E 31/31 passed on that revision.
- **Dictation smoothing (dd387cf, #8):** unit tests are 56/56 (17 new dictation cases). `npm run test:voice-smooth` passes 6/6 by injecting `voice:event` messages over the real Electron IPC channel: a 500ms pause merges a period into a comma, a 1100ms pause before 如果 keeps the period, a strong connective (并且) bridges a 900ms pause, manual typing invalidates the anchor without touching earlier punctuation, restarting a recording begins a new session, standalone 嗯 is removed, and the final text is written to disk exactly. At dd387cf the real Qwen3-ASR CUDA voice run passed 5/5 and committed `今天下午三点开会，请提前准备好项目进度报告。` (was `今天下午三点开会。请提前准备好项目进度报告。`) and `请把这份报告在 Friday 下午三点之前发给我，并且抄送 design team 和 marketing 的同事。` (was `发给我。并且抄送…`). The pause-handling follow-up below supersedes the underlying segmentation.
- **Longer local voice probes:** `zh_dictation.wav` (24.7s) produced the same punctuation as its source text after smoothing; `zh_long.wav` (72.8s) exposed an over-merge at 500–600ms pauses and drove the final rule (long pause protects the sentence boundary unless a strong connective follows; short trailing clauses still join). The final run kept the complete clauses as separate sentences and only turned the remaining short tail/comma seams into commas.
- **Pause-robust whole-utterance recognition (9480257, #9):** the root cause of the screenshot's `agent的。回答后面。总会跟，五个。快捷消息。` fragmentation was the 500ms silence hangover: every natural pause became a separate ASR request whose result ended with a period. Whole-clip probes showed Qwen3-ASR places commas correctly when it sees the whole utterance. The finalizer now waits for about 6s of silence, a user stop, or the 120s cap (`max-audio-ms=120000`; previously 28s), so pauses remain inside one utterance and the model supplies sentence-level punctuation. Partial ghost previews stay active (request interval scales after 22s of audio so long previews do not crowd the serialized worker); the anchor/join smoothing remains only as a fallback for real boundaries (>=6s silence or 120s cap).
- **Follow-up real ASR checks:** `npm run test:voice` now passes 6/6 with three real Qwen3-ASR CUDA clips. `zh_daily` emits exactly one final and commits `今天下午三点开会，请提前准备好项目进度报告。`; `mixed_meeting` emits one final with `发给我，并且抄送 design team 和 marketing 的同事。`; a 25s `zh_dictation` clip with internal 500–1100ms pauses (padded with trailing silence for the fake microphone) emits one final and matches its source punctuation exactly (86 chars). A local 73s `zh_long` probe also returns one coherent transcript within 80s (single-shot execution about 0.9s on the RTX 4070 SUPER). Earlier 28s chunking split “每一项” across chunks as `每，一项`; the 120s cap removes that seam for these clips.
- **Verification after #9:** `npm run typecheck` passes; unit 56/56; `npm run test:voice-smooth` 6/6; real-model `npm run test:voice` 6/6.
- **Native always-on-top rerun note:** an intermediate voice rerun on this desktop aborted at the existing always-on-top assertion because `BrowserWindow.setAlwaysOnTop(true)` reported false even in a minimal Electron window. The condition cleared later the same day; the standard `node tests/e2e/run.mjs` passed 31/31 again after the brand-logo change, including all earlier frame-sampled handoff checks.
- **Brand logo (ed4ea1c, #10):** replaced the old black n + blue dot with a cobalt gradient squircle holding a white folded note and a cut-out plus. `resources/icon.svg` and the inline `LogoGlyph` use the same geometry; `LogoGlyph` generates sanitized `useId()` gradient/mask ids so the topbar and compact-bar instances do not collide. `scripts/generate-icons.mjs` regenerated `icon.png` (512), `icon-256.png`, `tray.png` (64), `tray-32.png` (32) and a 7-entry PNG-compressed `icon.ico` (16/24/32/48/64/128/256). The core E2E (31/31, recovered native state) asserts the gradient tile, paper gradient, plus mask, absence of the old glyph/circle, and six unique inline SVG ids across header + compact bar; typecheck, unit 56/56, clear 8/8 and voice-smooth 6/6 passed; docs screenshots (writing/history/settings/compact-bar/PDF) were refreshed.

- **Unified Apple-style light theme (2f75f3b, #11):** replaced the warm-paper palette with Apple-like light system tokens (#f5f5f7 canvas, #1d1d1f ink, #0071e3 accent, #ff3b30 recording/destructive), SF-style font stacks, translucent hairline materials, frosted top bar/history drawer/popovers/compact bar, floating glass capsule docks with circular icon buttons, Apple-like segmented control, pill search field and delete confirms, dark HUD toast/error surfaces, and synced CodeMirror selection/ghost/Markdown highlight colors plus native window background. Verification for this CSS/theme-only change was intentionally scoped (no full suite, per user request): typecheck and build passed; a real Electron visual smoke captured 8 states (empty, main, history, settings, export menu, undo toast, compact bar, final) with no page errors and no horizontal overflow; targeted clear E2E passed 8/8 to confirm title/dock geometry; docs screenshots were refreshed. Earlier functional test results above remain unchanged (no behaviour code was changed).

- **Monochrome black/white/gray restyle (6955fd6, #12):** kept the Apple-like glass/capsule structure but replaced the whole palette with neutral grayscale tokens (#f5f5f5 canvas, #1a1a1a ink/muted/placeholder grays, pure-neutral materials and hairlines; black save/focus/recording/destructive states and gray selection/undo HUD). The brand mark is now a flat black squircle with a near-white folded note, cut-out plus and neutral gray fold (no gradients). CodeMirror/Markdown highlight colors and PDF/DOCX export styles also moved to grayscale. Scoped verification (no full suite): typecheck and build passed; the real Electron visual smoke covered 8 states with zero page errors and no horizontal overflow; a source color audit found zero chromatic literals in `src/` or `resources/icon.svg`; the installed exe was checked. The pinned shortcut icon path was switched to a fresh `app/notepp-logo-mono.ico`, the Windows icon cache rebuilt (Explorer restart), and a taskbar capture confirmed the running button now shows the black-white note-plus icon. Docs screenshots were refreshed.

## Coverage limits

- Accuracy was measured on only seven synthetic SAPI clips (about 206 s total), not on real meetings, noise, accents, or multiple speakers.
- Automated voice tests use Chromium's fake microphone device. They exercise `getUserMedia → AudioContext → IPC → VAD → CUDA worker → editor → autosave`, but not a physical microphone or room acoustics.
- The long-run soak sends 120 × 59.61 s clips through the resident worker sequentially; it is not two hours of real-time microphone recording. The real-time VAD path is covered by the short voice E2E runs.
- PDF output was generated by Chromium's `printToPDF` and inspected with PyMuPDF (selectable Chinese text, embedded fonts, timestamps, rendered sample). DOCX output was checked as OOXML and opened with python-docx; Microsoft Word or LibreOffice visual comparison was not available on this machine.
- Tray menu creation and hide/show paths were tested programmatically; physical clicking of the notification-area icon was not automated.
- The installer is unsigned; Windows SmartScreen may show an “Unknown publisher” warning.
- Voice smoothing is heuristic, not semantic rewriting: it uses the measured pause, the length of the trailing clause and a connective word list. Within a recording, pauses under 6s stay inside the utterance and are no longer treated as sentence ends; the text heuristics apply only to real boundaries (>=6s silence, stop, or the 120s cap). Unusual phrasing or a very long monologue can still keep a pause period or join a comma imperfectly; question/exclamation marks are never changed and content words are not rewritten. `test:voice-smooth` injects real voice IPC events without loading the model; `test:voice` is the separate model-in-the-loop check.
- Only Windows 11 x64 was tested. Without a supported CUDA device the voice worker reports a clear error instead of silently falling back to CPU.

## Screenshots

| Writing | History |
| --- | --- |
| ![Writing](images/writing.png) | ![History](images/history.png) |

| Settings | Compact bar |
| --- | --- |
| ![Settings](images/settings.png) | ![Compact bar](images/compact-bar.png) |

PDF sample: [images/pdf-export.png](images/pdf-export.png).