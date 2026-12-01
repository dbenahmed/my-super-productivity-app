import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { Router } from '@angular/router';
import { Store } from '@ngrx/store';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { T } from '../../t.const';
import {
  COMMAND_PALETTE_CATEGORIES,
  CommandPaletteCategory,
  CommandPaletteItem,
  CommandPaletteItemCategory,
} from './command-palette.model';
import {
  countMatchesByCategory,
  filterCommandPaletteItems,
} from './command-palette-fuzzy.util';
import { selectAllTasksInActiveProjects } from '../../features/tasks/store/task.selectors';
import { selectUnarchivedProjects } from '../../features/project/store/project.selectors';
import { selectAllTagsWithoutMyDay } from '../../features/tag/store/tag.reducer';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { LayoutService } from '../layout/layout.service';
import { TaskService } from '../../features/tasks/task.service';
import { NavigateToTaskService } from '../navigate-to-task/navigate-to-task.service';
import { GlobalThemeService } from '../../core/theme/global-theme.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { showFocusOverlay } from '../../features/focus-mode/store/focus-mode.actions';
import { TODAY_TAG } from '../../features/tag/tag.const';
import { INBOX_PROJECT } from '../../features/project/project.const';
import { DialogAddNoteComponent } from '../../features/note/dialog-add-note/dialog-add-note.component';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../util/dialog-auto-focus';

const CATEGORY_LABEL_KEY: Record<CommandPaletteCategory, string> = {
  all: T.CP.TABS.ALL,
  tasks: T.CP.TABS.TASKS,
  navigation: T.CP.TABS.NAVIGATION,
  actions: T.CP.TABS.ACTIONS,
};

const ITEM_CATEGORY_BADGE_KEY: Record<CommandPaletteItemCategory, string> = {
  tasks: T.CP.TABS.TASKS,
  navigation: T.CP.TABS.NAVIGATION,
  actions: T.CP.TABS.ACTIONS,
};

