import {
  app,
  BrowserWindow,
  BrowserWindowConstructorOptions,
  ipcMain,
  screen,
} from 'electron';
import { join } from 'path';
import { assertSecureWebPreferences } from '../web-preferences-guard';
import { IPC } from '../shared-with-frontend/ipc-events.const';
import { getWin } from '../main-window';
import { showOrFocus } from '../various-shared';

export interface QuickCaptureTaskPayload {
  title: string;
  notes?: string;
  target: 'inbox' | 'today';
}

const WINDOW_WIDTH = 560;
const WINDOW_HEIGHT = 176;
const MAX_TITLE_LENGTH = 500;
const MAX_NOTES_LENGTH = 5000;

let quickCaptureWin: BrowserWindow | null = null;
let listenersRegistered = false;

export const normalizeQuickCapturePayload = (
  raw: unknown,
): (QuickCaptureTaskPayload & { keepOpen: boolean }) | null => {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.title !== 'string') {
    return null;
  }
  const title = candidate.title.trim().slice(0, MAX_TITLE_LENGTH);
  if (!title) {
    return null;
  }
  const notes =
    typeof candidate.notes === 'string' && candidate.notes.trim().length > 0
      ? candidate.notes.trim().slice(0, MAX_NOTES_LENGTH)
      : undefined;
  const target: 'inbox' | 'today' = candidate.target === 'today' ? 'today' : 'inbox';
  const keepOpen = candidate.keepOpen === true;
  return { title, notes, target, keepOpen };
};

const registerQuickCaptureIpc = (): void => {
  if (listenersRegistered) {
    return;
  }
  listenersRegistered = true;

  ipcMain.on('quick-capture-submit', (_ev, rawPayload: unknown) => {
    const payload = normalizeQuickCapturePayload(rawPayload);
    if (!payload) {
      return;
    }
    const mainWin = getWin();
    if (mainWin && !mainWin.isDestroyed()) {
      const taskPayload: QuickCaptureTaskPayload = {
        title: payload.title,
        notes: payload.notes,
        target: payload.target,
      };
      mainWin.webContents.send(IPC.QUICK_CAPTURE_ADD_TASK, taskPayload);
    }
    if (!payload.keepOpen && quickCaptureWin && !quickCaptureWin.isDestroyed()) {
      quickCaptureWin.hide();
    }
  });

  ipcMain.on('quick-capture-open-inbox', () => {
    if (quickCaptureWin && !quickCaptureWin.isDestroyed()) {
      quickCaptureWin.hide();
    }
    const mainWin = getWin();
    if (mainWin && !mainWin.isDestroyed()) {
      showOrFocus(mainWin);
      mainWin.webContents.send(IPC.QUICK_CAPTURE_OPEN_INBOX);
    }
  });

  ipcMain.on('quick-capture-close', () => {
    if (quickCaptureWin && !quickCaptureWin.isDestroyed()) {
      quickCaptureWin.hide();
    }
  });

  app.on('before-quit', () => {
    destroyQuickCaptureWindow();
  });
};

const createQuickCaptureWindow = (): BrowserWindow => {
  registerQuickCaptureIpc();

  const webPreferences: BrowserWindowConstructorOptions['webPreferences'] = {
    preload: join(__dirname, 'quick-capture-preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    disableDialogs: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: false,
  };
  assertSecureWebPreferences(webPreferences, 'quick-capture');

  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    webPreferences,
  });

  win.loadFile(join(__dirname, 'quick-capture.html'));

  win.on('blur', () => {
    if (!win.isDestroyed() && win.isVisible()) {
      win.hide();
    }
  });

  win.on('closed', () => {
    if (quickCaptureWin === win) {
      quickCaptureWin = null;
    }
  });

  return win;
};

const positionOnActiveDisplay = (win: BrowserWindow): void => {
  const cursorPoint = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursorPoint);
  const { x, y, width, height } = display.workArea;
  const centerOffset = (width - WINDOW_WIDTH) / 2;
  const posX = Math.round(x + centerOffset);
  const topOffset = Math.min(140, height * 0.18);
  const posY = Math.round(y + topOffset);
  win.setPosition(posX, posY, false);
};

export const toggleQuickCaptureWindow = (): void => {
  if (!quickCaptureWin || quickCaptureWin.isDestroyed()) {
    quickCaptureWin = createQuickCaptureWindow();
    quickCaptureWin.once('ready-to-show', () => {
      if (!quickCaptureWin || quickCaptureWin.isDestroyed()) {
        return;
      }
      positionOnActiveDisplay(quickCaptureWin);
      quickCaptureWin.show();
      quickCaptureWin.focus();
      quickCaptureWin.webContents.send('quick-capture-focus');
    });
    return;
  }

  if (quickCaptureWin.isVisible()) {
    quickCaptureWin.hide();
    return;
  }

  positionOnActiveDisplay(quickCaptureWin);
  quickCaptureWin.show();
  quickCaptureWin.focus();
  quickCaptureWin.webContents.send('quick-capture-focus');
};

export const destroyQuickCaptureWindow = (): void => {
  if (quickCaptureWin && !quickCaptureWin.isDestroyed()) {
    quickCaptureWin.destroy();
  }
  quickCaptureWin = null;
};
