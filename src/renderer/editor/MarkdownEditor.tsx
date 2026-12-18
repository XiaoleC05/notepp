import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { joinDictation, tidyDictationText, type DictationJoinOptions } from '../../shared/dictation';
import {
  liveMarkdownExtensions,
  setVoiceGhost,
  voiceGhostField,
} from './markdown-live';

export interface MarkdownEditorHandle {
  insertDictation(raw: string, options?: DictationJoinOptions): boolean;
  resetDictation(): void;
  replaceMarkdown(text: string): boolean;
  setGhost(text: string | null): void;
  clearGhost(): void;
  focus(): void;
  getMarkdown(): string;
}

interface MarkdownEditorProps {
  initialDoc: string;
  onChange(next: string): void;
  autoFocus?: boolean;
}

// 极矮窗口预留最大 H1 光标高度。
const MIN_CENTER_INSET = 22;
// 多击选词期间不能先滚动，否则后续点击会落到别的行。
const POINTER_CENTER_DELAY_MS = 600;
// 居中跟随用缓出补间，避免整屏瞬移。
const CARET_SCROLL_MIN_MS = 180;
const CARET_SCROLL_MAX_MS = 240;
const CARET_SCROLL_MS_PER_PIXEL = 0.12;

const noteTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: 'transparent',
      color: 'var(--ink)',
      height: '100%',
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: 'var(--font-body)',
      fontSize: '17px',
      lineHeight: '1.62',
      letterSpacing: '-0.374px',
      overflowY: 'auto',
      overflowX: 'hidden',
      scrollbarWidth: 'none',
      overflowAnchor: 'none',
      overscrollBehavior: 'contain',
    },
    '.cm-scroller::-webkit-scrollbar': { display: 'none' },
    '.cm-content': {
      maxWidth: '560px',
      width: '100%',
      margin: '0 auto',
      padding: 'var(--editor-pad-top, 12px) 34px var(--editor-pad-bottom, 76px)',
      minHeight: '100%',
      caretColor: 'var(--accent)',
      fontVariantLigatures: 'none',
    },
    '.cm-line': { padding: '0' },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: 'var(--accent)',
      borderLeftWidth: '2px',
    },
    '.cm-selectionBackground': {
      backgroundColor: 'rgba(0, 102, 204, 0.16) !important',
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
      backgroundColor: 'rgba(0, 102, 204, 0.16) !important',
    },
    '.cm-placeholder': {
      color: 'var(--placeholder)',
      fontStyle: 'normal',
      pointerEvents: 'none',
    },
    '.cm-voice-ghost': {
      color: 'var(--ghost)',
      borderBottom: '1px dotted #7a7a7a',
      whiteSpace: 'pre-wrap',
    },
  },
  { dark: false },
);

