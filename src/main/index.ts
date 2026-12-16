import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  session,
  shell,
  type MenuItemConstructorOptions,
  type Rectangle,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteText, NoteService } from './notes';
import { SettingsService } from './settings';
import { renderExportBuffer, writeExportToDirectory } from './exporters';
import { suggestedFileName, uniqueFilePath } from './exporters/format';
import { createVoiceController, type VoiceController } from './voice';
import { resolvePaths } from './path-config';
import {
  COMPACT_SIZE,
  DEFAULT_WINDOW_SIZE,
  MIN_EXPANDED_SIZE,
  centerRect,
  clampRectToWorkArea,
  isCollapseSize,
  isRect,
  resizeRect,
} from '../shared/geometry';
import {
  EXPORT_LABELS,
  isExportFormat,
  type AppCommand,
  type ExportFormat,
  type ResizeDirection,
  type WindowState,
} from '../shared/types';
import type { VoiceBusEvent, WindowRuntimeState } from '../shared/api';

app.setName('note++');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.env.NOTEPP_TEST_AUDIO_FILE) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  app.commandLine.appendSwitch(
    'use-file-for-fake-audio-capture',
    path.resolve(process.env.NOTEPP_TEST_AUDIO_FILE),
  );
}
const resolvedPaths = resolvePaths({
  appDataDir: path.join(app.getPath('appData'), 'note++'),
  documentsDir: app.getPath('documents'),
  envDataDir: process.env.NOTEPP_DATA_DIR,
  envExportDir: process.env.NOTEPP_EXPORT_DIR,
});
const DATA_DIR = resolvedPaths.dataDir;
const EXPORT_DIR = resolvedPaths.exportDir;
app.setPath('userData', DATA_DIR);
fs.mkdirSync(DATA_DIR, { recursive: true });
try {
  fs.mkdirSync(EXPORT_DIR, { recursive: true });
} catch {
  // A missing or read-only export target is reported by the save dialog later.
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let noteService: NoteService;
let settingsService: SettingsService;
let voiceController: VoiceController;

let compact = false;
let alwaysOnTop = false;
let expandedBounds: Rectangle;
let initialBounds: Rectangle;
let switching = false;
let dragOrigin: Rectangle | null = null;
let resizeOrigin: Rectangle | null = null;
let resizeDirection: ResizeDirection | null = null;
let resizeGesture = false;
let persistTimer: NodeJS.Timeout | null = null;
let collapseTimer: NodeJS.Timeout | null = null;
let isQuitting = false;

const stateFilePath = () => path.join(DATA_DIR, 'window-state.json');

function readingStateFile(): Partial<WindowState> {
  try {
    const raw = fs.readFileSync(stateFilePath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<WindowState>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function initialiseGeometry(): void {
  const saved = readingStateFile();
  const primary = screen.getPrimaryDisplay().workArea;
  const savedExpanded = isRect(saved.expandedBounds) && !isCollapseSize(saved.expandedBounds)
    ? saved.expandedBounds
    : null;
  const baseExpanded = savedExpanded
    ? clampRectToWorkArea(savedExpanded, screen.getDisplayMatching(savedExpanded).workArea)
    : centerRect(DEFAULT_WINDOW_SIZE, primary);
  compact = saved.compact === true;
  alwaysOnTop = saved.alwaysOnTop === true;
  expandedBounds = baseExpanded;

  if (compact) {
    const fallback = {
      x: baseExpanded.x,
      y: baseExpanded.y,
      width: COMPACT_SIZE.width,
      height: COMPACT_SIZE.height,
    };
    const source = isRect(saved.currentBounds) ? saved.currentBounds : fallback;
    const display = screen.getDisplayMatching(source);
    initialBounds = clampRectToWorkArea(
      { x: source.x, y: source.y, width: COMPACT_SIZE.width, height: COMPACT_SIZE.height },
      display.workArea,
    );
  } else {
    const current = isRect(saved.currentBounds) && !isCollapseSize(saved.currentBounds)
      ? saved.currentBounds
      : expandedBounds;
    const display = screen.getDisplayMatching(current);
    initialBounds = clampRectToWorkArea(current, display.workArea);
    expandedBounds = initialBounds;
  }
}

function resourcePath(name: string): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'assets', name)
    : path.join(__dirname, '..', 'resources', name);
}

function voiceResourceDir(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'runtime');
  return path.join(__dirname, '..');
}

function runtimeState(): WindowRuntimeState {
  return {
    alwaysOnTop,
    compact,
    visible: !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible(),
  };
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function notifyState(): void {
  sendToRenderer('window:state-changed', runtimeState());
}

function saveWindowStateNow(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const savedCurrent = readingStateFile().currentBounds;
  let currentBounds: Rectangle | null = isRect(savedCurrent) ? savedCurrent : null;
  if (mainWindow && !mainWindow.isDestroyed() && !switching) {
    const live = mainWindow.getBounds();
    if (compact) {
      currentBounds = live;
    } else if (!isCollapseSize(live)) {
      expandedBounds = live;
      currentBounds = live;
    }
  }
  const toPersist: WindowState = {
    expandedBounds,
    currentBounds,
    compact,
    alwaysOnTop,
  };
  try {
    atomicWriteText(stateFilePath(), `${JSON.stringify(toPersist, null, 2)}\n`);
  } catch (error) {
    console.error('Unable to persist window state', error);
  }
}

function schedulePersist(delay = 160): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    saveWindowStateNow();
  }, delay);
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  refreshTrayMenu();
  notifyState();
}

function hideMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  sendToRenderer('app:command', 'stop-voice');
  noteService.flushAllSync();
  mainWindow.hide();
  refreshTrayMenu();
  notifyState();
}

function toggleMainWindow(): void {
  if (mainWindow?.isVisible()) hideMainWindow();
  else showMainWindow();
}

function setAlwaysOnTop(next: boolean): void {
  alwaysOnTop = next;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(next);
  saveWindowStateNow();
  refreshTrayMenu();
  notifyState();
}

function collapseToBar(triggerBounds?: Rectangle): void {
  if (!mainWindow || mainWindow.isDestroyed() || compact || switching) return;
  if (collapseTimer) {
    clearTimeout(collapseTimer);
    collapseTimer = null;
  }
  const from = triggerBounds ?? mainWindow.getBounds();
  switching = true;
  try {
    compact = true;
    const display = screen.getDisplayMatching(from);
    const target = clampRectToWorkArea(
      { x: from.x, y: from.y, width: COMPACT_SIZE.width, height: COMPACT_SIZE.height },
      display.workArea,
    );
    mainWindow.setResizable(false);
    mainWindow.setMinimumSize(COMPACT_SIZE.width, COMPACT_SIZE.height);
    mainWindow.setBounds(target);
    dragOrigin = null;
  } finally {
    switching = false;
  }
  saveWindowStateNow();
  refreshTrayMenu();
  notifyState();
}

function restoreFromCompact(): WindowRuntimeState {
  if (!mainWindow || mainWindow.isDestroyed() || !compact) return runtimeState();
  switching = true;
  try {
    compact = false;
    const desired = !isCollapseSize(expandedBounds)
      ? expandedBounds
      : centerRect(DEFAULT_WINDOW_SIZE, screen.getPrimaryDisplay().workArea);
    const target = clampRectToWorkArea(desired, screen.getDisplayMatching(desired).workArea);
    mainWindow.setResizable(true);
    mainWindow.setMinimumSize(MIN_EXPANDED_SIZE.width, MIN_EXPANDED_SIZE.height);
    mainWindow.setBounds(target);
    expandedBounds = target;
    showMainWindow();
    mainWindow.focus();
  } finally {
    switching = false;
  }
  saveWindowStateNow();
  refreshTrayMenu();
  notifyState();
  return runtimeState();
}

function scheduleCollapseCheck(delay = 180): void {
  if (collapseTimer) clearTimeout(collapseTimer);
  collapseTimer = setTimeout(() => {
    collapseTimer = null;
    checkForCollapse();
  }, delay);
}

function checkForCollapse(): void {
  if (!mainWindow || mainWindow.isDestroyed() || compact || switching) return;
  const bounds = mainWindow.getBounds();
  if (isCollapseSize(bounds)) {
    collapseToBar(bounds);
  } else {
    expandedBounds = bounds;
    schedulePersist(80);
  }
}

