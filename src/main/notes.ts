import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { parseNoteFile, serializeNoteFile } from '../shared/markdown-file';
import { displayTitle } from '../shared/title';
import { toLocalIso } from '../shared/time';
import type { Note, NoteChangeResult, NoteFlushResult, NoteSummary } from '../shared/types';

export const NOTE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

function toSummary(note: Note): NoteSummary {
  return {
    id: note.id,
    title: displayTitle(note.title, note.content),
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}

function sortByUpdated(notes: Note[]): Note[] {
  return notes.sort((a, b) => {
    const delta = new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    return delta !== 0 ? delta : b.id.localeCompare(a.id);
  });
}

export function atomicWriteText(filePath: string, data: string): void {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tempPath, 'w');
    fs.writeFileSync(fd, data, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try {
      fs.renameSync(tempPath, filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EEXIST' && code !== 'EACCES') throw error;
      // Windows can briefly lock the destination (indexer / antivirus). Retry, then replace.
      let lastError: unknown = error;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 + attempt * 15);
        try {
          fs.renameSync(tempPath, filePath);
          lastError = null;
          break;
        } catch (retryError) {
          lastError = retryError;
        }
      }
      if (lastError) {
        fs.copyFileSync(tempPath, filePath);
        fs.unlinkSync(tempPath);
      }
    }
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Nothing else to release.
      }
    }
    if (fs.existsSync(tempPath)) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Temp cleanup is best effort; the canonical file stays untouched.
      }
    }
  }
}

export interface NoteServiceOptions {
  now?: () => Date;
  debounceMs?: number;
}

