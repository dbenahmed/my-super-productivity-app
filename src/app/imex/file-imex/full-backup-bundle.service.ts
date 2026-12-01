import { inject, Injectable } from '@angular/core';
import { BackupService } from '../../op-log/backup/backup.service';
import { ClipboardImageService } from '../../core/clipboard-image/clipboard-image.service';
import { StoredTheme, ThemeStorageService } from '../../core/theme/theme-storage.service';
import { CustomThemeService } from '../../core/theme/custom-theme.service';
import { DarkModeCfg, GlobalThemeService } from '../../core/theme/global-theme.service';
import { LS } from '../../core/persistence/storage-keys.const';
import { AiHandoffService } from '../../features/tasks/ai-handoff.service';
import { EisenhowerMatrixService } from '../../features/eisenhower/eisenhower-matrix.service';
import { DayLogService } from '../../features/schedule/day-log/day-log.service';
import { MIME_TYPE_EXTENSIONS } from '../../../../electron/shared-with-frontend/mime-type-mapping.const';
import { getBackupTimestamp } from '../../../../electron/shared-with-frontend/get-backup-timestamp';
import { IS_ELECTRON } from '../../app.constants';
import { IS_NATIVE_PLATFORM } from '../../util/is-native-platform';
import { createZipBlob, readZipEntries, ZipEntryInput } from './zip-archive.util';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const SAFE_LOCAL_STORAGE_KEYS: readonly string[] = [
  LS.DARK_MODE,
  LS.CUSTOM_THEME,
  LS.SELECTED_TIME_VIEW,
  LS.SCHEDULE_WEEK_ROW_HEIGHT,
  LS.IS_PROJECT_LIST_EXPANDED,
  LS.IS_TAG_LIST_EXPANDED,
  LS.IS_VIEW_LIST_EXPANDED,
  LS.DONE_TASKS_HIDDEN,
  LS.LATER_TODAY_TASKS_HIDDEN,
  LS.OVERDUE_TASKS_HIDDEN,
  LS.IS_ADD_TO_BOTTOM,
  LS.LAST_LOCAL_BACKUP,
];

const SP_TT_KEY_PREFIX = 'sp_tt_';
// Keep OAuth credentials/tokens and device-specific backup targets out of portable .zip archives.
const EXCLUDED_PREF_KEYS: ReadonlySet<string> = new Set([
  'sp_tt_gdrive_backup_cfg',
  'sp_tt_folder_zip_backup_cfg',
]);

interface ClipboardImageManifestEntry {
  id: string;
  fileName: string;
  mimeType: string;
  createdAt: number;
  size: number;
}

export interface FullBackupBundleManifest {
  format: 'sp-full-backup';
  version: 1;
  createdAt: string;
  platform: 'electron' | 'native' | 'web';
  counts: {
    clipboardImages: number;
    themes: number;
    localPrefs: number;
  };
}

export interface ParsedFullBackupBundle {
  appDataJson: string;
  localPrefs: Record<string, string>;
  themes: StoredTheme[];
  images: Array<{ id: string; mimeType: string; bytes: Uint8Array }>;
  manifest?: FullBackupBundleManifest;
}

const isCompressibleImageMime = (mimeType: string): boolean =>
  mimeType === 'image/svg+xml' || mimeType === 'image/bmp';

const collectPortableLocalPrefs = (): Record<string, string> => {
  const prefs: Record<string, string> = {};
  const allowedExact = new Set(SAFE_LOCAL_STORAGE_KEYS);
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;
    if (
      !EXCLUDED_PREF_KEYS.has(key) &&
      (key.startsWith(SP_TT_KEY_PREFIX) || allowedExact.has(key))
    ) {
      const value = localStorage.getItem(key);
      if (value !== null) {
        prefs[key] = value;
      }
    }
  }
  return prefs;
};

@Injectable({
  providedIn: 'root',
})
export class FullBackupBundleService {
  private readonly _backupService = inject(BackupService);
  private readonly _clipboardImageService = inject(ClipboardImageService);
  private readonly _themeStorageService = inject(ThemeStorageService);
  private readonly _customThemeService = inject(CustomThemeService);
  private readonly _globalThemeService = inject(GlobalThemeService);
  private readonly _aiHandoffService = inject(AiHandoffService);
  private readonly _eisenhowerMatrixService = inject(EisenhowerMatrixService);
  private readonly _dayLogService = inject(DayLogService);

