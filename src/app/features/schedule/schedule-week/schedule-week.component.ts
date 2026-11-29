/* eslint-disable @typescript-eslint/naming-convention */
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  HostListener,
  inject,
  input,
  NgZone,
  OnDestroy,
  OnInit,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  isScheduleCalendarEvent,
  ScheduleDayTray,
  ScheduleEvent,
} from '../schedule.model';
import { ScheduleTrayComponent } from '../schedule-tray/schedule-tray.component';
import {
  CdkDragMove,
  CdkDragRelease,
  CdkDragStart,
  DragDropRegistry,
} from '@angular/cdk/drag-drop';
import { FH, SCHEDULE_TASK_MIN_DURATION_IN_MS, SVEType } from '../schedule.const';
import { isDraggableSE } from '../map-schedule-data/is-schedule-types-type';
import { throttle } from '../../../util/decorators';
import { CreateTaskPlaceholderComponent } from '../create-task-placeholder/create-task-placeholder.component';
import { ScheduleEventComponent } from '../schedule-event/schedule-event.component';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { MatIcon } from '@angular/material/icon';
import { T } from '../../../t.const';
import { dragDelayForTouch, isTouchActive } from '../../../util/input-intent';
import { MatTooltip } from '@angular/material/tooltip';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { parseDbDateStr } from '../../../util/parse-db-date-str';
import { safeFormatDate } from '../../../util/safe-format-date';
import { formatMonthDay } from '../../../util/format-month-day.util';
import { ScheduleWeekDragService } from './schedule-week-drag.service';
import { calculatePlaceholderForGridMove } from './schedule-week-placeholder.util';
import { formatScheduleDragPreviewLabel } from './format-schedule-drag-preview-label.util';
import { truncate } from '../../../util/truncate';
import { LS } from '../../../core/persistence/storage-keys.const';
import { CalendarEventActionsService } from '../../calendar-integration/calendar-event-actions.service';
import { TaskCopy } from '../../tasks/task.model';
import { ScheduleExternalDragService } from './schedule-external-drag.service';
import { getWeekNumber } from '../../../util/get-week-number';
import { Subscription } from 'rxjs';

const D_HOURS = 24;
const DEFAULT_ROW_HEIGHT_PX = 9;
const DEFAULT_MOBILE_ROW_HEIGHT_PX = 7;
const MIN_ROW_HEIGHT_PX = 5;
const MAX_ROW_HEIGHT_PX = 24;
const ROW_HEIGHT_STEP_PX = 1;
const MOBILE_ROW_HEIGHT_FACTOR = DEFAULT_MOBILE_ROW_HEIGHT_PX / DEFAULT_ROW_HEIGHT_PX;

interface ScheduleTaskDataLike {
  id?: string;
  plannedForDay?: string;
  dueDay?: string | null;
}

