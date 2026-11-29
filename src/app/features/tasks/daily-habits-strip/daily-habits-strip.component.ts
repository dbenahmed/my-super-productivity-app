import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import { TaskWithSubTasks } from '../task.model';
import { TaskService } from '../task.service';

@Component({
  selector: 'daily-habits-strip',
  standalone: true,
  imports: [MatIcon],
  template: `
    @if (habitTasks().length) {
      <section
        class="tt-habits-strip"
        aria-label="Daily habits"
        data-testid="daily-habits-strip"
      >
        <button
          type="button"
          class="tt-habits-strip__header"
          (click)="isCollapsed.set(!isCollapsed())"
          [attr.aria-expanded]="!isCollapsed()"
        >
          <mat-icon class="tt-habits-strip__chevron">{{
            isCollapsed() ? 'chevron_right' : 'expand_more'
          }}</mat-icon>
          <span class="tt-habits-strip__title">Daily Habits</span>
          <span class="tt-habits-strip__progress tabular-nums">
            {{ doneCount() }}/{{ habitTasks().length }}
          </span>
        </button>

        @if (!isCollapsed()) {
          <div
            class="tt-habits-strip__pills"
            role="list"
          >
            @for (habit of habitTasks(); track habit.id) {
              <button
                type="button"
                role="listitem"
                class="tt-habit-pill"
                [class.is-done]="habit.isDone"
                [attr.aria-pressed]="habit.isDone"
                (click)="toggleHabit(habit)"
                [attr.data-testid]="'habit-pill-' + habit.id"
              >
                <mat-icon class="tt-habit-pill__icon">{{
                  habit.isDone ? 'check_circle' : 'radio_button_unchecked'
                }}</mat-icon>
                <span class="tt-habit-pill__label">{{ habit.title }}</span>
              </button>
            }
          </div>
        }
      </section>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        margin-bottom: var(--tt-space-3);
      }

      .tt-habits-strip {
        padding: 6px var(--tt-space-3);
        background: var(--tt-bg-surface);
        border: 1px solid var(--tt-border);
        border-radius: var(--tt-radius);
      }

      .tt-habits-strip__header {
        display: flex;
        align-items: center;
        gap: 4px;
        width: 100%;
        padding: 2px 0;
        border: none;
        background: transparent;
        color: var(--tt-text-secondary);
        font-family: inherit;
        font-size: var(--tt-font-meta);
        font-weight: var(--font-weight-semibold);
        cursor: pointer;
        text-align: left;

        &:hover {
          color: var(--tt-text-primary);
        }
      }

      .tt-habits-strip__chevron {
        font-size: 16px;
        width: 16px;
        height: 16px;
      }

      .tt-habits-strip__title {
        flex: 1;
      }

      .tt-habits-strip__progress {
        font-size: var(--tt-font-xs);
        color: var(--tt-text-muted);
      }

      .tt-habits-strip__pills {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 6px;
      }

      .tt-habit-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        max-width: 240px;
        height: 28px;
        padding: 0 10px 0 8px;
        border: 1px solid var(--tt-border-strong);
        border-radius: var(--tt-radius-pill);
        background: var(--tt-bg-main);
        color: var(--tt-text-primary);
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
        }

        &.is-done {
          background: var(--tt-habit-done-bg);
          border-color: transparent;
          color: var(--tt-habit-done-fg);
        }
      }

      .tt-habit-pill__icon {
        font-size: 15px;
        width: 15px;
        height: 15px;
        flex-shrink: 0;
      }

      .tt-habit-pill__label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DailyHabitsStripComponent {
  private readonly _taskService = inject(TaskService);

  readonly habitTasks = input<readonly TaskWithSubTasks[]>([]);
  readonly isCollapsed = signal(false);

  readonly doneCount = computed(
    () => this.habitTasks().filter((task) => task.isDone).length,
  );

  toggleHabit(task: TaskWithSubTasks): void {
    if (task.isDone) {
      this._taskService.setUnDone(task.id);
    } else {
      this._taskService.setDone(task.id);
    }
  }
}
