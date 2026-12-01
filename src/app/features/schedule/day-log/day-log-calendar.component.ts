import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  HostListener,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Store } from '@ngrx/store';
import { MatIcon } from '@angular/material/icon';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatTooltip } from '@angular/material/tooltip';
import { selectTaskEntities } from '../../tasks/store/task.selectors';
import { selectAllProjects } from '../../project/store/project.selectors';
import { UiTaskSelectionService } from '../../../core-ui/layout/ui-task-selection.service';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { getTaskPriority } from '../../tasks/task-priority.const';
import { TaskCopy } from '../../tasks/task.model';
import { Project } from '../../project/project.model';
import { ScheduleExternalDragService } from '../schedule-week/schedule-external-drag.service';
import {
  DayLogBlock,
  DayLogService,
  layoutDayLogBlocks,
  snapMinutes,
} from './day-log.service';

export const HOUR_HEIGHT_PX = 48;
const SNAP_STEP_MIN = 15;
const DEFAULT_FREEHAND_DURATION_MIN = 30;
const DRAG_THRESHOLD_PX = 5;
const MINUTES_PER_DAY = 1440;

export interface DayLogRenderedBlock {
  block: DayLogBlock;
  linkedTask: TaskCopy | null;
  projectTitle: string | null;
  displayTitle: string;
  isDone: boolean;
  priority: number | null;
  accentColor: string;
  topPx: number;
  heightPx: number;
  leftPct: number;
  widthPct: number;
  timeRangeLabel: string;
}

interface DayColumnViewModel {
  day: string;
  weekdayLabel: string;
  dayNumber: string;
  isToday: boolean;
  totalMinutes: number;
  totalLabel: string;
  blocks: DayLogRenderedBlock[];
}

interface GhostPreview {
  day: string;
  startMin: number;
  durationMin: number;
  title: string;
  isTaskLink: boolean;
}

type ActivePointerOp =
  | {
      kind: 'create';
      day: string;
      anchorMin: number;
      startX: number;
      startY: number;
    }
  | {
      kind: 'move';
      block: DayLogBlock;
      offsetMin: number;
      startX: number;
      startY: number;
      moved: boolean;
    }
  | {
      kind: 'resize';
      block: DayLogBlock;
      startY: number;
      initialDurationMin: number;
    };

const BLOCK_COLOR_SWATCHES: readonly { label: string; value: string }[] = [
  { label: 'Default', value: '' },
  { label: 'Blue', value: '#4772fa' },
  { label: 'Green', value: '#10b981' },
  { label: 'Amber', value: '#f59e0b' },
  { label: 'Red', value: '#ef4444' },
  { label: 'Purple', value: '#8b5cf6' },
];

