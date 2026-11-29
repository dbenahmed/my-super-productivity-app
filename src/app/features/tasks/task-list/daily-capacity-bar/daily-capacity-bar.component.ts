import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatIcon } from '@angular/material/icon';
import { TaskWithSubTasks } from '../../task.model';
import { MsToStringPipe } from '../../../../ui/duration/ms-to-string.pipe';
import { TaskListUiControlService } from '../task-list-ui-control.service';

const TARGET_HOUR_PRESETS = [4, 6, 8, 10, 12] as const;

@Component({
  selector: 'daily-capacity-bar',
  standalone: true,
  imports: [MsToStringPipe, MatMenu, MatMenuItem, MatMenuTrigger, MatIcon],
  template: `
    <div
      class="tt-capacity"
      [class.is-warn]="status() === 'warn'"
      [class.is-over]="status() === 'over'"
      data-testid="daily-capacity-bar"
    >
      <div class="tt-capacity__header">
        <span class="tt-capacity__label">
          Daily Capacity
          <strong class="tt-capacity__value tabular-nums">
            {{ totalEstimatedMs() | msToString }}
          </strong>
          <span class="tt-capacity__sep">/</span>
          <button
            type="button"
            class="tt-capacity__target-btn tabular-nums"
            [matMenuTriggerFor]="targetMenu"
            title="Configure daily capacity target"
          >
            {{ uiControl.dailyTargetHours() }}h
            <mat-icon>expand_more</mat-icon>
          </button>
        </span>

        <span class="tt-capacity__meta tabular-nums">
          @if (overbookedMs() > 0) {
            <span class="tt-capacity__overbooked">
              Overbooked +{{ overbookedMs() | msToString }}
            </span>
          } @else {
            <span>{{ percentRounded() }}% planned</span>
          }
        </span>
      </div>

      <div
        class="tt-capacity__track"
        role="progressbar"
        [attr.aria-valuenow]="percentRounded()"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-label="Daily estimated workload capacity"
      >
        <div
          class="tt-capacity__fill"
          [style.width.%]="clampedPercent()"
        ></div>
      </div>

      <mat-menu #targetMenu="matMenu">
        @for (hours of targetPresets; track hours) {
          <button
            type="button"
            mat-menu-item
            (click)="uiControl.setDailyTargetHours(hours)"
          >
            <mat-icon>{{
              uiControl.dailyTargetHours() === hours ? 'check' : 'schedule'
            }}</mat-icon>
            <span>{{ hours }} hours / day</span>
          </button>
        }
      </mat-menu>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        margin-bottom: var(--tt-space-3);
      }

      .tt-capacity {
        padding: var(--tt-space-2) var(--tt-space-3);
        background: var(--tt-bg-surface);
        border: 1px solid var(--tt-border);
        border-radius: var(--tt-radius);
      }

      .tt-capacity__header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--tt-space-2);
        margin-bottom: 6px;
        font-size: var(--tt-font-meta);
        color: var(--tt-text-secondary);
      }

      .tt-capacity__label {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }

      .tt-capacity__value {
        color: var(--tt-text-primary);
        font-weight: var(--font-weight-semibold);
      }

      .tt-capacity__sep {
        color: var(--tt-text-muted);
      }

      .tt-capacity__target-btn {
        display: inline-flex;
        align-items: center;
        gap: 1px;
        padding: 1px 4px;
        border: none;
        border-radius: var(--tt-radius-sm);
        background: transparent;
        color: var(--tt-text-secondary);
        font-family: inherit;
        font-size: var(--tt-font-meta);
        font-weight: var(--font-weight-medium);
        cursor: pointer;

        mat-icon {
          font-size: 14px;
          width: 14px;
          height: 14px;
        }

        &:hover {
          background: var(--tt-bg-hover);
          color: var(--tt-text-primary);
        }
      }

      .tt-capacity__meta {
        font-size: var(--tt-font-xs);
        color: var(--tt-text-muted);
      }

      .tt-capacity__overbooked {
        color: var(--tt-capacity-over);
        font-weight: var(--font-weight-semibold);
      }

      .tt-capacity__track {
        height: 4px;
        width: 100%;
        border-radius: var(--tt-radius-pill);
        background: var(--tt-border-strong);
        overflow: hidden;
      }

      .tt-capacity__fill {
        height: 100%;
        border-radius: var(--tt-radius-pill);
        background: var(--tt-capacity-ok);
        transition:
          width var(--transition-duration-m) var(--ani-standard-timing),
          background-color var(--transition-duration-s) ease;
      }

      .tt-capacity.is-warn .tt-capacity__fill {
        background: var(--tt-capacity-warn);
      }

      .tt-capacity.is-over {
        border-color: color-mix(in srgb, var(--tt-capacity-over) 40%, var(--tt-border));

        .tt-capacity__fill {
          background: var(--tt-capacity-over);
        }
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DailyCapacityBarComponent {
  readonly uiControl = inject(TaskListUiControlService);
  readonly tasks = input<readonly TaskWithSubTasks[]>([]);
  readonly targetPresets = TARGET_HOUR_PRESETS;

  readonly totalEstimatedMs = computed(() =>
    this.tasks().reduce((sum, task) => {
      if (task.subTasks?.length) {
        const subEst = task.subTasks.reduce(
          (subSum, st) => subSum + (st.timeEstimate || 0),
          0,
        );
        return sum + (subEst || task.timeEstimate || 0);
      }
      return sum + (task.timeEstimate || 0);
    }, 0),
  );

  readonly rawPercent = computed(() => {
    const target = this.uiControl.dailyTargetMs();
    return target > 0 ? (this.totalEstimatedMs() / target) * 100 : 0;
  });

  readonly percentRounded = computed(() => Math.round(this.rawPercent()));
  readonly clampedPercent = computed(() => Math.min(100, Math.max(0, this.rawPercent())));

  readonly overbookedMs = computed(() =>
    Math.max(0, this.totalEstimatedMs() - this.uiControl.dailyTargetMs()),
  );

  readonly status = computed<'ok' | 'warn' | 'over'>(() => {
    const pct = this.rawPercent();
    if (pct > 100) return 'over';
    if (pct >= 85) return 'warn';
    return 'ok';
  });
}
