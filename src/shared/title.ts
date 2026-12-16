export const UNTITLED = '未命名笔记';

function cleanInlineMarkdown(line: string): string {
  let text = line.trim();
  text = text.replace(/^#{1,6}\s+/, '');
  text = text.replace(/^(?:>\s*)+/, '');
  text = text.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '');
  text = text.replace(/^\[[ xX]\]\s+/, '');
  text = text.replace(/^!\[([^\]]*)\]\([^)]*\)/, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = text.replace(/<https?:\/\/[^>]+>/g, '');
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, '');
  text = text.replace(/(\*\*|__)(.*?)\1/g, '$2');
  text = text.replace(/(\*|_)(.*?)\1/g, '$2');
  text = text.replace(/~~(.*?)~~/g, '$1');
  text = text.replace(/`+([^`]*)`+/g, '$1');
  text = text.replace(/\\([\\`*_{}\[\]()#+\-.!>])/g, '$1');
  return text.replace(/\s+/g, ' ').trim();
}

/** First non-empty, non-decorative line becomes the note title. */
export function deriveTitle(content: string): string {
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) continue;
    if (/^(`{3,}|~{3,})/.test(trimmed)) continue;
    if (/^\|?(?:\s*:?-+:?\s*\|)+\s*$/.test(trimmed)) continue;
    const cleaned = cleanInlineMarkdown(trimmed);
    if (!cleaned) continue;
    const characters = Array.from(cleaned);
    return characters.length > 48 ? `${characters.slice(0, 48).join('')}…` : cleaned;
  }
  return UNTITLED;
}

/** Explicit title wins; otherwise fall back to the first body line. */
export function displayTitle(title: string | null | undefined, content: string): string {
  const explicit = (title ?? '').replace(/\s+/g, ' ').trim();
  return explicit || deriveTitle(content) || UNTITLED;
}
