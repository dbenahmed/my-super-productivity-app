import { Signal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import { DialogCommandPaletteComponent } from './dialog-command-palette.component';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { LayoutService } from '../layout/layout.service';
import { TaskService } from '../../features/tasks/task.service';
import { TaskMoveToProjectService } from '../../features/tasks/task-move-to-project.service';
import { TaskDuplicateService } from '../../features/tasks/task-duplicate.service';
import { DateService } from '../../core/date/date.service';
import { NavigateToTaskService } from '../navigate-to-task/navigate-to-task.service';
import { GlobalThemeService } from '../../core/theme/global-theme.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import {
  selectAllTasksInActiveProjects,
  selectTaskByIdWithSubTaskData,
} from '../../features/tasks/store/task.selectors';
import { selectUnarchivedProjects } from '../../features/project/store/project.selectors';
import { selectAllTagsWithoutMyDay } from '../../features/tag/store/tag.reducer';
import { Task } from '../../features/tasks/task.model';
import { Project } from '../../features/project/project.model';
import { Tag } from '../../features/tag/tag.model';

describe('DialogCommandPaletteComponent (Task Actions)', () => {
  let dialogRefSpy: jasmine.SpyObj<MatDialogRef<DialogCommandPaletteComponent>>;
  let taskServiceSpy: jasmine.SpyObj<TaskService> & {
    currentTaskId: ReturnType<typeof signal<string | null>>;
  };
  let taskMoveSpy: jasmine.SpyObj<TaskMoveToProjectService>;
  let taskDuplicateSpy: jasmine.SpyObj<TaskDuplicateService>;
  let storeDispatchSpy: jasmine.Spy;

  const sampleTask: Task = {
    id: 't1',
    title: 'Write release notes',
    projectId: 'p1',
    tagIds: ['tag1'],
    subTaskIds: [],
    isDone: false,
    dueDay: '2026-12-01',
  } as unknown as Task;

  const sampleProjects: Project[] = [
    { id: 'p1', title: 'Work' } as Project,
    { id: 'p2', title: 'Personal' } as Project,
  ];

  const sampleTags: Tag[] = [
    { id: 'tag1', title: 'Urgent' } as Tag,
    { id: 'tag2', title: 'Deep Work' } as Tag,
  ];

  const setup = (
    tasks: Task[] = [sampleTask],
    currentTaskId: string | null = null,
  ): DialogCommandPaletteComponent => {
    const tasksSig = signal(tasks);
    const projectsSig = signal(sampleProjects);
    const tagsSig = signal(sampleTags);

    dialogRefSpy = jasmine.createSpyObj<MatDialogRef<DialogCommandPaletteComponent>>(
      'MatDialogRef',
      ['close'],
    );
    taskServiceSpy = Object.assign(
      jasmine.createSpyObj<TaskService>('TaskService', [
        'setCurrentId',
        'pauseCurrent',
        'setDone',
        'setUnDone',
        'scheduleForTodayById',
        'updateTags',
        'remove',
        'toggleStartTask',
      ]),
      { currentTaskId: signal<string | null>(currentTaskId) },
    );
    taskMoveSpy = jasmine.createSpyObj<TaskMoveToProjectService>(
      'TaskMoveToProjectService',
      ['moveToProject'],
    );
    taskMoveSpy.moveToProject.and.resolveTo();
    taskDuplicateSpy = jasmine.createSpyObj<TaskDuplicateService>(
      'TaskDuplicateService',
      ['duplicate'],
    );

    storeDispatchSpy = jasmine.createSpy('dispatch');
    const mockStore = {
      selectSignal: <K>(selector: unknown): Signal<K> => {
        if (selector === selectAllTasksInActiveProjects) {
          return tasksSig as unknown as Signal<K>;
        }
        if (selector === selectUnarchivedProjects) {
          return projectsSig as unknown as Signal<K>;
        }
        if (selector === selectAllTagsWithoutMyDay) {
          return tagsSig as unknown as Signal<K>;
        }
        return signal([]) as unknown as Signal<K>;
      },
      select: (selector: unknown) => {
        if (selector === selectTaskByIdWithSubTaskData) {
          return of({ ...sampleTask, subTasks: [] });
        }
        return of(undefined);
      },
      dispatch: storeDispatchSpy,
    };

    TestBed.configureTestingModule({
      providers: [
        { provide: MatDialogRef, useValue: dialogRefSpy },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        { provide: Store, useValue: mockStore },
        { provide: Router, useValue: jasmine.createSpyObj('Router', ['navigate']) },
        { provide: TranslateService, useValue: { instant: (k: string) => k } },
        {
          provide: GlobalConfigService,
          useValue: {
            cfg: signal({ keyboard: {}, tasks: { isConfirmBeforeDelete: false } }),
            appFeatures: signal({
              isTimeTrackingEnabled: true,
              isFocusModeEnabled: true,
              isFinishDayEnabled: true,
              isProjectNotesEnabled: true,
              isIssuesPanelEnabled: true,
              isSchedulerEnabled: true,
              isPlannerEnabled: true,
              isBoardsEnabled: true,
              isHabitsEnabled: true,
            }),
          },
        },
        {
          provide: LayoutService,
          useValue: jasmine.createSpyObj('LayoutService', ['showAddTaskBar']),
        },
        { provide: TaskService, useValue: taskServiceSpy },
        { provide: TaskMoveToProjectService, useValue: taskMoveSpy },
        { provide: TaskDuplicateService, useValue: taskDuplicateSpy },
        {
          provide: DateService,
          useValue: {
            todayStr: (d?: number) => (d ? '2026-12-03' : '2026-12-02'),
            getLogicalTomorrowMs: () => 1796256000000,
          },
        },
        {
          provide: NavigateToTaskService,
          useValue: jasmine.createSpyObj('NavigateToTaskService', ['navigate']),
        },
        {
          provide: GlobalThemeService,
          useValue: { isDarkTheme: signal(false), darkMode: signal('light') },
        },
        {
          provide: SyncWrapperService,
          useValue: { isEnabledAndReady$: of(false) },
        },
      ],
    });

    return TestBed.runInInjectionContext(() => new DialogCommandPaletteComponent());
  };

  it('should drill into task actions via ArrowRight and return via Escape', () => {
    const component = setup();
    component.selectCategory('tasks');

    const rightEv = new KeyboardEvent('keydown', { key: 'ArrowRight' });
    component.onKeyDown(rightEv);
    expect(component.mode()).toEqual({ type: 'task-actions', taskId: 't1' });
    expect(component.filteredItems().length).toBeGreaterThan(5);

    const escEv = new KeyboardEvent('keydown', { key: 'Escape' });
    spyOn(escEv, 'stopPropagation');
    component.onKeyDown(escEv);
    expect(escEv.stopPropagation).toHaveBeenCalledTimes(1);
    expect(component.mode()).toEqual({ type: 'root' });
  });

  it('should go back from sub-mode on Backspace when query is empty', () => {
    const component = setup();
    component.openMoveToProject('t1');
    expect(component.mode()).toEqual({ type: 'task-move-project', taskId: 't1' });

    component.onKeyDown(new KeyboardEvent('keydown', { key: 'Backspace' }));
    expect(component.mode()).toEqual({ type: 'task-actions', taskId: 't1' });
  });

  it('should execute mark done and schedule today from task actions', async () => {
    const component = setup();
    component.openTaskActions('t1');

    const doneItem = component
      .filteredItems()
      .find((i) => i.id === 'task-action:toggle-done:t1');
    expect(doneItem).toBeDefined();
    await component.executeItem(doneItem!);
    expect(taskServiceSpy.setDone).toHaveBeenCalledWith('t1');
    expect(dialogRefSpy.close).toHaveBeenCalledTimes(1);

    const todayItem = component
      .filteredItems()
      .find((i) => i.id === 'task-action:schedule-today:t1');
    expect(todayItem).toBeDefined();
    await component.executeItem(todayItem!);
    expect(taskServiceSpy.scheduleForTodayById).toHaveBeenCalledWith('t1');
  });

  it('should list only other projects in move-to-project mode and move task', async () => {
    const component = setup();
    component.openMoveToProject('t1');

    const projectItems = component.filteredItems();
    expect(projectItems.map((i) => i.title)).toEqual(['Personal']);

    await component.executeItem(projectItems[0]);
    expect(taskMoveSpy.moveToProject).toHaveBeenCalledWith(
      jasmine.objectContaining({ id: 't1' }),
      'p2',
    );
    expect(dialogRefSpy.close).toHaveBeenCalledTimes(1);
  });

  it('should toggle tags in-place without closing the dialog', async () => {
    const component = setup();
    component.openEditTags('t1');

    const deepWorkTag = component
      .filteredItems()
      .find((i) => i.id === 'task-tag:t1:tag2');
    expect(deepWorkTag).toBeDefined();
    await component.executeItem(deepWorkTag!);

    expect(taskServiceSpy.updateTags).toHaveBeenCalledWith(sampleTask, ['tag1', 'tag2']);
    expect(dialogRefSpy.close).not.toHaveBeenCalled();
  });

  it('should surface current tracked task shortcut at the top of Actions', () => {
    const component = setup([sampleTask], 't1');
    component.selectCategory('actions');

    expect(component.filteredItems()[0].id).toBe('action:current-task:t1');
  });
});
