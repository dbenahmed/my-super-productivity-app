import type { App } from 'electron';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { join, resolve } from 'path';

export interface DataFolderConfig {
  customUserDataDir: string | null;
  pendingMigrationFrom?: string | null;
}

const SKIP_MIGRATION_NAMES = new Set([
  'Cache',
  'Code Cache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GPUCache',
  'ShaderCache',
  'Crashpad',
  'logs',
  'lockfile',
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  'data-folder.json',
]);

/**
 * The snap userData dir: $SNAP_USER_COMMON, which survives refreshes, instead
 * of the per-revision $SNAP_USER_DATA default. Undefined outside snap and when
 * `--user-data-dir` is passed (start-app.ts applies that one).
 */
export const resolveSnapUserDataDir = ({
  argv,
  env,
  platform,
  appName,
}: {
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  appName: string;
}): string | undefined => {
  if (argv.some((val) => val.includes('--user-data-dir='))) {
    return undefined;
  }
  if (platform === 'linux' && env.SNAP && env.SNAP_USER_COMMON) {
    return join(env.SNAP_USER_COMMON, '.config', appName);
  }
  return undefined;
};

/**
 * Must run before `app.requestSingleInstanceLock()`: Electron creates the
 * singleton lock in the userData dir current at that call. Locking first put
 * it in the per-revision snap dir while IndexedDB lives in the common dir, so
 * instances of two snap revisions did not exclude each other and both opened
 * the same LevelDB (#11049).
 */
export const applySnapUserDataDir = (app: App): void => {
  const dir = resolveSnapUserDataDir({
    argv: process.argv,
    env: process.env,
    platform: process.platform,
    appName: app.getName(),
  });
  if (dir) {
    app.setPath('userData', dir);
    app.setAppLogsPath();
  }
};

export const getDefaultUserDataDir = (app: App): string => {
  const snapDir = resolveSnapUserDataDir({
    argv: [],
    env: process.env,
    platform: process.platform,
    appName: app.getName(),
  });
  return snapDir ?? join(app.getPath('appData'), app.getName());
};

export const getDataFolderConfigPath = (app: App): string =>
  join(getDefaultUserDataDir(app), 'data-folder.json');

export const readDataFolderConfig = (app: App): DataFolderConfig => {
  try {
    const raw = readFileSync(getDataFolderConfigPath(app), 'utf8');
    const parsed = JSON.parse(raw) as Partial<DataFolderConfig>;
    return {
      customUserDataDir:
        typeof parsed.customUserDataDir === 'string' && parsed.customUserDataDir.trim()
          ? parsed.customUserDataDir.trim()
          : null,
      pendingMigrationFrom:
        typeof parsed.pendingMigrationFrom === 'string' &&
        parsed.pendingMigrationFrom.trim()
          ? parsed.pendingMigrationFrom.trim()
          : null,
    };
  } catch {
    return { customUserDataDir: null, pendingMigrationFrom: null };
  }
};

export const writeDataFolderConfig = (app: App, cfg: DataFolderConfig): void => {
  const configPath = getDataFolderConfigPath(app);
  const parentDir = join(getDefaultUserDataDir(app));
  mkdirSync(parentDir, { recursive: true });
  writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf8');
};

const migrateUserDataDir = (fromDir: string, toDir: string): void => {
  if (!existsSync(fromDir) || resolve(fromDir) === resolve(toDir)) {
    return;
  }
  mkdirSync(toDir, { recursive: true });
  for (const name of readdirSync(fromDir)) {
    if (SKIP_MIGRATION_NAMES.has(name)) continue;
    const src = join(fromDir, name);
    const dst = join(toDir, name);
    try {
      cpSync(src, dst, { recursive: true, force: false, errorOnExist: false });
    } catch {
      // Skip locked/unreadable entries without aborting startup
    }
  }
};

export const applyStartupUserDataDir = (app: App): void => {
  const hasCliOverride = process.argv.some((val) => val.includes('--user-data-dir='));
  if (hasCliOverride) {
    return;
  }

  const cfg = readDataFolderConfig(app);
  if (cfg.customUserDataDir) {
    const targetDir = resolve(cfg.customUserDataDir);
    try {
      mkdirSync(targetDir, { recursive: true });
      if (cfg.pendingMigrationFrom) {
        migrateUserDataDir(resolve(cfg.pendingMigrationFrom), targetDir);
        writeDataFolderConfig(app, { customUserDataDir: targetDir });
      }
      app.setPath('userData', targetDir);
      app.setAppLogsPath();
      return;
    } catch {
      // Fall back to default/snap userData directory if custom directory is unavailable
    }
  }

  applySnapUserDataDir(app);
};
