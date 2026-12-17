import type {
  AppCommand,
  ExportFormat,
  ExportResult,
  Note,
  NoteChangeResult,
  NoteFlushResult,
  NoteSummary,
  Settings,
  VoiceStatusEvent,
  WindowState,
} from './types';

export interface WindowRuntimeState {
  alwaysOnTop: boolean;
  compact: boolean;
  visible: boolean;
}

export type VoiceBusEvent =
  | { type: 'status'; status: VoiceStatusEvent['status']; message?: string }
  | { type: 'partial'; text: string; segmentId?: string }
  | { type: 'final'; text: string; segmentId?: string; pauseMs?: number }
  | { type: 'level'; level: number };

export interface NoteppApi {
  notes: {
    change(id: string, content: string): Promise<NoteChangeResult>;
    setTitle(id: string, title: string): Promise<NoteChangeResult>;
    remove(id: string): Promise<boolean>;
    flush(): Promise<NoteFlushResult>;
    list(): Promise<NoteSummary[]>;
    search(query: string): Promise<NoteSummary[]>;
    get(id: string): Promise<Note | null>;
    onSaved(callback: (ids: string[]) => void): () => void;
    onSaveError(callback: (message: string) => void): () => void;
  };
  settings: {
    get(): Promise<Settings>;
    setDefaultExportFormat(format: ExportFormat): Promise<Settings>;
    onChanged(callback: (settings: Settings) => void): () => void;
  };
  exporter: {
    exportNote(id: string, format?: ExportFormat): Promise<ExportResult>;
    onCommand(callback: (command: AppCommand) => void): () => void;
  };
  clipboard: {
    writeText(text: string): Promise<void>;
  };
  window: {
    initialState: WindowRuntimeState;
    getState(): Promise<WindowRuntimeState>;
    hide(): Promise<void>;
    minimize(): Promise<void>;
    close(): void;
    togglePin(): Promise<WindowRuntimeState>;
    restoreCompact(): Promise<WindowRuntimeState>;
    showContextMenu(): void;
    dragStart(): void;
    dragMove(dx: number, dy: number): void;
    dragEnd(): void;
    resizeStart(direction: import('./types').ResizeDirection): void;
    resizeMove(dx: number, dy: number): void;
    resizeEnd(): void;
    onState(callback: (state: WindowRuntimeState) => void): () => void;
  };
  voice: {
    getState(): Promise<VoiceStatusEvent>;
    start(): Promise<VoiceStatusEvent>;
    stop(): Promise<void>;
    pushAudio(chunk: Float32Array): void;
    onEvent(callback: (event: VoiceBusEvent) => void): () => void;
  };
}
