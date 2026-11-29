import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { TaskWithSubTasks } from '../../task.model';
import {
  matchesDurationFilter,
  TaskListDurationFilter,
  TaskListSortMode,
  TaskListUiControlService,
} from '../task-list-ui-control.service';

interface SortOptionItem {
  value: TaskListSortMode;
  label: string;
  shortLabel: string;
  icon: string;
}

interface FilterPillItem {
  value: TaskListDurationFilter;
  label: string;
}

const SORT_OPTIONS: readonly SortOptionItem[] = [
  {
    value: 'manual',
    label: 'Manual / Default',
    shortLabel: 'Manual',
    icon: 'drag_indicator',
  },
  {
    value: 'quickest',
    label: 'Quickest First (Shortest Estimate)',
    shortLabel: 'Quickest',
    icon: 'bolt',
  },
  {
    value: 'longest',
    label: 'Longest First',
    shortLabel: 'Longest',
    icon: 'hourglass_full',
  },
  { value: 'priority', label: 'Priority', shortLabel: 'Priority', icon: 'flag' },
  { value: 'dueDate', label: 'Due Date', shortLabel: 'Due Date', icon: 'event' },
];

const FILTER_PILLS: readonly FilterPillItem[] = [
  { value: 'all', label: 'All' },
  { value: 'quickWins', label: 'Quick Wins (≤15m)' },
  { value: 'deepWork', label: 'Deep Work (≥45m)' },
  { value: 'unestimated', label: 'Unestimated' },
];

@Component({
  selector: 'task-list-toolbar',
  standalone: true,
  imports: [MatIcon, MatMenu, MatMenuItem, MatMenuTrigger],
  template: `
    <div
      class="tt-list-toolbar"
      role="toolbar"
      aria-label="Filter and sort tasks"
    >
      <div
        class="tt-filter-pills"
        role="group"
        aria-label="Filter by duration"
      >
        @for (pill of filterPills; track pill.value) {
          <button
            type="button"
            class="tt-filter-pill"
            [class.is-active]="uiControl.durationFilter() === pill.value"
            [attr.aria-pressed]="uiControl.durationFilter() === pill.value"
            (click)="uiControl.setDurationFilter(pill.value)"
            [attr.data-testid]="'filter-pill-' + pill.value"
          >
            <span>{{ pill.label }}</span>
            @if (counts()[pill.value] > 0) {
              <span class="tt-filter-pill__count tabular-nums">{{
                counts()[pill.value]
              }}</span>
            }
          </button>
        }
      </div>

      <button
        type="button"
        class="tt-sort-trigger"
        [class.is-active]="uiControl.sortMode() !== 'manual'"
        [matMenuTriggerFor]="sortMenu"
        aria-label="Sort tasks"
        data-testid="task-list-sort-btn"
      >
        <mat-icon>sort</mat-icon>
        <span>{{ activeSortLabel() }}</span>
        <mat-icon class="tt-sort-trigger__caret">expand_more</mat-icon>
      </button>

      <mat-menu #sortMenu="matMenu">
        @for (opt of sortOptions; track opt.value) {
          <button
            type="button"
            mat-menu-item
            (click)="uiControl.setSortMode(opt.value)"
            [attr.data-testid]="'sort-opt-' + opt.value"
          >
            <mat-icon>{{
              uiControl.sortMode() === opt.value ? 'check' : opt.icon
            }}</mat-icon>
            <span>{{ opt.label }}</span>
          </button>
        }
      </mat-menu>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        margin-bottom: var(--tt-space-2);
      }

      .tt-list-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: var(--tt-space-2);
        padding: var(--tt-space-1) 0;
      }

      .tt-filter-pills {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
      }

      .tt-filter-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 10px;
        border: 1px solid var(--tt-border);
        border-radius: var(--tt-radius-pill);
        background: var(--tt-bg-main);
        color: var(--tt-text-secondary);
        font-family: inherit;
        font-size: var(--tt-font-meta);
        font-weight: var(--font-weight-medium);
        cursor: pointer;
        transition:
          background-color var(--transition-duration-xs) ease,
          border-color var(--transition-duration-xs) ease,
          color var(--transition-duration-xs) ease;

        &:hover {
          background: var(--tt-bg-hover);
          color: var(--tt-text-primary);
        }

        &.is-active {
          background: var(--tt-accent-soft);
          border-color: var(--tt-accent);
          color: var(--tt-accent);
        }
      }

      .tt-filter-pill__count {
        font-size: var(--tt-font-xs);
        opacity: 0.8;
      }

      .tt-sort-trigger {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 28px;
        padding: 0 8px 0 10px;
        border: 1px solid var(--tt-border);
        border-radius: var(--tt-radius);
        background: var(--tt-bg-main);
        color: var(--tt-text-secondary);
        font-family: inherit;
        font-size: var(--tt-font-meta);
        font-weight: var(--font-weight-medium);
        cursor: pointer;

        mat-icon {
          font-size: 16px;
          width: 16px;
          height: 16px;
        }

        &:hover {
          background: var(--tt-bg-hover);
          color: var(--tt-text-primary);
        }

        &.is-active {
          border-color: var(--tt-accent);
          background: var(--tt-accent-soft);
          color: var(--tt-accent);
        }
      }

      .tt-sort-trigger__caret {
        opacity: 0.7;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TaskListToolbarComponent {
  readonly uiControl = inject(TaskListUiControlService);
  readonly tasks = input<readonly TaskWithSubTasks[]>([]);

  readonly sortOptions = SORT_OPTIONS;
  readonly filterPills = FILTER_PILLS;

  readonly activeSortLabel = computed(() => {
    const mode = this.uiControl.sortMode();
    return SORT_OPTIONS.find((o) => o.value === mode)?.shortLabel ?? 'Manual';
  });

  readonly counts = computed<Record<TaskListDurationFilter, number>>(() => {
    const list = this.tasks();
    let quickWins = 0;
    let deepWork = 0;
    let unestimated = 0;
    for (const t of list) {
      if (matchesDurationFilter(t, 'quickWins')) quickWins++;
      else if (matchesDurationFilter(t, 'deepWork')) deepWork++;
      else if (matchesDurationFilter(t, 'unestimated')) unestimated++;
    }
    return {
      all: list.length,
      quickWins,
      deepWork,
      unestimated,
    };
  });
}
