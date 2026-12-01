import { computed, inject, Injectable, signal } from '@angular/core';
import { Task, TaskCopy, TaskPriority, TaskWithSubTasks } from '../tasks/task.model';
import { TaskService } from '../tasks/task.service';
import { GlobalConfigService } from '../config/global-config.service';
import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';
import { IMPORTANT_TAG, TODAY_TAG, URGENT_TAG } from '../tag/tag.const';
import { getTaskPriority } from '../tasks/task-priority.const';
import { parseTimeSpentChanges } from '../tasks/short-syntax';
import { getDbDateStr, isDBDateStr } from '../../util/get-db-date-str';
import { dateStrToUtcDate } from '../../util/date-str-to-utc-date';
import { addDaysToDbDateStr } from '../tasks/task-criteria/task-criteria';

export type QuadrantId = 'Q1' | 'Q2' | 'Q3' | 'Q4';
export type EisenhowerGroupBy = 'none' | 'project' | 'tag' | 'dueDate' | 'priority';
export type EisenhowerSortBy =
  | 'default'
  | 'priority'
  | 'dueDate'
  | 'quickest'
  | 'longest'
  | 'title';
export type EisenhowerDateFilter = 'all' | 'today' | 'next7Days' | 'overdue';

export interface QuadrantMeta {
  id: QuadrantId;
  roman: 'I' | 'II' | 'III' | 'IV';
  title: string;
  subtitle: string;
  priority: TaskPriority | null;
}

export interface EisenhowerMatrixEntry {
  task: TaskWithSubTasks;
  visibleSubTasks: Task[];
  isContextParent: boolean;
  /** Present when a pinned subtask is promoted into the Pinned section. */
  parentTitle?: string;
}

export interface EisenhowerTaskGroup {
  key: string;
  label: string;
  color: string | null;
  tasks: TaskWithSubTasks[];
  entries?: EisenhowerMatrixEntry[];
  totalEstimateMs: number;
}

export const EISENHOWER_QUADRANTS: readonly QuadrantMeta[] = [
  {
    id: 'Q1',
    roman: 'I',
    title: 'Urgent & Important',
    subtitle: 'Do First',
    priority: 3,
  },
  {
    id: 'Q2',
    roman: 'II',
    title: 'Not Urgent & Important',
    subtitle: 'Schedule',
    priority: 2,
  },
  {
    id: 'Q3',
    roman: 'III',
    title: 'Urgent & Not Important',
    subtitle: 'Delegate',
    priority: 1,
  },
  {
    id: 'Q4',
    roman: 'IV',
    title: 'Not Urgent & Not Important',
    subtitle: 'Eliminate / Later',
    priority: null,
  },
];

interface PersistedMatrixPrefs {
  groupByByQuadrant: Record<QuadrantId, EisenhowerGroupBy>;
  sortBy: EisenhowerSortBy;
  dateFilter: EisenhowerDateFilter;
  showDone: boolean;
  collapsedGroups: string[];
  collapsedParents?: string[];
  pinnedTaskIds: string[];
  customGroupOrder?: Record<string, string[]>;
}

const LS_KEY = 'sp_tt_eisenhower_prefs';

const DEFAULT_GROUP_BY: Record<QuadrantId, EisenhowerGroupBy> = {
  Q1: 'none',
  Q2: 'none',
  Q3: 'none',
  Q4: 'none',
};

const VALID_GROUP_BY = new Set<EisenhowerGroupBy>([
  'none',
  'project',
  'tag',
  'dueDate',
  'priority',
]);

const VALID_SORT_BY = new Set<EisenhowerSortBy>([
  'default',
  'priority',
  'dueDate',
  'quickest',
  'longest',
  'title',
]);

const VALID_DATE_FILTER = new Set<EisenhowerDateFilter>([
  'all',
  'today',
  'next7Days',
  'overdue',
]);

