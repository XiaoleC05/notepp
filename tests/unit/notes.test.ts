import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NoteService } from '../../src/main/notes';
import { parseFrontmatter, parseNoteFile, serializeNoteFile } from '../../src/shared/markdown-file';
import { SettingsService } from '../../src/main/settings';

const cleanup: string[] = [];

function tempDir(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-test-'));
  cleanup.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of cleanup.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';

describe('Markdown note files', () => {
  it('round-trips frontmatter and body, including Markdown delimiters in the body', () => {
    const note = {
      id: ID_A,
      title: '标题：测试',
      createdAt: '2026-12-17T02:00:00.000+08:00',
      updatedAt: '2026-12-17T02:07:00.000+08:00',
      content: '# 标题：测试\n\n---\n\n正文 **保留**',
    };
    const raw = serializeNoteFile(note);
    const parsed = parseNoteFile(raw, { fallbackId: ID_B });
    expect(parsed).toEqual(note);
    expect(parseFrontmatter(raw).data.title).toBe('标题：测试');
  });
});

describe('NoteService', () => {
  it('does not save a blank draft, stamps creation on first content, and only updates mtime on change', () => {
    const dir = tempDir();
    let clock = new Date(2026, 11, 17, 2, 0, 10);
    const service = new NoteService(dir, { now: () => clock, debounceMs: 10_000 });
    expect(service.change(ID_A, '  \n ')).toEqual({ summary: null, created: false });
    expect(service.list()).toHaveLength(0);

    const created = service.change(ID_A, '# 第一则\n\n开始记录');
    expect(created.created).toBe(true);
    expect(created.summary?.title).toBe('第一则');
    expect(created.summary?.createdAt).toBe('2026-12-17T02:00:10.000+08:00');
    expect(created.summary?.updatedAt).toBe('2026-12-17T02:00:10.000+08:00');

    clock = new Date(2026, 11, 17, 2, 5, 10);
    expect(service.change(ID_A, '# 第一则\n\n开始记录').summary?.updatedAt).toBe('2026-12-17T02:00:10.000+08:00');

    clock = new Date(2026, 11, 17, 2, 5, 55);
    const changed = service.change(ID_A, '# 改名\n\n开始记录，补充一句');
    expect(changed.summary?.title).toBe('改名');
    expect(changed.summary?.createdAt).toBe('2026-12-17T02:00:10.000+08:00');
    expect(changed.summary?.updatedAt).toBe('2026-12-17T02:05:55.000+08:00');
    service.dispose();

    const names = fs.readdirSync(path.join(dir, 'notes'));
    expect(names).toEqual([`${ID_A}.md`]);
  });

  it('survives reload, sorts newest first, and supports Chinese and mixed full-text search', () => {
    const dir = tempDir();
    const service = new NoteService(dir);
    service.seed(ID_A, '# 会议记录\n\n讨论了 voice first 和 **离线模型**。', '2026-12-17T01:00:00.000+08:00', '2026-12-17T01:00:00.000+08:00');
    service.seed(ID_B, '# 晚饭\n\n番茄鸡蛋面。', '2026-12-16T18:00:00.000+08:00', '2026-12-16T18:00:00.000+08:00');
    service.seed(ID_C, '# 设计\n\n只保留一个输入区。', '2026-12-17T02:00:00.000+08:00', '2026-12-17T02:00:00.000+08:00');
    expect(service.list().map((note) => note.id)).toEqual([ID_C, ID_A, ID_B]);
    expect(service.search('离线').map((note) => note.id)).toEqual([ID_A]);
    expect(service.search('voice 模型').map((note) => note.id)).toEqual([ID_A]);
    expect(service.search('鸡蛋').map((note) => note.id)).toEqual([ID_B]);
    expect(service.search('不存在')).toEqual([]);
    expect(service.search('  ')).toHaveLength(3);
    service.dispose();

    const reopened = new NoteService(dir);
    expect(reopened.get(ID_A)?.content).toContain('voice first');
    expect(reopened.get(ID_A)?.createdAt).toBe('2026-12-17T01:00:00.000+08:00');
    reopened.dispose();
  });

  it('emits saved after an atomic flush and keeps data if a late debounce never fires', () => {
    const dir = tempDir();
    const service = new NoteService(dir, { debounceMs: 60_000 });
    const events: string[][] = [];
    service.on('saved', (ids: string[]) => events.push(ids));
    service.change(ID_A, '一条尚未到达防抖时间的笔记');
    expect(fs.existsSync(path.join(dir, 'notes', `${ID_A}.md`))).toBe(false);
    service.flushAllSync();
    expect(events).toEqual([[ID_A]]);
    expect(fs.readFileSync(path.join(dir, 'notes', `${ID_A}.md`), 'utf8')).toContain('一条尚未到达防抖时间的笔记');
    service.dispose();
  });

  it('imports a plain legacy Markdown file with fallback timestamps', () => {
    const dir = tempDir();
    const notes = path.join(dir, 'notes');
    fs.mkdirSync(notes, { recursive: true });
    fs.writeFileSync(path.join(notes, `${ID_A}.md`), '# 旧笔记\n\n没有 frontmatter', 'utf8');
    const service = new NoteService(dir);
    const note = service.get(ID_A);
    expect(note?.title).toBe('旧笔记');
    expect(note?.content).toContain('没有 frontmatter');
    expect(note?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    service.dispose();
  });
});

describe('SettingsService', () => {
  it('defaults to md, persists an allowed format, and rejects unknown values', () => {
    const dir = tempDir();
    const settings = new SettingsService(dir);
    expect(settings.get().defaultExportFormat).toBe('md');
    expect(settings.setDefaultExportFormat('docx').defaultExportFormat).toBe('docx');
    const second = new SettingsService(dir);
    expect(second.get().defaultExportFormat).toBe('docx');
    expect(() => second.setDefaultExportFormat('html' as never)).toThrow();
    second.setDefaultExportFormat('md');
  });

  it('falls back to md when the settings file is malformed', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'settings.json'), '{not-json', 'utf8');
    expect(new SettingsService(dir).get().defaultExportFormat).toBe('md');
  });
});