export class NoteService extends EventEmitter {
  readonly dataDir: string;
  readonly notesDir: string;
  private readonly now: () => Date;
  private readonly debounceMs: number;
  private readonly notes = new Map<string, Note>();
  private readonly dirty = new Set<string>();
  // Deleted ids stay retired for this process so late edits cannot recreate them.
  private readonly removedIds = new Set<string>();
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(dataDir: string, options: NoteServiceOptions = {}) {
    super();
    this.dataDir = dataDir;
    this.notesDir = path.join(dataDir, 'notes');
    this.now = options.now ?? (() => new Date());
    this.debounceMs = options.debounceMs ?? 380;
    fs.mkdirSync(this.notesDir, { recursive: true });
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.notesDir).filter((name) => name.toLowerCase().endsWith('.md'));
    } catch (error) {
      this.emit('save-error', `无法读取笔记目录：${(error as Error).message}`);
      return;
    }
    for (const name of names) {
      const filePath = path.join(this.notesDir, name);
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const fallbackId = name.replace(/\.md$/i, '');
        const stats = fs.statSync(filePath);
        const note = parseNoteFile(raw, {
          fallbackId,
          fallbackTimestamp: toLocalIso(stats.mtime),
        });
        if (!NOTE_ID_PATTERN.test(note.id)) {
          note.id = NOTE_ID_PATTERN.test(fallbackId) ? fallbackId : `legacy-${Buffer.from(name).toString('hex').slice(0, 24)}`;
        }
        if (!this.notes.has(note.id)) this.notes.set(note.id, note);
      } catch (error) {
        this.emit('save-error', `无法加载 ${name}：${(error as Error).message}`);
      }
    }
  }

  private filePath(id: string): string {
    return path.join(this.notesDir, `${id}.md`);
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushAllSync();
    }, this.debounceMs);
  }

  change(id: string, content: string): NoteChangeResult {
    if (!NOTE_ID_PATTERN.test(id)) throw new Error('无效的笔记编号');
    if (typeof content !== 'string') throw new Error('无效的笔记正文');
    const existing = this.notes.get(id);
    if (!existing) {
      if (this.removedIds.has(id) || content.trim().length === 0) return { summary: null, created: false };
      const timestamp = toLocalIso(this.now());
      const note: Note = {
        id,
        title: '',
        createdAt: timestamp,
        updatedAt: timestamp,
        content,
      };
      this.notes.set(id, note);
      this.dirty.add(id);
      this.scheduleSave();
      return { summary: toSummary(note), created: true };
    }
    if (existing.content === content) {
      return { summary: toSummary(existing), created: false };
    }
    existing.content = content;
    existing.updatedAt = toLocalIso(this.now());
    this.dirty.add(id);
    this.scheduleSave();
    return { summary: toSummary(existing), created: false };
  }

  setTitle(id: string, title: string): NoteChangeResult {
    if (!NOTE_ID_PATTERN.test(id)) throw new Error('无效的笔记编号');
    if (typeof title !== 'string') throw new Error('无效的笔记标题');
    const cleaned = title.replace(/[\r\n]+/g, ' ').slice(0, 200);
    const explicit = cleaned.trim().length > 0 ? cleaned : '';
    const existing = this.notes.get(id);
    if (!existing) {
      if (this.removedIds.has(id) || !explicit) return { summary: null, created: false };
      const timestamp = toLocalIso(this.now());
      const note: Note = {
        id,
        title: explicit,
        createdAt: timestamp,
        updatedAt: timestamp,
        content: '',
      };
      this.notes.set(id, note);
      this.dirty.add(id);
      this.scheduleSave();
      return { summary: toSummary(note), created: true };
    }
    if (existing.title === explicit) {
      return { summary: toSummary(existing), created: false };
    }
    existing.title = explicit;
    existing.updatedAt = toLocalIso(this.now());
    this.dirty.add(id);
    this.scheduleSave();
    return { summary: toSummary(existing), created: false };
  }

  remove(id: string): boolean {
    if (!NOTE_ID_PATTERN.test(id)) throw new Error('无效的笔记编号');
    if (!this.notes.has(id)) return false;
    this.unlinkNoteFile(this.filePath(id));
    this.notes.delete(id);
    this.dirty.delete(id);
    this.removedIds.add(id);
    if (this.dirty.size === 0 && this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    return true;
  }

  private unlinkNoteFile(filePath: string): void {
    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.unlinkSync(filePath);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return;
        // Windows can briefly lock the file (indexer / antivirus). Retry, then surface the failure.
        if ((code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') || attempt >= 5) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 + attempt * 15);
      }
    }
  }

  flushAllSync(): NoteFlushResult {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const saved: string[] = [];
    const failed: string[] = [];
    if (this.dirty.size === 0) return { saved, failed };
    for (const id of Array.from(this.dirty)) {
      const note = this.notes.get(id);
      if (!note) {
        this.dirty.delete(id);
        continue;
      }
      try {
        atomicWriteText(this.filePath(id), serializeNoteFile(note));
        this.dirty.delete(id);
        saved.push(id);
      } catch (error) {
        const message = `保存失败：${(error as Error).message}`;
        failed.push(message);
        this.emit('save-error', message);
      }
    }
    if (saved.length > 0) this.emit('saved', saved);
    return { saved, failed };
  }

  list(): NoteSummary[] {
    return sortByUpdated(Array.from(this.notes.values())).map(toSummary);
  }

  search(query: string): NoteSummary[] {
    const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const matching = Array.from(this.notes.values()).filter((note) => {
      if (terms.length === 0) return true;
      const haystack = `${displayTitle(note.title, note.content)}\n${note.content}`.toLocaleLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
    return sortByUpdated(matching).map(toSummary);
  }

  get(id: string): Note | null {
    const note = this.notes.get(id);
    return note ? { ...note } : null;
  }

  summary(id: string): NoteSummary | null {
    const note = this.notes.get(id);
    return note ? toSummary(note) : null;
  }

  /** Seed imported or test notes; uses the same time/title rules as live editing. */
  seed(id: string, content: string, createdAt: string, updatedAt = createdAt, title = ''): void {
    if (!NOTE_ID_PATTERN.test(id)) throw new Error('无效的笔记编号');
    this.removedIds.delete(id);
    const note: Note = {
      id,
      title,
      createdAt,
      updatedAt,
      content,
    };
    this.notes.set(id, note);
    this.dirty.add(id);
    this.flushAllSync();
  }

  dispose(): void {
    this.flushAllSync();
    this.removeAllListeners();
  }
}
