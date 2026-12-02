import { dialog, ipcMain, shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { IPC } from '../shared-with-frontend/ipc-events.const';
import {
  ObsidianFileReadResult,
  ObsidianFileWriteResult,
  ObsidianVaultEntry,
} from '../shared-with-frontend/obsidian-vault.model';
import { getWin } from '../main-window';

const MAX_DEPTH = 8;
const IGNORED_DIRS = new Set(['.obsidian', '.git', '.trash', 'node_modules']);

const resolveVaultFilePath = (vaultPath: string, relativePath: string): string => {
  const resolvedVault = path.resolve(vaultPath);
  const resolvedTarget = path.resolve(resolvedVault, relativePath);
  const normalizedPrefix = resolvedVault.endsWith(path.sep)
    ? resolvedVault
    : resolvedVault + path.sep;

  if (!resolvedTarget.startsWith(normalizedPrefix)) {
    throw new Error('Path escapes Obsidian vault root');
  }
  if (!resolvedTarget.toLowerCase().endsWith('.md')) {
    throw new Error('Only markdown (.md) files are accessible');
  }
  return resolvedTarget;
};

const walkVault = async (
  rootPath: string,
  currentDir: string,
  depth: number,
): Promise<ObsidianVaultEntry[]> => {
  if (depth > MAX_DEPTH) {
    return [];
  }

  let dirEntries: fs.Dirent[];
  try {
    dirEntries = await fs.promises.readdir(currentDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const dirs: ObsidianVaultEntry[] = [];
  const files: ObsidianVaultEntry[] = [];

  for (const entry of dirEntries) {
    if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) {
      continue;
    }

    const fullPath = path.join(currentDir, entry.name);
    const relativePath = path.relative(rootPath, fullPath).split(path.sep).join('/');

    if (entry.isDirectory()) {
      const children = await walkVault(rootPath, fullPath, depth + 1);
      if (children.length > 0) {
        dirs.push({
          name: entry.name,
          relativePath,
          isDirectory: true,
          children,
        });
      }
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      let modifiedMs: number | undefined;
      try {
        const stat = await fs.promises.stat(fullPath);
        modifiedMs = stat.mtimeMs;
      } catch {
        modifiedMs = undefined;
      }
      files.push({
        name: entry.name,
        relativePath,
        isDirectory: false,
        modifiedMs,
      });
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  return [...dirs, ...files];
};

export const initObsidianVaultIpc = (): void => {
  ipcMain.handle(IPC.OBSIDIAN_PICK_VAULT, async (): Promise<string | null> => {
    const win = getWin();
    const res = win
      ? await dialog.showOpenDialog(win, {
          properties: ['openDirectory'],
          title: 'Select Obsidian Vault Folder',
        })
      : await dialog.showOpenDialog({
          properties: ['openDirectory'],
          title: 'Select Obsidian Vault Folder',
        });

    if (res.canceled || res.filePaths.length === 0) {
      return null;
    }
    return res.filePaths[0];
  });

  ipcMain.handle(
    IPC.OBSIDIAN_LIST_FILES,
    async (_ev, vaultPath: string): Promise<ObsidianVaultEntry[]> => {
      if (!vaultPath || typeof vaultPath !== 'string') {
        return [];
      }
      const resolvedVault = path.resolve(vaultPath);
      return walkVault(resolvedVault, resolvedVault, 0);
    },
  );

  ipcMain.handle(
    IPC.OBSIDIAN_READ_FILE,
    async (
      _ev,
      vaultPath: string,
      relativePath: string,
    ): Promise<ObsidianFileReadResult> => {
      const targetPath = resolveVaultFilePath(vaultPath, relativePath);
      const [content, stat] = await Promise.all([
        fs.promises.readFile(targetPath, 'utf-8'),
        fs.promises.stat(targetPath),
      ]);
      return { content, modifiedMs: stat.mtimeMs };
    },
  );

  ipcMain.handle(
    IPC.OBSIDIAN_WRITE_FILE,
    async (
      _ev,
      vaultPath: string,
      relativePath: string,
      content: string,
    ): Promise<ObsidianFileWriteResult> => {
      const targetPath = resolveVaultFilePath(vaultPath, relativePath);
      await fs.promises.writeFile(targetPath, content, 'utf-8');
      const stat = await fs.promises.stat(targetPath);
      return { modifiedMs: stat.mtimeMs };
    },
  );

  ipcMain.handle(
    IPC.OBSIDIAN_OPEN_IN_APP,
    async (_ev, vaultPath: string, relativePath: string): Promise<void> => {
      resolveVaultFilePath(vaultPath, relativePath);
      const vaultName = path.basename(path.resolve(vaultPath));
      const fileNoExt = relativePath.replace(/\.md$/i, '');
      const uri = `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(fileNoExt)}`;
      await shell.openExternal(uri);
    },
  );

  ipcMain.handle(
    IPC.OBSIDIAN_REVEAL_IN_EXPLORER,
    async (_ev, vaultPath: string, relativePath: string): Promise<void> => {
      const targetPath = resolveVaultFilePath(vaultPath, relativePath);
      shell.showItemInFolder(targetPath);
    },
  );
};
