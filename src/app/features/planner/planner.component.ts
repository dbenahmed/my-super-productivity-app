import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { Store } from '@ngrx/store';
import { DateService } from '../../core/date/date.service';
import { PlannerActions } from './store/planner.actions';
import { selectTaskFeatureState } from '../tasks/store/task.selectors';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { T } from '../../t.const';
import { CdkDropListGroup } from '@angular/cdk/drag-drop';
import { PlannerPlanViewComponent } from './planner-plan-view/planner-plan-view.component';
import { CdkScrollable } from '@angular/cdk/scrolling';
import { PlannerCalendarNavComponent } from './planner-calendar-nav/planner-calendar-nav.component';
import { PlannerService } from './planner.service';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { selectPlannerDayMap } from './store/planner.selectors';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { combineLatest } from 'rxjs';
import { distinctUntilChanged, map } from 'rxjs/operators';
import { ArrangeTasksPanelComponent } from '../schedule/arrange-tasks-panel/arrange-tasks-panel.component';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';

const PLANNER_ARRANGE_LS_KEY = 'sp_tt_planner_arrange_open';

const readInitialPlannerArrangeState = (): boolean => {
  try {
    const saved = localStorage.getItem(PLANNER_ARRANGE_LS_KEY);
    if (saved === 'true') return true;
    if (saved === 'false') return false;
  } catch {
    // Ignore storage errors
  }
  return typeof window !== 'undefined' ? window.innerWidth >= 1024 : false;
};

const savePlannerArrangeState = (isOpen: boolean): void => {
  try {
    localStorage.setItem(PLANNER_ARRANGE_LS_KEY, String(isOpen));
  } catch {
    // Ignore storage errors
  }
};

@Component({
  selector: 'planner',
  templateUrl: './planner.component.html',
  styleUrl: './planner.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CdkDropListGroup,
    PlannerPlanViewComponent,
    ArrangeTasksPanelComponent,
    CdkScrollable,
    PlannerCalendarNavComponent,
    MatIconButton,
    MatIcon,
    MatTooltip,
  ],
})
export class PlannerComponent {
  private _store = inject(Store);
  private _dateService = inject(DateService);
  private _plannerService = inject(PlannerService);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  layoutService = inject(LayoutService);

  readonly T = T;
  readonly isArrangeTasksOpen = signal<boolean>(readInitialPlannerArrangeState());

  toggleArrangeTasks(): void {
    this.isArrangeTasksOpen.update((open) => {
      const next = !open;
      savePlannerArrangeState(next);
      return next;
    });
  }

  closeArrangeTasks(): void {
    this.isArrangeTasksOpen.set(false);
    savePlannerArrangeState(false);
  }

  private _days = toSignal(this._plannerService.days$, { initialValue: [] });
  private _plannerDayMap = toSignal(this._store.select(selectPlannerDayMap), {
    initialValue: {},
  });
  private _prevDaysWithTasksKey = '';
  private _prevDaysWithTasks: ReadonlySet<string> = new Set();
  daysWithTasks = computed<ReadonlySet<string>>(() => {
    const days = this._days();
    const plannerDayMap = this._plannerDayMap();
    const dayDates = new Set(
      Object.entries(plannerDayMap)
        .filter(([, tasks]) => tasks.length > 0)
        .map(([dayDate]) => dayDate),
    );
    for (const day of days) {
      if (day.tasks.length > 0) {
        dayDates.add(day.dayDate);
      }
    }
    const sortedDayDates = [...dayDates].sort();
    const key = sortedDayDates.join(',');
    if (key === this._prevDaysWithTasksKey) {
      return this._prevDaysWithTasks;
    }
    this._prevDaysWithTasksKey = key;
    this._prevDaysWithTasks = new Set(sortedDayDates);
    return this._prevDaysWithTasks;
  });

  constructor() {
    // Keyed on the ids array (its ref survives entity-only updates such as the
    // per-second time-tracking tick) plus the logical day, the two inputs the
    // cleanup reducer actually depends on.
    combineLatest([
      this._store.select(selectTaskFeatureState).pipe(
        map((taskState) => taskState.ids as string[]),
        distinctUntilChanged(),
      ),
      this._globalTrackingIntervalService.todayDateStr$,
    ])
      .pipe(takeUntilDestroyed())
      .subscribe(([allTaskIds]) => {
        this._store.dispatch(
          PlannerActions.cleanupOldAndUndefinedPlannerTasks({
            today: this._dateService.todayStr(),
            allTaskIds,
          }),
        );
      });
  }
}
