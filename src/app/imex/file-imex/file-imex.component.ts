import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  signal,
  viewChild,
  OnInit,
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { SnackService } from '../../core/snack/snack.service';
import { download, downloadBlob } from '../../util/download';
import {
  BACKUP_FILENAME_PREFIX,
  BACKUP_FILENAME_PREFIX_ANONYMIZED,
  getBackupTimestamp,
} from '../../../../electron/shared-with-frontend/get-backup-timestamp';
import { DialogImportFromUrlComponent } from '../dialog-import-from-url/dialog-import-from-url.component';
import { T } from '../../t.const';
import { TODAY_TAG } from '../../features/tag/tag.const';
import { ActivatedRoute, Router } from '@angular/router';
import { privacyExport } from './privacy-export';
import { MatIcon } from '@angular/material/icon';
import { MatButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe } from '@ngx-translate/core';
import { AppDataComplete } from '../../op-log/model/model-config';
import { BackupService } from '../../op-log/backup/backup.service';
import { LocalDraftService } from '../../core/draft/local-draft.service';
import { IS_ELECTRON } from '../../app.constants';
import { IS_NATIVE_PLATFORM } from '../../util/is-native-platform';
import { FullBackupBundleService } from './full-backup-bundle.service';
import { FolderZipBackupService } from './folder-zip-backup.service';
import { AutoBackupInterval, GdriveBackupService } from './gdrive-backup.service';
import { isZipBuffer } from './zip-archive.util';
import { ImportEncryptionHandlerService } from '../sync/import-encryption-handler.service';
import { first } from 'rxjs/operators';
import { firstValueFrom } from 'rxjs';
import {
  DialogImportEncryptionWarningComponent,
  ImportEncryptionWarningData,
  ImportEncryptionWarningResult,
} from '../sync/dialog-import-encryption-warning/dialog-import-encryption-warning.component';
import {
  ConfirmUrlImportDialogComponent,
  DialogConfirmUrlImportData,
} from '../dialog-confirm-url-import/dialog-confirm-url-import.component';
import { Log } from '../../core/log';
import { DialogArchiveCompressionComponent } from '../../features/archive/dialog-archive-compression/dialog-archive-compression.component';
import { DialogBackupsListComponent } from '../local-backup/dialog-backups-list/dialog-backups-list.component';
import {
  BackupRepairFailedError,
  DataValidationFailedError,
} from '../../op-log/core/errors/sync-errors';
import { alertDialog, confirmDialog } from '../../util/native-dialogs';
import { PluginService } from '../../plugins/plugin.service';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../util/dialog-auto-focus';

const TODOIST_IMPORT_PLUGIN_ID = 'todoist-import';
const TICKTICK_IMPORT_PLUGIN_ID = 'ticktick-import';
const MS_TODO_IMPORT_PLUGIN_ID = 'ms-todo-import';