const readPrefs = (): PersistedMatrixPrefs => {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedMatrixPrefs>;
      const g =
        parsed.groupByByQuadrant ??
        ({} as Partial<Record<QuadrantId, EisenhowerGroupBy>>);
      return {
        groupByByQuadrant: {
          Q1: g.Q1 && VALID_GROUP_BY.has(g.Q1) ? g.Q1 : 'none',
          Q2: g.Q2 && VALID_GROUP_BY.has(g.Q2) ? g.Q2 : 'none',
          Q3: g.Q3 && VALID_GROUP_BY.has(g.Q3) ? g.Q3 : 'none',
          Q4: g.Q4 && VALID_GROUP_BY.has(g.Q4) ? g.Q4 : 'none',
        },
        sortBy:
          parsed.sortBy && VALID_SORT_BY.has(parsed.sortBy) ? parsed.sortBy : 'default',
        dateFilter:
          parsed.dateFilter && VALID_DATE_FILTER.has(parsed.dateFilter)
            ? parsed.dateFilter
            : 'all',
        showDone: !!parsed.showDone,
        collapsedGroups: Array.isArray(parsed.collapsedGroups)
          ? parsed.collapsedGroups.filter((k): k is string => typeof k === 'string')
          : [],
        collapsedParents: Array.isArray(parsed.collapsedParents)
          ? parsed.collapsedParents.filter((k): k is string => typeof k === 'string')
          : [],
        pinnedTaskIds: Array.isArray(parsed.pinnedTaskIds)
          ? parsed.pinnedTaskIds.filter((id): id is string => typeof id === 'string')
          : [],
        customGroupOrder: normalizeCustomGroupOrder(parsed.customGroupOrder),
      };
    }
  } catch {
    // ignore storage read failures
  }
  return {
    groupByByQuadrant: { ...DEFAULT_GROUP_BY },
    sortBy: 'default',
    dateFilter: 'all',
    showDone: false,
    collapsedGroups: [],
    collapsedParents: [],
    pinnedTaskIds: [],
    customGroupOrder: {},
  };
};

const normalizeCustomGroupOrder = (raw: unknown): Record<string, string[]> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) {
      const cleaned = v.filter((item): item is string => typeof item === 'string');
      if (cleaned.length > 0) {
        out[k] = cleaned;
      }
    }
  }
  return out;
};

export const classifyTaskQuadrant = (task: Readonly<TaskCopy>): QuadrantId => {
  const pri = getTaskPriority(task.priority);
  if (pri === 3) return 'Q1';
  if (pri === 2) return 'Q2';
  if (pri === 1) return 'Q3';
  return 'Q4';
};

