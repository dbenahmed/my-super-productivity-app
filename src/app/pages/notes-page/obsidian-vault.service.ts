import { Injectable, signal } from '@angular/core';
import { IS_ELECTRON } from '../../app.constants';
import {
  ObsidianFileReadResult,
  ObsidianFileWriteResult,
  ObsidianVaultEntry,
} from '../../../../electron/shared-with-frontend/obsidian-vault.model';

const LS_OBSIDIAN_VAULT_PATH = 'SP_OBSIDIAN_VAULT_PATH';
const LS_OBSIDIAN_RECENT_FILES = 'SP_OBSIDIAN_RECENT_FILES';
const MAX_RECENT_FILES = 6;

@Injectable({
  providedIn: 'root',
})
export class ObsidianVaultService {
  readonly isSupported = IS_ELECTRON;
  readonly vaultPath = signal<string | null>(this._readStoredPath());
  readonly entries = signal<ObsidianVaultEntry[]>([]);
  readonly recentFiles = signal<string[]>(this._readRecentFiles());
  readonly isLoading = signal(false);
  readonly error = signal<string | null>(null);

  async pickVault(): Promise<string | null> {
    if (!IS_ELECTRON) {
      this.error.set('Obsidian vault access requires the desktop app.');
      return null;
    }
    this.error.set(null);
    try {
      let picked: string | null = null;
      if (typeof window.ea?.obsidianPickVault === 'function') {
        picked = await window.ea.obsidianPickVault();
      } else if (typeof window.ea?.showOpenDialog === 'function') {
        const paths = await window.ea.showOpenDialog({
          properties: ['openDirectory'],
          title: 'Select Obsidian Vault Folder',
        });
        picked = paths?.[0] ?? null;
      } else {
        this.error.set(
          'Obsidian vault bridge is unavailable. Restart the Electron app (npm start) to load the latest preload build.',
        );
        return null;
      }

      if (picked) {
        this._saveStoredPath(picked);
        this.vaultPath.set(picked);
        this._saveRecentFiles([]);
        this.recentFiles.set([]);
        await this.refresh();
      }
      return picked;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  clearVault(): void {
    this._saveStoredPath(null);
    this._saveRecentFiles([]);
    this.vaultPath.set(null);
    this.entries.set([]);
    this.recentFiles.set([]);
    this.error.set(null);
  }

  async refresh(): Promise<void> {
    const path = this.vaultPath();
    if (!IS_ELECTRON || !path) {
      this.entries.set([]);
      return;
    }
    if (typeof window.ea?.obsidianListFiles !== 'function') {
      this.error.set(
        'Obsidian vault IPC not loaded. Please restart Electron (npm start) to rebuild the main process.',
      );
      this.entries.set([]);
      return;
    }
    this.isLoading.set(true);
    this.error.set(null);
    try {
      const files = await window.ea.obsidianListFiles(path);
      this.entries.set(files);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
      this.entries.set([]);
    } finally {
      this.isLoading.set(false);
    }
  }

  async readFile(relativePath: string): Promise<ObsidianFileReadResult> {
    const path = this.vaultPath();
    if (!IS_ELECTRON || !path) {
      throw new Error('No Obsidian vault selected');
    }
    const res = await window.ea.obsidianReadFile(path, relativePath);
    this.recordRecentFile(relativePath);
    return res;
  }

  async writeFile(
    relativePath: string,
    content: string,
  ): Promise<ObsidianFileWriteResult> {
    const path = this.vaultPath();
    if (!IS_ELECTRON || !path) {
      throw new Error('No Obsidian vault selected');
    }
    return window.ea.obsidianWriteFile(path, relativePath, content);
  }

  async openInObsidian(relativePath: string): Promise<void> {
    const path = this.vaultPath();
    if (!IS_ELECTRON || !path) {
      return;
    }
    await window.ea.obsidianOpenInApp(path, relativePath);
  }

  async revealInExplorer(relativePath: string): Promise<void> {
    const path = this.vaultPath();
    if (
      !IS_ELECTRON ||
      !path ||
      typeof window.ea?.obsidianRevealInExplorer !== 'function'
    ) {
      return;
    }
    await window.ea.obsidianRevealInExplorer(path, relativePath);
  }

  recordRecentFile(relativePath: string): void {
    const next = [
      relativePath,
      ...this.recentFiles().filter((p) => p !== relativePath),
    ].slice(0, MAX_RECENT_FILES);
    this.recentFiles.set(next);
    this._saveRecentFiles(next);
  }

  private _readStoredPath(): string | null {
    try {
      return localStorage.getItem(LS_OBSIDIAN_VAULT_PATH);
    } catch {
      return null;
    }
  }

  private _saveStoredPath(path: string | null): void {
    try {
      if (path) {
        localStorage.setItem(LS_OBSIDIAN_VAULT_PATH, path);
      } else {
        localStorage.removeItem(LS_OBSIDIAN_VAULT_PATH);
      }
    } catch {
      // ignore storage errors
    }
  }

  private _readRecentFiles(): string[] {
    try {
      const raw = localStorage.getItem(LS_OBSIDIAN_RECENT_FILES);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === 'string')
        : [];
    } catch {
      return [];
    }
  }

  private _saveRecentFiles(files: string[]): void {
    try {
      localStorage.setItem(LS_OBSIDIAN_RECENT_FILES, JSON.stringify(files));
    } catch {
      // ignore storage errors
    }
  }
}
