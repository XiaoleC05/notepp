import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { Note } from '../../src/shared/types';
import {
  buildMarkdownExport,
  buildTxtExport,
  sanitizeFileStem,
  suggestedFileName,
  uniqueFilePath,
} from '../../src/main/exporters/format';
import { buildDocxBuffer } from '../../src/main/exporters/docx';
import {
  buildPrintableHtml,
  markdownToSafeHtml,
  plainTextFromMarkdown,
} from '../../src/main/exporters/convert';

const note: Note = {
  id: '11111111-1111-4111-8111-111111111111',
  title: '中英混说：测试记录',
  createdAt: '2026-12-17T02:03:04.000+08:00',
  updatedAt: '2026-12-17T02:09:10.000+08:00',
  content: [
    '# 中英混说：测试记录',
    '',
    '把 **重要的事** 写下来，然后 *轻轻放下*。',
    '',
    '- 第一件',
    '- 第二件',
    '',
    '> 引用一句',
    '',
    '```js',
    'const value = "<safe>";',
    '```',
    '',
    '| 名称 | 值 |',
    '| --- | --- |',
    '| voice | 离线 |',
    '',
    '见 [官网](https://example.com) 或 [危险](javascript:alert(1))。',
    '',
    '<!-- <script>alert(1)</script> -->',
    '',
  ].join('\n'),
};

describe('Markdown and plain-text exports', () => {
  it('writes metadata and the untouched Markdown body', () => {
    const markdown = buildMarkdownExport(note);
    expect(markdown).toContain('title: "中英混说：测试记录"');
    expect(markdown).toContain('createdAt: "2026-12-17T02:03:04.000+08:00"');
    expect(markdown).toContain('updatedAt: "2026-12-17T02:09:10.000+08:00"');
    expect(markdown.endsWith(note.content)).toBe(true);
  });

  it('falls back to the derived body title when no explicit title exists', () => {
    const autoNote: Note = { ...note, title: '', content: '# 自动生成的标题\n\n正文' };
    expect(buildMarkdownExport(autoNote)).toContain('title: "自动生成的标题"');
    expect(buildTxtExport(autoNote).startsWith('自动生成的标题')).toBe(true);
    expect(buildPrintableHtml(autoNote)).toContain('自动生成的标题');
    expect(suggestedFileName(autoNote, 'md')).toBe('自动生成的标题-20261217-0209.md');
  });

  it('removes Markdown control markers and keeps readable text and timestamps', () => {
    const text = buildTxtExport(note);
    expect(text).toContain('创建时间：2026-12-17 02:03');
    expect(text).toContain('最后修改：2026-12-17 02:09');
    expect(text).toContain('把 重要的事 写下来，然后 轻轻放下。');
    expect(text).toContain('• 第一件');
    expect(text).toContain('const value = "<safe>";');
    expect(text).not.toContain('**');
    expect(text).not.toContain('[官网]');
    expect(text).toContain('官网');
    expect(plainTextFromMarkdown('')).toBe('');
  });

  it('generates safe Windows file names without overwriting existing exports', () => {
    expect(sanitizeFileStem('a/b:c*?"<>|')).toBe('a b c');
    expect(sanitizeFileStem('CON')).toBe('CON_');
    expect(sanitizeFileStem('  ...  ')).toBe('未命名笔记');
    expect(suggestedFileName(note, 'docx')).toBe('中英混说：测试记录-20261217-0209.docx');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-export-test-'));
    const first = path.join(dir, 'a.pdf');
    fs.writeFileSync(first, 'one');
    expect(uniqueFilePath(dir, 'a.pdf')).toBe(path.join(dir, 'a-2.pdf'));
    fs.writeFileSync(path.join(dir, 'a-2.pdf'), 'two');
    expect(uniqueFilePath(dir, 'a.pdf')).toBe(path.join(dir, 'a-3.pdf'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('safe HTML for PDF', () => {
  it('escapes raw HTML, neutralizes unsafe links, and includes both timestamps', () => {
    const body = markdownToSafeHtml(note.content);
    expect(body).not.toContain('<script>');
    expect(body).toContain('&lt;script&gt;');
    expect(body).not.toContain('javascript:alert');
    expect(body).toContain('href="https://example.com"');
    expect(body).toContain('<table>');
    expect(body).toContain('<blockquote>');
    const html = buildPrintableHtml(note);
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain('创建于 2026-12-17 02:03');
    expect(html).toContain('最后修改于 2026-12-17 02:09');
    expect(html).toContain('<strong>重要的事</strong>');
  });
});

describe('DOCX export', () => {
  it('produces a valid OOXML package with text, formatting, table, and timestamps', async () => {
    const buffer = await buildDocxBuffer(note);
    expect(buffer.subarray(0, 2).toString()).toBe('PK');
    const archive = unzipSync(new Uint8Array(buffer));
    const names = Object.keys(archive);
    expect(names).toEqual(expect.arrayContaining(['[Content_Types].xml', 'word/document.xml', 'word/footer1.xml', 'docProps/core.xml']));
    const documentXml = strFromU8(archive['word/document.xml']);
    expect(documentXml).toContain('中英混说：测试记录');
    expect(documentXml).toContain('重要的事');
    expect(documentXml).toContain('第一件');
    expect(documentXml).toContain('voice');
    expect(documentXml).toContain('离线');
    expect(documentXml).toContain('<w:tbl>');
    expect(documentXml).not.toContain('<script>');
    const footerXml = strFromU8(archive['word/footer1.xml']);
    expect(footerXml).toContain('2026-12-17 02:03');
    expect(footerXml).toContain('2026-12-17 02:09');
    const coreXml = strFromU8(archive['docProps/core.xml']);
    expect(coreXml).toContain('中英混说：测试记录');
    expect(coreXml).toContain('note++');
  });
});