const getTaskDueDayStr = (
  task: Readonly<TaskCopy>,
  startOfNextDayDiffMs: number,
): string | null => {
  if (task.dueWithTime) {
    return getDbDateStr(task.dueWithTime - startOfNextDayDiffMs);
  }
  if (task.dueDay && isDBDateStr(task.dueDay)) {
    return task.dueDay;
  }
  return null;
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

export const matchesMatrixDateFilter = (
  task: Readonly<TaskCopy>,
  dateFilter: EisenhowerDateFilter,
  todayStr: string,
  startOfNextDayDiffMs: number,
): boolean => {
  if (dateFilter === 'all') return true;
  const dueDay = getTaskDueDayStr(task, startOfNextDayDiffMs);
  if (!dueDay) return false;
  switch (dateFilter) {
    case 'today':
      return dueDay === todayStr;
    case 'overdue':
      return dueDay < todayStr;
    case 'next7Days': {
      const endStr = addDaysToDbDateStr(todayStr, 6);
      return dueDay >= todayStr && dueDay <= endStr;
    }
  }
};

const compareMatrixTasks = (
  a: Readonly<TaskCopy>,
  b: Readonly<TaskCopy>,
  sortBy: EisenhowerSortBy,
  aDone = a.isDone,
  bDone = b.isDone,
): number => {
  const doneDiff = Number(aDone) - Number(bDone);
  if (doneDiff !== 0 || sortBy === 'default') return doneDiff;
  switch (sortBy) {
    case 'priority':
      return (getTaskPriority(b.priority) ?? 0) - (getTaskPriority(a.priority) ?? 0);
    case 'quickest':
    case 'longest': {
      const aEst = a.timeEstimate || 0;
      const bEst = b.timeEstimate || 0;
      if (aEst <= 0 && bEst <= 0) return 0;
      if (aEst <= 0) return 1;
      if (bEst <= 0) return -1;
      return sortBy === 'quickest' ? aEst - bEst : bEst - aEst;
    }
    case 'dueDate': {
      const aDue = getDueTimestamp(a);
      const bDue = getDueTimestamp(b);
      if (aDue === null && bDue === null) return 0;
      if (aDue === null) return 1;
      if (bDue === null) return -1;
      return aDue - bDue;
    }
    case 'title':
      return (a.title || '').localeCompare(b.title || '');
  }
};

export const sortMatrixTasks = <T extends TaskCopy>(
  tasks: readonly T[],
  sortBy: EisenhowerSortBy,
): T[] => {
  return [...tasks].sort((a, b) => compareMatrixTasks(a, b, sortBy));
};

export const sortMatrixEntries = (
  entries: readonly EisenhowerMatrixEntry[],
  sortBy: EisenhowerSortBy,
): EisenhowerMatrixEntry[] => {
  return [...entries].sort((a, b) => {
    const aDone = a.isContextParent
      ? a.visibleSubTasks.every((s) => s.isDone)
      : a.task.isDone;
    const bDone = b.isContextParent
      ? b.visibleSubTasks.every((s) => s.isDone)
      : b.task.isDone;
    return compareMatrixTasks(a.task, b.task, sortBy, aDone, bDone);
  });
};

export const applyCustomTaskOrder = (
  entries: readonly EisenhowerMatrixEntry[],
  customTaskOrder?: readonly string[],
): EisenhowerMatrixEntry[] => {
  if (!customTaskOrder?.length || entries.length <= 1) {
    return [...entries];
  }
  const rankById = new Map<string, number>();
  customTaskOrder.forEach((id, idx) => rankById.set(id, idx));

  return [...entries].sort((a, b) => {
    const rankA = rankById.get(a.task.id);
    const rankB = rankById.get(b.task.id);
    if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
    if (rankA !== undefined) return -1;
    if (rankB !== undefined) return 1;
    return 0;
  });
};

export const sumEntryEstimateMs = (entry: EisenhowerMatrixEntry): number => {
  if (entry.visibleSubTasks.length > 0) {
    const subSum = entry.visibleSubTasks.reduce((s, st) => s + (st.timeEstimate || 0), 0);
    if (entry.isContextParent) {
      return subSum;
    }
    return subSum || entry.task.timeEstimate || 0;
  }
  if (entry.isContextParent) {
    return 0;
  }
  if (entry.task.subTasks?.length) {
    const allSubSum = entry.task.subTasks.reduce(
      (s, st) => s + (st.timeEstimate || 0),
      0,
    );
    return allSubSum || entry.task.timeEstimate || 0;
  }
  return entry.task.timeEstimate || 0;
};

const sumEntriesEstimateMs = (entries: readonly EisenhowerMatrixEntry[]): number =>
  entries.reduce((sum, entry) => sum + sumEntryEstimateMs(entry), 0);

export const groupMatrixEntries = (
  entries: readonly EisenhowerMatrixEntry[],
  groupBy: EisenhowerGroupBy,
  opts: {
    projectsById: ReadonlyMap<string, Project>;
    tagsById: ReadonlyMap<string, Tag>;
    todayStr: string;
    startOfNextDayDiffMs: number;
    importantTagId?: string;
    urgentTagId?: string;
    customGroupOrder?: readonly string[];
  },
): EisenhowerTaskGroup[] => {
  if (groupBy === 'none' || entries.length === 0) {
    return [
      {
        key: 'all',
        label: '',
        color: null,
        tasks: entries.map((e) => e.task),
        entries: [...entries],
        totalEstimateMs: sumEntriesEstimateMs(entries),
      },
    ];
  }

  const buckets = new Map<
    string,
    {
      label: string;
      color: string | null;
      order: number;
      entries: EisenhowerMatrixEntry[];
    }
  >();
  const pushToBucket = (
    key: string,
    label: string,
    color: string | null,
    order: number,
    entry: EisenhowerMatrixEntry,
  ): void => {
    const existing = buckets.get(key);
    if (existing) {
      existing.entries.push(entry);
    } else {
      buckets.set(key, { label, color, order, entries: [entry] });
    }
  };

  const importantId = opts.importantTagId ?? IMPORTANT_TAG.id;
  const urgentId = opts.urgentTagId ?? URGENT_TAG.id;
  const tomorrowStr = addDaysToDbDateStr(opts.todayStr, 1);
  const next7EndStr = addDaysToDbDateStr(opts.todayStr, 6);

  for (const entry of entries) {
    const task = entry.task;
    switch (groupBy) {
      case 'project': {
        const project = task.projectId
          ? opts.projectsById.get(task.projectId)
          : undefined;
        if (project) {
          pushToBucket(
            `p:${project.id}`,
            project.title,
            project.theme?.primary ?? null,
            0,
            entry,
          );
        } else {
          pushToBucket('p:__none', 'No Project', null, 1, entry);
        }
        break;
      }
      case 'tag': {
        const parentUserTagIds = (task.tagIds ?? []).filter(
          (id) => id !== TODAY_TAG.id && id !== importantId && id !== urgentId,
        );
        const userTagIds =
          parentUserTagIds.length > 0
            ? parentUserTagIds
            : Array.from(
                new Set(
                  entry.visibleSubTasks
                    .flatMap((st) => st.tagIds ?? [])
                    .filter(
                      (id) =>
                        id !== TODAY_TAG.id && id !== importantId && id !== urgentId,
                    ),
                ),
              );
        if (!userTagIds.length) {
          pushToBucket('t:__none', 'Untagged', null, 1, entry);
        } else {
          for (const tagId of userTagIds) {
            const tag = opts.tagsById.get(tagId);
            if (tag) {
              pushToBucket(
                `t:${tag.id}`,
                tag.title,
                tag.color || tag.theme?.primary || null,
                0,
                entry,
              );
            } else {
              pushToBucket('t:__unknown', 'Other Tag', null, 2, entry);
            }
          }
        }
        break;
      }
      case 'dueDate': {
        const dueDay = getTaskDueDayStr(task, opts.startOfNextDayDiffMs);
        if (!dueDay) {
          pushToBucket('d:none', 'No Date', null, 5, entry);
        } else if (dueDay < opts.todayStr) {
          pushToBucket('d:overdue', 'Overdue', 'var(--tt-q1-accent)', 0, entry);
        } else if (dueDay === opts.todayStr) {
          pushToBucket('d:today', 'Today', 'var(--tt-accent)', 1, entry);
        } else if (dueDay === tomorrowStr) {
          pushToBucket('d:tomorrow', 'Tomorrow', 'var(--tt-q2-accent)', 2, entry);
        } else if (dueDay <= next7EndStr) {
          pushToBucket('d:next7', 'Next 7 Days', null, 3, entry);
        } else {
          pushToBucket('d:later', 'Later', null, 4, entry);
        }
        break;
      }
      case 'priority': {
        const effectivePriority =
          entry.isContextParent && entry.visibleSubTasks.length > 0
            ? entry.visibleSubTasks[0].priority
            : task.priority;
        const pri = getTaskPriority(effectivePriority);
        if (pri === 3) {
          pushToBucket('pri:3', 'High Priority', 'var(--tt-priority-high)', 0, entry);
        } else if (pri === 2) {
          pushToBucket('pri:2', 'Medium Priority', 'var(--tt-priority-medium)', 1, entry);
        } else if (pri === 1) {
          pushToBucket('pri:1', 'Low Priority', 'var(--tt-priority-low)', 2, entry);
        } else {
          pushToBucket('pri:0', 'No Priority', 'var(--tt-priority-none)', 3, entry);
        }
        break;
      }
    }
  }

  const rankByKey = new Map<string, number>();
  opts.customGroupOrder?.forEach((k, idx) => rankByKey.set(k, idx));

  return Array.from(buckets.entries())
    .sort(([keyA, a], [keyB, b]) => {
      const rankA = rankByKey.get(keyA);
      const rankB = rankByKey.get(keyB);
      if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
      if (rankA !== undefined) return -1;
      if (rankB !== undefined) return 1;
      return a.order - b.order || a.label.localeCompare(b.label);
    })
    .map(([key, bucket]) => ({
      key,
      label: bucket.label,
      color: bucket.color,
      tasks: bucket.entries.map((e) => e.task),
      entries: bucket.entries,
      totalEstimateMs: sumEntriesEstimateMs(bucket.entries),
    }));
};

export const groupMatrixTasks = (
  tasks: readonly TaskWithSubTasks[],
  groupBy: EisenhowerGroupBy,
  opts: {
    projectsById: ReadonlyMap<string, Project>;
    tagsById: ReadonlyMap<string, Tag>;
    todayStr: string;
    startOfNextDayDiffMs: number;
    importantTagId?: string;
    urgentTagId?: string;
    customGroupOrder?: readonly string[];
  },
): EisenhowerTaskGroup[] =>
  groupMatrixEntries(
    tasks.map((task) => ({ task, visibleSubTasks: [], isContextParent: false })),
    groupBy,
    opts,
  );

@Injectable({
  providedIn: 'root',
})
export class EisenhowerMatrixService {
  private readonly _taskService = inject(TaskService);
  private readonly _globalConfigService = inject(GlobalConfigService, { optional: true });

  private readonly _initial = readPrefs();

  readonly groupByByQuadrant = signal<Record<QuadrantId, EisenhowerGroupBy>>(
    this._initial.groupByByQuadrant,
  );
  readonly sortBy = signal<EisenhowerSortBy>(this._initial.sortBy);
  readonly dateFilter = signal<EisenhowerDateFilter>(this._initial.dateFilter);
  readonly showDone = signal<boolean>(this._initial.showDone);
  readonly collapsedGroupKeys = signal<Set<string>>(
    new Set(this._initial.collapsedGroups),
  );
  readonly expandedGroupKeys = signal<Set<string>>(new Set());
  readonly collapsedParentKeys = signal<Set<string>>(
    new Set(this._initial.collapsedParents ?? []),
  );
  private readonly _localPinnedTaskIds = signal<Set<string>>(
    new Set(this._initial.pinnedTaskIds),
  );
  private readonly _localCustomGroupOrder = signal<Record<string, string[]>>(
    this._initial.customGroupOrder ?? {},
  );
  // Session-only task order per quadrant/group; intentionally not persisted.
  readonly customTaskOrder = signal<Record<string, string[]>>({});

  readonly pinnedTaskIds = computed<Set<string>>(() => {
    const synced = this._globalConfigService?.tasks()?.eisenhowerPinnedTaskIds;
    return synced !== undefined ? new Set(synced) : this._localPinnedTaskIds();
  });

  readonly customGroupOrder = computed<Record<string, string[]>>(() => {
    const synced = this._globalConfigService?.tasks()?.eisenhowerCustomGroupOrder;
    if (synced !== undefined) {
      const normalized: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(synced)) {
        normalized[k] = [...v];
      }
      return normalized;
    }
    return this._localCustomGroupOrder();
  });

  readonly hasUniformGroupBy = computed(() => {
    const map = this.groupByByQuadrant();
    return map.Q1 === map.Q2 && map.Q2 === map.Q3 && map.Q3 === map.Q4;
  });

  setQuadrantGroupBy(quadrantId: QuadrantId, groupBy: EisenhowerGroupBy): void {
    this.groupByByQuadrant.update((curr) => ({ ...curr, [quadrantId]: groupBy }));
    this._savePrefs();
  }

  applyGroupByToAll(groupBy: EisenhowerGroupBy): void {
    this.groupByByQuadrant.set({
      Q1: groupBy,
      Q2: groupBy,
      Q3: groupBy,
      Q4: groupBy,
    });
    this._savePrefs();
  }

  setSortBy(sortBy: EisenhowerSortBy): void {
    this.sortBy.set(sortBy);
    this._savePrefs();
  }

  setDateFilter(dateFilter: EisenhowerDateFilter): void {
    this.dateFilter.set(dateFilter);
    this._savePrefs();
  }

  toggleShowDone(): void {
    this.showDone.update((v) => !v);
    this._savePrefs();
  }

  toggleGroupCollapsed(quadrantId: QuadrantId, groupKey: string): void {
    const fullKey = `${quadrantId}:${groupKey}`;
    if (groupKey === 'pinned') {
      this.collapsedGroupKeys.update((curr) => {
        const next = new Set(curr);
        if (next.has(fullKey)) {
          next.delete(fullKey);
        } else {
          next.add(fullKey);
        }
        return next;
      });
      this._savePrefs();
      return;
    }

    this.expandedGroupKeys.update((curr) => {
      const next = new Set(curr);
      if (next.has(fullKey)) {
        next.delete(fullKey);
      } else {
        next.add(fullKey);
      }
      return next;
    });
  }

  isGroupCollapsed(quadrantId: QuadrantId, groupKey: string): boolean {
    const fullKey = `${quadrantId}:${groupKey}`;
    if (groupKey === 'pinned') {
      return this.collapsedGroupKeys().has(fullKey);
    }
    return !this.expandedGroupKeys().has(fullKey);
  }

  toggleParentCollapsed(quadrantId: QuadrantId, taskId: string): void {
    const fullKey = `${quadrantId}:${taskId}`;
    this.collapsedParentKeys.update((curr) => {
      const next = new Set(curr);
      if (next.has(fullKey)) {
        next.delete(fullKey);
      } else {
        next.add(fullKey);
      }
      return next;
    });
    this._savePrefs();
  }

  isParentCollapsed(quadrantId: QuadrantId, taskId: string): boolean {
    return this.collapsedParentKeys().has(`${quadrantId}:${taskId}`);
  }

  isPinned(taskId: string): boolean {
    return this.pinnedTaskIds().has(taskId);
  }

  getGroupOrder(
    quadrantId: QuadrantId,
    groupBy: EisenhowerGroupBy,
  ): readonly string[] | undefined {
    return this.customGroupOrder()[`${quadrantId}:${groupBy}`];
  }

  hasCustomGroupOrder(quadrantId: QuadrantId, groupBy: EisenhowerGroupBy): boolean {
    return !!this.customGroupOrder()[`${quadrantId}:${groupBy}`]?.length;
  }

  moveGroupOrder(
    quadrantId: QuadrantId,
    groupBy: EisenhowerGroupBy,
    visibleKeys: readonly string[],
    groupKey: string,
    delta: -1 | 1,
  ): void {
    const visible = visibleKeys.filter((k) => k !== 'pinned');
    const idx = visible.indexOf(groupKey);
    this.reorderGroupOrder(quadrantId, groupBy, visible, idx, idx + delta);
  }

  reorderGroupOrder(
    quadrantId: QuadrantId,
    groupBy: EisenhowerGroupBy,
    visibleKeys: readonly string[],
    fromIndex: number,
    toIndex: number,
  ): void {
    const visible = visibleKeys.filter((k) => k !== 'pinned');
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= visible.length ||
      toIndex >= visible.length ||
      fromIndex === toIndex
    ) {
      return;
    }

    const reorderedVisible = [...visible];
    const [moved] = reorderedVisible.splice(fromIndex, 1);
    reorderedVisible.splice(toIndex, 0, moved);

    const mapKey = `${quadrantId}:${groupBy}`;
    const existing = this.customGroupOrder()[mapKey] ?? [];
    const visibleSet = new Set(reorderedVisible);
    const hiddenRemainder = existing.filter((k) => !visibleSet.has(k));

    const nextOrderMap = {
      ...this.customGroupOrder(),
      [mapKey]: [...reorderedVisible, ...hiddenRemainder],
    };
    this._localCustomGroupOrder.set(nextOrderMap);
    this._savePrefs();
    this._globalConfigService?.updateSection(
      'tasks',
      { eisenhowerCustomGroupOrder: nextOrderMap },
      true,
    );
  }

  resetGroupOrder(quadrantId: QuadrantId, groupBy: EisenhowerGroupBy): void {
    const mapKey = `${quadrantId}:${groupBy}`;
    if (!this.customGroupOrder()[mapKey]) return;
    const nextOrderMap = { ...this.customGroupOrder() };
    delete nextOrderMap[mapKey];
    this._localCustomGroupOrder.set(nextOrderMap);
    this._savePrefs();
    this._globalConfigService?.updateSection(
      'tasks',
      { eisenhowerCustomGroupOrder: nextOrderMap },
      true,
    );
  }

  reorderTaskOrder(
    quadrantId: QuadrantId,
    groupKey: string,
    visibleTaskIds: readonly string[],
    fromIndex: number,
    toIndex: number,
  ): void {
    if (
      this.sortBy() !== 'default' ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= visibleTaskIds.length ||
      toIndex >= visibleTaskIds.length ||
      fromIndex === toIndex
    ) {
      return;
    }

    const reorderedVisible = [...visibleTaskIds];
    const [moved] = reorderedVisible.splice(fromIndex, 1);
    reorderedVisible.splice(toIndex, 0, moved);

    const mapKey = `${quadrantId}:${groupKey}`;
    const existing = this.customTaskOrder()[mapKey] ?? [];
    const visibleSet = new Set(reorderedVisible);
    const hiddenRemainder = existing.filter((id) => !visibleSet.has(id));

    this.customTaskOrder.update((curr) => ({
      ...curr,
      [mapKey]: [...reorderedVisible, ...hiddenRemainder],
    }));
  }

  insertTaskInOrder(
    quadrantId: QuadrantId,
    groupKey: string,
    visibleTaskIds: readonly string[],
    taskId: string,
    toIndex: number,
  ): void {
    if (this.sortBy() !== 'default') return;
    const withoutTask = visibleTaskIds.filter((id) => id !== taskId);
    const clampedIndex = Math.max(0, Math.min(toIndex, withoutTask.length));
    withoutTask.splice(clampedIndex, 0, taskId);

    const mapKey = `${quadrantId}:${groupKey}`;
    const existing = this.customTaskOrder()[mapKey] ?? [];
    const visibleSet = new Set(withoutTask);
    const hiddenRemainder = existing.filter((id) => !visibleSet.has(id));

    this.customTaskOrder.update((curr) => ({
      ...curr,
      [mapKey]: [...withoutTask, ...hiddenRemainder],
    }));
  }

  togglePin(taskId: string): void {
    const next = new Set(this.pinnedTaskIds());
    if (next.has(taskId)) {
      next.delete(taskId);
    } else {
      next.add(taskId);
    }
    this._localPinnedTaskIds.set(next);
    this._savePrefs();
    this._globalConfigService?.updateSection(
      'tasks',
      { eisenhowerPinnedTaskIds: Array.from(next) },
      true,
    );
  }

  moveTaskToQuadrant(task: Readonly<TaskCopy>, targetQuadrant: QuadrantId): void {
    const meta = EISENHOWER_QUADRANTS.find((q) => q.id === targetQuadrant);
    if (!meta) return;
    if (getTaskPriority(task.priority) !== meta.priority) {
      this._taskService.update(task.id, { priority: meta.priority });
    }
  }

  addTaskToQuadrant(rawTitle: string, targetQuadrant: QuadrantId): void {
    const trimmed = rawTitle.trim();
    if (!trimmed) return;
    const meta = EISENHOWER_QUADRANTS.find((q) => q.id === targetQuadrant);
    if (!meta) return;

    const parsed = parseTimeSpentChanges({ title: trimmed });
    const title = parsed.title?.trim() || trimmed;

    this._taskService.add(title, false, {
      ...(meta.priority !== null ? { priority: meta.priority } : {}),
      ...(parsed.timeEstimate && parsed.timeEstimate > 0
        ? { timeEstimate: parsed.timeEstimate }
        : {}),
    });
  }

  reloadFromStorage(): void {
    const prefs = readPrefs();
    this.groupByByQuadrant.set(prefs.groupByByQuadrant);
    this.sortBy.set(prefs.sortBy);
    this.dateFilter.set(prefs.dateFilter);
    this.showDone.set(prefs.showDone);
    this.collapsedGroupKeys.set(new Set(prefs.collapsedGroups));
    this.collapsedParentKeys.set(new Set(prefs.collapsedParents ?? []));
    this._localPinnedTaskIds.set(new Set(prefs.pinnedTaskIds));
    this._localCustomGroupOrder.set(prefs.customGroupOrder ?? {});
  }

  private _savePrefs(): void {
    try {
      const payload: PersistedMatrixPrefs = {
        groupByByQuadrant: this.groupByByQuadrant(),
        sortBy: this.sortBy(),
        dateFilter: this.dateFilter(),
        showDone: this.showDone(),
        collapsedGroups: Array.from(this.collapsedGroupKeys()),
        collapsedParents: Array.from(this.collapsedParentKeys()),
        pinnedTaskIds: Array.from(this.pinnedTaskIds()),
        customGroupOrder: this.customGroupOrder(),
      };
      localStorage.setItem(LS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage write failures
    }
  }
}