const formatMinutes = (totalMin: number): string => {
  const clamped = Math.max(0, Math.min(MINUTES_PER_DAY, totalMin));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

const formatDurationShort = (totalMin: number): string => {
  if (totalMin <= 0) return '';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
};

const parseDayParts = (
  dayStr: string,
  locale: string,
): { weekday: string; dayNum: string } => {
  const [y, m, d] = dayStr.split('-').map(Number);
  if (!y || !m || !d) return { weekday: '', dayNum: dayStr };
  const date = new Date(y, m - 1, d);
  const weekday = date.toLocaleDateString(locale, { weekday: 'short' });
  return { weekday, dayNum: String(d) };
};

@Component({
  selector: 'day-log-calendar',
  standalone: true,
  imports: [FormsModule, MatIcon, MatMenu, MatMenuItem, MatMenuTrigger, MatTooltip],
  templateUrl: './day-log-calendar.component.html',
  styleUrl: './day-log-calendar.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DayLogCalendarComponent implements AfterViewInit {
  private readonly _store = inject(Store);
  private readonly _uiSelection = inject(UiTaskSelectionService);
  private readonly _dateTimeFormat = inject(DateTimeFormatService);
  readonly dayLogService = inject(DayLogService);
  private readonly _externalDrag = inject(ScheduleExternalDragService);

  readonly daysToShow = input.required<string[]>();
  readonly todayDateStr = input.required<string>();

  readonly scrollContainer = viewChild<ElementRef<HTMLElement>>('scrollContainer');
  readonly gridBody = viewChild<ElementRef<HTMLElement>>('gridBody');
  readonly blockMenuTrigger = viewChild<MatMenuTrigger>('blockMenuTrigger');
  readonly contextMenuBlock = signal<DayLogRenderedBlock | null>(null);
  readonly contextMenuPos = signal<{ x: number; y: number }>({ x: 0, y: 0 });

  readonly hours: readonly number[] = Array.from({ length: 24 }, (_, i) => i);
  readonly hourHeightPx = HOUR_HEIGHT_PX;
  readonly colorSwatches = BLOCK_COLOR_SWATCHES;

  private readonly _taskEntities = this._store.selectSignal(selectTaskEntities);
  private readonly _projects = this._store.selectSignal(selectAllProjects);

  readonly ghostPreview = signal<GhostPreview | null>(null);
  readonly editingBlockId = signal<string | null>(null);
  readonly editTitle = signal('');
  readonly editNote = signal('');
  readonly editColor = signal('');

  private _activeOp: ActivePointerOp | null = null;
  private _suppressNextClick = false;

  readonly projectsById = computed<ReadonlyMap<string, Project>>(
    () => new Map(this._projects().map((p) => [p.id, p])),
  );

  readonly nowTopPx = computed<number>(() => {
    const now = new Date();
    const hourMinutes = now.getHours() * 60;
    return ((hourMinutes + now.getMinutes()) / 60) * HOUR_HEIGHT_PX;
  });

  readonly dayColumns = computed<DayColumnViewModel[]>(() => {
    const days = this.daysToShow();
    const today = this.todayDateStr();
    const allBlocks = this.dayLogService.blocks();
    const taskEntities = this._taskEntities();
    const projectsById = this.projectsById();

    const byDay = new Map<string, DayLogBlock[]>();
    for (const block of allBlocks) {
      const list = byDay.get(block.day);
      if (list) list.push(block);
      else byDay.set(block.day, [block]);
    }

    const locale = this._dateTimeFormat.textLocale();

    return days.map((day) => {
      const { weekday, dayNum } = parseDayParts(day, locale);
      const dayBlocks = byDay.get(day) ?? [];
      const laidOut = layoutDayLogBlocks(dayBlocks);
      const totalMinutes = dayBlocks.reduce((sum, b) => sum + b.durationMin, 0);

      const blocks: DayLogRenderedBlock[] = laidOut.map(({ block, col, totalCols }) => {
        const linkedTask = block.taskId ? (taskEntities[block.taskId] ?? null) : null;
        const project = linkedTask?.projectId
          ? projectsById.get(linkedTask.projectId)
          : undefined;
        const priority = linkedTask ? getTaskPriority(linkedTask.priority) : null;
        const accentColor =
          block.color ||
          (priority === 3
            ? 'var(--tt-priority-high)'
            : priority === 2
              ? 'var(--tt-priority-medium)'
              : priority === 1
                ? 'var(--tt-priority-low)'
                : project?.theme?.primary || 'var(--tt-accent)');
        const widthPct = 100 / totalCols;
        return {
          block,
          linkedTask,
          projectTitle: project?.title ?? null,
          displayTitle: linkedTask?.title || block.title,
          isDone: !!linkedTask?.isDone,
          priority,
          accentColor,
          topPx: (block.startMin / 60) * HOUR_HEIGHT_PX,
          heightPx: Math.max(20, (block.durationMin / 60) * HOUR_HEIGHT_PX),
          leftPct: col * widthPct,
          widthPct,
          timeRangeLabel: `${formatMinutes(block.startMin)}–${formatMinutes(block.startMin + block.durationMin)}`,
        };
      });

      return {
        day,
        weekdayLabel: weekday,
        dayNumber: dayNum,
        isToday: day === today,
        totalMinutes,
        totalLabel: formatDurationShort(totalMinutes),
        blocks,
      };
    });
  });

  readonly editingBlock = computed<DayLogBlock | null>(() => {
    const id = this.editingBlockId();
    if (!id) return null;
    return this.dayLogService.blocks().find((b) => b.id === id) ?? null;
  });

  ngAfterViewInit(): void {
    const el = this.scrollContainer()?.nativeElement;
    if (el) {
      const now = new Date();
      const targetHour = Math.max(0, Math.min(now.getHours() - 1, 18));
      el.scrollTop = targetHour * HOUR_HEIGHT_PX;
    }
  }

  formatHourLabel(hour: number): string {
    return `${String(hour).padStart(2, '0')}:00`;
  }

  formatGhostRange(ghost: GhostPreview): string {
    return `${formatMinutes(ghost.startMin)}–${formatMinutes(ghost.startMin + ghost.durationMin)}`;
  }

  ghostTopPx(ghost: GhostPreview): number {
    return (ghost.startMin / 60) * HOUR_HEIGHT_PX;
  }

  ghostHeightPx(ghost: GhostPreview): number {
    return Math.max(20, (ghost.durationMin / 60) * HOUR_HEIGHT_PX);
  }

  onColumnPointerDown(day: string, ev: PointerEvent): void {
    if (ev.button !== 0) return;
    if ((ev.target as Element | null)?.closest('.dl-block')) return;
    const min = this._pointerYToMinutes(ev.clientY);
    if (min === null) return;
    this.editingBlockId.set(null);
    this._activeOp = {
      kind: 'create',
      day,
      anchorMin: min,
      startX: ev.clientX,
      startY: ev.clientY,
    };
    this.ghostPreview.set({
      day,
      startMin: min,
      durationMin: DEFAULT_FREEHAND_DURATION_MIN,
      title: 'New block',
      isTaskLink: false,
    });
  }

  onBlockPointerDown(rendered: DayLogRenderedBlock, ev: PointerEvent): void {
    if (ev.button !== 0) return;
    if ((ev.target as Element | null)?.closest('button, .dl-block__resize')) return;
    const pointerMin = this._pointerYToMinutes(ev.clientY);
    if (pointerMin === null) return;
    this._activeOp = {
      kind: 'move',
      block: rendered.block,
      offsetMin: pointerMin - rendered.block.startMin,
      startX: ev.clientX,
      startY: ev.clientY,
      moved: false,
    };
  }

  onResizePointerDown(rendered: DayLogRenderedBlock, ev: PointerEvent): void {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    ev.preventDefault();
    this._activeOp = {
      kind: 'resize',
      block: rendered.block,
      startY: ev.clientY,
      initialDurationMin: rendered.block.durationMin,
    };
  }

  onBlockClick(rendered: DayLogRenderedBlock, ev: MouseEvent): void {
    if (this._suppressNextClick) {
      this._suppressNextClick = false;
      return;
    }
    if ((ev.target as Element | null)?.closest('button, .dl-block__resize')) return;
    if (rendered.linkedTask) {
      this._uiSelection.selectTask(rendered.linkedTask.id);
    } else {
      this.openEditor(rendered.block, ev);
    }
  }

  onBlockContextMenu(rendered: DayLogRenderedBlock, ev: MouseEvent): void {
    ev.preventDefault();
    ev.stopPropagation();
    this.contextMenuBlock.set(rendered);
    this.contextMenuPos.set({ x: ev.clientX, y: ev.clientY });
    setTimeout(() => {
      this.blockMenuTrigger()?.openMenu();
    });
  }

  duplicateBlock(block: DayLogBlock): void {
    this.dayLogService.addBlock({
      day: block.day,
      startMin: Math.min(
        MINUTES_PER_DAY - block.durationMin,
        block.startMin + block.durationMin,
      ),
      durationMin: block.durationMin,
      taskId: block.taskId,
      title: block.title,
      note: block.note,
      color: block.color,
    });
  }

  unlinkBlock(rendered: DayLogRenderedBlock): void {
    this.dayLogService.updateBlock(rendered.block.id, {
      taskId: undefined,
      title: rendered.displayTitle,
    });
  }

  openLinkedTaskDetails(rendered: DayLogRenderedBlock): void {
    if (rendered.linkedTask) {
      this._uiSelection.selectTask(rendered.linkedTask.id);
    }
  }

  openEditor(block: DayLogBlock, ev?: Event): void {
    ev?.stopPropagation();
    this.editingBlockId.set(block.id);
    this.editTitle.set(block.title);
    this.editNote.set(block.note ?? '');
    this.editColor.set(block.color ?? '');
  }

  saveEditor(): void {
    const id = this.editingBlockId();
    if (!id) return;
    this.dayLogService.updateBlock(id, {
      title: this.editTitle(),
      note: this.editNote().trim() || undefined,
      color: this.editColor() || undefined,
    });
    this.editingBlockId.set(null);
  }

  cancelEditor(): void {
    this.editingBlockId.set(null);
  }

  deleteBlock(id: string, ev?: Event): void {
    ev?.stopPropagation();
    if (this.editingBlockId() === id) {
      this.editingBlockId.set(null);
    }
    this.dayLogService.deleteBlock(id);
  }

  @HostListener('document:pointermove', ['$event'])
  onDocumentPointerMove(ev: PointerEvent): void {
    const externalTask = this._externalDrag.activeTask();
    if (externalTask) {
      const hit = this._hitTestGrid(ev.clientX, ev.clientY);
      if (hit) {
        const estMin = externalTask.timeEstimate
          ? Math.max(
              SNAP_STEP_MIN,
              Math.min(240, snapMinutes(externalTask.timeEstimate / 60000)),
            )
          : DEFAULT_FREEHAND_DURATION_MIN;
        this.ghostPreview.set({
          day: hit.day,
          startMin: hit.startMin,
          durationMin: estMin,
          title: externalTask.title,
          isTaskLink: true,
        });
      } else {
        this.ghostPreview.set(null);
      }
      return;
    }

    const op = this._activeOp;
    if (!op) return;

    if (op.kind === 'create') {
      const currMin = this._pointerYToMinutes(ev.clientY);
      if (currMin === null) return;
      const startMin = Math.min(op.anchorMin, currMin);
      const endMin = Math.max(op.anchorMin + SNAP_STEP_MIN, currMin);
      this.ghostPreview.set({
        day: op.day,
        startMin,
        durationMin: Math.max(SNAP_STEP_MIN, endMin - startMin),
        title: 'New block',
        isTaskLink: false,
      });
      return;
    }

    if (op.kind === 'move') {
      const dist = Math.hypot(ev.clientX - op.startX, ev.clientY - op.startY);
      if (!op.moved && dist < DRAG_THRESHOLD_PX) return;
      op.moved = true;
      const hit = this._hitTestGrid(ev.clientX, ev.clientY);
      if (!hit) return;
      const startMin = snapMinutes(
        Math.max(
          0,
          Math.min(MINUTES_PER_DAY - op.block.durationMin, hit.rawMin - op.offsetMin),
        ),
      );
      this.ghostPreview.set({
        day: hit.day,
        startMin,
        durationMin: op.block.durationMin,
        title: op.block.title,
        isTaskLink: !!op.block.taskId,
      });
      return;
    }

    if (op.kind === 'resize') {
      const deltaMin = ((ev.clientY - op.startY) / HOUR_HEIGHT_PX) * 60;
      const nextDuration = Math.max(
        SNAP_STEP_MIN,
        Math.min(
          MINUTES_PER_DAY - op.block.startMin,
          snapMinutes(op.initialDurationMin + deltaMin),
        ),
      );
      this.ghostPreview.set({
        day: op.block.day,
        startMin: op.block.startMin,
        durationMin: nextDuration,
        title: op.block.title,
        isTaskLink: !!op.block.taskId,
      });
    }
  }

  @HostListener('document:pointerup', ['$event'])
  onDocumentPointerUp(ev: PointerEvent): void {
    const externalTask = this._externalDrag.activeTask();
    if (externalTask) {
      const hit = this._hitTestGrid(ev.clientX, ev.clientY);
      this.ghostPreview.set(null);
      if (hit) {
        const estMin = externalTask.timeEstimate
          ? Math.max(
              SNAP_STEP_MIN,
              Math.min(240, snapMinutes(externalTask.timeEstimate / 60000)),
            )
          : DEFAULT_FREEHAND_DURATION_MIN;
        this.dayLogService.addBlock({
          day: hit.day,
          startMin: hit.startMin,
          durationMin: estMin,
          taskId: externalTask.id,
          title: externalTask.title,
        });
      }
      return;
    }

    const op = this._activeOp;
    const ghost = this.ghostPreview();
    this._activeOp = null;
    this.ghostPreview.set(null);
    if (!op) return;

    if (op.kind === 'create' && ghost) {
      const created = this.dayLogService.addBlock({
        day: ghost.day,
        startMin: ghost.startMin,
        durationMin: ghost.durationMin,
        title: 'Day log entry',
      });
      this.openEditor(created);
      return;
    }

    if (op.kind === 'move' && op.moved && ghost) {
      this._suppressNextClick = true;
      this.dayLogService.moveBlock(op.block.id, ghost.day, ghost.startMin);
      return;
    }

    if (op.kind === 'resize' && ghost) {
      this._suppressNextClick = true;
      this.dayLogService.resizeBlock(op.block.id, ghost.durationMin);
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this._activeOp) {
      this._activeOp = null;
      this.ghostPreview.set(null);
      return;
    }
    if (this.editingBlockId()) {
      this.editingBlockId.set(null);
    }
  }

  private _pointerYToMinutes(clientY: number): number | null {
    const bodyEl = this.gridBody()?.nativeElement;
    if (!bodyEl) return null;
    const rect = bodyEl.getBoundingClientRect();
    const y = clientY - rect.top;
    const rawMin = (y / HOUR_HEIGHT_PX) * 60;
    return Math.max(0, Math.min(MINUTES_PER_DAY - SNAP_STEP_MIN, snapMinutes(rawMin)));
  }

  private _hitTestGrid(
    clientX: number,
    clientY: number,
  ): { day: string; startMin: number; rawMin: number } | null {
    const bodyEl = this.gridBody()?.nativeElement;
    if (!bodyEl) return null;
    const cols = bodyEl.querySelectorAll<HTMLElement>('.dl-day-col');
    for (const colEl of Array.from(cols)) {
      const rect = colEl.getBoundingClientRect();
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        const day = colEl.dataset['day'];
        if (!day) return null;
        const rawMin = ((clientY - rect.top) / HOUR_HEIGHT_PX) * 60;
        const startMin = Math.max(
          0,
          Math.min(MINUTES_PER_DAY - SNAP_STEP_MIN, snapMinutes(rawMin)),
        );
        return { day, startMin, rawMin };
      }
    }
    return null;
  }
}
