import { promises as fs, realpathSync } from 'fs';
import * as path from 'path';
import { app, dialog, ipcMain, shell } from 'electron';
import { error, log } from 'electron-log/main';
import { IPC } from './shared-with-frontend/ipc-events.const';
import { SimpleStoreKey } from './shared-with-frontend/simple-store.const';
import { loadSimpleStoreAll, saveSimpleStore } from './simple-store';
import { assertPathOutside, isPathInsideDir } from './file-path-guard';
import { getWin } from './main-window';
import { createSafeIpcError } from './safe-ipc-error';

export interface ZipBackupFolderEntry {
  fileName: string;
  sizeBytes: number;
  mtimeMs: number;
}

const VALID_ZIP_FILENAME_RE = /^[a-zA-Z0-9._-]+\.zip$/;
const AUTO_ROTATE_PREFIX = 'super-productivity-full-backup_';
const DEFAULT_MAX_KEEP = 10;

let _cachedFolder: string | null | undefined = undefined;

const _getFolderPath = async (): Promise<string | null> => {
  if (_cachedFolder !== undefined) {
    return _cachedFolder;
  }
  const all = await loadSimpleStoreAll();
  const stored = all[SimpleStoreKey.ZIP_BACKUP_FOLDER_PATH];
  _cachedFolder = typeof stored === 'string' && stored.trim() ? stored : null;
  return _cachedFolder;
};

const _assertValidZipFileName = (operation: IPC, fileName: string): string => {
  if (typeof fileName !== 'string' || !VALID_ZIP_FILENAME_RE.test(fileName)) {
    throw createSafeIpcError(operation, new Error('Invalid backup file name'));
  }
  return fileName;
};

const _canonicalizeSafeTarget = (
  operation: IPC,
  folderPath: string,
  fileName: string,
): string => {
  const realDir = realpathSync(folderPath);
  const candidate = path.resolve(realDir, fileName);
  if (!isPathInsideDir(realDir, candidate) || path.dirname(candidate) !== realDir) {
    throw createSafeIpcError(
      operation,
      new Error('Backup path escapes configured folder'),
    );
  }
  return candidate;
};