  async buildFullBackupZip(): Promise<{
    fileName: string;
    blob: Blob;
    counts: FullBackupBundleManifest['counts'];
  }> {
    const completeData = await this._backupService.loadCompleteBackup(true);
    const localPrefs = collectPortableLocalPrefs();
    const themes = await this._themeStorageService.listThemes();
    const imageMetas = await this._clipboardImageService.listImages();

    const entries: ZipEntryInput[] = [
      {
        path: 'database/app-data.json',
        data: textEncoder.encode(JSON.stringify(completeData, null, 2)),
      },
      {
        path: 'prefs/local-storage.json',
        data: textEncoder.encode(JSON.stringify(localPrefs, null, 2)),
      },
      {
        path: 'themes/themes.json',
        data: textEncoder.encode(JSON.stringify(themes, null, 2)),
      },
    ];

    for (const theme of themes) {
      entries.push({
        path: `themes/css/${theme.id}.css`,
        data: textEncoder.encode(theme.css),
      });
    }

    const imageManifest: ClipboardImageManifestEntry[] = [];
    for (const meta of imageMetas) {
      const blob = await this._clipboardImageService.getImage(meta.id);
      if (!blob) continue;
      const mimeType = meta.mimeType || blob.type || 'image/png';
      const ext =
        MIME_TYPE_EXTENSIONS[mimeType as keyof typeof MIME_TYPE_EXTENSIONS] || '.png';
      const fileName = `${meta.id}${ext}`;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      imageManifest.push({
        id: meta.id,
        fileName,
        mimeType,
        createdAt: meta.createdAt,
        size: bytes.byteLength,
      });
      entries.push({
        path: `clipboard-images/${fileName}`,
        data: bytes,
        compress: isCompressibleImageMime(mimeType),
      });
    }

    entries.push({
      path: 'clipboard-images/index.json',
      data: textEncoder.encode(JSON.stringify(imageManifest, null, 2)),
    });

    const manifest: FullBackupBundleManifest = {
      format: 'sp-full-backup',
      version: 1,
      createdAt: new Date().toISOString(),
      platform: IS_ELECTRON ? 'electron' : IS_NATIVE_PLATFORM ? 'native' : 'web',
      counts: {
        clipboardImages: imageManifest.length,
        themes: themes.length,
        localPrefs: Object.keys(localPrefs).length,
      },
    };

    entries.unshift({
      path: 'manifest.json',
      data: textEncoder.encode(JSON.stringify(manifest, null, 2)),
    });

    const blob = await createZipBlob(entries);
    const fileName = `super-productivity-full-backup_${getBackupTimestamp()}.zip`;
    return { fileName, blob, counts: manifest.counts };
  }

  async parseFullBackupZip(buffer: ArrayBuffer): Promise<ParsedFullBackupBundle> {
    const files = await readZipEntries(buffer);

    const dbBytes =
      files.get('database/app-data.json') ??
      files.get('app-data.json') ??
      Array.from(files.entries()).find(
        ([name]) => !name.includes('/') && name.toLowerCase().endsWith('.json'),
      )?.[1];
    if (!dbBytes) {
      throw new Error('Archive does not contain database/app-data.json');
    }

    const appDataJson = textDecoder.decode(dbBytes);
    const manifest = this._parseJsonEntry<FullBackupBundleManifest>(
      files.get('manifest.json'),
    );
    const localPrefs =
      this._parseJsonEntry<Record<string, string>>(
        files.get('prefs/local-storage.json'),
      ) ?? {};
    const themes =
      this._parseJsonEntry<StoredTheme[]>(files.get('themes/themes.json')) ?? [];

    const imageIndex =
      this._parseJsonEntry<ClipboardImageManifestEntry[]>(
        files.get('clipboard-images/index.json'),
      ) ?? [];
    const images: ParsedFullBackupBundle['images'] = [];
    for (const meta of imageIndex) {
      const imgBytes = files.get(`clipboard-images/${meta.fileName}`);
      if (imgBytes && meta.id) {
        images.push({
          id: meta.id,
          mimeType: meta.mimeType || 'image/png',
          bytes: imgBytes,
        });
      }
    }

    return {
      appDataJson,
      localPrefs,
      themes,
      images,
      manifest,
    };
  }

  async restoreBundleExtras(bundle: ParsedFullBackupBundle): Promise<{
    restoredImages: number;
    restoredThemes: number;
    restoredPrefs: number;
  }> {
    let restoredImages = 0;
    for (const img of bundle.images) {
      const ab = new ArrayBuffer(img.bytes.byteLength);
      new Uint8Array(ab).set(img.bytes);
      const blob = new Blob([ab], { type: img.mimeType });
      const saved = await this._clipboardImageService.saveImage(blob, img.id);
      if (saved) {
        restoredImages++;
      }
    }

    let restoredThemes = 0;
    for (const theme of bundle.themes) {
      if (theme && theme.id && typeof theme.css === 'string') {
        await this._themeStorageService.putTheme(theme);
        restoredThemes++;
      }
    }

    let restoredPrefs = 0;
    const allowedExact = new Set(SAFE_LOCAL_STORAGE_KEYS);
    for (const [key, value] of Object.entries(bundle.localPrefs)) {
      if (
        typeof value === 'string' &&
        !EXCLUDED_PREF_KEYS.has(key) &&
        (key.startsWith(SP_TT_KEY_PREFIX) || allowedExact.has(key))
      ) {
        localStorage.setItem(key, value);
        restoredPrefs++;
      }
    }

    this._aiHandoffService.reloadFromStorage();
    this._eisenhowerMatrixService.reloadFromStorage();
    this._dayLogService.reloadFromStorage();

    const restoredDarkMode = bundle.localPrefs[LS.DARK_MODE] as DarkModeCfg | undefined;
    if (
      restoredDarkMode === 'dark' ||
      restoredDarkMode === 'light' ||
      restoredDarkMode === 'system'
    ) {
      this._globalThemeService.darkMode.set(restoredDarkMode);
    }
    await this._customThemeService.reloadFromStorage();

    return { restoredImages, restoredThemes, restoredPrefs };
  }

  private _parseJsonEntry<T>(bytes: Uint8Array | undefined): T | undefined {
    if (!bytes) return undefined;
    try {
      return JSON.parse(textDecoder.decode(bytes)) as T;
    } catch {
      return undefined;
    }
  }
}