@Component({
  selector: 'file-imex',
  templateUrl: './file-imex.component.html',
  styleUrls: ['./file-imex.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, MatButton, MatTooltip, TranslatePipe],
})
export class FileImexComponent implements OnInit {
  private _snackService = inject(SnackService);
  private _router = inject(Router);
  private _backupService = inject(BackupService);
  private _localDraftService = inject(LocalDraftService);
  private _activatedRoute = inject(ActivatedRoute);
  private _matDialog = inject(MatDialog);
  private _http = inject(HttpClient);
  private _importEncryptionHandler = inject(ImportEncryptionHandlerService);
  private _pluginService = inject(PluginService);
  private _fullBackupBundle = inject(FullBackupBundleService);
  readonly folderZipBackup = inject(FolderZipBackupService);
  readonly gdriveBackup = inject(GdriveBackupService);

  readonly fileInputRef = viewChild<ElementRef>('fileInput');
  T: typeof T = T;
  readonly IS_ELECTRON = IS_ELECTRON;
  readonly IS_NATIVE_PLATFORM = IS_NATIVE_PLATFORM;
  readonly isBuildingBundle = signal(false);
  readonly restoringBackupId = signal<string | null>(null);
  readonly dataFolderInfo = signal<{
    currentDir: string;
    defaultDir: string;
    isCustom: boolean;
    isCliOverride: boolean;
    backupDir: string;
    clipboardImagesDir: string;
  } | null>(null);

  ngOnInit(): void {
    if (IS_ELECTRON) {
      void this._refreshDataFolderInfo();
      void this.folderZipBackup.refresh();
    }
    if (this.gdriveBackup.isConnected()) {
      void this.gdriveBackup.refreshBackups().catch(() => {
        // Error state is recorded in service config and shown in UI.
      });
    }
    this._activatedRoute.queryParams.pipe(first()).subscribe((params) => {
      const importUrlParam = params['importFromUrl'];
      if (importUrlParam) {
        // Clear the parameter from the URL immediately
        this._router.navigate([], {
          relativeTo: this._activatedRoute,
          queryParams: { importFromUrl: null },
          queryParamsHandling: 'merge',
          replaceUrl: true,
        });

        let decodedUrl: string;
        try {
          decodedUrl = decodeURIComponent(importUrlParam);
        } catch (e) {
          Log.err('Error decoding importFromUrl parameter:', e);
          this._snackService.open({
            type: 'ERROR',
            msg: T.FILE_IMEX.S_IMPORT_FROM_URL_ERR_DECODE,
          });
          return;
        }

        this._matDialog
          .open<ConfirmUrlImportDialogComponent, DialogConfirmUrlImportData, boolean>(
            ConfirmUrlImportDialogComponent,
            {
              data: { domain: new URL(decodedUrl).hostname },
            },
          )
          .afterClosed()
          .subscribe(async (confirmed) => {
            if (confirmed) {
              await this.importFromUrlHandler(decodedUrl);
            }
          });
      }
    });
  }

  // NOTE: after promise done the file is NOT yet read
  async handleFileInput(ev: Event): Promise<void> {
    const files = (ev.target as HTMLInputElement).files;
    const file = files?.item(0);

    if (!file) {
      // No file selected or selection cancelled
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (file.name.toLowerCase().endsWith('.zip') || isZipBuffer(bytes)) {
        await this._restoreZipBuffer(buffer);
      } else {
        const textData = new TextDecoder().decode(bytes);
        await this._processAndImportData(textData);
      }
    } catch (e) {
      Log.err('Failed to read backup file', e);
      this._snackService.open({
        type: 'ERROR',
        msg: T.FILE_IMEX.S_ERR_INVALID_DATA,
      });
    } finally {
      const fileInputRef = this.fileInputRef();
      if (fileInputRef) {
        fileInputRef.nativeElement.value = '';
        fileInputRef.nativeElement.type = 'text';
        fileInputRef.nativeElement.type = 'file';
      }
    }
  }

  async importFromUrlHandler(url: string): Promise<void> {
    if (!url) {
      this._snackService.open({ type: 'ERROR', msg: T.FILE_IMEX.S_ERR_INVALID_URL });
      return;
    }

    try {
      const textData = await this._http
        .get(url, {
          headers: {
            Accept: 'application/json',
          },
          responseType: 'text',
        })
        .toPromise();

      await this._processAndImportData(textData);
    } catch (error) {
      // Handle network errors and HTTP errors
      Log.err('Network error or HTTP error fetching from URL:', error);
      this._snackService.open({ type: 'ERROR', msg: T.FILE_IMEX.S_ERR_NETWORK });
    }
  }

  openUrlImportDialog(): void {
    this._matDialog
      .open(DialogImportFromUrlComponent, {
        autoFocus: DIALOG_AUTO_FOCUS_TYPING,
        width: '500px', // Or any other appropriate width
      })
      .afterClosed()
      .subscribe(async (url: string | undefined) => {
        if (url) {
          await this.importFromUrlHandler(url);
        }
      });
  }

  private async _processAndImportData(
    dataString: string,
    skipNavigate = false,
  ): Promise<boolean> {
    let data: AppDataComplete | undefined;
    let oldData: unknown; // For V1 legacy data format check

    try {
      data = oldData = JSON.parse(dataString);
    } catch (e) {
      this._snackService.open({ type: 'ERROR', msg: T.FILE_IMEX.S_ERR_INVALID_DATA });
      return false; // Exit if JSON parsing fails
    }

    if (!data || !oldData) {
      this._snackService.open({ type: 'ERROR', msg: T.FILE_IMEX.S_ERR_INVALID_DATA });
      return false; // Exit if data is falsy
    }

    // V1 data check (as in original handleFileInput)
    // TODO: consider if this check is still relevant or can be removed/updated
    const v1Data = oldData as { config?: unknown; tasks?: unknown };
    if (v1Data.config && Array.isArray(v1Data.tasks)) {
      alertDialog('V1 Data. Migration not supported any more.');
      // Potentially also use snackService here or log an error.
      // For now, keeping alert as per original logic.
      return false;
    }

    try {
      // Check if encryption state will change BEFORE importing
      const encryptionCheck =
        await this._importEncryptionHandler.checkEncryptionStateChange(
          data as AppDataComplete,
        );

      // If encryption state will change, warn the user first
      if (encryptionCheck.willChange) {
        const dialogRef = this._matDialog.open<
          DialogImportEncryptionWarningComponent,
          ImportEncryptionWarningData,
          ImportEncryptionWarningResult
        >(DialogImportEncryptionWarningComponent, {
          disableClose: true,
          data: {
            currentEncryptionEnabled: encryptionCheck.currentEnabled,
            importedEncryptionEnabled: encryptionCheck.importedEnabled,
          },
        });

        const result = await firstValueFrom(dialogRef.afterClosed());
        if (!result?.confirmed) {
          // User cancelled - don't import
          Log.normal('Import cancelled by user due to encryption state change warning');
          return false;
        }
      }

      // Import first, then navigate (no page reload, state updates inline)
      // isForceConflict=true only gates page reload; fresh clock is always generated
      await this._backupService.importCompleteBackup(
        data as AppDataComplete,
        false,
        true,
        true,
      );

      // The notes were just replaced wholesale, so every draft's
      // baseContent refers to content that no longer exists.
      this._localDraftService.deleteAllDrafts();

      // Handle encryption state change if needed (e.g., import has different encryption settings)
      // This ensures server data is wiped and fresh snapshot is uploaded with correct encryption
      const encryptionResult =
        await this._importEncryptionHandler.handleImportEncryptionIfNeeded(
          data as AppDataComplete,
        );
      if (encryptionResult?.error) {
        Log.warn('Import encryption handling had an issue:', encryptionResult.error);
        // Don't fail the import, just warn - the next sync will handle it
      }

      if (!skipNavigate) {
        await this._router.navigate([`tag/${TODAY_TAG.id}/tasks`]);
      }
      return true;
    } catch (e) {
      Log.err('Import process failed', e);

      if (e instanceof BackupRepairFailedError) {
        this._snackService.open({
          type: 'ERROR',
          msg: T.FILE_IMEX.S_ERR_IMPORT_UNREPAIRABLE,
        });
      } else if (e instanceof DataValidationFailedError) {
        this._snackService.open({
          type: 'ERROR',
          msg: `Import failed: ${e.message}`,
          isSkipTranslate: true,
        });
      } else {
        this._snackService.open({
          type: 'ERROR',
          msg: T.FILE_IMEX.S_ERR_IMPORT_FAILED,
        });
      }
      return false;
    }
  }

  async downloadFullBackupZip(): Promise<void> {
    if (this.isBuildingBundle()) return;
    this.isBuildingBundle.set(true);
    try {
      const { fileName, blob, counts } =
        await this._fullBackupBundle.buildFullBackupZip();
      const result = await downloadBlob(fileName, blob);
      if (!result.wasCanceled) {
        this._snackService.open({
          type: 'SUCCESS',
          msg: result.path
            ? `Full backup saved to: ${result.path}`
            : `Full backup created (${counts.clipboardImages} images, ${counts.themes} themes)`,
          isSkipTranslate: true,
        });
      }
    } catch (e) {
      Log.err('Failed to build full backup bundle', e);
      this._snackService.open({
        type: 'ERROR',
        msg: 'Failed to create full backup archive',
        isSkipTranslate: true,
      });
    } finally {
      this.isBuildingBundle.set(false);
    }
  }

  async chooseDataFolder(copyExistingData: boolean): Promise<void> {
    if (!IS_ELECTRON || this.dataFolderInfo()?.isCliOverride) return;
    try {
      const currentDir = this.dataFolderInfo()?.currentDir;
      const picked = await window.ea.showOpenDialog({
        properties: ['openDirectory', 'createDirectory'],
        title: copyExistingData
          ? 'Choose folder to copy & store all app data'
          : 'Choose existing data folder',
        defaultPath: currentDir,
      });
      const targetDir = picked?.[0];
      if (!targetDir) return;

      await window.ea.setDataFolder({ dirPath: targetDir, copyExistingData });
      window.ea.relaunch();
      window.ea.exit(0);
    } catch (e) {
      Log.err('Failed to change data folder', e);
      this._snackService.open({
        type: 'ERROR',
        msg: e instanceof Error ? e.message : 'Failed to update data folder',
        isSkipTranslate: true,
      });
    }
  }

  async resetDataFolder(): Promise<void> {
    if (!IS_ELECTRON || this.dataFolderInfo()?.isCliOverride) return;
    try {
      await window.ea.setDataFolder({ dirPath: null, copyExistingData: true });
      window.ea.relaunch();
      window.ea.exit(0);
    } catch (e) {
      Log.err('Failed to reset data folder', e);
      this._snackService.open({
        type: 'ERROR',
        msg: 'Failed to reset data folder',
        isSkipTranslate: true,
      });
    }
  }

  openCurrentDataFolder(): void {
    const dir = this.dataFolderInfo()?.currentDir;
    if (IS_ELECTRON && dir) {
      window.ea.openPath(dir);
    }
  }

  private async _refreshDataFolderInfo(): Promise<void> {
    try {
      const info = await window.ea.getDataFolderInfo();
      this.dataFolderInfo.set(info);
    } catch (e) {
      Log.warn('Could not load data folder info', e);
    }
  }

  private async _restoreZipBuffer(buffer: ArrayBuffer): Promise<boolean> {
    const bundle = await this._fullBackupBundle.parseFullBackupZip(buffer);
    const imported = await this._processAndImportData(bundle.appDataJson, true);
    if (imported) {
      const extras = await this._fullBackupBundle.restoreBundleExtras(bundle);
      this._snackService.open({
        type: 'SUCCESS',
        msg: `Full backup restored (${extras.restoredImages} images, ${extras.restoredThemes} themes, ${extras.restoredPrefs} preferences)`,
        isSkipTranslate: true,
      });
      await this._router.navigate([`tag/${TODAY_TAG.id}/tasks`]);
      return true;
    }
    return false;
  }

  formatBytes(sizeBytes: number): string {
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
      return '0 B';
    }
    if (sizeBytes < 1024) {
      return `${sizeBytes} B`;
    }
    if (sizeBytes < 1024 * 1024) {
      return `${(sizeBytes / 1024).toFixed(1)} KB`;
    }
    return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  formatTimestamp(ts: number | string | undefined): string {
    if (!ts) {
      return 'Never';
    }
    const date = new Date(ts);
    const timeMs = date.getTime();
    if (Number.isNaN(timeMs)) {
      return 'Unknown';
    }

    const now = new Date();
    const diffMs = now.getTime() - timeMs;
    const diffMin = Math.floor(diffMs / 60000);
    const diffHr = Math.floor(diffMin / 60);

    if (diffMs < 60000 && diffMs >= -60000) {
      return 'Just now';
    }
    if (diffMin > 0 && diffMin < 60) {
      return `${diffMin}m ago`;
    }

    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const dayDiff = Math.round(
      (startOfToday.getTime() - startOfDate.getTime()) / 86400000,
    );
    const timeLabel = date.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });

    if (dayDiff === 0) {
      return diffHr > 0 ? `${diffHr}h ago (${timeLabel})` : `Today, ${timeLabel}`;
    }
    if (dayDiff === 1) {
      return `Yesterday, ${timeLabel}`;
    }
    if (dayDiff > 1 && dayDiff < 7) {
      return `${dayDiff} days ago`;
    }
    if (dayDiff >= 7 && dayDiff < 30) {
      const weeks = Math.floor(dayDiff / 7);
      return weeks === 1 ? '1 week ago' : `${weeks} weeks ago`;
    }
    if (dayDiff >= 30 && dayDiff < 365) {
      const months = Math.floor(dayDiff / 30);
      return months === 1 ? '1 month ago' : `${months} months ago`;
    }
    return date.toLocaleDateString();
  }

  formatAbsoluteTimestamp(ts: number | string | undefined): string {
    if (!ts) return '';
    const date = new Date(ts);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
  }

  async pickZipBackupFolder(): Promise<void> {
    try {
      await this.folderZipBackup.pickFolder();
    } catch (e) {
      this._snackService.open({
        type: 'ERROR',
        msg: e instanceof Error ? e.message : 'Failed to choose backup folder',
        isSkipTranslate: true,
      });
    }
  }

  async clearZipBackupFolder(): Promise<void> {
    await this.folderZipBackup.clearFolder();
  }

  async openZipBackupFolder(): Promise<void> {
    await this.folderZipBackup.openFolder();
  }

  onFolderBackupIntervalChange(value: string): void {
    this.folderZipBackup.updateConfig({
      autoBackupInterval: value as AutoBackupInterval,
    });
  }

  onFolderBackupKeepChange(value: string): void {
    const num = Number.parseInt(value, 10);
    if (Number.isFinite(num)) {
      this.folderZipBackup.updateConfig({ maxBackupsToKeep: num });
    }
  }

  async runFolderZipBackupNow(): Promise<void> {
    try {
      const saved = await this.folderZipBackup.backupNow();
      this._snackService.open({
        type: 'SUCCESS',
        msg: `Saved backup: ${saved.fileName}`,
        isSkipTranslate: true,
      });
    } catch (e) {
      this._snackService.open({
        type: 'ERROR',
        msg: e instanceof Error ? e.message : 'Folder backup failed',
        isSkipTranslate: true,
      });
    }
  }

  async restoreFromFolderZip(fileName: string): Promise<void> {
    const confirmed = confirmDialog(
      `Restore "${fileName}"? This will replace your current tasks, settings, themes, and clipboard images.`,
    );
    if (!confirmed) {
      return;
    }

    this.restoringBackupId.set(fileName);
    try {
      const buffer = await this.folderZipBackup.loadBackupBuffer(fileName);
      await this._restoreZipBuffer(buffer);
    } catch (e) {
      Log.err('Failed to restore folder zip backup', e);
      this._snackService.open({
        type: 'ERROR',
        msg: e instanceof Error ? e.message : 'Failed to restore backup',
        isSkipTranslate: true,
      });
    } finally {
      this.restoringBackupId.set(null);
    }
  }

  onGdriveClientIdChange(clientId: string): void {
    this.gdriveBackup.updateConfig({ clientId });
  }

  onGdriveClientSecretChange(clientSecret: string): void {
    this.gdriveBackup.updateConfig({ clientSecret });
  }

  onGdriveFolderNameChange(folderName: string): void {
    this.gdriveBackup.updateConfig({ folderName, folderId: undefined });
  }

  onGdriveIntervalChange(value: string): void {
    this.gdriveBackup.updateConfig({
      autoBackupInterval: value as AutoBackupInterval,
    });
  }

  onGdriveKeepChange(value: string): void {
    const num = Number.parseInt(value, 10);
    if (Number.isFinite(num)) {
      this.gdriveBackup.updateConfig({ maxBackupsToKeep: num });
    }
  }

  async connectGdrive(): Promise<void> {
    try {
      await this.gdriveBackup.connect();
      this._snackService.open({
        type: 'SUCCESS',
        msg: 'Connected to Google Drive',
        isSkipTranslate: true,
      });
    } catch (e) {
      this._snackService.open({
        type: 'ERROR',
        msg: e instanceof Error ? e.message : 'Google Drive connection failed',
        isSkipTranslate: true,
      });
    }
  }

  disconnectGdrive(): void {
    this.gdriveBackup.disconnect();
    this._snackService.open({
      type: 'SUCCESS',
      msg: 'Disconnected Google Drive backup',
      isSkipTranslate: true,
    });
  }

  async refreshGdriveBackups(): Promise<void> {
    try {
      await this.gdriveBackup.refreshBackups();
    } catch (e) {
      this._snackService.open({
        type: 'ERROR',
        msg: e instanceof Error ? e.message : 'Failed to list Google Drive backups',
        isSkipTranslate: true,
      });
    }
  }

  async runGdriveBackupNow(): Promise<void> {
    try {
      const uploaded = await this.gdriveBackup.backupNow();
      this._snackService.open({
        type: 'SUCCESS',
        msg: `Uploaded to Google Drive: ${uploaded.name}`,
        isSkipTranslate: true,
      });
    } catch (e) {
      this._snackService.open({
        type: 'ERROR',
        msg: e instanceof Error ? e.message : 'Google Drive backup failed',
        isSkipTranslate: true,
      });
    }
  }

  async restoreFromGdrive(fileId: string, fileName: string): Promise<void> {
    const confirmed = confirmDialog(
      `Restore "${fileName}" from Google Drive? This will replace your current tasks, settings, themes, and clipboard images.`,
    );
    if (!confirmed) {
      return;
    }

    this.restoringBackupId.set(fileId);
    try {
      const buffer = await this.gdriveBackup.downloadBackup(fileId);
      await this._restoreZipBuffer(buffer);
    } catch (e) {
      Log.err('Failed to restore Google Drive backup', e);
      this._snackService.open({
        type: 'ERROR',
        msg:
          e instanceof Error ? e.message : 'Failed to restore backup from Google Drive',
        isSkipTranslate: true,
      });
    } finally {
      this.restoringBackupId.set(null);
    }
  }

  async downloadBackup(): Promise<void> {
    const data = await this._backupService.loadCompleteBackup(true);
    const fileName = `${BACKUP_FILENAME_PREFIX}_${getBackupTimestamp()}.json`;
    const result = await download(fileName, JSON.stringify(data));
    if ((IS_NATIVE_PLATFORM && !result.wasCanceled) || result.isSnap) {
      this._snackService.open({
        type: 'SUCCESS',
        msg: result.path
          ? `Backup saved to: ${result.path}`
          : T.FILE_IMEX.S_BACKUP_DOWNLOADED,
      });
    }
  }

  async privacyAppDataDownload(): Promise<void> {
    const data = await this._backupService.loadCompleteBackup(true);
    const fileName = `${BACKUP_FILENAME_PREFIX_ANONYMIZED}_${getBackupTimestamp()}.json`;
    const result = await download(fileName, privacyExport(data));
    if ((IS_NATIVE_PLATFORM && !result.wasCanceled) || result.isSnap) {
      this._snackService.open({
        type: 'SUCCESS',
        msg: result.path
          ? `Backup saved to: ${result.path}`
          : T.FILE_IMEX.S_BACKUP_DOWNLOADED,
      });
    }
  }

  openArchiveCompression(): void {
    this._matDialog.open(DialogArchiveCompressionComponent, {
      width: '500px',
      maxWidth: '90vw',
    });
  }

  /** Lives here so every platform (incl. web, which has no automatic backups) can reach the recovery ring. */
  openBackupsList(): void {
    this._matDialog.open(DialogBackupsListComponent, { restoreFocus: true });
  }

  openTodoistImport(): Promise<void> {
    return this._openImportPlugin(
      TODOIST_IMPORT_PLUGIN_ID,
      T.FILE_IMEX.S_ERR_TODOIST_IMPORT_OPEN,
    );
  }

  openTickTickImport(): Promise<void> {
    return this._openImportPlugin(
      TICKTICK_IMPORT_PLUGIN_ID,
      T.FILE_IMEX.S_ERR_TICKTICK_IMPORT_OPEN,
    );
  }

  openMsTodoImport(): Promise<void> {
    return this._openImportPlugin(
      MS_TODO_IMPORT_PLUGIN_ID,
      T.FILE_IMEX.S_ERR_MS_TODO_IMPORT_OPEN,
    );
  }

  private async _openImportPlugin(pluginId: string, errorMsg: string): Promise<void> {
    try {
      if (!this._pluginService.isInitialized()) {
        await this._pluginService.initializePlugins();
      }
      // In-memory activation only (not persisted): the importer is a one-time
      // tool and should be dormant again after a restart.
      const instance = await this._pluginService.activatePlugin(pluginId, true);
      if (!instance) {
        throw new Error('Plugin activation returned no instance');
      }
      await this._router.navigate(['/plugins', pluginId, 'index']);
    } catch (e) {
      Log.err('Failed to open importer', { pluginId }, e);
      this._snackService.open({ type: 'ERROR', msg: errorMsg });
    }
  }
}