const _listZipEntries = async (folderPath: string): Promise<ZipBackupFolderEntry[]> => {
  let names: string[];
  try {
    names = await fs.readdir(folderPath);
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return [];
    }
    throw e;
  }

  const realDir = realpathSync(folderPath);
  const entries: ZipBackupFolderEntry[] = [];
  for (const name of names) {
    if (!VALID_ZIP_FILENAME_RE.test(name)) {
      continue;
    }
    const full = path.join(realDir, name);
    if (!isPathInsideDir(realDir, full)) {
      continue;
    }
    try {
      const stat = await fs.stat(full);
      if (stat.isFile()) {
        entries.push({
          fileName: name,
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      }
    } catch {
      // Ignore transient files removed concurrently by cloud sync clients.
    }
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return entries;
};

const _rotateOldBackups = async (folderPath: string, maxKeep: number): Promise<void> => {
  const keepCount = Math.max(1, Math.min(100, Math.floor(maxKeep || DEFAULT_MAX_KEEP)));
  const all = await _listZipEntries(folderPath);
  const managed = all.filter((entry) => entry.fileName.startsWith(AUTO_ROTATE_PREFIX));
  const toDelete = managed.slice(keepCount);
  for (const entry of toDelete) {
    try {
      const target = _canonicalizeSafeTarget(
        IPC.ZIP_BACKUP_SAVE,
        folderPath,
        entry.fileName,
      );
      await fs.unlink(target);
      log(`ZipBackupFolder: rotated old backup ${entry.fileName}`);
    } catch (e) {
      error('ZipBackupFolder: failed to delete rotated backup', entry.fileName, e);
    }
  }
};

export const initZipBackupFolderIpc = (): void => {
  ipcMain.handle(
    IPC.ZIP_BACKUP_GET_FOLDER,
    async (): Promise<{ folderPath: string | null }> => {
      const folderPath = await _getFolderPath();
      return { folderPath };
    },
  );

  ipcMain.handle(
    IPC.ZIP_BACKUP_PICK_FOLDER,
    async (): Promise<{ folderPath: string | null; canceled: boolean }> => {
      const win = getWin();
      const current = await _getFolderPath();
      const result = await dialog.showOpenDialog(win, {
        title: 'Select Backup Folder',
        defaultPath: current ?? undefined,
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || !result.filePaths.length) {
        return { folderPath: current, canceled: true };
      }

      const selectedRaw = result.filePaths[0];
      assertPathOutside(app.getPath('userData'), selectedRaw);
      const canonical = realpathSync(selectedRaw);
      await saveSimpleStore(SimpleStoreKey.ZIP_BACKUP_FOLDER_PATH, canonical);
      _cachedFolder = canonical;
      return { folderPath: canonical, canceled: false };
    },
  );

  ipcMain.handle(IPC.ZIP_BACKUP_CLEAR_FOLDER, async (): Promise<{ folderPath: null }> => {
    await saveSimpleStore(SimpleStoreKey.ZIP_BACKUP_FOLDER_PATH, null);
    _cachedFolder = null;
    return { folderPath: null };
  });

  ipcMain.handle(IPC.ZIP_BACKUP_OPEN_FOLDER, async (): Promise<boolean> => {
    const folderPath = await _getFolderPath();
    if (!folderPath) {
      return false;
    }
    const errMsg = await shell.openPath(folderPath);
    return !errMsg;
  });

  ipcMain.handle(
    IPC.ZIP_BACKUP_SAVE,
    async (
      _ev,
      args: { fileName: string; base64Data: string; maxKeep?: number },
    ): Promise<{ fileName: string; sizeBytes: number; mtimeMs: number }> => {
      const folderPath = await _getFolderPath();
      if (!folderPath) {
        throw createSafeIpcError(
          IPC.ZIP_BACKUP_SAVE,
          new Error('No backup folder configured'),
        );
      }
      assertPathOutside(app.getPath('userData'), folderPath);

      const fileName = _assertValidZipFileName(IPC.ZIP_BACKUP_SAVE, args.fileName);
      if (typeof args.base64Data !== 'string' || args.base64Data.length === 0) {
        throw createSafeIpcError(IPC.ZIP_BACKUP_SAVE, new Error('Empty backup payload'));
      }

      await fs.mkdir(folderPath, { recursive: true });
      const targetPath = _canonicalizeSafeTarget(
        IPC.ZIP_BACKUP_SAVE,
        folderPath,
        fileName,
      );
      const tmpPath = path.join(path.dirname(targetPath), `.sp-tmp-${Date.now()}.tmp`);
      const buf = Buffer.from(args.base64Data, 'base64');

      try {
        await fs.writeFile(tmpPath, buf);
        await fs.rename(tmpPath, targetPath);
      } catch (e) {
        try {
          await fs.rm(tmpPath, { force: true });
        } catch {
          // Best-effort cleanup only.
        }
        throw e;
      }

      await _rotateOldBackups(folderPath, args.maxKeep ?? DEFAULT_MAX_KEEP);
      const stat = await fs.stat(targetPath);
      return {
        fileName,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
      };
    },
  );

  ipcMain.handle(IPC.ZIP_BACKUP_LIST, async (): Promise<ZipBackupFolderEntry[]> => {
    const folderPath = await _getFolderPath();
    if (!folderPath) {
      return [];
    }
    assertPathOutside(app.getPath('userData'), folderPath);
    return _listZipEntries(folderPath);
  });

  ipcMain.handle(
    IPC.ZIP_BACKUP_LOAD,
    async (
      _ev,
      args: { fileName: string },
    ): Promise<{ fileName: string; base64Data: string }> => {
      const folderPath = await _getFolderPath();
      if (!folderPath) {
        throw createSafeIpcError(
          IPC.ZIP_BACKUP_LOAD,
          new Error('No backup folder configured'),
        );
      }
      assertPathOutside(app.getPath('userData'), folderPath);

      const fileName = _assertValidZipFileName(IPC.ZIP_BACKUP_LOAD, args.fileName);
      const targetPath = _canonicalizeSafeTarget(
        IPC.ZIP_BACKUP_LOAD,
        folderPath,
        fileName,
      );
      const buf = await fs.readFile(targetPath);
      return {
        fileName,
        base64Data: buf.toString('base64'),
      };
    },
  );
};
