import fs from 'node:fs';
import path from 'node:path';
import type { ExportFormat, Note } from '../../shared/types';
import { formatMinute, timestampSlug } from '../../shared/time';
import { displayTitle, UNTITLED } from '../../shared/title';
import { plainTextFromMarkdown } from './convert';

export function buildMarkdownExport(note: Note): string {
  const title = displayTitle(note.title, note.content);
  return [
    '---',
    `title: ${JSON.stringify(title)}`,
    `createdAt: ${JSON.stringify(note.createdAt)}`,
    `updatedAt: ${JSON.stringify(note.updatedAt)}`,
    '---',
    '',
    note.content,
  ].join('\n');
}

export function buildTxtExport(note: Note): string {
  const title = displayTitle(note.title, note.content);
  const header = [
    title,
    `创建时间：${formatMinute(note.createdAt)}`,
    `最后修改：${formatMinute(note.updatedAt)}`,
  ].join('\n');
  const body = plainTextFromMarkdown(note.content);
  return `${header}\n\n${body}${body.endsWith('\n') ? '' : '\n'}`;
}

export function sanitizeFileStem(title: string): string {
  let stem = (title || UNTITLED)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  const characters = Array.from(stem);
  if (characters.length > 52) stem = characters.slice(0, 52).join('').trim();
  // Windows reserved device names cannot be used as a file stem.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) stem = `${stem}_`;
  return stem || '未命名笔记';
}

export function suggestedFileName(note: Note, format: ExportFormat): string {
  const updated = new Date(note.updatedAt);
  const slug = Number.isNaN(updated.getTime()) ? timestampSlug() : timestampSlug(updated);
  return `${sanitizeFileStem(displayTitle(note.title, note.content))}-${slug}.${format}`;
}

export function uniqueFilePath(directory: string, fileName: string): string {
  const extension = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - extension.length);
  let candidate = path.join(directory, fileName);
  let counter = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(directory, `${stem}-${counter}${extension}`);
    counter += 1;
  }
  return candidate;
}

export function exportMimeType(format: ExportFormat): string {
  switch (format) {
    case 'md':
      return 'text/markdown';
    case 'txt':
      return 'text/plain';
    case 'pdf':
      return 'application/pdf';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
}
