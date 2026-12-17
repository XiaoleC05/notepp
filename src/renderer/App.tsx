import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type {
  ExportFormat,
  Note,
  NoteSummary,
  ResizeDirection,
  Settings,
  VoiceStatusEvent,
} from '../shared/types';
import { EXPORT_FORMATS } from '../shared/types';
import { formatDuration, formatGroupLabel, formatMinute, localDayKey } from '../shared/time';
import { displayTitle } from '../shared/title';
import type { VoiceBusEvent, WindowRuntimeState } from '../shared/api';
import { MarkdownEditor, type MarkdownEditorHandle } from './editor/MarkdownEditor';
import {
  AlertIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  EraserIcon,
  ExportIcon,
  HistoryIcon,
  LogoGlyph,
  MicIcon,
  MinimizeIcon,
  PlusIcon,
  SaveIcon,
  SearchIcon,
  SettingsIcon,
  TrashIcon,
} from './components/Icons';
import { startMicCapture, type MicCaptureHandle } from './lib/mic';

interface Draft {
  id: string;
  meta: NoteSummary | null;
  title: string;
  content: string;
}

interface HistoryGroup {
  key: string;
  label: string;
  items: NoteSummary[];
}

type EditorPhase = 'idle' | 'leaving' | 'entering';
type ExportFeedback = 'idle' | 'done' | 'error' | 'empty';
type SaveFeedback = 'idle' | 'saving' | 'saved' | 'error';
type ClearNotice = { kind: 'content' | 'title'; previous: string; noteId: string };

const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function newNoteId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function emptyDraft(): Draft {
  return { id: newNoteId(), meta: null, title: '', content: '' };
}

function draftFromNote(note: Note): Draft {
  return {
    id: note.id,
    meta: { id: note.id, title: displayTitle(note.title, note.content), createdAt: note.createdAt, updatedAt: note.updatedAt },
    title: note.title,
    content: note.content,
  };
}

function groupHistory(items: NoteSummary[], now: Date): HistoryGroup[] {
  const groups: HistoryGroup[] = [];
  for (const item of items) {
    const key = localDayKey(item.updatedAt);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: formatGroupLabel(key, now), items: [item] });
  }
  return groups;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? '未知错误');
}

function focusNoteAction(id: string, action: 'edit' | 'delete'): void {
  requestAnimationFrame(() => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>(`button[data-note-action="${action}"]`))
      .find((element) => element.dataset.noteId === id);
    button?.focus();
  });
}

function focusConfirmDelete(): void {
  requestAnimationFrame(() => {
    document.querySelector<HTMLButtonElement>('.note-delete-confirm .note-confirm-delete')?.focus();
  });
}

function useWindowDrag(onClick?: () => void | Promise<void>) {
  const gesture = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    dragging: boolean;
  } | null>(null);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, a, [data-no-drag]')) return;
    gesture.current = {
      pointerId: event.pointerId,
      startX: event.screenX,
      startY: event.screenY,
      dragging: false,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail for synthetic test events; normal pointer input still works.
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const dx = event.screenX - active.startX;
    const dy = event.screenY - active.startY;
    if (!active.dragging && Math.hypot(dx, dy) >= 4) {
      active.dragging = true;
      window.notepp.window.dragStart();
    }
    if (active.dragging) window.notepp.window.dragMove(dx, dy);
  };

  const finish = (event: ReactPointerEvent<HTMLElement>) => {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    gesture.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Capture may already have been released by the OS.
    }
    if (active.dragging) {
      window.notepp.window.dragEnd();
    } else if (onClick) {
      void onClick();
    }
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: finish,
    onPointerCancel: finish,
  };
}

const RESIZE_DIRECTIONS: ResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

function ResizeHandle({ direction }: { direction: ResizeDirection }) {
  const gesture = useRef<{ pointerId: number; startX: number; startY: number } | null>(null);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    gesture.current = {
      pointerId: event.pointerId,
      startX: event.screenX,
      startY: event.screenY,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic events may not support capture.
    }
    window.notepp.window.resizeStart(direction);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    event.preventDefault();
    window.notepp.window.resizeMove(event.screenX - active.startX, event.screenY - active.startY);
  };

  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    gesture.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Capture may already be gone.
    }
    window.notepp.window.resizeEnd();
  };

  return (
    <div
      className={`resize-handle resize-${direction}`}
      data-direction={direction}
      aria-hidden="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}

function ResizeHandles() {
  return (
    <>
      {RESIZE_DIRECTIONS.map((direction) => (
        <ResizeHandle key={direction} direction={direction} />
      ))}
    </>
  );
}

function CompactBar({
  title,
  onRestore,
  onContextMenu,
}: {
  title: string;
  onRestore(): void | Promise<void>;
  onContextMenu(event: ReactMouseEvent<HTMLDivElement>): void;
}) {
  const drag = useWindowDrag(onRestore);
  const displayTitle = title.length > 18 ? `${Array.from(title).slice(0, 18).join('')}…` : title;
  return (
    <div
      className="compact-bar"
      role="button"
      tabIndex={0}
      aria-label={`note++ 软件条：${displayTitle}，点击恢复窗口`}
      title="点击恢复窗口，拖动可移动"
      onContextMenu={onContextMenu}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          void onRestore();
        }
      }}
      {...drag}
    >
      <LogoGlyph size={19} />
      <span className="compact-title">{displayTitle}</span>
    </div>
  );
}

