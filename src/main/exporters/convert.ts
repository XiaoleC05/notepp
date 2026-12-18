import { marked } from 'marked';
import type { Note } from '../../shared/types';
import { formatMinute } from '../../shared/time';
import { displayTitle } from '../../shared/title';

type AnyToken = Record<string, any> & { type?: string };

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripHtmlTags(value: string): string {
  return value.replace(/<[^>]*>/g, '');
}

function lex(content: string): AnyToken[] {
  return marked.lexer(content ?? '', { gfm: true }) as unknown as AnyToken[];
}

function inlineToPlain(tokens: AnyToken[] | undefined, raw = ''): string {
  if (!tokens || tokens.length === 0) return raw;
  let result = '';
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
      case 'escape':
        result += token.tokens?.length ? inlineToPlain(token.tokens, token.text ?? '') : (token.text ?? '');
        break;
      case 'strong':
      case 'em':
      case 'del':
      case 'link':
        result += inlineToPlain(token.tokens, token.text ?? '');
        break;
      case 'codespan':
        result += token.text ?? '';
        break;
      case 'image':
        result += token.text ?? '';
        break;
      case 'br':
        result += '\n';
        break;
      case 'html':
        result += stripHtmlTags(token.text ?? '');
        break;
      default:
        result += token.tokens?.length ? inlineToPlain(token.tokens) : (token.text ?? '');
    }
  }
  return result;
}

function safeHref(href: unknown): string {
  const value = String(href ?? '').trim();
  if (/^(https?:|mailto:)/i.test(value)) return value;
  return '#';
}

function inlineToHtml(tokens: AnyToken[] | undefined, raw = ''): string {
  if (!tokens || tokens.length === 0) return escapeHtml(raw);
  let result = '';
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
      case 'escape':
        result += token.tokens?.length ? inlineToHtml(token.tokens, token.text ?? '') : escapeHtml(token.text ?? '');
        break;
      case 'strong':
        result += `<strong>${inlineToHtml(token.tokens, token.text ?? '')}</strong>`;
        break;
      case 'em':
        result += `<em>${inlineToHtml(token.tokens, token.text ?? '')}</em>`;
        break;
      case 'del':
        result += `<del>${inlineToHtml(token.tokens, token.text ?? '')}</del>`;
        break;
      case 'link': {
        const href = escapeHtml(safeHref(token.href));
        const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        result += `<a href="${href}"${title}>${inlineToHtml(token.tokens, token.text ?? '')}</a>`;
        break;
      }
      case 'image':
        result += `<span class="image-alt">${escapeHtml(token.text || '图片')}</span>`;
        break;
      case 'codespan':
        result += `<code>${escapeHtml(token.text ?? '')}</code>`;
        break;
      case 'br':
        result += '<br />';
        break;
      case 'html':
        result += escapeHtml(token.text ?? '');
        break;
      default:
        result += token.tokens?.length ? inlineToHtml(token.tokens) : escapeHtml(token.text ?? '');
    }
  }
  return result;
}

function renderListPlain(token: AnyToken, depth = 0): string {
  const items: AnyToken[] = token.items ?? [];
  const lines: string[] = [];
  items.forEach((item, index) => {
    const prefix = token.ordered
      ? `${Number(token.start) || 1}+${index}. `
      : item.task
        ? `${item.checked ? '✓' : '○'} `
        : '• ';
    const inner = blocksToPlain(item.tokens ?? [], depth + 1).trim();
    const innerLines = inner.split('\n');
    lines.push(`${prefix}${innerLines[0] ?? ''}`);
    const padding = ' '.repeat(prefix.length);
    for (const line of innerLines.slice(1)) lines.push(line ? `${padding}${line}` : '');
  });
  return `${lines.join('\n')}\n\n`;
}

