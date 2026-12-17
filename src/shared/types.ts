export type ExportFormat = 'md' | 'txt' | 'pdf' | 'docx';

export const EXPORT_FORMATS: readonly ExportFormat[] = ['md', 'txt', 'pdf', 'docx'];
export const EXPORT_LABELS: Record<ExportFormat, string> = {
  md: 'Markdown',
  txt: '纯文本',
  pdf: 'PDF',
  docx: 'Word',
};

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface NoteSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface Note extends NoteSummary {
  content: string;
}

export interface NoteChangeResult {
  summary: NoteSummary | null;
  created: boolean;
}

export interface NoteFlushResult {
  saved: string[];
  failed: string[];
}

export interface Settings {
  defaultExportFormat: ExportFormat;
}

export interface WindowState {
  expandedBounds: Rect | null;
  currentBounds: Rect | null;
  compact: boolean;
  alwaysOnTop: boolean;
}

export interface ExportResult {
  canceled: boolean;
  filePath?: string;
  format?: ExportFormat;
}

export type AppCommand = 'export-current' | 'focus-editor' | 'new-note' | 'open-history' | 'stop-voice';

export interface VoiceStatusEvent {
  status: 'loading' | 'ready' | 'recording' | 'finishing' | 'idle' | 'error';
  message?: string;
}

export interface VoiceTextEvent {
  text: string;
  segmentId?: string;
  /** Measured silence before this segment inside one recording session. */
  pauseMs?: number;
}

export function isExportFormat(value: unknown): value is ExportFormat {
  return typeof value === 'string' && (EXPORT_FORMATS as readonly string[]).includes(value);
}
