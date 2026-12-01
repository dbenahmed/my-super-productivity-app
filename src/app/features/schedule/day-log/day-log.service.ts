import { Injectable, signal } from '@angular/core';
import { nanoid } from 'nanoid';

export type ScheduleCalendarMode = 'dayLog' | 'taskPlan';

export interface DayLogBlock {
  id: string;
  /** Local calendar day YYYY-MM-DD */
  day: string;
  /** Minutes from midnight (0..1425) */
  startMin: number;
  /** Duration in minutes (>= 15) */
  durationMin: number;
  /** Optional linked Task ID (1-to-many; never mutates the Task itself) */
  taskId?: string;
  /** Freehand title or fallback title if linked task is deleted */
  title: string;
  note?: string;
  color?: string;
}

export const DAY_LOG_LS_KEY = 'sp_tt_day_log_blocks';
export const SCHEDULE_MODE_LS_KEY = 'sp_tt_schedule_calendar_mode';

const MIN_DURATION_MIN = 15;
const MAX_DAY_MIN = 24 * 60;

export const snapMinutes = (min: number, step = 15): number =>
  Math.round(min / step) * step;

const clampBlock = (
  startMin: number,
  durationMin: number,
): { startMin: number; durationMin: number } => {
  const safeDuration = Math.max(
    MIN_DURATION_MIN,
    Math.min(MAX_DAY_MIN, snapMinutes(durationMin)),
  );
  const safeStart = Math.max(
    0,
    Math.min(MAX_DAY_MIN - safeDuration, snapMinutes(startMin)),
  );
  return { startMin: safeStart, durationMin: safeDuration };
};

const readBlocks = (): DayLogBlock[] => {
  try {
    const raw = localStorage.getItem(DAY_LOG_LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (b): b is DayLogBlock =>
          !!b &&
          typeof b === 'object' &&
          typeof b.id === 'string' &&
          typeof b.day === 'string' &&
          typeof b.startMin === 'number' &&
          typeof b.durationMin === 'number' &&
          typeof b.title === 'string',
      )
      .map((b) => {
        const clamped = clampBlock(b.startMin, b.durationMin);
        return {
          id: b.id,
          day: b.day,
          startMin: clamped.startMin,
          durationMin: clamped.durationMin,
          ...(typeof b.taskId === 'string' && b.taskId ? { taskId: b.taskId } : {}),
          title: b.title,
          ...(typeof b.note === 'string' && b.note ? { note: b.note } : {}),
          ...(typeof b.color === 'string' && b.color ? { color: b.color } : {}),
        };
      });
  } catch {
    return [];
  }
};

const readMode = (): ScheduleCalendarMode => {
  try {
    const raw = localStorage.getItem(SCHEDULE_MODE_LS_KEY);
    return raw === 'taskPlan' ? 'taskPlan' : 'dayLog';
  } catch {
    return 'dayLog';
  }
};

export interface DayLogLayoutBlock {
  block: DayLogBlock;
  col: number;
  totalCols: number;
}

/**
 * Computes side-by-side column indices for overlapping blocks in a single day.
 */
export const layoutDayLogBlocks = (
  blocks: readonly DayLogBlock[],
): DayLogLayoutBlock[] => {
  if (blocks.length === 0) return [];
  const sorted = [...blocks].sort(
    (a, b) => a.startMin - b.startMin || b.durationMin - a.durationMin,
  );

  const result: DayLogLayoutBlock[] = [];
  let cluster: DayLogBlock[] = [];
  let clusterEnd = -1;

  const flushCluster = (): void => {
    if (cluster.length === 0) return;
    const colEnds: number[] = [];
    const placements: Array<{ block: DayLogBlock; col: number }> = [];

    for (const block of cluster) {
      let col = colEnds.findIndex((end) => end <= block.startMin);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(block.startMin + block.durationMin);
      } else {
        colEnds[col] = block.startMin + block.durationMin;
      }
      placements.push({ block, col });
    }

    const totalCols = Math.max(1, colEnds.length);
    for (const p of placements) {
      result.push({ block: p.block, col: p.col, totalCols });
    }
    cluster = [];
    clusterEnd = -1;
  };

  for (const block of sorted) {
    const end = block.startMin + block.durationMin;
    if (cluster.length > 0 && block.startMin >= clusterEnd) {
      flushCluster();
    }
    cluster.push(block);
    if (end > clusterEnd) {
      clusterEnd = end;
    }
  }
  flushCluster();

  return result;
};

@Injectable({
  providedIn: 'root',
})
export class DayLogService {
  readonly blocks = signal<DayLogBlock[]>(readBlocks());
  readonly calendarMode = signal<ScheduleCalendarMode>(readMode());

  setCalendarMode(mode: ScheduleCalendarMode): void {
    this.calendarMode.set(mode);
    try {
      localStorage.setItem(SCHEDULE_MODE_LS_KEY, mode);
    } catch {
      // ignore storage write failures
    }
  }

  addBlock(input: Omit<DayLogBlock, 'id'>): DayLogBlock {
    const clamped = clampBlock(input.startMin, input.durationMin);
    const created: DayLogBlock = {
      id: nanoid(),
      day: input.day,
      startMin: clamped.startMin,
      durationMin: clamped.durationMin,
      title: input.title.trim() || 'Untitled block',
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      ...(input.color ? { color: input.color } : {}),
    };
    this.blocks.update((curr) => [...curr, created]);
    this._save();
    return created;
  }

  updateBlock(
    id: string,
    changes: Partial<Omit<DayLogBlock, 'id'>>,
  ): DayLogBlock | undefined {
    let updated: DayLogBlock | undefined;
    this.blocks.update((curr) =>
      curr.map((b) => {
        if (b.id !== id) return b;
        const clamped = clampBlock(
          changes.startMin ?? b.startMin,
          changes.durationMin ?? b.durationMin,
        );
        updated = {
          ...b,
          ...changes,
          startMin: clamped.startMin,
          durationMin: clamped.durationMin,
          title: (changes.title ?? b.title).trim() || b.title,
        };
        return updated;
      }),
    );
    if (updated) {
      this._save();
    }
    return updated;
  }

  moveBlock(id: string, day: string, startMin: number): void {
    const existing = this.blocks().find((b) => b.id === id);
    if (!existing) return;
    this.updateBlock(id, { day, startMin, durationMin: existing.durationMin });
  }

  resizeBlock(id: string, durationMin: number): void {
    this.updateBlock(id, { durationMin });
  }

  deleteBlock(id: string): void {
    this.blocks.update((curr) => curr.filter((b) => b.id !== id));
    this._save();
  }

  reloadFromStorage(): void {
    this.blocks.set(readBlocks());
    this.calendarMode.set(readMode());
  }

  private _save(): void {
    try {
      localStorage.setItem(DAY_LOG_LS_KEY, JSON.stringify(this.blocks()));
    } catch {
      // ignore storage write failures
    }
  }
}
