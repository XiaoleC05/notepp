// Dictation cleanup for local ASR finals. Only punctuation/spacing and standalone fillers;
// content words are never rewritten.

export interface DictationJoinOptions {
  /** Measured silence between the previous spoken segment and this one. */
  pauseMs?: number;
}

// A pause at or above this keeps a proper sentence boundary unless a strong connective follows.
const LONG_PAUSE_MS = 900;
// The trailing clause after the last comma/period can still be completed when it is this short.
const SHORT_CLAUSE_UNITS = 12;

const HESITATION_ONLY = /(^|[，,、；;：:。！？!?\s])(?:嗯+|呃+|唔+|额+)(?=\s*(?:[，,、；;：:。！？!?]|$))/gu;
const LEADING_EDGE_PUNCTUATION = /^[，,、；;：:\s]+/u;
const ANY_END_PUNCT = /[\p{P}\p{S}\n]$/u;
const NEXT_LEADING_SOFT_PUNCT = /^[，,、；;：:。.\s]+/u;
const NEXT_LEADING_PUNCT = /^[，,、；;：:。！？.!?…\s]/u;
const CJK_CHAR = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/u;

// Pure connectives that continue the preceding clause even after a long think-pause.
const STRONG_CONTINUATION_START = new RegExp(
  '^(?:' +
    '除此之外|与此同时|另一方面|也就是说|换句话说|' +
    '并且|而且|但是|不过|可是|然而|然后|接着|随后|另外|此外|以及|或者|还是|' +
    '甚至|反过来|不然|否则|顺便|再者|' +
    '但|而|并|且|也|还|再|又' +
  ')',
  'u',
);
// These often open a fresh sentence (所以/因此/如果/当然……); they only bridge when no measured
// pause contradicts them and the trailing clause is not short.
const WEAK_CONTINUATION_START = new RegExp(
  '^(?:' +
    '总而言之|总的来说|简单来说|综上所述|总之|所以|因此|因而|于是|同时|还有|' +
    '尤其|特别是|尤其是|比如|例如|当然|事实上|实际上|结果|果然|可见|' +
    '首先|其次|最后|接下来|后来|之后|以后|当时|那时|这样|那样|这么|那么|' +
    '如果|假如|要是|因为|由于|虽然|尽管|即使|无论|不管|只要|只有|一旦|既然|为了|按照|根据|随着' +
  ')',
  'u',
);
const ENGLISH_STRONG_CONTINUATION = /^(?:and|but|then|however|though|although|yet|or|plus|still|instead|otherwise|meanwhile|moreover|furthermore|besides)\b/i;
const ENGLISH_WEAK_CONTINUATION = /^(?:actually|finally|next|when|if|while|which|that|who|so|because|also|therefore|thus)\b/i;

function stripStandaloneFillers(text: string): string {
  let result = text;
  let previous = '';
  while (result !== previous) {
    previous = result;
    result = result.replace(HESITATION_ONLY, '$1');
  }
  return result.replace(LEADING_EDGE_PUNCTUATION, '');
}

/** Normalizes whitespace/punctuation in one ASR final and drops standalone 嗯/呃/唔/额 fillers. */
export function tidyDictationText(raw: string): string {
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
  const tidied = stripStandaloneFillers(normalized)
    .replace(/ +([，。！？；：、])/g, '$1')
    .replace(/([，。！？；：、]) +/g, '$1')
    .replace(/([，,、；;：:])\1+/g, '$1')
    .replace(/。{2,}/g, '。')
    .replace(/！{2,}/g, '！')
    .replace(/？{2,}/g, '？');
  return /^[，,、；;：:。！？!?…\s]+$/u.test(tidied) ? '' : tidied;
}

function lastClauseTail(text: string): string {
  // Count back to the closest comma/colon as well: "…，松开以后。" is a short unfinished clause.
  const parts = text.split(/(?:[。！？!?…\n，,、；;：:]|\.(?=\s|$))/u);
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    if (parts[index].trim()) return parts[index].trim();
  }
  return '';
}

function lastClauseUnits(text: string): number {
  return Array.from(lastClauseTail(text).replace(/[\s\p{P}\p{S}]/gu, '')).length;
}

function startsStrongContinuation(text: string): boolean {
  return STRONG_CONTINUATION_START.test(text) || ENGLISH_STRONG_CONTINUATION.test(text);
}

function startsWeakContinuation(text: string): boolean {
  return WEAK_CONTINUATION_START.test(text) || ENGLISH_WEAK_CONTINUATION.test(text);
}

function shouldSoftenPeriod(previous: string, next: string, pauseMs?: number): boolean {
  const strong = startsStrongContinuation(next);
  const hasMeasuredPause = typeof pauseMs === 'number' && Number.isFinite(pauseMs);
  if (hasMeasuredPause && pauseMs >= LONG_PAUSE_MS) return strong;
  if (lastClauseUnits(previous) <= SHORT_CLAUSE_UNITS) return true;
  if (strong) return true;
  // Weak openers (所以/因此/如果/当然…) only bridge when no measured pause contradicts them.
  return hasMeasuredPause ? false : startsWeakContinuation(next);
}

function needsWordSpace(left: string, right: string): boolean {
  if (!left || !right) return false;
  const last = left.slice(-1);
  const first = right[0];
  if (/\s/.test(last) || /\s/.test(first)) return false;
  if (/[,.;:!?]/.test(last)) return true;
  return /[A-Za-z0-9]/.test(last) && /[A-Za-z0-9]/.test(first);
}

/**
 * Appends one ASR final to the transcript already inserted for this dictation session.
 * A seam period becomes a comma for a strong connective or a still-short trailing clause (unless
 * a long pause overrides it); weak openers only bridge when no pause was measured. ? and ! are kept.
 */
export function joinDictation(previous: string, rawNext: string, options: DictationJoinOptions = {}): string {
  const head = previous.replace(/[ \t]+$/u, '');
  const tail = tidyDictationText(rawNext);
  if (!head.trim()) return tail;
  if (!tail) return previous;

  let out = head;
  const lastChar = out.slice(-1);
  if (ANY_END_PUNCT.test(lastChar)) {
    const nextText = tail.replace(NEXT_LEADING_SOFT_PUNCT, '');
    if (!nextText) return out;
    const softTerminal = lastChar === '。' || (lastChar === '.' && !/\.{2,}$/u.test(out));
    if (softTerminal && shouldSoftenPeriod(out, nextText, options.pauseMs)) {
      out = out.slice(0, -1) + (lastChar === '.' ? ',' : '，');
    }
    return out + (needsWordSpace(out, nextText) ? ' ' : '') + nextText;
  }

  if (NEXT_LEADING_PUNCT.test(tail)) return out + tail;

  const first = tail[0];
  if (CJK_CHAR.test(lastChar) || CJK_CHAR.test(first)) {
    const separator = typeof options.pauseMs === 'number' && options.pauseMs >= LONG_PAUSE_MS ? '。' : '，';
    return out + separator + tail;
  }
  return out + (needsWordSpace(out, tail) ? ' ' : '') + tail;
}