const contentAttributes = EditorView.contentAttributes.of({
  spellcheck: 'false',
  autocapitalize: 'off',
  autocorrect: 'off',
  'aria-label': '笔记正文',
  'aria-multiline': 'true',
});

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(
  function MarkdownEditor({ initialDoc, onChange, autoFocus = true }, ref) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const dictationRef = useRef<{ from: number; to: number; text: string } | null>(null);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    useImperativeHandle(
      ref,
      () => ({
        insertDictation(raw: string, options?: DictationJoinOptions): boolean {
          const view = viewRef.current;
          if (!view) return false;
          const text = tidyDictationText(raw);
          if (!text) return false;
          const selection = view.state.selection.main;
          const session = dictationRef.current;
          const continues =
            session !== null &&
            selection.empty &&
            selection.from === session.to &&
            view.state.doc.sliceString(session.from, session.to) === session.text;
          let from = selection.from;
          let to = selection.to;
          let insertion = text;
          if (continues && session) {
            from = session.from;
            to = session.to;
            // 只改本次听写已落下的整段；重写前已校验文本与光标仍在段尾。
            insertion = joinDictation(session.text, text, options);
            if (insertion === session.text) return false;
          } else if (selection.empty) {
            const previous = view.state.doc.sliceString(Math.max(0, selection.from - 2), selection.from).slice(-1);
            if (
              previous &&
              !/\s/.test(previous) &&
              /^[A-Za-z0-9]/.test(insertion) &&
              (/[A-Za-z0-9]/.test(previous) || /[.!?,;:]/.test(previous))
            ) {
              insertion = ` ${insertion}`;
            }
          }
          view.dispatch({
            changes: { from, to, insert: insertion },
            selection: { anchor: from + insertion.length },
            effects: setVoiceGhost.of(null),
            scrollIntoView: true,
            userEvent: 'input',
          });
          dictationRef.current = { from, to: from + insertion.length, text: insertion };
          view.focus();
          return true;
        },
        resetDictation(): void {
          dictationRef.current = null;
        },
        replaceMarkdown(text: string): boolean {
          const view = viewRef.current;
          if (!view) return false;
          const current = view.state.doc.toString();
          if (current !== text) {
            dictationRef.current = null;
            view.dispatch({
              changes: { from: 0, to: current.length, insert: text },
              selection: { anchor: text.length },
              effects: setVoiceGhost.of(null),
              userEvent: 'input',
            });
          }
          return true;
        },
        setGhost(text: string | null): void {
          const view = viewRef.current;
          if (!view) return;
          const clean = (text ?? '').trim();
          const position = Math.min(view.state.selection.main.head, view.state.doc.length);
          view.dispatch({
            effects: setVoiceGhost.of(clean ? { pos: position, text: clean } : null),
          });
        },
        clearGhost(): void {
          const view = viewRef.current;
          if (!view) return;
          if (view.state.field(voiceGhostField)) {
            view.dispatch({ effects: setVoiceGhost.of(null) });
          }
        },
        focus(): void {
          viewRef.current?.focus();
        },
        getMarkdown(): string {
          return viewRef.current?.state.doc.toString() ?? initialDoc;
        },
      }),
      [initialDoc],
    );

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;

      let mode: 'editing' | 'browsing' = 'browsing';
      let pointerSelecting = false;
      let touchScrolling = false;
      let firstFocus = true;
      let pointerEndTimer: number | undefined;
      let pendingWheelDelta = 0;
      let wheelFrame: number | undefined;
      let recenterFrame: number | undefined;
      let recenterAnimate = true;
      let centerFrame: number | undefined;
      let centerTween: {
        from: number;
        to: number;
        startedAt: number;
        duration: number;
      } | null = null;

      // 改居中留白会先改变内容坐标；同步补偿滚动，让当前阅读位置先保持不动，再交给补间滑向光标。
      const applyPaddingAnchored = (view: EditorView, apply: () => void): void => {
        const scroller = view.scrollDOM;
        const scrollTop = scroller.scrollTop;
        const before = parseFloat(getComputedStyle(view.contentDOM).paddingTop) || 0;
        apply();
        const after = parseFloat(getComputedStyle(view.contentDOM).paddingTop) || 0;
        // 先记下改样式前的 scrollTop：去掉底部留白时浏览器会先把 scrollTop 夹到新上限。
        if (Math.abs(after - before) > 0.01) scroller.scrollTop = Math.max(0, scrollTop + after - before);
      };

      const syncCenterPadding = (view: EditorView): number => {
        const scroller = view.scrollDOM;
        const height = scroller.clientHeight;
        if (height <= 0) return 0;
        const windowCenter = window.innerHeight / 2 - scroller.getBoundingClientRect().top;
        const target = Math.min(height, Math.max(MIN_CENTER_INSET, windowCenter));
        applyPaddingAnchored(view, () => {
          host.style.setProperty('--editor-pad-top', `${target}px`);
          host.style.setProperty('--editor-pad-bottom', `${height - target}px`);
        });
        return target;
      };

      const prefersReducedMotion = (): boolean =>
        typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      const cancelCaretScroll = (): void => {
        if (centerFrame !== undefined) {
          cancelAnimationFrame(centerFrame);
          centerFrame = undefined;
        }
        centerTween = null;
      };

      const caretScrollTop = (view: EditorView, head: number, target: number): number | null => {
        const scroller = view.scrollDOM;
        const coords = view.coordsAtPos(head, 1);
        if (!coords) return null;
        const desired = scroller.getBoundingClientRect().top + target;
        const current = (coords.top + coords.bottom) / 2;
        const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        return Math.min(max, Math.max(0, scroller.scrollTop + current - desired));
      };

      const startCaretScroll = (scroller: HTMLElement, from: number, to: number): void => {
        if (centerFrame !== undefined) cancelAnimationFrame(centerFrame);
        const duration = Math.min(
          CARET_SCROLL_MAX_MS,
          CARET_SCROLL_MIN_MS + Math.abs(to - from) * CARET_SCROLL_MS_PER_PIXEL,
        );
        centerTween = { from, to, startedAt: performance.now(), duration };
        const step = (now: number): void => {
          centerFrame = undefined;
          const tween = centerTween;
          if (!tween) return;
          const progress = Math.min(1, Math.max(0, (now - tween.startedAt) / tween.duration));
          const eased = 1 - Math.pow(1 - progress, 3);
          scroller.scrollTop = tween.from + (tween.to - tween.from) * eased;
          if (progress < 1) {
            centerFrame = requestAnimationFrame(step);
          } else {
            scroller.scrollTop = tween.to;
            centerTween = null;
          }
        };
        centerFrame = requestAnimationFrame(step);
      };

      const centerCaret = (view: EditorView, target: number, animate = true): void => {
        const scroller = view.scrollDOM;
        const { head } = view.state.selection.main;
        const destination = caretScrollTop(view, head, target);
        if (destination === null) {
          cancelCaretScroll();
          const lineHeight = view.lineBlockAt(head).height;
          view.dispatch({
            effects: EditorView.scrollIntoView(head, {
              y: 'start',
              yMargin: Math.max(0, target - lineHeight / 2),
            }),
          });
          const snapped = caretScrollTop(view, head, target);
          if (snapped !== null) scroller.scrollTop = snapped;
          return;
        }
        const distance = destination - scroller.scrollTop;
        if (!animate || prefersReducedMotion() || Math.abs(distance) <= 0.5) {
          cancelCaretScroll();
          if (Math.abs(distance) > 0.01) scroller.scrollTop = destination;
          return;
        }
        // 同一目标的滞后校正不重启补间，避免缓动被拆成两段。
        if (centerTween && Math.abs(destination - centerTween.to) <= 0.75) return;
        startCaretScroll(scroller, scroller.scrollTop, destination);
      };

      const scheduleRecenter = (view: EditorView, animate = true): void => {
        if (recenterFrame !== undefined) cancelAnimationFrame(recenterFrame);
        recenterAnimate = animate;
        view.requestMeasure();
        recenterFrame = requestAnimationFrame(() => {
          recenterFrame = requestAnimationFrame(() => {
            recenterFrame = undefined;
            if (mode !== 'editing') return;
            const target = syncCenterPadding(view);
            if (target > 0) centerCaret(view, target, recenterAnimate);
          });
        });
      };

      const cancelPointerCenter = (): void => {
        if (pointerEndTimer === undefined) return;
        window.clearTimeout(pointerEndTimer);
        pointerEndTimer = undefined;
      };

      const enterEditing = (view: EditorView, animate = true): void => {
        cancelPointerCenter();
        firstFocus = false;
        mode = 'editing';
        host.dataset.scrollMode = mode;
        const target = syncCenterPadding(view);
        if (target > 0) {
          centerCaret(view, target, animate);
          scheduleRecenter(view, animate);
        }
      };

      const enterBrowsing = (view: EditorView): void => {
        cancelCaretScroll();
        if (mode === 'browsing') return;
        mode = 'browsing';
        host.dataset.scrollMode = mode;
        applyPaddingAnchored(view, () => {
          host.style.removeProperty('--editor-pad-top');
          host.style.removeProperty('--editor-pad-bottom');
        });
      };

      const state = EditorState.create({
        doc: initialDoc,
        extensions: [
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          markdown({ base: markdownLanguage }),
          EditorView.lineWrapping,
          EditorState.tabSize.of(2),
          placeholder('此刻，想记下什么？'),
          contentAttributes,
          noteTheme,
          voiceGhostField,
          ...liveMarkdownExtensions,
          // 编辑与键盘浏览的居中由补间接管，阻止原生瞬时滚动；仅拖选时放行原生滚动。
          EditorView.scrollHandler.of(
            (targetView) => targetView === viewRef.current && (mode === 'editing' || !pointerSelecting),
          ),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
            if (!update.docChanged && !update.selectionSet) return;
            if (!update.view.hasFocus || pointerSelecting) return;
            if (
              update.transactions.length > 0 &&
              update.transactions.every((tr) => tr.isUserEvent('select.pointer'))
            ) {
              return;
            }
            enterEditing(update.view);
          }),
        ],
      });
      const view = new EditorView({ state, parent: host });
      viewRef.current = view;

      const onFocus = (): void => {
        if (pointerSelecting || touchScrolling) return;
        // 初次打开直接落位；之后的聚焦才播放跟随动画。
        enterEditing(view, !firstFocus);
      };
      const onBlur = (): void => {
        cancelPointerCenter();
        enterBrowsing(view);
      };
      const flushWheel = (): void => {
        wheelFrame = undefined;
        const delta = pendingWheelDelta;
        pendingWheelDelta = 0;
        if (delta !== 0) view.scrollDOM.scrollTop += delta;
      };
      const onWheel = (event: WheelEvent): void => {
        cancelPointerCenter();
        if (event.deltaY === 0) return;
        cancelCaretScroll();
        if (mode !== 'editing' && wheelFrame === undefined) return;
        event.preventDefault();
        const unit =
          event.deltaMode === 1
            ? view.defaultLineHeight
            : event.deltaMode === 2
              ? view.scrollDOM.clientHeight
              : 1;
        pendingWheelDelta += event.deltaY * unit;
        if (mode === 'editing') {
          enterBrowsing(view);
          view.requestMeasure();
        }
        if (wheelFrame === undefined) {
          wheelFrame = requestAnimationFrame(() => {
            wheelFrame = requestAnimationFrame(flushWheel);
          });
        }
      };
      const onPointerDown = (event: PointerEvent): void => {
        if (event.button !== 0) return;
        cancelCaretScroll();
        pointerSelecting = true;
        touchScrolling = false;
        cancelPointerCenter();
      };
      const onPointerUp = (): void => {
        if (!pointerSelecting) return;
        pointerSelecting = false;
        if (touchScrolling) {
          touchScrolling = false;
          return;
        }
        cancelPointerCenter();
        pointerEndTimer = window.setTimeout(() => {
          pointerEndTimer = undefined;
          if (view.hasFocus && !pointerSelecting && !touchScrolling) enterEditing(view);
        }, POINTER_CENTER_DELAY_MS);
      };
      const onPointerCancel = (): void => {
        pointerSelecting = false;
        touchScrolling = false;
      };
      const onTouchStart = (): void => {
        touchScrolling = false;
      };
      const onTouchMove = (): void => {
        if (touchScrolling) return;
        touchScrolling = true;
        enterBrowsing(view);
      };

      view.contentDOM.addEventListener('focus', onFocus);
      view.contentDOM.addEventListener('blur', onBlur);
      view.scrollDOM.addEventListener('wheel', onWheel, { passive: false });
      view.scrollDOM.addEventListener('touchstart', onTouchStart, { passive: true });
      view.scrollDOM.addEventListener('touchmove', onTouchMove, { passive: true });
      view.scrollDOM.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('pointerup', onPointerUp, true);
      window.addEventListener('pointercancel', onPointerCancel, true);

      const resizeObserver = new ResizeObserver(() => {
        if (mode !== 'editing') return;
        const target = syncCenterPadding(view);
        if (target > 0) {
          centerCaret(view, target, false);
          scheduleRecenter(view, false);
        }
      });
      resizeObserver.observe(view.scrollDOM);

      const end = view.state.doc.length;
      if (end > 0) view.dispatch({ selection: { anchor: end } });
      if (autoFocus) {
        view.focus();
        if (host.dataset.scrollMode !== 'editing') enterEditing(view, false);
      }
      return () => {
        resizeObserver.disconnect();
        cancelCaretScroll();
        if (pointerEndTimer !== undefined) window.clearTimeout(pointerEndTimer);
        if (wheelFrame !== undefined) window.cancelAnimationFrame(wheelFrame);
        if (recenterFrame !== undefined) window.cancelAnimationFrame(recenterFrame);
        view.contentDOM.removeEventListener('focus', onFocus);
        view.contentDOM.removeEventListener('blur', onBlur);
        view.scrollDOM.removeEventListener('wheel', onWheel);
        view.scrollDOM.removeEventListener('touchstart', onTouchStart);
        view.scrollDOM.removeEventListener('touchmove', onTouchMove);
        view.scrollDOM.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointerup', onPointerUp, true);
        window.removeEventListener('pointercancel', onPointerCancel, true);
        view.destroy();
        viewRef.current = null;
      };
    }, []);

    return <div className="editor-host" data-scroll-mode="browsing" ref={hostRef} />;
  },
);
