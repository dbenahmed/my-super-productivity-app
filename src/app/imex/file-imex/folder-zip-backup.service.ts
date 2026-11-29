import { inject, Injectable, signal } from '@angular/core';
import { IS_ELECTRON } from '../../app.constants';
import { Log } from '../../core/log';
import { FullBackupBundleService } from './full-backup-bundle.service';
import type { AutoBackupInterval } from './gdrive-backup.service';

export interface FolderZipBackupEntry {
  fileName: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface FolderZipBackupConfig {
  autoBackupInterval: AutoBackupInterval;
  maxBackupsToKeep: number;
  lastBackupAt?: number;
  lastBackupFileName?: string;
  lastError?: string;
}

const STORAGE_KEY = 'sp_tt_folder_zip_backup_cfg';

const DEFAULT_CONFIG: FolderZipBackupConfig = {
  autoBackupInterval: 'off',
  maxBackupsToKeep: 10,
};

const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
};

const base64ToArrayBuffer = (base64: string): ArrayBuffer => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
};

@Injectable({
  providedIn: 'root',
})
export class FolderZipBackupService {
  private readonly _fullBackupBundle = inject(FullBackupBundleService);

  private readonly _config = signal<FolderZipBackupConfig>(this._loadConfig());
  private readonly _folderPath = signal<string | null>(null);
  private readonly _backups = signal<FolderZipBackupEntry[]>([]);
  private readonly _isBusy = signal(false);

  readonly config = this._config.asReadonly();
  readonly folderPath = this._folderPath.asReadonly();
  readonly backups = this._backups.asReadonly();
  readonly isBusy = this._isBusy.asReadonly();

  updateConfig(partial: Partial<FolderZipBackupConfig>): void {
    const next: FolderZipBackupConfig = {
      ...this._config(),
      ...partial,
      maxBackupsToKeep: Math.max(
        1,
        Math.min(
          100,
          Math.floor(partial.maxBackupsToKeep ?? this._config().maxBackupsToKeep ?? 10),
        ),
      ),
    };
    this._saveConfig(next);
  }

  async refresh(): Promise<void> {
    if (!IS_ELECTRON || !window.ea?.zipBackupGetFolder) {
      return;
    }
    try {
      const { folderPath } = await window.ea.zipBackupGetFolder();
      this._folderPath.set(folderPath);
      if (folderPath) {
        const list = await window.ea.zipBackupList();
        this._backups.set(list);
      } else {
        this._backups.set([]);
      }
    } catch (e) {
      Log.err('FolderZipBackupService: refresh failed', e);
    }
  }

  async pickFolder(): Promise<string | null> {
    if (!IS_ELECTRON || !window.ea?.zipBackupPickFolder) {
      return null;
    }
    const res = await window.ea.zipBackupPickFolder();
    this._folderPath.set(res.folderPath);
    if (!res.canceled && res.folderPath) {
      await this.refresh();
    }
    return res.folderPath;
  }

  async clearFolder(): Promise<void> {
    if (!IS_ELECTRON || !window.ea?.zipBackupClearFolder) {
      return;
    }
    await window.ea.zipBackupClearFolder();
    this._folderPath.set(null);
    this._backups.set([]);
    this.updateConfig({ autoBackupInterval: 'off', lastError: undefined });
  }

  async openFolder(): Promise<void> {
    if (!IS_ELECTRON || !window.ea?.zipBackupOpenFolder) {
      return;
    }
    await window.ea.zipBackupOpenFolder();
  }

  async backupNow(): Promise<FolderZipBackupEntry> {
    if (!IS_ELECTRON || !window.ea?.zipBackupSave) {
      throw new Error('Local backup folder is only available on Desktop.');
    }
    const currentFolder = this._folderPath();
    if (!currentFolder) {
      throw new Error('Please choose a backup folder first.');
    }

    this._isBusy.set(true);
    try {
      const { fileName, blob } = await this._fullBackupBundle.buildFullBackupZip();
      const base64Data = arrayBufferToBase64(await blob.arrayBuffer());
      const entry = await window.ea.zipBackupSave({
        fileName,
        base64Data,
        maxKeep: this._config().maxBackupsToKeep,
      });

      this.updateConfig({
        lastBackupAt: Date.now(),
        lastBackupFileName: entry.fileName,
        lastError: undefined,
      });
      await this.refresh();
      return entry;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      Log.err('FolderZipBackupService: backupNow failed', e);
      this.updateConfig({ lastError: msg });
      throw e;
    } finally {
      this._isBusy.set(false);
    }
  }

  async loadBackupBuffer(fileName: string): Promise<ArrayBuffer> {
    if (!IS_ELECTRON || !window.ea?.zipBackupLoad) {
      throw new Error('Local backup folder is only available on Desktop.');
    }
    this._isBusy.set(true);
    try {
      const { base64Data } = await window.ea.zipBackupLoad({ fileName });
      return base64ToArrayBuffer(base64Data);
    } finally {
      this._isBusy.set(false);
    }
  }

  private _loadConfig(): FolderZipBackupConfig {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return { ...DEFAULT_CONFIG };
      }
      const parsed = JSON.parse(raw) as Partial<FolderZipBackupConfig>;
      return {
        ...DEFAULT_CONFIG,
        ...parsed,
        maxBackupsToKeep: Math.max(1, Math.min(100, parsed.maxBackupsToKeep ?? 10)),
      };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  private _saveConfig(cfg: FolderZipBackupConfig): void {
    this._config.set(cfg);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch (e) {
      Log.err('FolderZipBackupService: failed to persist config', e);
    }
  }
}
