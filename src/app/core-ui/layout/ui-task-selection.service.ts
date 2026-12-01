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
  private readonly _history = signal<string[]>([]);
  private _isGoingBack = false;

  readonly canGoBack = computed(() => this._history().length > 0);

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
      const prevId = this.selectedTaskId();
      if (prevId !== storeSelectedId) {
        if (!storeSelectedId) {
          this._history.set([]);
        } else if (prevId && !this._isGoingBack) {
          this._pushHistory(prevId);
        }
        this._isGoingBack = false;
        this.selectedTaskId.set(storeSelectedId);
      }
    });
  }

  selectTask(
    taskId: string | null,
    targetPanel: TaskDetailTargetPanel = TaskDetailTargetPanel.Default,
  ): void {
    const prevId = this.selectedTaskId();
    if (!taskId) {
      this._history.set([]);
    } else if (prevId && prevId !== taskId && !this._isGoingBack) {
      this._pushHistory(prevId);
    }
    this._isGoingBack = false;
    this.selectedTaskId.set(taskId);
    if (this._taskService.selectedTaskId() !== taskId) {
      this._taskService.setSelectedId(taskId, targetPanel);
    }
  }

  navigateToTask(
    taskId: string,
    targetPanel: TaskDetailTargetPanel = TaskDetailTargetPanel.Default,
  ): void {
    this.selectTask(taskId, targetPanel);
  }

  goBack(): void {
    const stack = this._history();
    if (stack.length === 0) return;
    const prevId = stack[stack.length - 1];
    this._history.set(stack.slice(0, -1));
    this._isGoingBack = true;
    this.selectedTaskId.set(prevId);
    if (this._taskService.selectedTaskId() !== prevId) {
      this._taskService.setSelectedId(prevId);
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

  private _pushHistory(taskId: string): void {
    this._history.update((curr) => {
      if (curr[curr.length - 1] === taskId) return curr;
      return [...curr.slice(-19), taskId];
    });
  }
}
