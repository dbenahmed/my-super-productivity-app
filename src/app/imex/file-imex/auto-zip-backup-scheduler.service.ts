import { DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, interval, merge, timer } from 'rxjs';
import { exhaustMap, filter } from 'rxjs/operators';
import { IS_ELECTRON } from '../../app.constants';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { Log } from '../../core/log';
import { StateSnapshotService } from '../../op-log/backup/state-snapshot.service';
import { hasMeaningfulStateData } from '../../op-log/validation/has-meaningful-state-data.util';
import { FolderZipBackupService } from './folder-zip-backup.service';
import { AutoBackupInterval, GdriveBackupService } from './gdrive-backup.service';

const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const INITIAL_DELAY_MS = 20 * 1000;

const INTERVAL_MS_MAP = new Map<Exclude<AutoBackupInterval, 'off'>, number>([
  ['1h', 60 * 60 * 1000],
  ['6h', 6 * 60 * 60 * 1000],
  ['24h', 24 * 60 * 60 * 1000],
  ['7d', 7 * 24 * 60 * 60 * 1000],
]);

const isDue = (intervalKey: AutoBackupInterval, lastBackupAt?: number): boolean => {
  if (intervalKey === 'off') {
    return false;
  }
  if (!lastBackupAt) {
    return true;
  }
  const duration = INTERVAL_MS_MAP.get(intervalKey) ?? 24 * 60 * 60 * 1000;
  return Date.now() - lastBackupAt >= duration;
};

@Injectable({
  providedIn: 'root',
})
export class AutoZipBackupSchedulerService {
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _dataInitState = inject(DataInitStateService);
  private readonly _stateSnapshotService = inject(StateSnapshotService);
  private readonly _folderZipBackup = inject(FolderZipBackupService);
  private readonly _gdriveBackup = inject(GdriveBackupService);

  private _initialized = false;

  init(): void {
    if (this._initialized) {
      return;
    }
    this._initialized = true;

    if (IS_ELECTRON) {
      void this._folderZipBackup.refresh();
    }

    merge(timer(INITIAL_DELAY_MS), interval(CHECK_INTERVAL_MS))
      .pipe(
        filter(() => this._hasAnyScheduledBackup()),
        exhaustMap(() => this._runDueBackups()),
        takeUntilDestroyed(this._destroyRef),
      )
      .subscribe();
  }

  private _hasAnyScheduledBackup(): boolean {
    const folderEnabled =
      IS_ELECTRON && this._folderZipBackup.config().autoBackupInterval !== 'off';
    const gdriveEnabled =
      this._gdriveBackup.isConnected() &&
      this._gdriveBackup.config().autoBackupInterval !== 'off';
    return folderEnabled || gdriveEnabled;
  }

  private async _runDueBackups(): Promise<void> {
    try {
      await firstValueFrom(this._dataInitState.isAllDataLoadedInitially$);
      const snapshot = await this._stateSnapshotService.getStateSnapshotAsync();
      if (!hasMeaningfulStateData(snapshot)) {
        return;
      }
    } catch (e) {
      Log.warn('AutoZipBackupSchedulerService: skipped check due to state readiness', e);
      return;
    }

    if (IS_ELECTRON) {
      await this._folderZipBackup.refresh();
      const folderCfg = this._folderZipBackup.config();
      if (
        this._folderZipBackup.folderPath() &&
        isDue(folderCfg.autoBackupInterval, folderCfg.lastBackupAt)
      ) {
        try {
          await this._folderZipBackup.backupNow();
        } catch (e) {
          Log.err('AutoZipBackupSchedulerService: scheduled folder backup failed', e);
        }
      }
    }

    const gdriveCfg = this._gdriveBackup.config();
    if (
      this._gdriveBackup.isConnected() &&
      isDue(gdriveCfg.autoBackupInterval, gdriveCfg.lastBackupAt)
    ) {
      try {
        await this._gdriveBackup.backupNow();
      } catch (e) {
        Log.err('AutoZipBackupSchedulerService: scheduled Google Drive backup failed', e);
      }
    }
  }
}
