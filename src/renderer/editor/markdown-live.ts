import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { StateEffect, StateField, type Range } from '@codemirror/state';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { tags } from '@lezer/highlight';

export interface VoiceGhost {
  pos: number;
  text: string;
}

export const setVoiceGhost = StateEffect.define<VoiceGhost | null>();

class GhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  eq(other: GhostWidget): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-voice-ghost';
    span.textContent = this.text;
    span.setAttribute('aria-hidden', 'true');
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export const voiceGhostField = StateField.define<VoiceGhost | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setVoiceGhost)) return effect.value;
    }
    // Any manual edit, caret move, or undo clears the stale provisional text.
    if (transaction.docChanged || transaction.selection) return null;
    return value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (ghost) => {
      if (!ghost || !ghost.text) return Decoration.none;
      return Decoration.set([
        Decoration.widget({
          widget: new GhostWidget(ghost.text),
          side: 1,
          ignoreEvent: true,
        }).range(ghost.pos),
      ]);
    }),
});

export const noteHighlightStyle = HighlightStyle.define([
  { tag: tags.strong, fontWeight: '700', color: '#1a1a1a' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through', color: '#8a8a8a' },
  { tag: tags.monospace, fontFamily: 'var(--font-mono)', color: '#3a3a3a' },
  { tag: tags.link, color: '#1a1a1a', textDecoration: 'underline', textUnderlineOffset: '3px' },
  { tag: [tags.url, tags.meta, tags.processingInstruction], color: '#8a8a8a' },
  { tag: tags.contentSeparator, color: '#c7c7c7' },
  { tag: tags.quote, color: '#515151' },
]);

const hiddenTreeNodes = new Set([
  'EmphasisMark',
  'CodeMark',
  'CodeInfo',
  'LinkMark',
  'URL',
  'StrikethroughMark',
]);

function buildMarkdownDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const ranges: Range<Decoration>[] = [];
  const firstLine = state.doc.lineAt(view.viewport.from).number;
  const lastLine = state.doc.lineAt(view.viewport.to).number;

  const lineIsActive = (from: number, to: number): boolean =>
    state.selection.ranges.some((range) => range.from <= to && range.to >= from);

  let inFence = false;
  for (let number = firstLine; number <= lastLine; number += 1) {
    const line = state.doc.line(number);
    const text = line.text;
    const active = lineIsActive(line.from, line.to);
    const fence = /^\s*(```+|~~~+)/.test(text);
    if (fence) {
      ranges.push(Decoration.line({ class: 'cm-md-code-line' }).range(line.from));
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      ranges.push(Decoration.line({ class: 'cm-md-code-line' }).range(line.from));
      continue;
    }

    const heading = /^(#{1,6})\s+/.exec(text);
    if (heading) {
      ranges.push(Decoration.line({ class: `cm-md-h${heading[1].length}` }).range(line.from));
      if (!active) {
        ranges.push(Decoration.replace({}).range(line.from, line.from + heading[0].length));
      }
      continue;
    }
    const quote = /^((?:>\s?)+)/.exec(text);
    if (quote) {
      ranges.push(Decoration.line({ class: 'cm-md-quote' }).range(line.from));
      if (!active) {
        ranges.push(Decoration.replace({}).range(line.from, line.from + quote[0].length));
      }
    }
  }

  const tree = syntaxTree(state);
  tree.iterate({
    from: view.viewport.from,
    to: view.viewport.to,
    enter(node) {
      if (!hiddenTreeNodes.has(node.name) || node.to <= node.from) return;
      const line = state.doc.lineAt(node.from);
      if (lineIsActive(line.from, line.to)) return;
      ranges.push(Decoration.replace({}).range(node.from, node.to));
    },
  });

  return Decoration.set(ranges, true);
}

export const markdownLivePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildMarkdownDecorations(view);
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = buildMarkdownDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

export const liveMarkdownExtensions = [syntaxHighlighting(noteHighlightStyle), markdownLivePreview];