function attachWindowLifecycle(win: BrowserWindow): void {
  win.on('move', () => {
    if (switching || resizeGesture) return;
    const bounds = win.getBounds();
    if (compact || !isCollapseSize(bounds)) {
      if (!compact) expandedBounds = bounds;
      schedulePersist();
    }
  });
  win.on('resize', () => {
    if (switching || compact || resizeGesture) return;
    const bounds = win.getBounds();
    if (!isCollapseSize(bounds)) {
      expandedBounds = bounds;
      schedulePersist();
    }
    scheduleCollapseCheck(180);
  });
  win.on('resized', () => {
    if (switching || compact || resizeGesture) return;
    checkForCollapse();
  });
  win.on('show', () => {
    refreshTrayMenu();
    notifyState();
  });
  win.on('hide', () => {
    refreshTrayMenu();
    notifyState();
  });
  win.on('minimize', () => {
    refreshTrayMenu();
    notifyState();
  });
  win.on('restore', () => {
    refreshTrayMenu();
    notifyState();
  });
  win.on('closed', () => {
    mainWindow = null;
  });
}

function createMainWindow(): void {
  const browserOptions: Electron.BrowserWindowConstructorOptions = {
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: compact ? COMPACT_SIZE.width : MIN_EXPANDED_SIZE.width,
    minHeight: compact ? COMPACT_SIZE.height : MIN_EXPANDED_SIZE.height,
    show: false,
    frame: false,
    transparent: false,
    backgroundColor: '#F7F5F0',
    hasShadow: true,
    thickFrame: true,
    resizable: !compact,
    movable: true,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop,
    title: 'note++',
    icon: resourcePath('icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
      additionalArguments: [
        `--notepp-compact=${compact ? '1' : '0'}`,
        `--notepp-pinned=${alwaysOnTop ? '1' : '0'}`,
      ],
    },
  };
  mainWindow = new BrowserWindow(browserOptions);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable || !mainWindow) return;
    const template: MenuItemConstructorOptions[] = [
      { label: '撤销', role: 'undo', enabled: params.editFlags.canUndo },
      { label: '重做', role: 'redo', enabled: params.editFlags.canRedo },
      { type: 'separator' },
      { label: '剪切', role: 'cut', enabled: params.editFlags.canCut },
      { label: '复制', role: 'copy', enabled: params.editFlags.canCopy },
      { label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste },
      { label: '全选', role: 'selectAll', enabled: params.editFlags.canSelectAll },
    ];
    Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });

  attachWindowLifecycle(mainWindow);

  const rendererEntry = path.join(__dirname, '..', 'dist', 'renderer', 'index.html');
  void mainWindow.loadFile(rendererEntry);

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (compact) {
      mainWindow.setBounds(initialBounds);
      mainWindow.setResizable(false);
      mainWindow.setMinimumSize(COMPACT_SIZE.width, COMPACT_SIZE.height);
    }
    mainWindow.show();
    mainWindow.focus();
    refreshTrayMenu();
    notifyState();
  });
}

function menuTemplate(): MenuItemConstructorOptions[] {
  const visible = !!mainWindow && mainWindow.isVisible();
  return [
    {
      label: visible ? '隐藏到托盘' : '显示 note++',
      click: () => toggleMainWindow(),
    },
    { type: 'separator' },
    {
      label: '固定在最上层',
      type: 'checkbox',
      checked: alwaysOnTop,
      click: (item) => setAlwaysOnTop(item.checked),
    },
    {
      label: '导出当前笔记…',
      click: () => {
        showMainWindow();
        mainWindow?.webContents.send('app:command', 'export-current' satisfies AppCommand);
      },
    },
    { type: 'separator' },
    { label: '退出 note++', click: () => app.quit() },
  ];
}

function refreshTrayMenu(): void {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate(menuTemplate()));
  tray.setToolTip(alwaysOnTop ? 'note++ · 已固定在最上层' : 'note++ · 本地笔记');
}