function blocksToPlain(tokens: AnyToken[], depth = 0): string {
  let output = '';
  for (const token of tokens) {
    switch (token.type) {
      case 'space':
      case 'def':
        break;
      case 'heading':
        output += `${inlineToPlain(token.tokens, token.text ?? '')}\n\n`;
        break;
      case 'paragraph':
      case 'text':
        output += `${inlineToPlain(token.tokens, token.text ?? '')}\n\n`;
        break;
      case 'blockquote': {
        const inner = blocksToPlain(token.tokens ?? [], depth).trimEnd();
        output += `${inner
          .split('\n')
          .map((line) => (line ? `  ${line}` : ''))
          .join('\n')}\n\n`;
        break;
      }
      case 'list':
        output += renderListPlain(token, depth);
        break;
      case 'code':
        output += `${String(token.text ?? '').trimEnd()}\n\n`;
        break;
      case 'table': {
        const header = (token.header ?? []).map((cell: AnyToken) => inlineToPlain(cell.tokens, cell.text ?? '')).join('    ');
        const rows = (token.rows ?? []).map((row: AnyToken[]) =>
          row.map((cell) => inlineToPlain(cell.tokens, cell.text ?? '')).join('    '),
        );
        output += `${header}\n${rows.join('\n')}\n\n`;
        break;
      }
      case 'hr':
        output += '────────\n\n';
        break;
      case 'html':
        output += `${stripHtmlTags(String(token.text ?? '')).trim()}\n\n`;
        break;
      default:
        if (Array.isArray(token.tokens)) output += blocksToPlain(token.tokens, depth);
        else if (typeof token.text === 'string') output += `${token.text.trim()}\n\n`;
    }
  }
  return output;
}

export function plainTextFromMarkdown(markdown: string): string {
  return blocksToPlain(lex(markdown)).replace(/\n{3,}/g, '\n\n').trim();
}

function alignStyle(align: unknown): string {
  return align === 'center' || align === 'right' ? ` style="text-align:${align}"` : '';
}

function listToHtml(token: AnyToken): string {
  const tag = token.ordered ? 'ol' : 'ul';
  const start = token.ordered && Number(token.start) > 1 ? ` start="${Number(token.start)}"` : '';
  const items = (token.items ?? []) as AnyToken[];
  const children = items
    .map((item) => {
      const content = blocksToHtml(item.tokens ?? []);
      if (!item.task) return `<li>${content}</li>`;
      return `<li class="task-item"><span class="task-mark">${item.checked ? '✓' : '○'}</span>${content}</li>`;
    })
    .join('');
  return `<${tag}${start}>${children}</${tag}>`;
}

