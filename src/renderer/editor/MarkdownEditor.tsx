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
import {
  liveMarkdownExtensions,
  setVoiceGhost,
  voiceGhostField,
} from './markdown-live';

export interface MarkdownEditorHandle {
  insertDictation(raw: string): boolean;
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
      fontSize: '18.5px',
      lineHeight: '1.78',
      overflowY: 'auto',
      overflowX: 'hidden',
      scrollbarWidth: 'none',
      overscrollBehavior: 'contain',
    },
    '.cm-scroller::-webkit-scrollbar': { display: 'none' },
    '.cm-content': {
      maxWidth: '560px',
      width: '100%',
      margin: '0 auto',
      padding: '12px 34px 26px',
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
      backgroundColor: '#DDE6FB !important',
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
      backgroundColor: '#DDE6FB !important',
    },
    '.cm-placeholder': {
      color: 'var(--placeholder)',
      fontStyle: 'normal',
      pointerEvents: 'none',
    },
    '.cm-voice-ghost': {
      color: 'var(--ghost)',
      borderBottom: '1px dotted #BDB7AB',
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
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    useImperativeHandle(
      ref,
      () => ({
        insertDictation(raw: string): boolean {
          const view = viewRef.current;
          if (!view) return false;
          const text = raw.trim();
          if (!text) return false;
          const selection = view.state.selection.main;
          let insertion = text;
          if (selection.empty) {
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
            changes: { from: selection.from, to: selection.to, insert: insertion },
            selection: { anchor: selection.from + insertion.length },
            effects: setVoiceGhost.of(null),
            scrollIntoView: true,
            userEvent: 'input',
          });
          view.focus();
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
      if (!hostRef.current) return;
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
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
        ],
      });
      const view = new EditorView({ state, parent: hostRef.current });
      viewRef.current = view;
      const end = view.state.doc.length;
      if (end > 0) {
        view.dispatch({ selection: { anchor: end }, scrollIntoView: true });
      }
      if (autoFocus) view.focus();
      return () => {
        view.destroy();
        viewRef.current = null;
      };
    }, []);

    return <div className="editor-host" ref={hostRef} />;
  },
);
