import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Store } from '@ngrx/store';
import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList } from '@angular/cdk/drag-drop';
import { MatIcon } from '@angular/material/icon';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatTooltip } from '@angular/material/tooltip';
import { selectAllTasksWithSubTasks } from '../tasks/store/task.selectors';
import {
  selectAllProjects,
  selectArchivedProjectIds,
} from '../project/store/project.selectors';
import {
  selectStartOfNextDayDiffMs,
  selectTodayStr,
} from '../../root-store/app-state/app-state.selectors';
import { TagService } from '../tag/tag.service';
import { TaskService } from '../tasks/task.service';
import { AiHandoffService } from '../tasks/ai-handoff.service';
import { UiTaskSelectionService } from '../../core-ui/layout/ui-task-selection.service';
import { DoneToggleComponent } from '../../ui/done-toggle/done-toggle.component';
import { TaskContextMenuComponent } from '../tasks/task-context-menu/task-context-menu.component';
import { isWontDoTask } from '../tasks/util/is-wont-do-task';
import { MsToStringPipe } from '../../ui/duration/ms-to-string.pipe';
import { LocalDateStrPipe } from '../../ui/pipes/local-date-str.pipe';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { getDurationTier } from '../tasks/task-list/task-list-ui-control.service';
import { getTaskPriority } from '../tasks/task-priority.const';
import { Task, TaskCopy, TaskWithSubTasks } from '../tasks/task.model';
import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';
import { IMPORTANT_TAG, URGENT_TAG } from '../tag/tag.const';
import { dragDelayForTouch } from '../../util/input-intent';
import { isDBDateStr } from '../../util/get-db-date-str';
import {
  applyCustomTaskOrder,
  classifyTaskQuadrant,
  EISENHOWER_QUADRANTS,
  EisenhowerDateFilter,
  EisenhowerGroupBy,
  EisenhowerMatrixEntry,
  EisenhowerMatrixService,
  EisenhowerSortBy,
  EisenhowerTaskGroup,
  groupMatrixEntries,
  matchesMatrixDateFilter,
  QuadrantId,
  QuadrantMeta,
  sortMatrixEntries,
  sortMatrixTasks,
  sumEntryEstimateMs,
} from './eisenhower-matrix.service';

interface TaskDropListData {
  quadrantId: QuadrantId;
  groupKey: string;
  taskIds: readonly string[];
}

interface QuadrantGroupViewModel extends EisenhowerTaskGroup {
  dropListData: TaskDropListData;
}

interface QuadrantViewModel {
  meta: QuadrantMeta;
  groupBy: EisenhowerGroupBy;
  tasks: TaskWithSubTasks[];
  emptyDropListData: TaskDropListData;
  pinnedGroup: QuadrantGroupViewModel | null;
  regularGroups: QuadrantGroupViewModel[];
  reorderableGroupKeys: string[];
  totalEstimateMs: number;
}

const GROUP_BY_OPTIONS: readonly {
  value: EisenhowerGroupBy;
  label: string;
  icon: string;
}[] = [
  { value: 'none', label: 'No Grouping', icon: 'view_agenda' },
  { value: 'project', label: 'Group by Project', icon: 'folder' },
  { value: 'tag', label: 'Group by Tag', icon: 'label' },
  { value: 'dueDate', label: 'Group by Due Date', icon: 'event' },
  { value: 'priority', label: 'Group by Priority', icon: 'flag' },
];

const SORT_OPTIONS: readonly { value: EisenhowerSortBy; label: string }[] = [
  { value: 'default', label: 'Default' },
  { value: 'priority', label: 'Priority' },
  { value: 'dueDate', label: 'Due Date' },
  { value: 'quickest', label: 'Quickest First' },
  { value: 'longest', label: 'Longest First' },
  { value: 'title', label: 'Title (A–Z)' },
];

