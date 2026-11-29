import { computed, Injectable, signal } from '@angular/core';
import { TaskCopy, TaskWithSubTasks } from '../task.model';
import { getTaskPriority } from '../task-priority.const';
import { isDBDateStr } from '../../../util/get-db-date-str';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';

export type TaskListSortMode = 'manual' | 'quickest' | 'longest' | 'priority' | 'dueDate';

export type TaskListDurationFilter = 'all' | 'quickWins' | 'deepWork' | 'unestimated';

export type DurationTier = 'quick' | 'medium' | 'deep';

export const QUICK_WIN_MAX_MS = 15 * 60 * 1000;
export const DEEP_WORK_MIN_MS = 45 * 60 * 1000;
export const DEFAULT_DAILY_TARGET_HOURS = 8;
const DAILY_TARGET_LS_KEY = 'sp_tt_daily_target_hours';

export const getDurationTier = (ms: number | null | undefined): DurationTier | null => {
  if (!ms || ms <= 0) {
    return null;
  }
  if (ms <= QUICK_WIN_MAX_MS) {
    return 'quick';
  }
  if (ms >= DEEP_WORK_MIN_MS) {
    return 'deep';
  }
  return 'medium';
};

const getDueTimestamp = (task: Readonly<TaskCopy>): number | null => {
  if (task.dueWithTime) {
    return task.dueWithTime;
  }
  if (task.dueDay && isDBDateStr(task.dueDay)) {
    const d = dateStrToUtcDate(task.dueDay);
    d.setHours(23, 59, 59, 999);
    return d.getTime();
  }
  return null;
};

export const matchesDurationFilter = (
  task: Readonly<TaskCopy>,
  filter: TaskListDurationFilter,
): boolean => {
  const est = task.timeEstimate || 0;
  switch (filter) {
    case 'all':
      return true;
    case 'quickWins':
      return est > 0 && est <= QUICK_WIN_MAX_MS;
    case 'deepWork':
      return est >= DEEP_WORK_MIN_MS;
    case 'unestimated':
      return est <= 0;
  }
};

export const filterAndSortTasks = <T extends TaskCopy>(
  tasks: readonly T[],
  sortMode: TaskListSortMode,
  durationFilter: TaskListDurationFilter,
): T[] => {
  const filtered =
    durationFilter === 'all'
      ? [...tasks]
      : tasks.filter((t) => matchesDurationFilter(t, durationFilter));

  if (sortMode === 'manual') {
    return filtered;
  }

  return filtered.sort((a, b) => {
    switch (sortMode) {
      case 'quickest':
      case 'longest': {
        const aEst = a.timeEstimate || 0;
        const bEst = b.timeEstimate || 0;
        const aHas = aEst > 0;
        const bHas = bEst > 0;
        if (!aHas && !bHas) return 0;
        if (!aHas) return 1;
        if (!bHas) return -1;
        return sortMode === 'quickest' ? aEst - bEst : bEst - aEst;
      }
      case 'priority': {
        const aPri = getTaskPriority(a.priority) ?? 0;
        const bPri = getTaskPriority(b.priority) ?? 0;
        return bPri - aPri;
      }
      case 'dueDate': {
        const aDue = getDueTimestamp(a);
        const bDue = getDueTimestamp(b);
        if (aDue === null && bDue === null) return 0;
        if (aDue === null) return 1;
        if (bDue === null) return -1;
        return aDue - bDue;
      }
    }
  });
};

const readDailyTargetHours = (): number => {
  try {
    const raw = localStorage.getItem(DAILY_TARGET_LS_KEY);
    if (!raw) return DEFAULT_DAILY_TARGET_HOURS;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 16) {
      return parsed;
    }
  } catch {
    // ignore storage errors in restricted contexts
  }
  return DEFAULT_DAILY_TARGET_HOURS;
};

@Injectable({
  providedIn: 'root',
})
export class TaskListUiControlService {
  readonly sortMode = signal<TaskListSortMode>('manual');
  readonly durationFilter = signal<TaskListDurationFilter>('all');
  readonly dailyTargetHours = signal<number>(readDailyTargetHours());

  readonly dailyTargetMs = computed(() => this.dailyTargetHours() * 60 * 60 * 1000);
  readonly isActiveSortOrFilter = computed(
    () => this.sortMode() !== 'manual' || this.durationFilter() !== 'all',
  );

  setSortMode(mode: TaskListSortMode): void {
    this.sortMode.set(mode);
  }

  setDurationFilter(filter: TaskListDurationFilter): void {
    this.durationFilter.set(filter);
  }

  setDailyTargetHours(hours: number): void {
    const clamped = Math.min(16, Math.max(1, Math.round(hours * 2) / 2));
    this.dailyTargetHours.set(clamped);
    try {
      localStorage.setItem(DAILY_TARGET_LS_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  }

  apply(tasks: readonly TaskWithSubTasks[]): TaskWithSubTasks[] {
    return filterAndSortTasks(tasks, this.sortMode(), this.durationFilter());
  }
}