export default function App() {
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const [editorKey, setEditorKey] = useState(0);
  const [editorPhase, setEditorPhase] = useState<EditorPhase>('idle');
  const [booting, setBooting] = useState(true);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveFeedback, setSaveFeedback] = useState<SaveFeedback>('idle');
  const [clearNotice, setClearNotice] = useState<ClearNotice | null>(null);
  const [overlay, setOverlay] = useState<'history' | 'settings' | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [settings, setSettings] = useState<Settings>({ defaultExportFormat: 'md' });
  const [historyItems, setHistoryItems] = useState<NoteSummary[]>([]);
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyRevision, setHistoryRevision] = useState(0);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<ExportFeedback>('idle');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [windowState, setWindowState] = useState<WindowRuntimeState>(() => window.notepp.window.initialState);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatusEvent>({ status: 'loading' });
  const [micActive, setMicActive] = useState(false);
  const [micPreparing, setMicPreparing] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [voiceSeconds, setVoiceSeconds] = useState(0);

  const editorRef = useRef<MarkdownEditorHandle | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const errorTimerRef = useRef<number | null>(null);
  const savedTimerRef = useRef<number | null>(null);
  const saveFeedbackTimerRef = useRef<number | null>(null);
  const savingNowRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);
  const exportTimerRef = useRef<number | null>(null);
  const changeSeqRef = useRef(0);
  const searchSeqRef = useRef(0);
  const transitioningRef = useRef(false);
  const pendingFocusRef = useRef<'title' | 'editor' | null>(null);
  const focusSearchRef = useRef(false);
  const exportingRef = useRef(false);
  const copiedRef = useRef(false);
  const captureRef = useRef<MicCaptureHandle | null>(null);
  const voiceReadyRef = useRef(false);
  const micActiveRef = useRef(false);
  const voiceStartAtRef = useRef(0);
  const voiceIdleWaitersRef = useRef<Array<() => void>>([]);
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  const pendingDeleteIdRef = useRef(pendingDeleteId);
  pendingDeleteIdRef.current = pendingDeleteId;
  const deletingRef = useRef(false);
  const deletingIdRef = useRef<string | null>(null);
  const exportMenuOpenRef = useRef(exportMenuOpen);
  exportMenuOpenRef.current = exportMenuOpen;

  const notifyError = useCallback((message: string) => {
    setErrorBanner(message);
    if (errorTimerRef.current) window.clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => setErrorBanner(null), 5200);
  }, []);

  const clearSaveFeedback = useCallback(() => {
    if (saveFeedbackTimerRef.current) {
      window.clearTimeout(saveFeedbackTimerRef.current);
      saveFeedbackTimerRef.current = null;
    }
    setSaveFeedback('idle');
  }, []);

  const exportRef = useRef<(format?: ExportFormat) => Promise<void>>(async () => undefined);
  const stopVoiceRef = useRef<() => Promise<void>>(async () => undefined);

  const resolveVoiceIdle = useCallback(() => {
    const waiters = voiceIdleWaitersRef.current;
    voiceIdleWaitersRef.current = [];
    for (const resolve of waiters) resolve();
  }, []);

  const waitForVoiceIdle = useCallback((timeoutMs: number): Promise<void> => {
    return new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(done, timeoutMs);
      voiceIdleWaitersRef.current.push(done);
    });
  }, []);

  const subscribe = useCallback((unsubscribe: unknown) => {
    return () => {
      if (typeof unsubscribe === 'function') {
        try {
          (unsubscribe as () => void)();
        } catch {
          // Listener removal is best-effort during teardown.
        }
      }
    };
  }, []);

  // Initial data and all main-process subscriptions live for the page lifetime.
  useEffect(() => {
    let disposed = false;
    const cleanups: Array<() => void> = [];

    cleanups.push(subscribe(window.notepp.window.onState((next) => {
      if (disposed) return;
      setWindowState(next);
      if (next.compact && (micActiveRef.current || captureRef.current)) {
        voiceReadyRef.current = false;
        micActiveRef.current = false;
        setMicActive(false);
        setMicLevel(0);
        const capture = captureRef.current;
        captureRef.current = null;
        if (capture) {
          void capture.stop().finally(() => {
            void window.notepp.voice.stop().catch(() => undefined);
          });
        }
      }
    })));

    cleanups.push(subscribe(window.notepp.settings.onChanged((next) => {
      if (!disposed) setSettings(next);
    })));

    cleanups.push(subscribe(window.notepp.notes.onSaved((ids) => {
      if (disposed) return;
      if (ids.includes(draftRef.current.id)) {
        setSaveState('saved');
        if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
        savedTimerRef.current = window.setTimeout(() => {
          setSaveState((state) => (state === 'saved' ? 'idle' : state));
        }, 1200);
      }
    })));

    cleanups.push(subscribe(window.notepp.notes.onSaveError((message) => {
      if (disposed) return;
      setSaveState('error');
      notifyError(message);
    })));

    cleanups.push(subscribe(window.notepp.exporter.onCommand((command) => {
      if (disposed) return;
      if (command === 'export-current') void exportRef.current();
      else if (command === 'stop-voice') void stopVoiceRef.current();
      else if (command === 'focus-editor') editorRef.current?.focus();
    })));

    cleanups.push(subscribe(window.notepp.voice.onEvent((event: VoiceBusEvent) => {
      if (disposed) return;
      if (event.type === 'status') {
        const next: VoiceStatusEvent = { status: event.status, message: event.message };
        setVoiceStatus(next);
        if (event.status === 'idle') {
          micActiveRef.current = false;
          setMicActive(false);
          setVoiceSeconds(0);
          setMicLevel(0);
          editorRef.current?.clearGhost();
          editorRef.current?.resetDictation();
          resolveVoiceIdle();
        } else if (event.status === 'error') {
          micActiveRef.current = false;
          setMicActive(false);
          setMicLevel(0);
          const capture = captureRef.current;
          captureRef.current = null;
          if (capture) void capture.stop().catch(() => undefined);
          voiceReadyRef.current = false;
          if (event.message) notifyError(event.message);
          editorRef.current?.clearGhost();
          editorRef.current?.resetDictation();
          resolveVoiceIdle();
        } else if (event.status === 'recording') {
          editorRef.current?.resetDictation();
        }
      } else if (event.type === 'partial') {
        if (event.text.trim()) editorRef.current?.setGhost(event.text.trim());
        else editorRef.current?.clearGhost();
      } else if (event.type === 'final') {
        editorRef.current?.clearGhost();
        if (event.text.trim()) editorRef.current?.insertDictation(event.text, { pauseMs: event.pauseMs });
      }
    })));

    void (async () => {
      try {
        const [initialSettings, list, initialVoice] = await Promise.all([
          window.notepp.settings.get(),
          window.notepp.notes.list(),
          window.notepp.voice.getState().catch(
            (): VoiceStatusEvent => ({ status: 'error', message: '离线语音引擎不可用' }),
          ),
        ]);
        if (disposed) return;
        setSettings(initialSettings);
        setVoiceStatus(initialVoice);
        let nextDraft = emptyDraft();
        if (list.length > 0) {
          const note = await window.notepp.notes.get(list[0].id);
          if (note) nextDraft = draftFromNote(note);
        } else {
          pendingFocusRef.current = 'title';
        }
        if (disposed) return;
        draftRef.current = nextDraft;
        setDraft(nextDraft);
      } catch (error) {
        if (!disposed) notifyError(`读取本地笔记失败：${errorMessage(error)}`);
      } finally {
        if (!disposed) setBooting(false);
      }
    })();

    const clockTimer = window.setInterval(() => setNowTick(Date.now()), 30_000);
    cleanups.push(() => window.clearInterval(clockTimer));

    return () => {
      disposed = true;
      for (const cleanup of cleanups) cleanup();
      if (errorTimerRef.current) window.clearTimeout(errorTimerRef.current);
      if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
      if (saveFeedbackTimerRef.current) window.clearTimeout(saveFeedbackTimerRef.current);
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
      if (exportTimerRef.current) window.clearTimeout(exportTimerRef.current);
      resolveVoiceIdle();
    };
  }, [notifyError, resolveVoiceIdle, subscribe]);

  // Search runs against the main-process index; a sequence guard drops stale responses.
  useEffect(() => {
    if (overlay !== 'history' || windowState.compact) return;
    let cancelled = false;
    const sequence = ++searchSeqRef.current;
    void window.notepp.notes.search(historyQuery).then((items) => {
      if (!cancelled && sequence === searchSeqRef.current) setHistoryItems(items);
    }).catch((error) => {
      if (!cancelled) notifyError(`搜索失败：${errorMessage(error)}`);
    });
    if (focusSearchRef.current) {
      focusSearchRef.current = false;
      const timer = window.setTimeout(() => searchInputRef.current?.focus(), 80);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }
    return () => {
      cancelled = true;
    };
  }, [overlay, historyQuery, historyRevision, windowState.compact, notifyError]);

  // Focus only after the confirmation button is re-enabled by the commit.
  useEffect(() => {
    if (pendingDeleteId !== null && deletingId === null) focusConfirmDelete();
  }, [pendingDeleteId, deletingId]);

  // Voice duration ticks only while the microphone is open.
  useEffect(() => {
    if (!micActive) return;
    const timer = window.setInterval(() => {
      setVoiceSeconds((Date.now() - voiceStartAtRef.current) / 1000);
    }, 250);
    return () => window.clearInterval(timer);
  }, [micActive]);

  useEffect(() => {
    if (!clearNotice) return;
    const timer = window.setTimeout(() => setClearNotice(null), 8000);
    return () => window.clearTimeout(timer);
  }, [clearNotice]);

  const closePanels = useCallback((focusEditor = false) => {
    setOverlay(null);
    setExportMenuOpen(false);
    setPendingDeleteId(null);
    if (focusEditor) requestAnimationFrame(() => editorRef.current?.focus());
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (exportMenuOpenRef.current) {
        setExportMenuOpen(false);
        editorRef.current?.focus();
      } else if (overlayRef.current) {
        const confirmingId = pendingDeleteIdRef.current;
        if (overlayRef.current === 'history' && confirmingId) {
          if (deletingRef.current) return;
          setPendingDeleteId(null);
          focusNoteAction(confirmingId, 'delete');
          return;
        }
        setOverlay(null);
        editorRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleContentChange = useCallback((next: string) => {
    const previous = draftRef.current;
    if (previous.content === next) return;
    setClearNotice((notice) => (notice?.kind === 'content' ? null : notice));
    const id = previous.id;
    // The old editor can emit one last change while a delete is awaiting disk/transition.
    if (deletingRef.current && deletingIdRef.current === id) return;
    draftRef.current = { ...previous, content: next };
    setDraft((current) => (current.id === id ? { ...current, content: next } : current));
    clearSaveFeedback();
    setSaveState('saving');
    const sequence = ++changeSeqRef.current;
    void window.notepp.notes.change(id, next).then((result) => {
      if (sequence !== changeSeqRef.current) return;
      if (draftRef.current.id !== id) return;
      if (result.summary) {
        setDraft((current) => (current.id === id ? { ...current, meta: result.summary } : current));
      } else {
        setDraft((current) => (current.id === id ? { ...current, meta: null } : current));
      }
    }).catch((error) => {
      setSaveState('error');
      notifyError(`保存失败：${errorMessage(error)}`);
    });
  }, [clearSaveFeedback, notifyError]);

  const handleTitleChange = useCallback((next: string) => {
    const previous = draftRef.current;
    if (previous.title === next) return;
    setClearNotice((notice) => (notice?.kind === 'title' ? null : notice));
    const id = previous.id;
    if (deletingRef.current && deletingIdRef.current === id) return;
    draftRef.current = { ...previous, title: next };
    setDraft((current) => (current.id === id ? { ...current, title: next } : current));
    clearSaveFeedback();
    setSaveState('saving');
    const sequence = ++changeSeqRef.current;
    void window.notepp.notes.setTitle(id, next).then((result) => {
      if (sequence !== changeSeqRef.current) return;
      if (draftRef.current.id !== id) return;
      setDraft((current) => (current.id === id ? { ...current, meta: result.summary } : current));
    }).catch((error) => {
      setSaveState('error');
      notifyError(`保存标题失败：${errorMessage(error)}`);
    });
  }, [clearSaveFeedback, notifyError]);

  const handleClearContent = useCallback(() => {
    const current = draftRef.current;
    if (current.content.length === 0) return;
    const previous = current.content;
    if (!editorRef.current?.replaceMarkdown('')) return;
    editorRef.current.focus();
    setClearNotice({ kind: 'content', previous, noteId: current.id });
  }, []);

  const handleClearTitle = useCallback(() => {
    const current = draftRef.current;
    if (current.title.length === 0) return;
    const previous = current.title;
    handleTitleChange('');
    setClearNotice({ kind: 'title', previous, noteId: current.id });
    requestAnimationFrame(() => {
      const input = titleInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(0, 0);
    });
  }, [handleTitleChange]);

  const handleUndoClear = useCallback(() => {
    const notice = clearNotice;
    if (!notice) return;
    setClearNotice(null);
    if (draftRef.current.id !== notice.noteId) return;
    if (notice.kind === 'content') {
      if (editorRef.current?.replaceMarkdown(notice.previous)) editorRef.current.focus();
      return;
    }
    handleTitleChange(notice.previous);
    requestAnimationFrame(() => {
      const input = titleInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }, [clearNotice, handleTitleChange]);

  useEffect(() => {
    if (booting) return;
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    const frame = requestAnimationFrame(() => {
      if (target === 'title') titleInputRef.current?.focus();
      else editorRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [editorKey, booting]);

  const transitionTo = useCallback(async (builder: () => Draft): Promise<boolean> => {
    if (transitioningRef.current) return false;
    transitioningRef.current = true;
    try {
      await window.notepp.notes.flush();
      setClearNotice(null);
      setOverlay(null);
      setExportMenuOpen(false);
      setPendingDeleteId(null);
      if (!prefersReducedMotion()) {
        setEditorPhase('leaving');
        await delay(95);
      }
      const next = builder();
      draftRef.current = next;
      setDraft(next);
      setEditorKey((value) => value + 1);
      clearSaveFeedback();
      setSaveState('idle');
      setEditorPhase('entering');
      window.setTimeout(() => setEditorPhase((phase) => (phase === 'entering' ? 'idle' : phase)), 250);
      return true;
    } catch (error) {
      setEditorPhase('idle');
      notifyError(`切换笔记失败：${errorMessage(error)}`);
      return false;
    } finally {
      transitioningRef.current = false;
    }
  }, [clearSaveFeedback, notifyError]);

  const handleNewNote = useCallback(async () => {
    if (transitioningRef.current) return;
    if (micActiveRef.current || captureRef.current || voiceStatus.status === 'finishing') {
      await stopVoiceRef.current();
      await waitForVoiceIdle(1800);
    }
    pendingFocusRef.current = 'title';
    await transitionTo(() => emptyDraft());
  }, [transitionTo, voiceStatus.status, waitForVoiceIdle]);

  const openHistory = useCallback(() => {
    setExportMenuOpen(false);
    setPendingDeleteId(null);
    if (overlay === 'history') {
      setOverlay(null);
      editorRef.current?.focus();
      return;
    }
    setHistoryQuery('');
    setHistoryItems([]);
    focusSearchRef.current = true;
    setOverlay('history');
  }, [overlay]);

  const openSettings = useCallback(() => {
    setExportMenuOpen(false);
    setPendingDeleteId(null);
    if (overlay === 'settings') {
      setOverlay(null);
      editorRef.current?.focus();
      return;
    }
    setOverlay('settings');
  }, [overlay]);

  const openNote = useCallback(async (id: string, focusEditor = false) => {
    if (transitioningRef.current) return;
    if (id === draftRef.current.id) {
      setOverlay(null);
      setPendingDeleteId(null);
      if (focusEditor) pendingFocusRef.current = 'editor';
      requestAnimationFrame(() => editorRef.current?.focus());
      return;
    }
    try {
      if (micActiveRef.current || captureRef.current || voiceStatus.status === 'finishing') {
        await stopVoiceRef.current();
        await waitForVoiceIdle(1800);
      }
      const note = await window.notepp.notes.get(id);
      if (!note) {
        notifyError('这则笔记已不存在');
        return;
      }
      const next = draftFromNote(note);
      pendingFocusRef.current = focusEditor ? 'editor' : null;
      await transitionTo(() => next);
    } catch (error) {
      notifyError(`打开笔记失败：${errorMessage(error)}`);
    }
  }, [notifyError, transitionTo, voiceStatus.status, waitForVoiceIdle]);

  const requestDelete = useCallback((id: string) => {
    if (deletingRef.current) return;
    setPendingDeleteId(id);
  }, []);

  const cancelDelete = useCallback(() => {
    if (deletingRef.current) return;
    const id = pendingDeleteIdRef.current;
    setPendingDeleteId(null);
    if (id) focusNoteAction(id, 'delete');
  }, []);

  const handleDeleteNote = useCallback(async (item: NoteSummary) => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    const id = item.id;
    deletingIdRef.current = id;
    setDeletingId(id);
    try {
      const isCurrent = draftRef.current.id === id;
      let nextDraft: Draft | null = null;
      if (isCurrent) {
        if (micActiveRef.current || captureRef.current || voiceStatus.status === 'finishing') {
          await stopVoiceRef.current();
          await waitForVoiceIdle(1800);
        }
        const remaining = await window.notepp.notes.list();
        const fallback = remaining.find((entry) => entry.id !== id);
        const fallbackNote = fallback ? await window.notepp.notes.get(fallback.id) : null;
        nextDraft = fallbackNote ? draftFromNote(fallbackNote) : emptyDraft();
      }
      const removed = await window.notepp.notes.remove(id);
      setPendingDeleteId(null);
      setHistoryItems((current) => current.filter((entry) => entry.id !== id));
      setHistoryRevision((value) => value + 1);
      if (isCurrent && nextDraft) {
        if (removed) changeSeqRef.current += 1;
        const next = nextDraft;
        pendingFocusRef.current = next.meta ? null : 'title';
        await transitionTo(() => next);
      } else if (removed) {
        searchInputRef.current?.focus();
      }
    } catch (error) {
      notifyError(`删除失败：${errorMessage(error)}`);
    } finally {
      deletingRef.current = false;
      deletingIdRef.current = null;
      setDeletingId(null);
    }
  }, [notifyError, transitionTo, voiceStatus.status, waitForVoiceIdle]);

  const changeDefaultFormat = useCallback(async (format: ExportFormat) => {
    const previous = settings;
    setSettings((current) => ({ ...current, defaultExportFormat: format }));
    try {
      const saved = await window.notepp.settings.setDefaultExportFormat(format);
      setSettings(saved);
    } catch (error) {
      setSettings(previous);
      notifyError(`保存格式设置失败：${errorMessage(error)}`);
    }
  }, [notifyError, settings]);

  const runExport = useCallback(async (format?: ExportFormat) => {
    if (exportingRef.current) return;
    setExportMenuOpen(false);
    const current = draftRef.current;
    if (!current.meta || (current.title.trim().length === 0 && current.content.trim().length === 0)) {
      setExportFeedback('empty');
      if (exportTimerRef.current) window.clearTimeout(exportTimerRef.current);
      exportTimerRef.current = window.setTimeout(() => setExportFeedback('idle'), 1000);
      return;
    }
    exportingRef.current = true;
    setExporting(true);
    setExportFeedback('idle');
    try {
      const result = await window.notepp.exporter.exportNote(current.id, format);
      if (!result.canceled) {
        setExportFeedback('done');
        if (exportTimerRef.current) window.clearTimeout(exportTimerRef.current);
        exportTimerRef.current = window.setTimeout(() => setExportFeedback('idle'), 1300);
      }
    } catch (error) {
      setExportFeedback('error');
      notifyError(`导出失败：${errorMessage(error)}`);
      if (exportTimerRef.current) window.clearTimeout(exportTimerRef.current);
      exportTimerRef.current = window.setTimeout(() => setExportFeedback('idle'), 2600);
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  }, [notifyError]);
  exportRef.current = runExport;

  const handleCopy = useCallback(async () => {
    if (copiedRef.current) return;
    copiedRef.current = true;
    try {
      await window.notepp.clipboard.writeText(draftRef.current.content);
      setCopied(true);
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copiedRef.current = false;
      }, 820);
    } catch (error) {
      copiedRef.current = false;
      notifyError(`复制失败：${errorMessage(error)}`);
    }
  }, [notifyError]);

  const handleSave = useCallback(async () => {
    if (savingNowRef.current) return;
    const current = draftRef.current;
    if (!current.meta) return;
    savingNowRef.current = true;
    const sequence = changeSeqRef.current;
    if (saveFeedbackTimerRef.current) {
      window.clearTimeout(saveFeedbackTimerRef.current);
      saveFeedbackTimerRef.current = null;
    }
    setSaveFeedback('saving');
    try {
      const result = await window.notepp.notes.flush();
      if (draftRef.current.id !== current.id) return;
      if (result.failed.length > 0) {
        if (changeSeqRef.current === sequence) setSaveFeedback('error');
        return;
      }
      if (changeSeqRef.current !== sequence) return;
      setErrorBanner((message) => (message?.startsWith('保存失败：') ? null : message));
      setSaveFeedback('saved');
      saveFeedbackTimerRef.current = window.setTimeout(() => {
        saveFeedbackTimerRef.current = null;
        setSaveFeedback((state) => (state === 'saved' ? 'idle' : state));
      }, 1400);
    } catch (error) {
      if (draftRef.current.id === current.id) {
        setSaveFeedback('error');
        notifyError(`保存失败：${errorMessage(error)}`);
      }
    } finally {
      savingNowRef.current = false;
    }
  }, [notifyError]);

  const stopVoice = useCallback(async () => {
    const capture = captureRef.current;
    if (!capture && !micActiveRef.current) return;
    // Capture the tail of the last syllable before closing the device.
    await delay(160);
    voiceReadyRef.current = false;
    micActiveRef.current = false;
    setMicActive(false);
    setMicLevel(0);
    captureRef.current = null;
    if (capture) {
      try {
        await capture.stop();
      } catch {
        // Device removal can make stop reject after tracks have already ended.
      }
    }
    try {
      await window.notepp.voice.stop();
    } catch (error) {
      notifyError(`结束听写失败：${errorMessage(error)}`);
      resolveVoiceIdle();
    }
  }, [notifyError, resolveVoiceIdle]);
  stopVoiceRef.current = stopVoice;

  const startVoice = useCallback(async () => {
    if (micPreparing || micActiveRef.current || voiceStatus.status === 'finishing') return;
    if (voiceStatus.status === 'error') {
      notifyError(voiceStatus.message || '离线语音引擎不可用');
      return;
    }
    setMicPreparing(true);
    try {
      voiceReadyRef.current = false;
      const capture = await startMicCapture({
        onChunk: (chunk) => {
          if (voiceReadyRef.current) window.notepp.voice.pushAudio(chunk);
        },
        onLevel: (level) => setMicLevel(level),
      });
      captureRef.current = capture;
      const initial = await window.notepp.voice.start();
      setVoiceStatus(initial);
      if (initial.status === 'error') {
        throw new Error(initial.message || '离线语音引擎启动失败');
      }
      voiceReadyRef.current = true;
      micActiveRef.current = true;
      setMicActive(true);
      voiceStartAtRef.current = Date.now();
      setVoiceSeconds(0);
      editorRef.current?.resetDictation();
    } catch (error) {
      voiceReadyRef.current = false;
      micActiveRef.current = false;
      setMicActive(false);
      setMicLevel(0);
      const capture = captureRef.current;
      captureRef.current = null;
      if (capture) void capture.stop().catch(() => undefined);
      try {
        await window.notepp.voice.stop();
      } catch {
        // No active session to stop.
      }
      notifyError(`无法开始听写：${errorMessage(error)}`);
    } finally {
      setMicPreparing(false);
    }
  }, [micPreparing, notifyError, voiceStatus]);

  const handleMicClick = useCallback(() => {
    if (micActiveRef.current || micActive || voiceStatus.status === 'recording') {
      void stopVoiceRef.current();
    } else {
      void startVoice();
    }
  }, [micActive, startVoice, voiceStatus.status]);

  const handleTopbarContext = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, a, [data-no-drag]')) return;
    event.preventDefault();
    event.stopPropagation();
    window.notepp.window.showContextMenu();
  }, []);

  const handleCompactContext = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    window.notepp.window.showContextMenu();
  }, []);

  const handleRestoreCompact = useCallback(async () => {
    const state = await window.notepp.window.restoreCompact();
    setWindowState(state);
    window.setTimeout(() => editorRef.current?.focus(), 80);
  }, []);

  const topbarDrag = useWindowDrag();
  const groupedHistory = useMemo(() => groupHistory(historyItems, new Date(nowTick)), [historyItems, nowTick]);
  const compactTitle = draft.meta?.title ?? (draft.title.trim() || draft.content.trim() ? '未命名笔记' : 'note++');

  const micRecording = micActive || voiceStatus.status === 'recording';
  const micFinishing = voiceStatus.status === 'finishing' && !micActive;
  const micDisabled = micPreparing || voiceStatus.status === 'loading' || voiceStatus.status === 'error' || micFinishing;
  const hasExportableNote = !!draft.meta && (draft.title.trim().length > 0 || draft.content.trim().length > 0);
  const saveTitle = !draft.meta
    ? '空白草稿没有可保存的内容'
    : saveFeedback === 'saving'
      ? '正在保存到本机…'
      : saveFeedback === 'saved'
        ? '已保存到本机'
        : saveFeedback === 'error'
          ? '保存失败，点击重试'
          : '立即保存到本机';
  const exportTitle = exporting
    ? '正在导出…'
    : exportFeedback === 'done'
      ? '已导出'
      : !hasExportableNote
        ? '先写点什么，再导出'
        : `按 ${settings.defaultExportFormat.toUpperCase()} 导出当前笔记 · 右键选择其他格式`;
  const historyTitle = draft.meta
    ? `历史笔记\n创建：${formatMinute(draft.meta.createdAt)}\n最后修改：${formatMinute(draft.meta.updatedAt)}`
    : '历史笔记';

  return (
    <>
      {windowState.compact && (
        <div className="compact-root">
          <CompactBar
            title={compactTitle}
            onRestore={handleRestoreCompact}
            onContextMenu={handleCompactContext}
          />
        </div>
      )}
      <div
        className="app-shell"
        data-compact={windowState.compact ? 'true' : 'false'}
        style={{ display: windowState.compact ? 'none' : 'grid' }}
      >
      <header
        className="topbar"
        onContextMenu={handleTopbarContext}
        {...topbarDrag}
      >
        <div className="brand" aria-label="note++" data-save-state={saveState}>
          <LogoGlyph size={23} />
          <span className="brand-word">note++</span>
          <span className="sr-only" aria-live="polite">
            {saveState === 'saving' ? '正在保存' : saveState === 'saved' ? '已保存' : ''}
          </span>
        </div>

        <div className="topbar-actions" data-no-drag>
          <button
            type="button"
            className={`icon-button export-button feedback-${exportFeedback} ${exporting ? 'is-busy' : ''}`}
            aria-label="导出当前笔记"
            title={exportTitle}
            onClick={() => void runExport()}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setOverlay(null);
              setExportMenuOpen((open) => !open);
            }}
          >
            {exporting ? (
              <span className="button-spinner" aria-hidden="true" />
            ) : exportFeedback === 'done' ? (
              <CheckIcon />
            ) : (
              <ExportIcon />
            )}
          </button>
          <button
            type="button"
            className={`icon-button ${overlay === 'history' ? 'is-active' : ''}`}
            aria-label="历史笔记"
            aria-expanded={overlay === 'history'}
            title={historyTitle}
            onClick={openHistory}
          >
            <HistoryIcon />
          </button>
          <button
            type="button"
            className={`icon-button ${overlay === 'settings' ? 'is-active' : ''}`}
            aria-label="设置"
            aria-expanded={overlay === 'settings'}
            title="设置"
            onClick={openSettings}
          >
            <SettingsIcon />
          </button>
          <span className="topbar-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-button window-button"
            aria-label="最小化窗口"
            title="最小化到任务栏"
            onClick={() => void window.notepp.window.minimize()}
          >
            <MinimizeIcon />
          </button>
          <button
            type="button"
            className="icon-button window-button window-close-button"
            aria-label="关闭窗口"
            title="保存并关闭 note++"
            onClick={() => window.notepp.window.close()}
          >
            <CloseIcon size={16} />
          </button>
        </div>
      </header>

      {(overlay || exportMenuOpen) && (
        <div
          className="dismiss-layer"
          aria-hidden="true"
          onMouseDown={() => closePanels(true)}
        />
      )}

      <main className="workspace" aria-label="笔记">
        <div className="editor-viewport">
          <div className={`editor-stage phase-${editorPhase}`}>
            {!booting && (
              <>
                <div className="title-row">
                  <input
                    ref={titleInputRef}
                    className="title-input"
                    type="text"
                    value={draft.title}
                    onChange={(event) => handleTitleChange(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        editorRef.current?.focus();
                      }
                    }}
                    placeholder="添加标题…"
                    aria-label="笔记标题"
                    maxLength={120}
                    spellCheck={false}
                    autoComplete="off"
                  />
                  {draft.title.length > 0 && (
                    <button
                      type="button"
                      className="title-clear"
                      aria-label="清空标题"
                      title="清空标题（保留正文）"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={handleClearTitle}
                    >
                      <EraserIcon size={16} />
                    </button>
                  )}
                </div>
                <MarkdownEditor
                  key={editorKey}
                  ref={editorRef}
                  initialDoc={draft.content}
                  onChange={handleContentChange}
                  autoFocus={!overlay && !exportMenuOpen && !windowState.compact}
                />
              </>
            )}
          </div>
        </div>

        <div className="bottom-dock">
          <div className="dock-left">
            <button
              type="button"
              className="bottom-button"
              aria-label="新建笔记"
              title="新建笔记"
              onClick={() => void handleNewNote()}
            >
              <PlusIcon />
            </button>
            <button
              type="button"
              className={`bottom-button mic-control ${micRecording ? 'recording' : ''} ${micFinishing ? 'finishing' : ''}`}
              aria-label={micRecording ? '结束语音听写' : '开始语音听写'}
              aria-pressed={micRecording}
              title={
                voiceStatus.status === 'error'
                  ? voiceStatus.message || '离线语音引擎不可用'
                  : micRecording
                    ? '再次点击结束听写'
                    : micDisabled
                      ? '正在准备离线语音…'
                      : '点击开始离线听写'
              }
              disabled={micDisabled}
              onClick={handleMicClick}
            >
              {micRecording || micFinishing ? (
                <>
                  <span className="waveform" aria-hidden="true">
                    {[0.38, 0.7, 1, 0.66, 0.42].map((amplitude, index) => (
                      <i
                        key={index}
                        style={{
                          height: `${Math.round(4 + Math.max(0.1, Math.min(1, micLevel)) * 16 * amplitude)}px`,
                        }}
                      />
                    ))}
                  </span>
                  <span className="mic-time">{formatDuration(voiceSeconds)}</span>
                </>
              ) : micPreparing || voiceStatus.status === 'loading' ? (
                <span className="button-spinner" aria-hidden="true" />
              ) : (
                <MicIcon />
              )}
            </button>
          </div>

          <div className="dock-right">
            <button
              type="button"
              className="bottom-button clear-content-button"
              aria-label="清空正文"
              title="清空正文（保留标题）"
              disabled={draft.content.length === 0}
              onClick={handleClearContent}
            >
              <EraserIcon />
            </button>
            <button
              type="button"
              className={`bottom-button save-button is-${saveFeedback}`}
              aria-label="保存笔记"
              aria-busy={saveFeedback === 'saving'}
              title={saveTitle}
              disabled={!draft.meta || saveFeedback === 'saving'}
              data-save-feedback={saveFeedback}
              onClick={() => void handleSave()}
            >
              {saveFeedback === 'saving' ? (
                <span className="button-spinner" aria-hidden="true" />
              ) : saveFeedback === 'saved' ? (
                <CheckIcon />
              ) : saveFeedback === 'error' ? (
                <AlertIcon size={19} />
              ) : (
                <SaveIcon />
              )}
            </button>
            <button
              type="button"
              className={`bottom-button copy-button ${copied ? 'is-copied' : ''}`}
              aria-label="复制 Markdown 原稿"
              title={copied ? '已复制 Markdown 原稿' : '复制 Markdown 原稿'}
              onClick={() => void handleCopy()}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </button>
          </div>
        </div>
      </main>

      {exportMenuOpen && (
        <div className="export-menu floating-panel" role="menu" aria-label="选择本次导出格式">
          <p className="floating-eyebrow">导出为</p>
          {EXPORT_FORMATS.map((format) => (
            <button
              key={format}
              type="button"
              role="menuitem"
              className={`format-row ${settings.defaultExportFormat === format ? 'is-default' : ''}`}
              onClick={() => void runExport(format)}
            >
              <span className="format-extension">{format}</span>
              <span className="format-name">
                {format === 'md' ? 'Markdown' : format === 'txt' ? '纯文本' : format === 'pdf' ? 'PDF 文档' : 'Word 文档'}
              </span>
              <span className="format-default-flag">{settings.defaultExportFormat === format ? '默认' : ''}</span>
            </button>
          ))}
          <p className="floating-note">只改变这一次，默认格式仍在设置里。</p>
        </div>
      )}

      <aside
        className={`history-drawer ${overlay === 'history' ? 'open' : ''}`}
        role="dialog"
        aria-label="历史笔记"
        aria-hidden={overlay !== 'history'}
      >
        <div className="history-inner">
          <div className="search-row">
            <SearchIcon className="search-icon" />
            <input
              ref={searchInputRef}
              className="search-input"
              type="text"
              value={historyQuery}
              onChange={(event) => {
                setHistoryQuery(event.target.value);
                setPendingDeleteId(null);
              }}
              placeholder="搜索笔记"
              aria-label="搜索笔记"
              spellCheck={false}
              autoComplete="off"
            />
            {historyQuery && (
              <button
                type="button"
                className="search-clear"
                aria-label="清空搜索"
                onClick={() => {
                  setHistoryQuery('');
                  setPendingDeleteId(null);
                  searchInputRef.current?.focus();
                }}
              >
                <CloseIcon />
              </button>
            )}
          </div>

          <div className="history-scroll" data-testid="history-scroll">
            {groupedHistory.length === 0 ? (
              <div className="history-empty">
                {historyQuery.trim() ? '没有找到相符的笔记' : '还没有笔记，写下第一行吧。'}
              </div>
            ) : (
              groupedHistory.map((group) => (
                <section className="day-group" key={group.key} aria-label={group.label}>
                  <div className="day-label">
                    <span>{group.label}</span>
                  </div>
                  <div className="day-notes">
                    {group.items.map((item) => {
                      const isCurrent = item.id === draft.id;
                      const confirming = pendingDeleteId === item.id;
                      const deleting = deletingId === item.id;
                      return (
                        <div key={item.id} className={`note-entry ${isCurrent ? 'is-current' : ''} ${confirming ? 'is-confirming' : ''}`}>
                          {confirming ? (
                            <div className="note-delete-confirm" role="group" aria-label={`删除「${item.title}」`}>
                              <span className="note-delete-question">删除「{item.title}」？</span>
                              <span className="note-delete-actions">
                                <button
                                  type="button"
                                  className="note-confirm-delete"
                                  disabled={deleting}
                                  onClick={() => void handleDeleteNote(item)}
                                >
                                  {deleting ? '正在删除…' : '确认删除'}
                                </button>
                                <button
                                  type="button"
                                  className="note-cancel-delete"
                                  disabled={deleting}
                                  onClick={cancelDelete}
                                >
                                  取消
                                </button>
                              </span>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                className={`note-row ${isCurrent ? 'is-current' : ''}`}
                                aria-current={isCurrent ? 'true' : undefined}
                                aria-label={`${item.title}，最后修改 ${formatMinute(item.updatedAt)}`}
                                onClick={() => void openNote(item.id)}
                              >
                                <span className="note-row-title">{item.title}</span>
                                <span className="note-row-dates">
                                  <span className="note-row-modified">{formatMinute(item.updatedAt)}</span>
                                  <span className="note-row-created">创建 {formatMinute(item.createdAt)}</span>
                                </span>
                              </button>
                              <div className="note-row-actions">
                                <button
                                  type="button"
                                  className="note-action note-edit-action"
                                  data-note-action="edit"
                                  data-note-id={item.id}
                                  aria-label={`编辑「${item.title}」`}
                                  title="编辑笔记"
                                  onClick={() => void openNote(item.id, true)}
                                >
                                  <EditIcon size={16} />
                                </button>
                                <button
                                  type="button"
                                  className="note-action note-delete-action"
                                  data-note-action="delete"
                                  data-note-id={item.id}
                                  aria-label={`删除「${item.title}」`}
                                  title="删除笔记"
                                  onClick={() => requestDelete(item.id)}
                                >
                                  <TrashIcon size={16} />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </div>
        </div>
      </aside>

      {overlay === 'settings' && (
        <aside className="settings-panel floating-panel" role="dialog" aria-label="设置">
          <p className="floating-eyebrow">默认导出格式</p>
          <div className="format-segments" role="radiogroup" aria-label="默认导出格式">
            {EXPORT_FORMATS.map((format) => {
              const active = settings.defaultExportFormat === format;
              return (
                <button
                  key={format}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`format-segment ${active ? 'is-selected' : ''}`}
                  onClick={() => void changeDefaultFormat(format)}
                >
                  {format}
                </button>
              );
            })}
          </div>
          <p className="floating-note">只影响导出。笔记始终以 Markdown 保存在本机。</p>
        </aside>
      )}

      {errorBanner && (
        <div className="error-pill" role="alert">
          <AlertIcon size={16} />
          <span>{errorBanner}</span>
          <button
            type="button"
            className="error-dismiss"
            aria-label="关闭提示"
            onClick={() => setErrorBanner(null)}
          >
            <CloseIcon size={13} />
          </button>
        </div>
      )}
      {clearNotice && (
        <div
          key={`${clearNotice.noteId}:${clearNotice.kind}`}
          className="undo-toast"
          role="status"
        >
          <span>{clearNotice.kind === 'content' ? '正文已清空' : '标题已清空'}</span>
          <button type="button" className="undo-action" onClick={handleUndoClear}>
            撤销
          </button>
          <button
            type="button"
            className="undo-dismiss"
            aria-label="关闭提示"
            onClick={() => setClearNotice(null)}
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}
      <ResizeHandles />
      </div>
    </>
  );
}