// Dialog overlay surface styles live in src/styles/components/_command-palette-dialog.scss
@Component({
  selector: 'dialog-command-palette',
  templateUrl: './dialog-command-palette.component.html',
  styleUrls: ['./dialog-command-palette.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, MatTooltip, TranslatePipe],
})
export class DialogCommandPaletteComponent {
  private _dialogRef = inject(MatDialogRef<DialogCommandPaletteComponent>);
  private _matDialog = inject(MatDialog);
  private _store = inject(Store);
  private _router = inject(Router);
  private _translate = inject(TranslateService);
  private _configService = inject(GlobalConfigService);
  private _layoutService = inject(LayoutService);
  private _taskService = inject(TaskService);
  private _navigateToTaskService = inject(NavigateToTaskService);
  private _themeService = inject(GlobalThemeService);
  private _syncWrapperService = inject(SyncWrapperService);

  readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');
  readonly resultRows = viewChildren<ElementRef<HTMLElement>>('resultRow');

  readonly T = T;
  readonly categories = COMMAND_PALETTE_CATEGORIES;
  readonly categoryLabelKey = CATEGORY_LABEL_KEY;
  readonly itemCategoryBadgeKey = ITEM_CATEGORY_BADGE_KEY;

  readonly query = signal('');
  readonly activeCategory = signal<CommandPaletteCategory>('all');
  readonly selectedIndex = signal(0);

  private readonly _tasks = this._store.selectSignal(selectAllTasksInActiveProjects);
  private readonly _projects = this._store.selectSignal(selectUnarchivedProjects);
  private readonly _tags = this._store.selectSignal(selectAllTagsWithoutMyDay);

  readonly allItems = computed<CommandPaletteItem[]>(() => [
    ...this._buildActionItems(),
    ...this._buildNavigationItems(),
    ...this._buildTaskItems(),
  ]);

  readonly categoryCounts = computed(() =>
    countMatchesByCategory(this.allItems(), this.query()),
  );

  readonly filteredItems = computed<CommandPaletteItem[]>(() =>
    filterCommandPaletteItems(this.allItems(), this.query(), this.activeCategory()),
  );

  readonly activeItem = computed<CommandPaletteItem | null>(() => {
    const items = this.filteredItems();
    const idx = this.selectedIndex();
    return items[idx] ?? null;
  });

  constructor() {
    effect(() => {
      const idx = this.selectedIndex();
      const rows = this.resultRows();
      const row = rows[idx]?.nativeElement;
      if (row) {
        row.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  onQueryChange(value: string): void {
    this.query.set(value);
    this.selectedIndex.set(0);
  }

  clearQuery(): void {
    this.query.set('');
    this.selectedIndex.set(0);
    this.searchInput()?.nativeElement.focus();
  }

  selectCategory(category: CommandPaletteCategory): void {
    this.activeCategory.set(category);
    this.selectedIndex.set(0);
    this.searchInput()?.nativeElement.focus();
  }

  onKeyDown(ev: KeyboardEvent): void {
    if (ev.key === 'Tab') {
      ev.preventDefault();
      const currentIdx = this.categories.indexOf(this.activeCategory());
      const delta = ev.shiftKey ? -1 : 1;
      const nextIdx =
        (currentIdx + delta + this.categories.length) % this.categories.length;
      this.activeCategory.set(this.categories[nextIdx]);
      this.selectedIndex.set(0);
      return;
    }

    const items = this.filteredItems();
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (items.length > 0) {
        this.selectedIndex.set((this.selectedIndex() + 1) % items.length);
      }
      return;
    }

    if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (items.length > 0) {
        this.selectedIndex.set((this.selectedIndex() - 1 + items.length) % items.length);
      }
      return;
    }

    if (ev.key === 'Enter') {
      ev.preventDefault();
      const item = this.activeItem();
      if (!item) {
        return;
      }
      if (ev.shiftKey && item.secondaryAction) {
        void this.executeSecondary(item);
      } else {
        void this.executeItem(item);
      }
    }
  }

  async executeItem(item: CommandPaletteItem): Promise<void> {
    this._dialogRef.close();
    await item.action();
  }

  async executeSecondary(item: CommandPaletteItem, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    if (!item.secondaryAction) {
      return;
    }
    this._dialogRef.close();
    await item.secondaryAction();
  }

  private _buildActionItems(): CommandPaletteItem[] {
    const features = this._configService.appFeatures();
    const keys = this._configService.cfg()?.keyboard;
    const actionSubtitle = this._translate.instant(T.CP.SUBTITLES.ACTION);
    const items: CommandPaletteItem[] = [
      {
        id: 'action:add-task',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.ADD_TASK),
        subtitle: actionSubtitle,
        icon: 'add_task',
        shortcut: keys?.addNewTask,
        keywords: ['create', 'new', 'todo'],
        action: () => this._layoutService.showAddTaskBar(),
      },
      {
        id: 'action:toggle-play',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.TOGGLE_PLAY),
        subtitle: actionSubtitle,
        icon: 'play_circle',
        shortcut: keys?.togglePlay,
        keywords: ['timer', 'track', 'start', 'pause', 'stop'],
        action: () => this._taskService.toggleStartTask(),
      },
      {
        id: 'action:add-project',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.ADD_PROJECT),
        subtitle: actionSubtitle,
        icon: 'create_new_folder',
        shortcut: keys?.addNewProject,
        keywords: ['new', 'folder'],
        action: async () => {
          const { DialogCreateProjectComponent } =
            await import('../../features/project/dialogs/create-project/dialog-create-project.component');
          const newProjectId = await firstValueFrom(
            this._matDialog
              .open(DialogCreateProjectComponent, {
                restoreFocus: true,
                autoFocus: DIALOG_AUTO_FOCUS_TYPING,
              })
              .afterClosed(),
          );
          if (newProjectId) {
            await this._router.navigate([`project/${newProjectId}/tasks`]);
          }
        },
      },
      {
        id: 'action:add-note',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.ADD_NOTE),
        subtitle: actionSubtitle,
        icon: 'note_add',
        shortcut: keys?.addNewNote,
        keywords: ['memo', 'write'],
        action: () => {
          this._matDialog.open(DialogAddNoteComponent, {
            minWidth: '100vw',
            height: '100vh',
            restoreFocus: true,
            autoFocus: 'textarea',
          });
        },
      },
    ];

    if (features.isFocusModeEnabled) {
      items.push({
        id: 'action:focus-mode',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.FOCUS_MODE),
        subtitle: actionSubtitle,
        icon: 'center_focus_strong',
        shortcut: keys?.goToFocusMode,
        keywords: ['pomodoro', 'deep work', 'zen'],
        action: () => {
          this._store.dispatch(showFocusOverlay());
        },
      });
    }

    if (features.isFinishDayEnabled) {
      items.push({
        id: 'action:finish-day',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.FINISH_DAY),
        subtitle: actionSubtitle,
        icon: 'done_all',
        keywords: ['summary', 'end day', 'wrap up'],
        action: () => {
          void this._router.navigate(['/active/daily-summary']);
        },
      });
    }

    items.push(
      {
        id: 'action:sync-now',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.SYNC_NOW),
        subtitle: actionSubtitle,
        icon: 'sync',
        shortcut: keys?.triggerSync,
        keywords: ['cloud', 'backup'],
        action: async () => {
          const isReady = await firstValueFrom(
            this._syncWrapperService.isEnabledAndReady$,
          );
          if (isReady) {
            void this._syncWrapperService.sync(true);
          }
        },
      },
      {
        id: 'action:toggle-dark-mode',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.TOGGLE_DARK_MODE),
        subtitle: actionSubtitle,
        icon: this._themeService.isDarkTheme() ? 'light_mode' : 'dark_mode',
        keywords: ['theme', 'appearance', 'color'],
        action: () => {
          const next = this._themeService.isDarkTheme() ? 'light' : 'dark';
          this._themeService.darkMode.set(next);
        },
      },
      {
        id: 'action:toggle-side-nav',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.TOGGLE_SIDE_NAV),
        subtitle: actionSubtitle,
        icon: 'menu_open',
        shortcut: keys?.toggleSideNavMode,
        keywords: ['drawer', 'navigation'],
        action: () => this._layoutService.toggleSideNavMode(),
      },
    );

    if (features.isProjectNotesEnabled) {
      items.push({
        id: 'action:toggle-notes',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.TOGGLE_NOTES),
        subtitle: actionSubtitle,
        icon: 'comment',
        shortcut: keys?.openProjectNotes,
        keywords: ['panel', 'project notes'],
        action: () => this._layoutService.toggleNotes(),
      });
    }

    if (features.isIssuesPanelEnabled) {
      items.push({
        id: 'action:toggle-issue-panel',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.TOGGLE_ISSUE_PANEL),
        subtitle: actionSubtitle,
        icon: 'webhook',
        shortcut: keys?.toggleIssuePanel,
        keywords: ['github', 'gitlab', 'jira', 'backlog'],
        action: () => this._layoutService.toggleAddTaskPanel(),
      });
    }

    if (features.isSchedulerEnabled) {
      items.push({
        id: 'action:toggle-schedule-panel',
        category: 'actions',
        title: this._translate.instant(T.CP.ACTIONS.TOGGLE_SCHEDULE_PANEL),
        subtitle: actionSubtitle,
        icon: 'schedule',
        keywords: ['timeline', 'day panel'],
        action: () => this._layoutService.toggleScheduleDayPanel(),
      });
    }

    items.push({
      id: 'action:show-shortcuts',
      category: 'actions',
      title: this._translate.instant(T.CP.ACTIONS.SHOW_SHORTCUTS),
      subtitle: actionSubtitle,
      icon: 'keyboard',
      shortcut: keys?.showHelp,
      keywords: ['help', 'hotkeys', 'cheat sheet'],
      action: async () => {
        const { DialogKeyboardShortcutsComponent } =
          await import('../shortcut/dialog-keyboard-shortcuts/dialog-keyboard-shortcuts.component');
        this._matDialog.open(DialogKeyboardShortcutsComponent, { restoreFocus: true });
      },
    });

    return items;
  }

  private _buildNavigationItems(): CommandPaletteItem[] {
    const features = this._configService.appFeatures();
    const keys = this._configService.cfg()?.keyboard;
    const viewSubtitle = this._translate.instant(T.CP.SUBTITLES.VIEW);
    const projectSubtitle = this._translate.instant(T.CP.SUBTITLES.PROJECT);
    const tagSubtitle = this._translate.instant(T.CP.SUBTITLES.TAG);

    const items: CommandPaletteItem[] = [
      {
        id: 'nav:today',
        category: 'navigation',
        title: this._translate.instant(T.CP.NAV.TODAY),
        subtitle: viewSubtitle,
        icon: 'wb_sunny',
        shortcut: keys?.goToTimeline,
        keywords: ['my day', 'home'],
        action: () => {
          void this._router.navigate(['/tag/' + TODAY_TAG.id + '/tasks']);
        },
      },
      {
        id: 'nav:inbox',
        category: 'navigation',
        title: this._translate.instant(T.CP.NAV.INBOX),
        subtitle: viewSubtitle,
        icon: 'inbox',
        keywords: ['triage', 'capture'],
        action: () => {
          void this._router.navigate([`/project/${INBOX_PROJECT.id}/tasks`]);
        },
      },
    ];

    if (features.isPlannerEnabled) {
      items.push({
        id: 'nav:planner',
        category: 'navigation',
        title: this._translate.instant(T.CP.NAV.PLANNER),
        subtitle: viewSubtitle,
        icon: 'edit_calendar',
        shortcut: keys?.goToPlanner,
        keywords: ['week', 'days', 'plan'],
        action: () => {
          void this._router.navigate(['/planner']);
        },
      });
    }

    if (features.isSchedulerEnabled) {
      items.push({
        id: 'nav:schedule',
        category: 'navigation',
        title: this._translate.instant(T.CP.NAV.SCHEDULE),
        subtitle: viewSubtitle,
        icon: 'calendar_month',
        shortcut: keys?.goToScheduledView,
        keywords: ['timeline', 'calendar', 'timebox'],
        action: () => {
          void this._router.navigate(['/schedule']);
        },
      });
    }

    if (features.isBoardsEnabled) {
      items.push({
        id: 'nav:boards',
        category: 'navigation',
        title: this._translate.instant(T.CP.NAV.BOARDS),
        subtitle: viewSubtitle,
        icon: 'view_kanban',
        keywords: ['kanban', 'views'],
        action: () => {
          void this._router.navigate(['/boards']);
        },
      });
    }

    items.push({
      id: 'nav:eisenhower',
      category: 'navigation',
      title: this._translate.instant(T.CP.NAV.EISENHOWER),
      subtitle: viewSubtitle,
      icon: 'grid_view',
      keywords: ['matrix', 'priority', 'urgent'],
      action: () => {
        void this._router.navigate(['/eisenhower']);
      },
    });

    if (features.isHabitsEnabled) {
      items.push({
        id: 'nav:habits',
        category: 'navigation',
        title: this._translate.instant(T.CP.NAV.HABITS),
        subtitle: viewSubtitle,
        icon: 'self_improvement',
        keywords: ['routine', 'daily'],
        action: () => {
          void this._router.navigate(['/habits']);
        },
      });
    }

    if (features.isSearchEnabled) {
      items.push({
        id: 'nav:search',
        category: 'navigation',
        title: this._translate.instant(T.CP.NAV.SEARCH),
        subtitle: viewSubtitle,
        icon: 'search',
        shortcut: keys?.showSearchBar,
        keywords: ['find', 'archive'],
        action: () => {
          void this._router.navigate(['/search']);
        },
      });
    }

    items.push(
      {
        id: 'nav:history',
        category: 'navigation',
        title: this._translate.instant(T.CP.NAV.HISTORY),
        subtitle: viewSubtitle,
        icon: 'history',
        keywords: ['worklog', 'log', 'completed'],
        action: () => {
          void this._router.navigate(['/active/history']);
        },
      },
      {
        id: 'nav:metrics',
        category: 'navigation',
        title: this._translate.instant(T.CP.NAV.METRICS),
        subtitle: viewSubtitle,
        icon: 'insights',
        keywords: ['stats', 'evaluation'],
        action: () => {
          void this._router.navigate(['/active/metrics']);
        },
      },
      {
        id: 'nav:settings',
        category: 'navigation',
        title: this._translate.instant(T.CP.NAV.SETTINGS),
        subtitle: viewSubtitle,
        icon: 'settings',
        shortcut: keys?.goToSettings,
        keywords: ['config', 'preferences'],
        action: () => {
          void this._router.navigate(['/config']);
        },
      },
    );

    for (const project of this._projects()) {
      if (project.id === INBOX_PROJECT.id) {
        continue;
      }
      items.push({
        id: `nav:project:${project.id}`,
        category: 'navigation',
        title: project.title,
        subtitle: projectSubtitle,
        icon: project.icon || 'folder',
        iconColor: project.theme?.primary,
        keywords: ['project'],
        action: () => {
          void this._router.navigate([`/project/${project.id}/tasks`]);
        },
      });
    }

    for (const tag of this._tags()) {
      items.push({
        id: `nav:tag:${tag.id}`,
        category: 'navigation',
        title: tag.title,
        subtitle: tagSubtitle,
        icon: tag.icon || 'label',
        iconColor: tag.color || tag.theme?.primary,
        keywords: ['tag'],
        action: () => {
          void this._router.navigate([`/tag/${tag.id}/tasks`]);
        },
      });
    }

    return items;
  }

  private _buildTaskItems(): CommandPaletteItem[] {
    const projectsById = new Map(this._projects().map((p) => [p.id, p]));
    const doneLabel = this._translate.instant(T.CP.SUBTITLES.TASK_DONE);

    return this._tasks().map((task) => {
      const project = task.projectId ? projectsById.get(task.projectId) : undefined;
      const subtitleParts: string[] = [];
      if (project) {
        subtitleParts.push(project.title);
      }
      if (task.dueDay) {
        subtitleParts.push(task.dueDay);
      }
      if (task.isDone) {
        subtitleParts.push(doneLabel);
      }

      return {
        id: `task:${task.id}`,
        category: 'tasks' as const,
        title: task.title,
        subtitle: subtitleParts.join(' · ') || undefined,
        icon: task.isDone ? 'check_circle' : 'radio_button_unchecked',
        iconColor: project?.theme?.primary,
        isDone: task.isDone,
        taskId: task.id,
        action: () =>
          this._navigateToTaskService.navigate(task.id, false, { isFromSearch: true }),
        secondaryAction: () => this._taskService.setCurrentId(task.id),
      };
    });
  }
}
