import type { Note } from './types';
import { deriveTitle, UNTITLED } from './title';
import { toLocalIso } from './time';

export interface NoteFrontmatter {
  id?: string;
  title?: string;
  createdAt?: string;
  updatedAt?: string;
}

export function serializeNoteFile(note: Note): string {
  const lines = [
    '---',
    `id: ${JSON.stringify(note.id)}`,
    `title: ${JSON.stringify(note.title)}`,
    `createdAt: ${JSON.stringify(note.createdAt)}`,
    `updatedAt: ${JSON.stringify(note.updatedAt)}`,
    '---',
    '',
    note.content,
  ];
  return lines.join('\n');
}

function parseYamlScalar(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

export function parseFrontmatter(raw: string): { data: NoteFrontmatter; body: string } {
  const normalized = raw.replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized);
  if (!match) return { data: {}, body: normalized };
  const data: NoteFrontmatter = {};
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^([A-Za-z][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (!item) continue;
    const key = item[1];
    const value = parseYamlScalar(item[2]);
    if (key === 'id' || key === 'title' || key === 'createdAt' || key === 'updatedAt') {
      data[key] = value;
    }
  }
  return { data, body: normalized.slice(match[0].length) };
}

export interface ParseNoteFileOptions {
  fallbackId: string;
  fallbackTimestamp?: string;
  fallbackTitle?: string;
}

export function parseNoteFile(raw: string, options: ParseNoteFileOptions): Note {
  const { data, body } = parseFrontmatter(raw);
  const fallbackTimestamp = options.fallbackTimestamp ?? toLocalIso();
  const createdAt = data.createdAt || fallbackTimestamp;
  const updatedAt = data.updatedAt || createdAt;
  const content = body.replace(/^\r?\n/, '');
  return {
    id: data.id || options.fallbackId,
    title: data.title || options.fallbackTitle || deriveTitle(content) || UNTITLED,
    createdAt,
    updatedAt,
    content,
  };
}
