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

  it('round-trips automatic titles and recognizes legacy note++ titles', () => {
    const autoNote = {
      id: ID_A,
      title: '',
      createdAt: '2026-12-17T02:00:00.000+08:00',
      updatedAt: '2026-12-17T02:07:00.000+08:00',
      content: '# 自动标题\n\n正文',
    };
    const raw = serializeNoteFile(autoNote);
    expect(raw).toContain('titleExplicit: false');
    expect(parseNoteFile(raw, { fallbackId: ID_B })).toEqual(autoNote);

    const legacy = parseNoteFile(
      ['---', 'title: "旧版自动标题"', '---', '', '旧版自动标题', '', '正文'].join('\n'),
      { fallbackId: ID_B },
    );
    expect(legacy.title).toBe('');
    expect(legacy.content).toContain('正文');

    const custom = parseNoteFile(
      ['---', 'title: "外部自定义标题"', '---', '', '旧版自动标题', '', '正文'].join('\n'),
      { fallbackId: ID_B },
    );
    expect(custom.title).toBe('外部自定义标题');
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

  it('saves a title-only note and keeps explicit titles while editing the body', () => {
    const dir = tempDir();
    let clock = new Date(2026, 11, 17, 2, 10, 0);
    const service = new NoteService(dir, { now: () => clock, debounceMs: 10_000 });
    expect(service.setTitle(ID_A, '   ')).toEqual({ summary: null, created: false });

    const created = service.setTitle(ID_A, ' 第一版标题 ');
    expect(created.created).toBe(true);
    expect(created.summary?.title).toBe('第一版标题');
    expect(service.get(ID_A)?.content).toBe('');
    service.flushAllSync();
    expect(fs.readFileSync(path.join(dir, 'notes', `${ID_A}.md`), 'utf8')).toContain('titleExplicit: true');

    clock = new Date(2026, 11, 17, 2, 11, 0);
    expect(service.change(ID_A, '# 正文首行\n\n正文').summary?.title).toBe('第一版标题');
    clock = new Date(2026, 11, 17, 2, 12, 0);
    expect(service.setTitle(ID_A, '改名').summary?.title).toBe('改名');
    expect(service.setTitle(ID_A, '').summary?.title).toBe('正文首行');
    expect(service.get(ID_A)?.title).toBe('');
    clock = new Date(2026, 11, 17, 2, 13, 0);
    expect(service.change(ID_A, '# 新的首行\n\n正文').summary?.title).toBe('新的首行');
    service.dispose();

    const reopened = new NoteService(dir);
    expect(reopened.get(ID_A)?.title).toBe('');
    expect(reopened.get(ID_A)?.content).toBe('# 新的首行\n\n正文');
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
    expect(note?.title).toBe('');
    expect(service.summary(ID_A)?.title).toBe('旧笔记');
    expect(note?.content).toContain('没有 frontmatter');
    expect(note?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    service.dispose();
  });

  it('removes a note from memory, search, and disk so it stays deleted after reload', () => {
    const dir = tempDir();
    const service = new NoteService(dir);
    service.seed(ID_A, '# 要删除\n\n不再保留。', '2026-12-17T01:00:00.000+08:00');
    service.seed(ID_B, '# 保留\n\n还在。', '2026-12-17T02:00:00.000+08:00');

    expect(service.remove(ID_A)).toBe(true);
    expect(service.get(ID_A)).toBeNull();
    expect(service.list().map((note) => note.id)).toEqual([ID_B]);
    expect(service.search('不再保留')).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'notes', `${ID_A}.md`))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'notes', `${ID_B}.md`))).toBe(true);
    expect(service.remove(ID_A)).toBe(false);
    service.dispose();

    const reopened = new NoteService(dir);
    expect(reopened.get(ID_A)).toBeNull();
    expect(reopened.get(ID_B)?.content).toContain('还在');
    reopened.dispose();
  });

  it('cancels a pending debounced save when a dirty note is removed', async () => {
    const dir = tempDir();
    const service = new NoteService(dir, { debounceMs: 10 });
    service.seed(ID_B, '# 另一则', '2026-12-17T01:00:00.000+08:00');
    service.change(ID_A, '# 还没写盘\n\n删除前仍在防抖等待中。');
    const filePath = path.join(dir, 'notes', `${ID_A}.md`);
    expect(fs.existsSync(filePath)).toBe(false);

    expect(service.remove(ID_A)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    service.flushAllSync();
    service.dispose();

    expect(fs.existsSync(filePath)).toBe(false);
    const reopened = new NoteService(dir);
    expect(reopened.get(ID_A)).toBeNull();
    expect(reopened.get(ID_B)?.content).toContain('另一则');
    reopened.dispose();
  });

  it('returns structured flush results and retries a dirty note after a write failure', () => {
    const dir = tempDir();
    const service = new NoteService(dir, { debounceMs: 60_000 });
    expect(service.change(ID_A, '# 手动保存\n\n第一次写入')).toMatchObject({ created: true });
    expect(service.flushAllSync()).toEqual({ saved: [ID_A], failed: [] });

    const filePath = path.join(dir, 'notes', `${ID_A}.md`);
    fs.unlinkSync(filePath);
    fs.mkdirSync(filePath);
    fs.writeFileSync(path.join(filePath, 'blocker'), 'x', 'utf8');
    service.change(ID_A, '# 手动保存\n\n失败后仍待写入');
    const errors: string[] = [];
    service.on('save-error', (message: string) => errors.push(message));

    const failed = service.flushAllSync();
    expect(failed.saved).toEqual([]);
    expect(failed.failed).toHaveLength(1);
    expect(failed.failed[0]).toMatch(/^保存失败：/);
    expect(errors).toEqual(failed.failed);
    expect(service.get(ID_A)?.content).toContain('失败后仍待写入');
    expect(fs.readdirSync(path.join(dir, 'notes')).filter((name) => name.endsWith('.tmp'))).toEqual([]);

    fs.rmSync(filePath, { recursive: true, force: true });
    expect(service.flushAllSync()).toEqual({ saved: [ID_A], failed: [] });
    expect(fs.readFileSync(filePath, 'utf8')).toContain('失败后仍待写入');
    expect(service.flushAllSync()).toEqual({ saved: [], failed: [] });
    service.dispose();
  });

  it('keeps the note searchable when its file cannot be removed', () => {
    const dir = tempDir();
    const service = new NoteService(dir);
    service.seed(ID_A, '# 不能删\n\n文件被占用时保留。', '2026-12-17T01:00:00.000+08:00');
    const filePath = path.join(dir, 'notes', `${ID_A}.md`);
    fs.unlinkSync(filePath);
    fs.mkdirSync(filePath);
    fs.writeFileSync(path.join(filePath, 'blocker'), 'x', 'utf8');

    expect(() => service.remove(ID_A)).toThrow();
    expect(service.get(ID_A)?.content).toContain('文件被占用时保留');
    expect(service.search('被占用').map((note) => note.id)).toEqual([ID_A]);
    service.dispose();
  });

  it('ignores late edits for a removed id and never recreates its file', () => {
    const dir = tempDir();
    let clock = new Date(2026, 11, 17, 3, 0, 0);
    const service = new NoteService(dir, { now: () => clock, debounceMs: 10_000 });
    service.seed(ID_A, '# 已删\n\n原文', '2026-12-17T01:00:00.000+08:00');
    service.seed(ID_B, '# 还在\n\n另一则', '2026-12-17T02:00:00.000+08:00');
    expect(service.remove(ID_A)).toBe(true);

    clock = new Date(2026, 11, 17, 3, 1, 0);
    expect(service.change(ID_A, '迟到正文 LATE-INPUT')).toEqual({ summary: null, created: false });
    expect(service.setTitle(ID_A, '复活标题')).toEqual({ summary: null, created: false });
    expect(service.get(ID_A)).toBeNull();
    expect(service.list().map((note) => note.id)).toEqual([ID_B]);
    expect(service.search('LATE-INPUT')).toEqual([]);
    service.flushAllSync();
    expect(fs.existsSync(path.join(dir, 'notes', `${ID_A}.md`))).toBe(false);
    expect(service.change(ID_B, '# 还在\n\n另一则，仍可编辑').summary?.title).toBe('还在');
    service.dispose();

    const reopened = new NoteService(dir);
    expect(reopened.get(ID_A)).toBeNull();
    expect(reopened.get(ID_B)?.content).toContain('仍可编辑');
    reopened.dispose();
  });

  it('rejects invalid note ids on remove without touching other notes', () => {
    const dir = tempDir();
    const service = new NoteService(dir);
    service.seed(ID_A, '# 安全', '2026-12-17T01:00:00.000+08:00');

    for (const invalid of ['', 'short', `../${ID_A}`, `${ID_A}/x`, '..\\..\\secret']) {
      expect(() => service.remove(invalid)).toThrow('无效的笔记编号');
    }
    expect(service.get(ID_A)?.content).toContain('安全');
    expect(fs.existsSync(path.join(dir, 'notes', `${ID_A}.md`))).toBe(true);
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