function createTray(): void {
  const iconPath = resourcePath('tray-32.png');
  let icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) icon = nativeImage.createEmpty();
  tray = new Tray(icon);
  tray.on('click', () => toggleMainWindow());
  refreshTrayMenu();
}

function handleExportCommand(format?: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  showMainWindow();
  mainWindow.webContents.send('app:command', format ? 'export-current' : ('export-current' satisfies AppCommand));
}

function registerPermissions(): void {
  const isAllowed = (webContents: Electron.WebContents | null, permission: string) =>
    permission === 'media' && webContents === mainWindow?.webContents;
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(isAllowed(webContents, permission));
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return isAllowed(webContents, permission);
  });
}

function registerIpc(): void {
  ipcMain.handle('notes:change', (_event, payload: { id?: string; content?: string }) => {
    if (!payload || typeof payload.id !== 'string' || typeof payload.content !== 'string') {
      throw new Error('无效的笔记数据');
    }
    return noteService.change(payload.id, payload.content);
  });
  ipcMain.handle('notes:flush', () => noteService.flushAllSync());
  ipcMain.handle('notes:set-title', (_event, payload: { id?: string; title?: string }) => {
    if (!payload || typeof payload.id !== 'string' || typeof payload.title !== 'string') {
      throw new Error('无效的标题数据');
    }
    return noteService.setTitle(payload.id, payload.title);
  });
  ipcMain.handle('notes:remove', (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('无效的笔记编号');
    return noteService.remove(id);
  });
  ipcMain.handle('notes:list', () => noteService.list());
  ipcMain.handle('notes:search', (_event, query: unknown) => {
    return noteService.search(typeof query === 'string' ? query : '');
  });
  ipcMain.handle('notes:get', (_event, id: unknown) => {
    return typeof id === 'string' ? noteService.get(id) : null;
  });

  ipcMain.handle('settings:get', () => settingsService.get());
  ipcMain.handle('settings:set-default-format', (_event, format: unknown) => {
    if (!isExportFormat(format)) throw new Error('不支持的导出格式');
    const updated = settingsService.setDefaultExportFormat(format);
    sendToRenderer('settings:changed', updated);
    return updated;
  });

  ipcMain.handle('export:note', async (_event, payload: { id?: string; format?: ExportFormat }) => {
    if (!payload || typeof payload.id !== 'string') return { canceled: true };
    noteService.flushAllSync();
    const note = noteService.get(payload.id);
    if (!note) return { canceled: true };
    const format: ExportFormat = isExportFormat(payload.format)
      ? payload.format
      : settingsService.get().defaultExportFormat;
    const testDir = process.env.NOTEPP_TEST_EXPORT_DIR;
    if (testDir) {
      const filePath = await writeExportToDirectory(note, format, path.resolve(testDir));
      return { canceled: false, filePath, format };
    }
    const suggested = suggestedFileName(note, format);
    let exportBase = EXPORT_DIR;
    try {
      fs.mkdirSync(exportBase, { recursive: true });
    } catch {
      exportBase = app.getPath('documents');
    }
    const defaultPath = path.join(exportBase, suggested);
    const saveOptions: Electron.SaveDialogOptions = {
      title: '导出当前笔记',
      buttonLabel: '导出',
      defaultPath,
      filters: [{ name: EXPORT_LABELS[format], extensions: [format] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    };
    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, saveOptions)
      : await dialog.showSaveDialog(saveOptions);
    if (result.canceled || !result.filePath) return { canceled: true, format };
    const buffer = await renderExportBuffer(note, format);
    fs.mkdirSync(path.dirname(result.filePath), { recursive: true });
    fs.writeFileSync(result.filePath, buffer);
    return { canceled: false, filePath: result.filePath, format };
  });

  ipcMain.handle('clipboard:write-text', (_event, text: unknown) => {
    if (typeof text !== 'string') throw new Error('无效的复制内容');
    clipboard.writeText(text);
  });
  ipcMain.handle('window:get-state', () => runtimeState());
  ipcMain.handle('window:hide', () => {
    hideMainWindow();
  });
  ipcMain.handle('window:minimize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.minimize();
  });
  ipcMain.on('window:close', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.close();
  });
  ipcMain.handle('window:toggle-pin', () => {
    setAlwaysOnTop(!alwaysOnTop);
    return runtimeState();
  });
  ipcMain.handle('window:restore-compact', () => restoreFromCompact());
  ipcMain.on('window:show-context-menu', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      Menu.buildFromTemplate(menuTemplate()).popup({ window: mainWindow });
    }
  });
  ipcMain.on('window:drag-start', () => {
    if (mainWindow && !mainWindow.isDestroyed()) dragOrigin = mainWindow.getBounds();
  });
  ipcMain.on('window:drag-move', (_event, delta: { dx?: number; dy?: number }) => {
    if (!mainWindow || mainWindow.isDestroyed() || !dragOrigin) return;
    const dx = Number(delta?.dx);
    const dy = Number(delta?.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    mainWindow.setPosition(Math.round(dragOrigin.x + dx), Math.round(dragOrigin.y + dy));
  });
  ipcMain.on('window:drag-end', () => {
    dragOrigin = null;
    schedulePersist(40);
  });
  ipcMain.on('window:resize-start', (_event, direction: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || compact) return;
    const allowed: ResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
    if (typeof direction !== 'string' || !allowed.includes(direction as ResizeDirection)) return;
    resizeDirection = direction as ResizeDirection;
    resizeOrigin = mainWindow.getBounds();
    resizeGesture = true;
    if (collapseTimer) {
      clearTimeout(collapseTimer);
      collapseTimer = null;
    }
  });
  ipcMain.on('window:resize-move', (_event, delta: { dx?: number; dy?: number }) => {
    if (!mainWindow || mainWindow.isDestroyed() || !resizeGesture || !resizeOrigin || !resizeDirection) return;
    const dx = Number(delta?.dx);
    const dy = Number(delta?.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    mainWindow.setBounds(resizeRect(resizeOrigin, resizeDirection, dx, dy));
  });
  ipcMain.on('window:resize-end', () => {
    if (!mainWindow || mainWindow.isDestroyed() || !resizeGesture) return;
    resizeGesture = false;
    resizeOrigin = null;
    resizeDirection = null;
    const bounds = mainWindow.getBounds();
    if (isCollapseSize(bounds)) {
      collapseToBar(bounds);
    } else {
      expandedBounds = bounds;
      saveWindowStateNow();
    }
  });

  ipcMain.handle('voice:get-state', () => voiceController.getState());
  ipcMain.handle('voice:start', async () => voiceController.start());
  ipcMain.handle('voice:stop', async () => voiceController.stop());
  ipcMain.on('voice:audio', (_event, chunk: unknown) => {
    if (chunk instanceof Float32Array) voiceController.pushAudio(chunk);
    else if (chunk instanceof ArrayBuffer) voiceController.pushAudio(new Float32Array(chunk));
  });
}