const DATE_FILTER_OPTIONS: readonly { value: EisenhowerDateFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'today', label: 'Today' },
  { value: 'next7Days', label: 'Next 7 Days' },
  { value: 'overdue', label: 'Overdue' },
];

@Component({
  selector: 'eisenhower-matrix',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    FormsModule,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    MatIcon,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    MatTooltip,
    DoneToggleComponent,
    TaskContextMenuComponent,
    MsToStringPipe,
    LocalDateStrPipe,
  ],
  templateUrl: './eisenhower-matrix.component.html',
  styleUrl: './eisenhower-matrix.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EisenhowerMatrixComponent {
  private readonly _store = inject(Store);
  private readonly _tagService = inject(TagService);
  private readonly _taskService = inject(TaskService);
  private readonly _uiSelection = inject(UiTaskSelectionService);
  private readonly _trackingInterval = inject(GlobalTrackingIntervalService);
  readonly matrixService = inject(EisenhowerMatrixService);
  readonly aiHandoffService = inject(AiHandoffService);
  readonly hideAiWaiting = signal(false);
  readonly onlyAiWaiting = signal(false);

  readonly groupByOptions = GROUP_BY_OPTIONS;
  readonly sortOptions = SORT_OPTIONS;
  readonly dateFilterOptions = DATE_FILTER_OPTIONS;
  readonly dragDelayForTouch = dragDelayForTouch;
  readonly todayDateStr = this._trackingInterval.todayDateStr;
  readonly currentTaskId = this._taskService.currentTaskId;
  readonly selectedTaskId = this._uiSelection.selectedTaskId;

  readonly openAddQuadrant = signal<QuadrantId | null>(null);
  readonly contextMenuTask = signal<TaskWithSubTasks | Task | null>(null);
  readonly taskContextMenu = viewChild<TaskContextMenuComponent>('taskContextMenu');
  readonly addDrafts = signal<Record<QuadrantId, string>>({
    Q1: '',
    Q2: '',
    Q3: '',
    Q4: '',
  });

  private readonly _allTasks = this._store.selectSignal(selectAllTasksWithSubTasks);
  private readonly _archivedProjectIds = this._store.selectSignal(
    selectArchivedProjectIds,
  );
  private readonly _projects = this._store.selectSignal(selectAllProjects);
  private readonly _todayStr = this._store.selectSignal(selectTodayStr);
  private readonly _startOfNextDayDiffMs = this._store.selectSignal(
    selectStartOfNextDayDiffMs,
  );

  readonly projectsById = computed<ReadonlyMap<string, Project>>(
    () => new Map(this._projects().map((p) => [p.id, p])),
  );

  readonly tagsById = computed<ReadonlyMap<string, Tag>>(
    () => new Map(this._tagService.tags().map((t) => [t.id, t])),
  );

  readonly activeSortLabel = computed(
    () =>
      SORT_OPTIONS.find((o) => o.value === this.matrixService.sortBy())?.label ??
      'Default',
  );

  readonly canReorderTasks = computed(() => this.matrixService.sortBy() === 'default');

  readonly quadrants = computed<QuadrantViewModel[]>(() => {
    const allParents = this._allTasks();
    const archivedIds = this._archivedProjectIds();
    const showDone = this.matrixService.showDone();
    const hideAi = this.hideAiWaiting();
    const onlyAi = this.onlyAiWaiting();
    const dateFilter = this.matrixService.dateFilter();
    const sortBy = this.matrixService.sortBy();
    const groupByMap = this.matrixService.groupByByQuadrant();
    const projectsById = this.projectsById();
    const tagsById = this.tagsById();
    const todayStr = this._todayStr() || this.todayDateStr();
    const diffMs = this._startOfNextDayDiffMs() ?? 0;

    const pinnedByQ: Record<QuadrantId, EisenhowerMatrixEntry[]> = {
      Q1: [],
      Q2: [],
      Q3: [],
      Q4: [],
    };
    const unpinnedByQ: Record<QuadrantId, EisenhowerMatrixEntry[]> = {
      Q1: [],
      Q2: [],
      Q3: [],
      Q4: [],
    };

    for (const parent of allParents) {
      if (parent.projectId && archivedIds.has(parent.projectId)) continue;

      const parentDateMatches = matchesMatrixDateFilter(
        parent,
        dateFilter,
        todayStr,
        diffMs,
      );
      const isParentAi = this.aiHandoffService.isWaitingOnAi(parent);
      const parentVisible =
        (showDone || !parent.isDone) &&
        (!hideAi || !isParentAi) &&
        (!onlyAi || isParentAi) &&
        parentDateMatches;
      const parentQuadrant = parentVisible ? classifyTaskQuadrant(parent) : null;

      const subsByQ: Record<QuadrantId, Task[]> = {
        Q1: [],
        Q2: [],
        Q3: [],
        Q4: [],
      };
      for (const sub of parent.subTasks ?? []) {
        if (sub.projectId && archivedIds.has(sub.projectId)) continue;
        if (!showDone && sub.isDone) continue;
        const isSubAi = this.aiHandoffService.isWaitingOnAi(sub);
        if (hideAi && isSubAi) continue;
        if (onlyAi && !isSubAi) continue;
        const hasOwnDate = !!(sub.dueWithTime || (sub.dueDay && isDBDateStr(sub.dueDay)));
        const subDateMatches = hasOwnDate
          ? matchesMatrixDateFilter(sub, dateFilter, todayStr, diffMs)
          : parentDateMatches;
        if (!subDateMatches) continue;
        subsByQ[classifyTaskQuadrant(sub)].push(sub);
      }

      for (const meta of EISENHOWER_QUADRANTS) {
        const qId = meta.id;
        const isParentNative = parentQuadrant === qId;
        const qSubs = subsByQ[qId];
        if (!isParentNative && qSubs.length === 0) continue;

        const pinnedSubs = sortMatrixTasks(
          qSubs.filter((s) => this.matrixService.isPinned(s.id)),
          sortBy,
        );
        const nestedSubs = sortMatrixTasks(
          qSubs.filter((s) => !this.matrixService.isPinned(s.id)),
          sortBy,
        );

        for (const sub of pinnedSubs) {
          pinnedByQ[qId].push({
            task: { ...sub, subTasks: [] },
            visibleSubTasks: [],
            isContextParent: false,
            parentTitle: parent.title,
          });
        }

        if (isParentNative || nestedSubs.length > 0) {
          const entry: EisenhowerMatrixEntry = {
            task: parent,
            visibleSubTasks: nestedSubs,
            isContextParent: !isParentNative,
          };
          if (isParentNative && this.matrixService.isPinned(parent.id)) {
            pinnedByQ[qId].push(entry);
          } else {
            unpinnedByQ[qId].push(entry);
          }
        }
      }
    }

    const customOrderMap = this.matrixService.customGroupOrder();
    const customTaskOrderMap = this.matrixService.customTaskOrder();
    const useCustomTaskOrder = sortBy === 'default';

    return EISENHOWER_QUADRANTS.map((meta) => {
      const sortedPinned = sortMatrixEntries(pinnedByQ[meta.id], sortBy);
      const sortedUnpinned = sortMatrixEntries(unpinnedByQ[meta.id], sortBy);
      const groupBy = groupByMap[meta.id];
      const baseGroups =
        sortedUnpinned.length > 0
          ? groupMatrixEntries(sortedUnpinned, groupBy, {
              projectsById,
              tagsById,
              todayStr,
              startOfNextDayDiffMs: diffMs,
              customGroupOrder: customOrderMap[`${meta.id}:${groupBy}`],
            })
          : [];

      const regularGroups: QuadrantGroupViewModel[] = baseGroups.map((group) => {
        const entries = useCustomTaskOrder
          ? applyCustomTaskOrder(
              group.entries ?? [],
              customTaskOrderMap[`${meta.id}:${group.key}`],
            )
          : (group.entries ?? []);
        const tasks = entries.map((e) => e.task);
        return {
          ...group,
          entries,
          tasks,
          dropListData: {
            quadrantId: meta.id,
            groupKey: group.key,
            taskIds: tasks.map((t) => t.id),
          },
        };
      });

      const orderedPinned = useCustomTaskOrder
        ? applyCustomTaskOrder(sortedPinned, customTaskOrderMap[`${meta.id}:pinned`])
        : sortedPinned;
      const pinnedTasks = orderedPinned.map((e) => e.task);
      const pinnedGroup: QuadrantGroupViewModel | null =
        orderedPinned.length > 0
          ? {
              key: 'pinned',
              label: 'Pinned',
              color: null,
              tasks: pinnedTasks,
              entries: orderedPinned,
              totalEstimateMs: orderedPinned.reduce(
                (sum, e) => sum + sumEntryEstimateMs(e),
                0,
              ),
              dropListData: {
                quadrantId: meta.id,
                groupKey: 'pinned',
                taskIds: pinnedTasks.map((t) => t.id),
              },
            }
          : null;
      const allEntries = [...orderedPinned, ...sortedUnpinned];
      const totalEstimateMs = allEntries.reduce(
        (sum, e) => sum + sumEntryEstimateMs(e),
        0,
      );
      return {
        meta,
        groupBy,
        tasks: allEntries.map((e) => e.task),
        emptyDropListData: {
          quadrantId: meta.id,
          groupKey: groupBy === 'none' ? 'all' : '__empty',
          taskIds: [],
        },
        pinnedGroup,
        regularGroups,
        reorderableGroupKeys: groupBy === 'none' ? [] : regularGroups.map((g) => g.key),
        totalEstimateMs,
      };
    });
  });

  readonly allTaskDropListIds = computed<string[]>(() => {
    const ids: string[] = [];
    for (const q of this.quadrants()) {
      ids.push(`matrix-tasks-${q.meta.id}`);
      if (q.pinnedGroup) {
        ids.push(`matrix-pinned-tasks-${q.meta.id}`);
      }
      for (let i = 0; i < q.regularGroups.length; i++) {
        ids.push(`matrix-group-tasks-${q.meta.id}-${i}`);
      }
    }
    return ids;
  });

  readonly isTaskDrag = (
    drag: CdkDrag,
    drop: CdkDropList<TaskDropListData | null>,
  ): boolean => {
    if ((drag.data as { isMatrixGroup?: boolean } | undefined)?.isMatrixGroup) {
      return false;
    }
    return Boolean(drop.data);
  };

  readonly isGroupDrag = (drag: CdkDrag): boolean =>
    Boolean((drag.data as { isMatrixGroup?: boolean } | undefined)?.isMatrixGroup);

  toggleHideAi(): void {
    const next = !this.hideAiWaiting();
    this.hideAiWaiting.set(next);
    if (next) this.onlyAiWaiting.set(false);
  }

  toggleOnlyAi(): void {
    const next = !this.onlyAiWaiting();
    this.onlyAiWaiting.set(next);
    if (next) this.hideAiWaiting.set(false);
  }

  groupByLabel(groupBy: EisenhowerGroupBy): string {
    switch (groupBy) {
      case 'project':
        return 'Project';
      case 'tag':
        return 'Tag';
      case 'dueDate':
        return 'Due Date';
      case 'priority':
        return 'Priority';
      default:
        return 'Group';
    }
  }

  onDrop(ev: CdkDragDrop<TaskDropListData, TaskDropListData, TaskCopy>): void {
    const task = ev.item.data;
    const target = ev.container.data;
    if (!task || !target) return;

    if (ev.previousContainer === ev.container) {
      if (!this.canReorderTasks() || ev.previousIndex === ev.currentIndex) return;
      this.matrixService.reorderTaskOrder(
        target.quadrantId,
        target.groupKey,
        target.taskIds,
        ev.previousIndex,
        ev.currentIndex,
      );
      return;
    }

    if (classifyTaskQuadrant(task) === target.quadrantId) return;
    this.matrixService.moveTaskToQuadrant(task, target.quadrantId);
    if (this.canReorderTasks() && target.groupKey !== '__empty') {
      this.matrixService.insertTaskInOrder(
        target.quadrantId,
        target.groupKey,
        target.taskIds,
        task.id,
        ev.currentIndex,
      );
    }
  }

  selectTask(task: Readonly<TaskCopy>, ev: MouseEvent): void {
    const target = ev.target as Element | null;
    if (target?.closest('button, input, done-toggle')) return;
    this._uiSelection.selectTask(task.id);
  }

  openContextMenu(task: TaskWithSubTasks | Task, ev: MouseEvent): void {
    ev.preventDefault();
    ev.stopPropagation();
    this.contextMenuTask.set(task);
    setTimeout(() => {
      this.taskContextMenu()?.open(ev);
    });
  }

  isWontDo(task: Readonly<TaskCopy>): boolean {
    return isWontDoTask(task);
  }

  toggleDone(task: Readonly<TaskCopy>): void {
    if (task.isDone) {
      this._taskService.setUnDone(task.id);
    } else {
      this._taskService.setDone(task.id);
    }
  }

  toggleTimer(task: Readonly<TaskCopy>, ev: MouseEvent): void {
    ev.stopPropagation();
    if (this.currentTaskId() === task.id) {
      this._taskService.pauseCurrent();
    } else if (!task.isDone && !task.subTaskIds?.length) {
      this._taskService.setCurrentId(task.id);
    }
  }

  togglePin(task: Readonly<TaskCopy>, ev: MouseEvent): void {
    ev.stopPropagation();
    this.matrixService.togglePin(task.id);
  }

  toggleParentExpanded(quadrantId: QuadrantId, taskId: string, ev: MouseEvent): void {
    ev.stopPropagation();
    this.matrixService.toggleParentCollapsed(quadrantId, taskId);
  }

  onGroupDrop(
    quadrantId: QuadrantId,
    groupBy: EisenhowerGroupBy,
    visibleKeys: readonly string[],
    ev: CdkDragDrop<readonly string[]>,
  ): void {
    if (ev.previousIndex === ev.currentIndex) return;
    this.matrixService.reorderGroupOrder(
      quadrantId,
      groupBy,
      visibleKeys,
      ev.previousIndex,
      ev.currentIndex,
    );
  }

  openQuickAdd(quadrantId: QuadrantId): void {
    this.openAddQuadrant.set(this.openAddQuadrant() === quadrantId ? null : quadrantId);
  }

  updateDraft(quadrantId: QuadrantId, value: string): void {
    this.addDrafts.update((curr) => ({ ...curr, [quadrantId]: value }));
  }

  submitQuickAdd(quadrantId: QuadrantId): void {
    const text = this.addDrafts()[quadrantId]?.trim();
    if (!text) return;
    this.matrixService.addTaskToQuadrant(text, quadrantId);
    this.updateDraft(quadrantId, '');
  }

  durationTier(task: Readonly<TaskCopy>): string | null {
    return getDurationTier(task.timeEstimate);
  }

  priorityLevel(task: Readonly<TaskCopy>): number | null {
    return getTaskPriority(task.priority);
  }

  visibleTags(task: Readonly<TaskCopy>): Tag[] {
    const tagsById = this.tagsById();
    return (task.tagIds ?? [])
      .filter((id) => id !== IMPORTANT_TAG.id && id !== URGENT_TAG.id)
      .map((id) => tagsById.get(id))
      .filter((t): t is Tag => !!t)
      .slice(0, 2);
  }

  projectFor(task: Readonly<TaskCopy>): Project | undefined {
    return task.projectId ? this.projectsById().get(task.projectId) : undefined;
  }
}
