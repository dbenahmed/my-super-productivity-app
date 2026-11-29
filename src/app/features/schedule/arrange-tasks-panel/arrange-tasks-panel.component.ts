import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  CdkDrag,
  CdkDragPreview,
  CdkDragStart,
  CdkDropList,
} from '@angular/cdk/drag-drop';
import { toSignal } from '@angular/core/rxjs-interop';
import { Store } from '@ngrx/store';
import { MatIcon } from '@angular/material/icon';
import { MatIconButton } from '@angular/material/button';
import {
  MatMenu,
  MatMenuContent,
  MatMenuItem,
  MatMenuTrigger,
} from '@angular/material/menu';
import { MatTooltip } from '@angular/material/tooltip';
import { MatDialog } from '@angular/material/dialog';
import { selectAllTasksWithSubTasks } from '../../tasks/store/task.selectors';
import { selectAllProjects } from '../../project/store/project.selectors';
import { selectAllTags } from '../../tag/store/tag.reducer';
import { TaskWithSubTasks } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';
import { AiHandoffService } from '../../tasks/ai-handoff.service';
import { getTaskPriority } from '../../tasks/task-priority.const';
import { UiTaskSelectionService } from '../../../core-ui/layout/ui-task-selection.service';
import { ScheduleExternalDragService } from '../schedule-week/schedule-external-drag.service';
import { DialogScheduleTaskComponent } from '../../planner/dialog-schedule-task/dialog-schedule-task.component';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { dragDelayForTouch } from '../../../util/input-intent';
import {
  ArrangeFilterMode,
  ArrangeGroupMode,
  groupTasksForArrange,
} from './arrange-tasks-panel.util';

interface PersistedArrangePrefs {
  mode: ArrangeGroupMode;
  filterMode: ArrangeFilterMode;
  showDone: boolean;
  collapsedGroups: string[];
}

const LS_KEY = 'sp_tt_arrange_tasks_prefs';
export const ARRANGE_PANEL_DROP_LIST_DATA = 'ARRANGE_PANEL';

const readPrefs = (): PersistedArrangePrefs => {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) {
      return {
        mode: 'priority',
        filterMode: 'unscheduled',
        showDone: false,
        collapsedGroups: [],
      };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedArrangePrefs>;
    const mode: ArrangeGroupMode =
      parsed.mode === 'lists' || parsed.mode === 'tag' || parsed.mode === 'priority'
        ? parsed.mode
        : 'priority';
    const filterMode: ArrangeFilterMode =
      parsed.filterMode === 'unscheduled' ||
      parsed.filterMode === 'noDate' ||
      parsed.filterMode === 'all'
        ? parsed.filterMode
        : 'unscheduled';
    return {
      mode,
      filterMode,
      showDone: Boolean(parsed.showDone),
      collapsedGroups: Array.isArray(parsed.collapsedGroups)
        ? parsed.collapsedGroups.filter((k): k is string => typeof k === 'string')
        : [],
    };
  } catch {
    return {
      mode: 'priority',
      filterMode: 'unscheduled',
      showDone: false,
      collapsedGroups: [],
    };
  }
};

@Component({
  selector: 'arrange-tasks-panel',
  standalone: true,
  imports: [
    CdkDropList,
    CdkDrag,
    CdkDragPreview,
    MatIcon,
    MatIconButton,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    MatMenuTrigger,
    MatTooltip,
    MsToStringPipe,
  ],
  templateUrl: './arrange-tasks-panel.component.html',
  styleUrl: './arrange-tasks-panel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArrangeTasksPanelComponent {
  private readonly _store = inject(Store);
  private readonly _taskService = inject(TaskService);
  private readonly _uiTaskSelection = inject(UiTaskSelectionService);
  private readonly _externalDragService = inject(ScheduleExternalDragService);
  private readonly _matDialog = inject(MatDialog);
  readonly aiHandoffService = inject(AiHandoffService);

  readonly hideAiWaiting = signal<boolean>(false);

  readonly targetDate = input<string | undefined>(undefined);
  readonly closePanel = output<void>();

  private readonly _initialPrefs = readPrefs();

  readonly mode = signal<ArrangeGroupMode>(this._initialPrefs.mode);
  readonly filterMode = signal<ArrangeFilterMode>(this._initialPrefs.filterMode);
  readonly showDone = signal<boolean>(this._initialPrefs.showDone);
  readonly collapsedGroups = signal<ReadonlySet<string>>(
    new Set(this._initialPrefs.collapsedGroups),
  );

  private readonly _tasks = toSignal(this._store.select(selectAllTasksWithSubTasks), {
    initialValue: [] as TaskWithSubTasks[],
  });
  private readonly _projects = toSignal(this._store.select(selectAllProjects), {
    initialValue: [],
  });
  private readonly _tags = toSignal(this._store.select(selectAllTags), {
    initialValue: [],
  });

  readonly selectedTaskId = this._uiTaskSelection.selectedTaskId;
  protected readonly dragDelayForTouch = dragDelayForTouch;
  protected readonly rejectDrop = (): boolean => false;
  protected readonly arrangePanelDropData = ARRANGE_PANEL_DROP_LIST_DATA;

  readonly groups = computed(() => {
    const baseTasks = this.hideAiWaiting()
      ? this._tasks().filter((t) => !this.aiHandoffService.isWaitingOnAi(t))
      : this._tasks();
    return groupTasksForArrange(
      baseTasks,
      this.mode(),
      this.filterMode(),
      this.showDone(),
      this._projects(),
      this._tags(),
    );
  });

  readonly isEmpty = computed(() => this.groups().length === 0);

  setMode(mode: ArrangeGroupMode): void {
    this.mode.set(mode);
    this._savePrefs();
  }

  setFilterMode(filterMode: ArrangeFilterMode): void {
    this.filterMode.set(filterMode);
    this._savePrefs();
  }

  priorityLevel(task: TaskWithSubTasks): number | null {
    return getTaskPriority(task.priority);
  }

  toggleShowDone(): void {
    this.showDone.update((val) => !val);
    this._savePrefs();
  }

  isGroupCollapsed(key: string): boolean {
    return this.collapsedGroups().has(key);
  }

  toggleGroup(key: string): void {
    this.collapsedGroups.update((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
    this._savePrefs();
  }

  toggleDone(event: MouseEvent, task: TaskWithSubTasks): void {
    event.stopPropagation();
    if (task.isDone) {
      this._taskService.setUnDone(task.id);
    } else {
      this._taskService.setDone(task.id);
    }
  }

  selectTask(task: TaskWithSubTasks): void {
    this._uiTaskSelection.selectTask(task.id);
    this._taskService.setSelectedId(task.id);
  }

  openScheduleDialog(event: MouseEvent, task: TaskWithSubTasks): void {
    event.stopPropagation();
    this._matDialog.open(DialogScheduleTaskComponent, {
      autoFocus: false,
      data: {
        task,
        targetDay: task.dueDay || this.targetDate(),
      },
    });
  }

  onDragStarted(task: TaskWithSubTasks, ev: CdkDragStart): void {
    this._externalDragService.setActiveTask(task, ev.source._dragRef);
  }

  onDragEnded(): void {
    this._externalDragService.setActiveTask(null);
  }

  onDropped(): void {
    this._externalDragService.setCancelNextDrop(false);
  }

  private _savePrefs(): void {
    try {
      const payload: PersistedArrangePrefs = {
        mode: this.mode(),
        filterMode: this.filterMode(),
        showDone: this.showDone(),
        collapsedGroups: Array.from(this.collapsedGroups()),
      };
      localStorage.setItem(LS_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage errors in restricted environments
    }
  }
}