function wireServices(): void {
  noteService.on('saved', (ids: string[]) => sendToRenderer('notes:saved', ids));
  noteService.on('save-error', (message: string) => sendToRenderer('notes:error', message));
  voiceController = createVoiceController({
    send: (event: VoiceBusEvent) => sendToRenderer('voice:event', event),
    resourceDir: voiceResourceDir,
    dataDir: () => DATA_DIR,
  });
}

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    showMainWindow();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.notepp.desktop');
    initialiseGeometry();
    settingsService = new SettingsService(DATA_DIR);
    noteService = new NoteService(DATA_DIR);
    wireServices();
    registerPermissions();
    registerIpc();
    createMainWindow();
    createTray();
  }).catch((error) => {
    console.error('note++ failed to start', error);
  });

  app.on('before-quit', () => {
    isQuitting = true;
    try {
      noteService?.flushAllSync();
    } catch {
      // Keep quitting even if the last flush hits a locked file.
    }
    try {
      saveWindowStateNow();
    } catch {
      // Geometry persistence must not block shutdown.
    }
    try {
      voiceController?.dispose();
    } catch {
      // The worker is best-effort terminated on shutdown.
    }
  });

  app.on('will-quit', () => {
    tray?.destroy();
    tray = null;
  });

  app.on('window-all-closed', () => {
    if (isQuitting || process.platform !== 'darwin') app.quit();
  });
}
