import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { BreakpointObserver } from '@angular/cdk/layout';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs/operators';
import { TaskService } from '../../features/tasks/task.service';
import { TaskDetailTargetPanel } from '../../features/tasks/task.model';
import { LayoutService } from './layout.service';

const DESKTOP_THREE_PANE_BREAKPOINT = 900;
const NARROW_MEDIA_QUERY = `(max-width: ${DESKTOP_THREE_PANE_BREAKPOINT}px)`;
const initialNarrowMatch =
  typeof window !== 'undefined' ? window.matchMedia(NARROW_MEDIA_QUERY).matches : false;

/**
 * UI-only Signal facade for task selection and 3-pane responsive layout state.
 * Bridges directly to TaskService.selectedTaskId so existing keyboard shortcuts,
 * right-panel animations, and mobile bottom-sheet wiring continue working.
 */
@Injectable({
  providedIn: 'root',
})
export class UiTaskSelectionService {
  private readonly _taskService = inject(TaskService);
  private readonly _layoutService = inject(LayoutService);
  private readonly _breakpointObserver = inject(BreakpointObserver);

  readonly selectedTaskId = signal<string | null>(this._taskService.selectedTaskId());

  readonly isNarrowLayout = toSignal(
    this._breakpointObserver
      .observe(NARROW_MEDIA_QUERY)
      .pipe(map((result) => result.matches)),
    { initialValue: initialNarrowMatch },
  );

  readonly isDesktopThreePane = computed(() => !this.isNarrowLayout());

  readonly isSlideOverDrawer = computed(
    () => this.isNarrowLayout() && !this._layoutService.isXs(),
  );

  constructor() {
    effect(() => {
      const storeSelectedId = this._taskService.selectedTaskId();
      if (this.selectedTaskId() !== storeSelectedId) {
        this.selectedTaskId.set(storeSelectedId);
      }
    });
  }

  selectTask(
    taskId: string | null,
    targetPanel: TaskDetailTargetPanel = TaskDetailTargetPanel.Default,
  ): void {
    this.selectedTaskId.set(taskId);
    if (this._taskService.selectedTaskId() !== taskId) {
      this._taskService.setSelectedId(taskId, targetPanel);
    }
  }

  toggleTask(taskId: string): void {
    if (this.selectedTaskId() === taskId) {
      this.clearSelection();
    } else {
      this.selectTask(taskId);
    }
  }

  clearSelection(): void {
    this.selectTask(null);
  }
}
