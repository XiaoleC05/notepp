import { contextBridge, ipcRenderer } from 'electron';
import type { AppCommand, ExportFormat, Settings, VoiceStatusEvent } from '../shared/types';
import type { NoteppApi, VoiceBusEvent, WindowRuntimeState } from '../shared/api';

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const argument = (name: string): string | undefined => {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
};

const initialState: WindowRuntimeState = {
  compact: argument('notepp-compact') === '1',
  alwaysOnTop: argument('notepp-pinned') === '1',
  visible: true,
};

const api: NoteppApi = {
  notes: {
    change: (id, content) => ipcRenderer.invoke('notes:change', { id, content }),
    setTitle: (id, title) => ipcRenderer.invoke('notes:set-title', { id, title }),
    remove: (id) => ipcRenderer.invoke('notes:remove', id),
    flush: () => ipcRenderer.invoke('notes:flush'),
    list: () => ipcRenderer.invoke('notes:list'),
    search: (query) => ipcRenderer.invoke('notes:search', query),
    get: (id) => ipcRenderer.invoke('notes:get', id),
    onSaved: (callback) => subscribe<string[]>('notes:saved', callback),
    onSaveError: (callback) => subscribe<string>('notes:error', callback),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    setDefaultExportFormat: (format: ExportFormat) => ipcRenderer.invoke('settings:set-default-format', format),
    onChanged: (callback) => subscribe<Settings>('settings:changed', callback),
  },
  exporter: {
    exportNote: (id, format) => ipcRenderer.invoke('export:note', { id, format }),
    onCommand: (callback) => subscribe<AppCommand>('app:command', callback),
  },
  clipboard: {
    writeText: (text) => ipcRenderer.invoke('clipboard:write-text', text),
  },
  window: {
    initialState,
    getState: () => ipcRenderer.invoke('window:get-state'),
    hide: () => ipcRenderer.invoke('window:hide'),
    minimize: () => ipcRenderer.invoke('window:minimize'),
    close: () => ipcRenderer.send('window:close'),
    togglePin: () => ipcRenderer.invoke('window:toggle-pin'),
    restoreCompact: () => ipcRenderer.invoke('window:restore-compact'),
    showContextMenu: () => ipcRenderer.send('window:show-context-menu'),
    dragStart: () => ipcRenderer.send('window:drag-start'),
    dragMove: (dx, dy) => ipcRenderer.send('window:drag-move', { dx, dy }),
    dragEnd: () => ipcRenderer.send('window:drag-end'),
    resizeStart: (direction) => ipcRenderer.send('window:resize-start', direction),
    resizeMove: (dx, dy) => ipcRenderer.send('window:resize-move', { dx, dy }),
    resizeEnd: () => ipcRenderer.send('window:resize-end'),
    onState: (callback) => subscribe<WindowRuntimeState>('window:state-changed', callback),
  },
  voice: {
    getState: () => ipcRenderer.invoke('voice:get-state'),
    start: () => ipcRenderer.invoke('voice:start'),
    stop: () => ipcRenderer.invoke('voice:stop'),
    pushAudio: (chunk) => ipcRenderer.send('voice:audio', chunk),
    onEvent: (callback) => subscribe<VoiceBusEvent>('voice:event', callback),
  },
};

contextBridge.exposeInMainWorld('notepp', api);
