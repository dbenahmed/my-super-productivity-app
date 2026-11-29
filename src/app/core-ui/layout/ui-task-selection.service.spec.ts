import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import { BreakpointObserver } from '@angular/cdk/layout';
import { UiTaskSelectionService } from './ui-task-selection.service';
import { LayoutService } from './layout.service';
import { TaskService } from '../../features/tasks/task.service';
import { TaskDetailTargetPanel } from '../../features/tasks/task.model';

describe('UiTaskSelectionService', () => {
  let service: UiTaskSelectionService;
  let mockSelectedTaskId: ReturnType<typeof signal<string | null>>;
  let setSelectedIdSpy: jasmine.Spy;

  beforeEach(() => {
    mockSelectedTaskId = signal<string | null>(null);
    setSelectedIdSpy = jasmine
      .createSpy('setSelectedId')
      .and.callFake((id: string | null) => {
        mockSelectedTaskId.set(id);
      });

    TestBed.configureTestingModule({
      providers: [
        UiTaskSelectionService,
        {
          provide: TaskService,
          useValue: {
            selectedTaskId: mockSelectedTaskId.asReadonly(),
            setSelectedId: setSelectedIdSpy,
          },
        },
        {
          provide: LayoutService,
          useValue: {
            isXs: signal(false),
          },
        },
        {
          provide: BreakpointObserver,
          useValue: {
            observe: () => of({ matches: false, breakpoints: {} }),
          },
        },
      ],
    });

    service = TestBed.inject(UiTaskSelectionService);
  });

  it('should initialize with null selectedTaskId', () => {
    expect(service.selectedTaskId()).toBeNull();
  });

  it('should select a task and forward to TaskService', () => {
    service.selectTask('task-1');
    expect(service.selectedTaskId()).toBe('task-1');
    expect(setSelectedIdSpy).toHaveBeenCalledWith(
      'task-1',
      TaskDetailTargetPanel.Default,
    );
  });

  it('should toggle selection off when selecting the active task', () => {
    service.selectTask('task-1');
    service.toggleTask('task-1');
    expect(service.selectedTaskId()).toBeNull();
    expect(setSelectedIdSpy).toHaveBeenCalledWith(null, TaskDetailTargetPanel.Default);
  });

  it('should clear selection', () => {
    service.selectTask('task-2');
    service.clearSelection();
    expect(service.selectedTaskId()).toBeNull();
  });
});
