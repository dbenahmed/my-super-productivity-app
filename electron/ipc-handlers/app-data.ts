import { app, ipcMain } from 'electron';
import * as path from 'path';
import { mkdirSync } from 'fs';
import { IPC } from '../shared-with-frontend/ipc-events.const';
import { getBackupDirForDisplay } from '../backup';
import {
  getDefaultUserDataDir,
  readDataFolderConfig,
  writeDataFolderConfig,
} from '../user-data-dir';

export const initAppDataIpc = (): void => {
  ipcMain.handle(IPC.GET_PATH, (ev, name: string) => {
    return app.getPath(name as Parameters<typeof app.getPath>[0]);
  });

  ipcMain.handle(IPC.GET_BACKUP_PATH, () => getBackupDirForDisplay());

  ipcMain.handle(IPC.GET_DATA_FOLDER_INFO, () => {
    const currentDir = app.getPath('userData');
    const defaultDir = getDefaultUserDataDir(app);
    const cfg = readDataFolderConfig(app);
    const isCliOverride = process.argv.some((val) => val.includes('--user-data-dir='));
    return {
      currentDir,
      defaultDir,
      isCustom: !!cfg.customUserDataDir,
      isCliOverride,
      backupDir: getBackupDirForDisplay(),
      clipboardImagesDir: path.join(currentDir, 'clipboard-images'),
    };
  });

  ipcMain.handle(
    IPC.SET_DATA_FOLDER,
    (
      _ev,
      args: { dirPath: string | null; copyExistingData: boolean },
    ): { ok: true; targetDir: string } => {
      const currentDir = app.getPath('userData');
      const defaultDir = getDefaultUserDataDir(app);
      const targetDir = args.dirPath ? path.resolve(args.dirPath.trim()) : defaultDir;

      if (path.resolve(targetDir) !== path.resolve(currentDir)) {
        const rel = path.relative(currentDir, targetDir);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          throw new Error('Data folder cannot be placed inside the current data folder');
        }
      }

      mkdirSync(targetDir, { recursive: true });
      writeDataFolderConfig(app, {
        customUserDataDir: args.dirPath ? targetDir : null,
        pendingMigrationFrom: args.copyExistingData ? currentDir : null,
      });
      return { ok: true, targetDir };
    },
  );
};