@Component({
  selector: 'schedule-week',
  imports: [
    ScheduleEventComponent,
    ScheduleTrayComponent,
    CreateTaskPlaceholderComponent,
    MatIcon,
    TranslatePipe,
    MatTooltip,
  ],
  templateUrl: './schedule-week.component.html',
  styleUrl: './schedule-week.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  providers: [ScheduleWeekDragService],
  host: {
    '[class.isCtrlKeyPressed]': 'isCtrlPressed()',
    '[class.isShiftKeyPressed]': 'isShiftNoScheduleMode()',
    '[class.is-dragging]': 'isDragging()',
    '[class.is-not-dragging]': '!isDragging()',
    '[class.is-resizing-event]': 'isAnyEventResizing()',
    '[class]': 'dragEventTypeClass()',
    '[attr.data-horizontal-scroll]': 'isHorizontalScrollMode() || null',
    '[attr.data-hscrolled]': 'isHScrolled() || null',
  },
})
export class ScheduleWeekComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly _service = inject(ScheduleWeekDragService);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _translateService = inject(TranslateService);
  private _calendarEventActions = inject(CalendarEventActionsService);
  private _externalDragService = inject(ScheduleExternalDragService);
  private _dragDropRegistry = inject(DragDropRegistry);
  private _ngZone = inject(NgZone);
  private _elRef = inject<ElementRef<HTMLElement>>(ElementRef);

  isInPanel = input<boolean>(false);
  isHorizontalScrollMode = input<boolean>(false);
  isHScrolled = input<boolean>(false);
  events = input<ScheduleEvent[] | null>([]);
  beyondBudget = input<ScheduleEvent[][] | null>([]);
  // set in tray mode only: tasks without a time, by day
  trays = input<Record<string, ScheduleDayTray> | null>(null);
  openDay = output<string>();
  daysToShow = input<string[]>([]);
  workStartEnd = input<{ workStartRow: number; workEndRow: number } | null>(null);
  currentTimeRow = input<number | null>(null);
  todayDateStr = input<string | undefined>(undefined);
  deadlineTasksByDay = input<Record<string, TaskCopy[]> | null>(null);
  isCtrlPressed = signal<boolean>(false);
  isTaskDragActive = input<boolean>(false);
  scheduleRowHeightPx = signal<number>(readStoredScheduleRowHeight());
  scheduleRowHeightCss = computed(() => `${this.scheduleRowHeightPx()}px`);
  scheduleRowHeightMobileCss = computed(
    () =>
      `${Math.max(4, Math.round(this.scheduleRowHeightPx() * MOBILE_ROW_HEIGHT_FACTOR))}px`,
  );

  // Shift mode changes drag behavior: instead of scheduling at a time,
  // tasks are planned for the day or reordered relative to other tasks.
  readonly isShiftNoScheduleMode = this._service.isShiftMode;

  FH = FH;
  SVEType: typeof SVEType = SVEType;
  T: typeof T = T;
  protected readonly isDraggableSE = isDraggableSE;
  // Touch drags must wait out the app-wide long press. A shorter delay turns any
  // deliberate (= slow) vertical swipe that starts on an event into a task move,
  // which makes a densely filled schedule unscrollable on mobile (#9675).
  protected readonly dragDelayForTouch = dragDelayForTouch;

  rowsByNr = Array.from({ length: D_HOURS * FH }, (_, index) => index).filter(
    (_, index) => index % FH === 0,
  );

  times = computed(() => {
    const uses24Hour = this._dateTimeFormatService.is24HourFormat();
    const formatter = new Intl.DateTimeFormat(
      this._dateTimeFormatService.currentLocale(),
      {
        hour: uses24Hour ? '2-digit' : 'numeric',
        minute: '2-digit',
        hour12: !uses24Hour,
      },
    );

    return this.rowsByNr.map((_, hourIndex) => {
      const date = new Date(2000, 0, 1, hourIndex, 0, 0);
      return formatter.format(date);
    });
  });

  weekNumberLabel = computed(() => {
    const days = this.daysToShow();
    if (!days.length) {
      return '';
    }
    const date = parseDbDateStr(days[0]);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    return `W${getWeekNumber(date)}`;
  });

  currentTimeLabel = computed(() => {
    if (this.currentTimeRow() === null) {
      return '';
    }
    return this._dateTimeFormatService.formatTime(Date.now());
  });

  // Precompute the day-number ('d') and weekday ('EEE') header labels for each
  // visible day, keyed on the day list + numeric/text locales. Replaces two
  // per-column `| localeDate` pipes so no date formatting runs during change
  // detection; recomputes only when the days or either locale change.
  readonly dayHeaderLabels = computed<Record<string, { num: string; day: string }>>(
    () => {
      const locale = this._dateTimeFormatService.currentLocale();
      const isoTextLocale = this._dateTimeFormatService.isoTextLocale();
      const weekdayFormatter = isoTextLocale
        ? new Intl.DateTimeFormat(isoTextLocale, { weekday: 'short' })
        : null;
      const map: Record<string, { num: string; day: string }> = {};
      for (const day of this.daysToShow()) {
        map[day] = {
          num: safeFormatDate(day, 'd', locale),
          day: weekdayFormatter
            ? weekdayFormatter.format(parseDbDateStr(day))
            : safeFormatDate(day, 'EEE', locale),
        };
      }
      return map;
    },
  );

  endOfDayColRowStart = signal<number>(D_HOURS * 0.5 * FH);
  totalRows: number = D_HOURS * FH;

  safeEvents = computed(() => this.events() || []);
  safeBeyondBudget = computed(() => this.beyondBudget() || []);
  beyondBudgetStats = computed(() => {
    const beyondBudget = this.safeBeyondBudget();
    const visibleEvents = this.safeEvents();
    return (this.daysToShow() || []).map((day, index) => {
      const beyondBudgetDay = beyondBudget[index] || [];
      const taskIds = new Set<string>();

      visibleEvents.forEach((event) => {
        if (!event.isBeyondBudget || getEventDay(event) !== day) {
          return;
        }
        const taskId = getEventTaskId(event);
        if (!taskId) {
          return;
        }
        taskIds.add(taskId);
      });

      beyondBudgetDay.forEach((event) => {
        const taskId = getEventTaskId(event);
        if (!taskId) {
          return;
        }
        taskIds.add(taskId);
      });

      return {
        count: taskIds.size,
      };
    });
  });
  beyondBudgetTooltips = computed(() =>
    this.beyondBudgetStats().map((stats) =>
      this._translateService.instant(
        stats.count === 1
          ? T.F.SCHEDULE.EXCESS_TASKS_DAY_TOOLTIP_ONE
          : T.F.SCHEDULE.EXCESS_TASKS_DAY_TOOLTIP,
        {
          count: stats.count,
        },
      ),
    ),
  );

  deadlineStats = computed(() => {
    const deadlinesByDay = this.deadlineTasksByDay() || {};
    return (this.daysToShow() || []).map((day) => {
      const deadlineTasks = deadlinesByDay[day] || [];
      return {
        count: deadlineTasks.length,
        tasks: deadlineTasks,
      };
    });
  });

  deadlineTooltips = computed(() =>
    this.deadlineStats().map((stats) => {
      if (stats.count === 0) return '';
      const titles = stats.tasks.map((task) => task.title).join(', ');
      return this._translateService.instant(
        stats.count === 1
          ? T.F.SCHEDULE.DEADLINE_TASKS_TOOLTIP_ONE
          : T.F.SCHEDULE.DEADLINE_TASKS_TOOLTIP,
        {
          count: stats.count,
          titles,
        },
      );
    }),
  );

  // Split projections (RepeatProjectionSplit, SplitTaskContinued, …) share the
  // task/repeat-cfg id across segments. Combine day + start hour so each visual
  // segment has a unique @for track key and Angular can reconcile them.
  trackEventKey(ev: ScheduleEvent): string {
    return `${ev.id}_${ev.plannedForDay ?? ''}_${ev.startHours}`;
  }

  canDragEvent(ev: ScheduleEvent): boolean {
    if (isScheduleCalendarEvent(ev)) {
      return this._calendarEventActions.canMoveEvent(ev.data);
    }
    if (isDraggableSE(ev)) {
      return true;
    }
    return false;
  }

  newTaskPlaceholder = signal<{
    style: string;
    time: string;
    date: string;
  } | null>(null);

  isDragging = this._service.isDragging;
  dragOverTrayDay = this._service.dragOverTrayDay;
  isAnyEventResizing = signal(false);
  isCreateTaskActive = signal(false);
  currentDragEvent = this._service.currentDragEvent;
  dragPreviewStyle = this._service.dragPreviewStyle;
  // Show shift key info tooltip
  showShiftKeyInfo = this._service.showShiftKeyInfo;

  // Apply CSS class based on dragged event type to enable type-specific styling,
  // such as different colors or visual treatments for tasks vs split tasks.
  dragEventTypeClass = computed(() => {
    const currentEvent = this.currentDragEvent();
    return currentEvent ? currentEvent.type : '';
  });

  readonly gridContainer = viewChild.required<ElementRef>('gridContainer');
  private readonly _trayRef = viewChild(ScheduleTrayComponent, {
    read: ElementRef<HTMLElement>,
  });

  /**
   * The tray's element while it takes up space in the sticky header; undefined
   * outside tray mode and while the shown days have no task without a time
   * (an empty tray renders nothing).
   */
  getVisibleTrayEl(): HTMLElement | undefined {
    const el = this._trayRef()?.nativeElement;
    return el?.offsetHeight ? el : undefined;
  }

  // Drag preview properties for time indicator
  private readonly _dragPreviewContext = this._service.dragPreviewContext;
  readonly dragPreviewContext = this._service.dragPreviewContext;
  private readonly _dragOverTaskId = this._service.dragOverTaskId;

  dragPreviewLabel = computed(() => {
    // Check if we're hovering over a task for reordering (shift mode)
    const dragOverTaskId = this._dragOverTaskId();
    const currentDraggedEvent = this.currentDragEvent();

    if (dragOverTaskId && currentDraggedEvent) {
      // Find the hovered task from events to display its title
      const allEvents = this.safeEvents();
      const targetEvent = allEvents.find((ev) => {
        const task = ev.data as any;
        return task?.id === dragOverTaskId;
      });

      if (targetEvent && targetEvent.data) {
        const targetTask = targetEvent.data as any;
        const taskTitle = truncate(targetTask.title || 'task', 20);
        const insertBeforeLabel = this._translateService.instant(
          T.F.SCHEDULE.INSERT_BEFORE,
        );
        return `⤷ ${insertBeforeLabel}: ${taskTitle}`;
      }
    }

    const ctx = this._dragPreviewContext();
    if (!ctx) {
      return null;
    }
    if (ctx.kind === 'time') {
      return formatScheduleDragPreviewLabel({
        startTimestamp: ctx.timestamp,
        durationInHours: currentDraggedEvent?.timeLeftInHours,
        formatTime: (timestamp) => this._dateTimeFormatService.formatTime(timestamp),
      });
    }
    if (ctx.kind === 'shift-column') {
      const dateLabel = this._formatDateLabel(ctx.day);
      return (
        (ctx.isEndOfDay ? '⇩' : '⇧') +
        this._translateService.instant(
          ctx.isEndOfDay ? T.F.SCHEDULE.PLAN_END_DAY : T.F.SCHEDULE.PLAN_START_DAY,
          { date: dateLabel },
        )
      );
    }
    if (ctx.kind === 'shift-task') {
      return null;
    }
    return ctx.label;
  });

  private _currentAniTimeout: number | undefined;
  private _resizeObserver?: MutationObserver;
  private _isTrackingExternalDrag = false;
  private _pointerUpSub: Subscription | null = null;
  private _activeExternalTask: TaskCopy | null = null;
  private readonly _globalPointerEvents = ['mousemove', 'touchmove'] as const;

  constructor() {
    effect(() => {
      const task = this._externalDragService.activeTask();
      const canHandle = !!task && !this.isInPanel();
      untracked(() => {
        this._activeExternalTask = canHandle ? task : null;
        this._toggleExternalDragTracking(canHandle);
      });
    });
  }

  ngOnInit(): void {
    const workStartEnd = this.workStartEnd();
    // Position the "end of day" planning area based on work hours config,
    // or default to noon if not specified.
    this.endOfDayColRowStart.set(workStartEnd?.workStartRow || D_HOURS * 0.5 * FH);
    // Provide the live days signal so the drag service can map drops to columns.
    this._service.setDaysToShowAccessor(() => this.daysToShow() || []);
  }

  ngAfterViewInit(): void {
    // Use an accessor function to safely provide grid access without holding
    // a stale reference if the component re-renders or the grid is recreated.
    this._service.setGridContainer(() => {
      try {
        return this.gridContainer().nativeElement as HTMLElement;
      } catch {
        return null;
      }
    });
    this._setupResizeObserver();
  }

  ngOnDestroy(): void {
    window.clearTimeout(this._currentAniTimeout);
    // Clean up resize observer
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = undefined;
    }
    this._toggleExternalDragTracking(false);
    this._pointerUpSub?.unsubscribe();
    this._pointerUpSub = null;
    this.isAnyEventResizing.set(false);
    this._service.destroy();
  }

  private _toggleExternalDragTracking(enable: boolean): void {
    if (enable === this._isTrackingExternalDrag) {
      return;
    }
    this._isTrackingExternalDrag = enable;
    for (const eventName of this._globalPointerEvents) {
      if (enable) {
        document.addEventListener(eventName, this._onExternalDragMove, {
          capture: true,
          passive: true,
        });
      } else {
        document.removeEventListener(eventName, this._onExternalDragMove, {
          capture: true,
        });
      }
    }
    if (enable && !this._pointerUpSub) {
      this._pointerUpSub = this._dragDropRegistry.pointerUp.subscribe((ev) => {
        this._ngZone.run(() => this._handleExternalPointerUp(ev));
      });
    } else if (!enable) {
      this._pointerUpSub?.unsubscribe();
      this._pointerUpSub = null;
      this._service.hideExternalPreview();
    }
  }

  private _extractPointer(
    event: MouseEvent | TouchEvent | PointerEvent,
  ): { x: number; y: number } | null {
    if ('clientX' in event) {
      return { x: event.clientX, y: event.clientY };
    }
    if ('changedTouches' in event && event.changedTouches?.length) {
      return { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY };
    }
    if ('touches' in event && event.touches?.length) {
      return { x: event.touches[0].clientX, y: event.touches[0].clientY };
    }
    return null;
  }

  private _findTrayDayUnderPointer(x: number, y: number): string | null {
    const hostEl = this._elRef.nativeElement;
    const els = document.elementsFromPoint(x, y);
    for (const el of els) {
      if (!(el instanceof HTMLElement) || !hostEl.contains(el)) {
        continue;
      }
      const trayEl = el.hasAttribute('data-tray-day')
        ? el
        : el.closest<HTMLElement>('[data-tray-day]');
      if (trayEl && hostEl.contains(trayEl)) {
        return trayEl.getAttribute('data-tray-day');
      }
    }
    return null;
  }

  private _isPointerOverActiveGrid(x: number, y: number): boolean {
    const hostEl = this._elRef.nativeElement;
    if (hostEl.closest('[inert]') || hostEl.offsetParent === null) {
      return false;
    }
    const gridEl = this.gridContainer().nativeElement as HTMLElement;
    const rect = gridEl.getBoundingClientRect();
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
      return false;
    }
    const topInteractive = document
      .elementsFromPoint(x, y)
      .find(
        (el): el is HTMLElement =>
          el instanceof HTMLElement &&
          !el.classList.contains('cdk-drag-preview') &&
          !el.closest('.cdk-drag-preview') &&
          !el.classList.contains('custom-drag-preview'),
      );
    return !!topInteractive && gridEl.contains(topInteractive);
  }

  private _onExternalDragMove = (ev: MouseEvent | TouchEvent): void => {
    const task = this._activeExternalTask ?? this._externalDragService.activeTask();
    const pointer = this._extractPointer(ev);
    if (!task || !pointer || this._elRef.nativeElement.closest('[inert]')) {
      return;
    }

    const trayDay = this._findTrayDayUnderPointer(pointer.x, pointer.y);
    if (trayDay) {
      this._ngZone.run(() => this._service.setExternalTrayHover(trayDay));
      return;
    }

    if (!this._isPointerOverActiveGrid(pointer.x, pointer.y)) {
      this._ngZone.run(() => this._service.hideExternalPreview());
      return;
    }

    const timeEstimate = task.timeEstimate || SCHEDULE_TASK_MIN_DURATION_IN_MS;
    const scheduleEvent: ScheduleEvent = {
      id: task.id,
      type: SVEType.Task,
      style: '',
      startHours: 0,
      timeLeftInHours:
        Math.max(timeEstimate, SCHEDULE_TASK_MIN_DURATION_IN_MS) / (60 * 60 * 1000),
      data: task,
    };

    this._ngZone.run(() => {
      this._service.previewExternalTaskAtPointer(scheduleEvent, pointer);
    });
  };

  private _handleExternalPointerUp(event: MouseEvent | TouchEvent | PointerEvent): void {
    const task = this._activeExternalTask ?? this._externalDragService.activeTask();
    if (!task || this.isInPanel() || this._elRef.nativeElement.closest('[inert]')) {
      return;
    }

    const pointer = this._extractPointer(event);
    const trayDay =
      this.dragOverTrayDay() ||
      (pointer ? this._findTrayDayUnderPointer(pointer.x, pointer.y) : null);

    if (trayDay) {
      this._service.dropExternalTaskOnTray(task, trayDay);
      this._externalDragService.setCancelNextDrop(true);
      this._externalDragService.setActiveTask(null);
      return;
    }

    if (pointer && this._isPointerOverActiveGrid(pointer.x, pointer.y)) {
      const timeEstimate = task.timeEstimate || SCHEDULE_TASK_MIN_DURATION_IN_MS;
      const scheduleEvent: ScheduleEvent = {
        id: task.id,
        type: SVEType.Task,
        style: '',
        startHours: 0,
        timeLeftInHours:
          Math.max(timeEstimate, SCHEDULE_TASK_MIN_DURATION_IN_MS) / (60 * 60 * 1000),
        data: task,
      };
      const scheduleTime =
        this._service.getLastCalculatedTimestamp() ??
        this._service.previewExternalTaskAtPointer(scheduleEvent, pointer);
      if (scheduleTime != null) {
        this._service.dropExternalTaskAtTime(task, scheduleTime);
        this._externalDragService.setCancelNextDrop(true);
        this._externalDragService.setActiveTask(null);
        return;
      }
    }

    this._service.hideExternalPreview();
  }

  @HostListener('wheel', ['$event'])
  onWheel(ev: WheelEvent): void {
    if (!ev.ctrlKey || ev.deltaY === 0) {
      return;
    }

    ev.preventDefault();
    ev.stopPropagation();

    const direction = ev.deltaY < 0 ? 1 : -1;
    const rowHeightDelta = direction * ROW_HEIGHT_STEP_PX;
    const nextValue = clampScheduleRowHeight(this.scheduleRowHeightPx() + rowHeightDelta);

    if (nextValue === this.scheduleRowHeightPx()) {
      return;
    }

    this.scheduleRowHeightPx.set(nextValue);
    localStorage.setItem(LS.SCHEDULE_WEEK_ROW_HEIGHT, String(nextValue));
  }

  onGridClick(ev: MouseEvent): void {
    if (this.isAnyEventResizing()) {
      return;
    }
    if (ev.target instanceof HTMLElement) {
      if (ev.target.classList.contains('col')) {
        this.isCreateTaskActive.set(true);
      }
    }
  }

  // Throttle to 30ms to reduce computational overhead during rapid mouse movements.
  @throttle(30)
  onMoveOverGrid(ev: MouseEvent): void {
    // Prevent showing the "create task" placeholder during or right after a drag
    // to avoid confusing visual feedback during the reset animation.
    if (this.isDragging()) {
      return;
    }
    if (this.isAnyEventResizing()) {
      this.newTaskPlaceholder.set(null);
      return;
    }
    if (this.isCreateTaskActive()) {
      return;
    }

    const gridRef = this.gridContainer();
    const gridElement = gridRef?.nativeElement as HTMLElement | undefined;
    if (!gridElement) {
      this.newTaskPlaceholder.set(null);
      return;
    }

    const placeholder = calculatePlaceholderForGridMove({
      event: ev,
      gridElement,
      days: this.daysToShow() || [],
      isTouchPrimary: isTouchActive(),
    });

    this.newTaskPlaceholder.set(placeholder);
  }

  // Throttle drag updates to avoid excessive re-renders and DOM queries.
  @throttle(30)
  dragMoved(ev: CdkDragMove<ScheduleEvent>): void {
    this._service.handleDragMoved(ev);
  }

  dragStarted(ev: CdkDragStart<ScheduleEvent>): void {
    this._service.handleDragStarted(ev);
  }

  dragReleased(ev: CdkDragRelease): void {
    this._service.handleDragReleased(ev);
  }

  // Listen for modifier keys globally so users can switch drag modes mid-drag.
  // Document-level because key events must work even when focus is elsewhere.
  @HostListener('document:keydown', ['$event'])
  onDocumentKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Shift') {
      this._service.setShiftMode(true);
      // Update preview immediately to reflect the mode change.
      this._service.refreshPreviewForCurrentPointer();
    }
    if (event.key === 'Control' || event.ctrlKey) {
      this.isCtrlPressed.set(true);
    }
  }

  @HostListener('document:keyup', ['$event'])
  onDocumentKeyUp(event: KeyboardEvent): void {
    if (event.key === 'Shift') {
      this._service.setShiftMode(false);
      // Update preview immediately to reflect the mode change.
      this._service.refreshPreviewForCurrentPointer();
    }
    if (event.key === 'Control' || !event.ctrlKey) {
      this.isCtrlPressed.set(false);
    }
  }

  private _setupResizeObserver(): void {
    const gridRef = this.gridContainer();
    const gridElement = gridRef?.nativeElement as HTMLElement | undefined;
    if (!gridElement) {
      this.isAnyEventResizing.set(false);
      return;
    }

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
    }

    this._resizeObserver = new MutationObserver(() => {
      const resizingElements = gridElement.querySelectorAll('schedule-event.is-resizing');
      this.isAnyEventResizing.set(resizingElements.length > 0);
    });

    this._resizeObserver.observe(gridElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  private _formatDateLabel(dayStr: string): string {
    if (!dayStr) {
      return '';
    }
    const date = parseDbDateStr(dayStr);
    if (Number.isNaN(date.getTime())) {
      return dayStr;
    }
    return formatMonthDay(date, this._dateTimeFormatService.currentLocale());
  }

  // Public methods for external preview control (used by schedule-day-panel)
  showExternalPreview(event: ScheduleEvent, style: string, timestamp: number): void {
    this._service.showExternalPreview(event, style, timestamp);
  }

  updateExternalPreview(style: string, timestamp: number): void {
    this._service.updateExternalPreview(style, timestamp);
  }

  hideExternalPreview(): void {
    this._service.hideExternalPreview();
  }
}

const clampScheduleRowHeight = (value: number): number =>
  Math.min(MAX_ROW_HEIGHT_PX, Math.max(MIN_ROW_HEIGHT_PX, value));

const readStoredScheduleRowHeight = (): number => {
  const rawValue = localStorage.getItem(LS.SCHEDULE_WEEK_ROW_HEIGHT);
  const parsedValue = rawValue === null ? DEFAULT_ROW_HEIGHT_PX : Number(rawValue);

  return Number.isFinite(parsedValue)
    ? clampScheduleRowHeight(parsedValue)
    : DEFAULT_ROW_HEIGHT_PX;
};

const getEventTaskData = (event: ScheduleEvent): ScheduleTaskDataLike | null =>
  typeof event.data === 'object' && event.data !== null
    ? (event.data as ScheduleTaskDataLike)
    : null;

const getEventTaskId = (event: ScheduleEvent): string | null => {
  const data = getEventTaskData(event);
  return typeof data?.id === 'string' ? data.id : event.id;
};

const getEventDay = (event: ScheduleEvent): string | null => {
  const data = getEventTaskData(event);
  return event.plannedForDay ?? data?.plannedForDay ?? data?.dueDay ?? null;
};