function blocksToHtml(tokens: AnyToken[]): string {
  let output = '';
  for (const token of tokens) {
    switch (token.type) {
      case 'space':
      case 'def':
        break;
      case 'heading': {
        const depth = Math.min(6, Math.max(1, Number(token.depth) || 1));
        output += `<h${depth}>${inlineToHtml(token.tokens, token.text ?? '')}</h${depth}>`;
        break;
      }
      case 'paragraph':
      case 'text':
        output += `<p>${inlineToHtml(token.tokens, token.text ?? '')}</p>`;
        break;
      case 'blockquote':
        output += `<blockquote>${blocksToHtml(token.tokens ?? [])}</blockquote>`;
        break;
      case 'list':
        output += listToHtml(token);
        break;
      case 'code': {
        const language = String(token.lang ?? '').trim().split(/\s+/)[0].replace(/[^a-zA-Z0-9_+-]/g, '');
        output += `<pre><code${language ? ` class="language-${language}"` : ''}>${escapeHtml(token.text ?? '')}</code></pre>`;
        break;
      }
      case 'table': {
        const headerCells = ((token.header ?? []) as AnyToken[])
          .map((cell, index) => `<th${alignStyle(token.align?.[index])}>${inlineToHtml(cell.tokens, cell.text ?? '')}</th>`)
          .join('');
        const bodyRows = ((token.rows ?? []) as AnyToken[][])
          .map(
            (row) =>
              `<tr>${row
                .map((cell, index) => `<td${alignStyle(token.align?.[index])}>${inlineToHtml(cell.tokens, cell.text ?? '')}</td>`)
                .join('')}</tr>`,
          )
          .join('');
        output += `<table><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
        break;
      }
      case 'hr':
        output += '<hr />';
        break;
      case 'html':
        output += `<p>${escapeHtml(token.text ?? '')}</p>`;
        break;
      default:
        if (Array.isArray(token.tokens)) output += blocksToHtml(token.tokens);
        else if (typeof token.text === 'string' && token.text.trim()) output += `<p>${escapeHtml(token.text)}</p>`;
    }
  }
  return output;
}

export function markdownToSafeHtml(markdown: string): string {
  return blocksToHtml(lex(markdown));
}

const PRINT_CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #ffffff; color: #1d1d1f; }
  body {
    font-family: "SF Pro Text", system-ui, -apple-system, "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
    font-size: 10.8pt;
    line-height: 1.72;
    -webkit-font-smoothing: antialiased;
  }
  .doc { max-width: 100%; }
  .doc-header { margin-bottom: 26px; padding-bottom: 18px; border-bottom: 1px solid #e0e0e0; }
  .doc-kicker { margin: 0 0 7px; color: #0066cc; font-size: 8.5pt; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; }
  .doc-title { margin: 0 0 12px; color: #1d1d1f; font-size: 23pt; line-height: 1.26; font-weight: 600; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .doc-meta { display: flex; flex-wrap: wrap; gap: 4px 18px; margin: 0; color: #7a7a7a; font-size: 8.8pt; }
  main h1 { margin: 22px 0 10px; font-size: 18pt; line-height: 1.35; font-weight: 600; letter-spacing: -0.015em; break-after: avoid; }
  main h2 { margin: 20px 0 8px; font-size: 14.5pt; line-height: 1.4; font-weight: 600; break-after: avoid; }
  main h3 { margin: 17px 0 7px; font-size: 12.2pt; line-height: 1.45; font-weight: 600; break-after: avoid; }
  main h4, main h5, main h6 { margin: 14px 0 6px; font-size: 11pt; font-weight: 600; break-after: avoid; }
  main p { margin: 0 0 11px; orphans: 3; widows: 3; }
  main strong { font-weight: 600; }
  main a { color: #0066cc; text-decoration: underline; text-underline-offset: 2px; overflow-wrap: anywhere; }
  main code { font-family: "Cascadia Mono", "Consolas", monospace; font-size: 9pt; color: #1d1d1f; background: #f5f5f7; border-radius: 4px; padding: 1px 4px; }
  main pre { margin: 13px 0; padding: 13px 15px; border-radius: 8px; background: #f5f5f7; border: 1px solid #e0e0e0; white-space: pre-wrap; overflow-wrap: anywhere; break-inside: avoid; }
  main pre code { color: #1d1d1f; background: transparent; padding: 0; font-size: 8.8pt; line-height: 1.6; }
  main blockquote { margin: 13px 0; padding: 2px 0 2px 15px; border-left: 3px solid #0066cc; color: #333333; }
  main blockquote p { margin-bottom: 7px; }
  main ul, main ol { margin: 8px 0 13px; padding-left: 23px; }
  main li { margin: 3px 0; }
  main li > p { margin-bottom: 6px; }
  main .task-item { list-style: none; margin-left: -20px; }
  main .task-mark { display: inline-block; width: 17px; color: #0066cc; font-weight: 600; }
  main hr { border: 0; border-top: 1px solid #e0e0e0; margin: 20px 0; }
  main table { width: 100%; border-collapse: collapse; margin: 12px 0 16px; font-size: 9.4pt; break-inside: auto; }
  main thead { display: table-header-group; }
  main tr { break-inside: avoid; }
  main th, main td { border: 1px solid #e0e0e0; padding: 6px 8px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
  main th { background: #f5f5f7; font-weight: 600; }
  .image-alt { color: #7a7a7a; font-style: italic; }
  .empty { color: #7a7a7a; font-style: italic; }
`;

export function buildPrintableHtml(note: Note): string {
  const safeTitle = displayTitle(note.title, note.content);
  const body = markdownToSafeHtml(note.content) || '<p class="empty">这则笔记没有正文。</p>';
  const createdAt = formatMinute(note.createdAt);
  const updatedAt = formatMinute(note.updatedAt);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;" />
<title>${escapeHtml(safeTitle)}</title>
<style>${PRINT_CSS}</style>
</head>
<body>
<article class="doc">
  <header class="doc-header">
    <p class="doc-kicker">note++</p>
    <h1 class="doc-title">${escapeHtml(safeTitle)}</h1>
    <p class="doc-meta"><span>创建于 ${escapeHtml(createdAt)}</span><span>最后修改于 ${escapeHtml(updatedAt)}</span></p>
  </header>
  <main>${body}</main>
</article>
</body>
</html>`;
}

export function buildPdfFooterTemplate(note: Note): string {
  return `<div style="width:100%;padding:0 18mm;font-family:'Microsoft YaHei','Segoe UI',sans-serif;font-size:7.5pt;color:#7a7a7a;display:flex;justify-content:space-between;align-items:center;">
    <span>创建于 ${escapeHtml(formatMinute(note.createdAt))} · 最后修改于 ${escapeHtml(formatMinute(note.updatedAt))}</span>
    <span><span class="pageNumber"></span> / <span class="totalPages"></span></span>
  </div>`;
}