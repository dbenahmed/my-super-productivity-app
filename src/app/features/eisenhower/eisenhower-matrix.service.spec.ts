import { TestBed } from '@angular/core/testing';
import {
  applyCustomTaskOrder,
  classifyTaskQuadrant,
  EisenhowerMatrixService,
  groupMatrixTasks,
  sortMatrixTasks,
} from './eisenhower-matrix.service';
import { TaskService } from '../tasks/task.service';
import { DEFAULT_TASK, TaskWithSubTasks } from '../tasks/task.model';
import { IMPORTANT_TAG } from '../tag/tag.const';
import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';

const makeTask = (overrides: Partial<TaskWithSubTasks>): TaskWithSubTasks => ({
  ...DEFAULT_TASK,
  projectId: 'p1',
  subTasks: [],
  ...overrides,
});

describe('EisenhowerMatrixService', () => {
  let service: EisenhowerMatrixService;
  let updateSpy: jasmine.Spy;
  let addTaskSpy: jasmine.Spy;

  beforeEach(() => {
    localStorage.removeItem('sp_tt_eisenhower_prefs');
    updateSpy = jasmine.createSpy('update');
    addTaskSpy = jasmine.createSpy('add');

    TestBed.configureTestingModule({
      providers: [
        EisenhowerMatrixService,
        {
          provide: TaskService,
          useValue: { update: updateSpy, add: addTaskSpy },
        },
      ],
    });

    service = TestBed.inject(EisenhowerMatrixService);
  });

  it('should classify tasks into Q1, Q2, Q3, Q4 based on task priority', () => {
    expect(classifyTaskQuadrant(makeTask({ priority: 3 }))).toBe('Q1');
    expect(classifyTaskQuadrant(makeTask({ priority: 'high' }))).toBe('Q1');
    expect(classifyTaskQuadrant(makeTask({ priority: 2 }))).toBe('Q2');
    expect(classifyTaskQuadrant(makeTask({ priority: 'medium' }))).toBe('Q2');
    expect(classifyTaskQuadrant(makeTask({ priority: 1 }))).toBe('Q3');
    expect(classifyTaskQuadrant(makeTask({ priority: 'low' }))).toBe('Q3');
    expect(classifyTaskQuadrant(makeTask({ priority: null }))).toBe('Q4');
    expect(classifyTaskQuadrant(makeTask({}))).toBe('Q4');
  });

  it('should group quadrant tasks by project, tag, dueDate, and priority', () => {
    const projectsById = new Map<string, Project>([
      [
        'p1',
        {
          id: 'p1',
          title: 'Alpha',
          theme: { primary: '#4772fa' },
        } as Project,
      ],
    ]);
    const tagsById = new Map<string, Tag>([
      ['t1', { id: 't1', title: 'backend', color: '#10b981' } as Tag],
    ]);

    const tasks = [
      makeTask({
        id: 'a',
        projectId: 'p1',
        tagIds: [IMPORTANT_TAG.id, 't1'],
        dueDay: '2026-11-29',
        priority: 3,
        timeEstimate: 1800000,
      }),
      makeTask({
        id: 'b',
        projectId: '',
        tagIds: [IMPORTANT_TAG.id],
        dueDay: '2026-11-28',
        priority: null,
      }),
    ];

    const byProject = groupMatrixTasks(tasks, 'project', {
      projectsById,
      tagsById,
      todayStr: '2026-11-29',
      startOfNextDayDiffMs: 0,
    });
    expect(byProject.map((g) => g.label)).toEqual(['Alpha', 'No Project']);
    expect(byProject[0].totalEstimateMs).toBe(1800000);

    const byTag = groupMatrixTasks(tasks, 'tag', {
      projectsById,
      tagsById,
      todayStr: '2026-11-29',
      startOfNextDayDiffMs: 0,
    });
    expect(byTag.map((g) => g.label)).toEqual(['backend', 'Untagged']);

    const byDue = groupMatrixTasks(tasks, 'dueDate', {
      projectsById,
      tagsById,
      todayStr: '2026-11-29',
      startOfNextDayDiffMs: 0,
    });
    expect(byDue.map((g) => g.label)).toEqual(['Overdue', 'Today']);

    const byPriority = groupMatrixTasks(tasks, 'priority', {
      projectsById,
      tagsById,
      todayStr: '2026-11-29',
      startOfNextDayDiffMs: 0,
    });
    expect(byPriority.map((g) => g.label)).toEqual(['High Priority', 'No Priority']);
  });

  it('should update per-quadrant and global groupBy preferences', () => {
    service.setQuadrantGroupBy('Q1', 'project');
    expect(service.groupByByQuadrant().Q1).toBe('project');
    expect(service.groupByByQuadrant().Q2).toBe('none');

    service.applyGroupByToAll('tag');
    expect(service.groupByByQuadrant()).toEqual({
      Q1: 'tag',
      Q2: 'tag',
      Q3: 'tag',
      Q4: 'tag',
    });
  });

  it('should sort quickest first with unestimated tasks last and done tasks at bottom', () => {
    const tasks = [
      makeTask({ id: 'done', isDone: true, timeEstimate: 600000 }),
      makeTask({ id: 'unest', timeEstimate: 0 }),
      makeTask({ id: 'long', timeEstimate: 3600000 }),
      makeTask({ id: 'quick', timeEstimate: 900000 }),
    ];

    expect(sortMatrixTasks(tasks, 'quickest').map((t) => t.id)).toEqual([
      'quick',
      'long',
      'unest',
      'done',
    ]);
  });

  it('should move task to quadrant by updating priority and add task with priority and estimate', () => {
    const task = makeTask({ id: 'x', priority: null });
    service.moveTaskToQuadrant(task, 'Q1');
    expect(updateSpy).toHaveBeenCalledWith('x', { priority: 3 });

    service.moveTaskToQuadrant(makeTask({ id: 'y', priority: 3 }), 'Q4');
    expect(updateSpy).toHaveBeenCalledWith('y', { priority: null });

    service.addTaskToQuadrant('Ship release ~30m', 'Q2');
    expect(addTaskSpy).toHaveBeenCalledWith('Ship release', false, {
      priority: 2,
      timeEstimate: 30 * 60 * 1000,
    });
  });

  it('should reorder tasks in memory only when sortBy is default', () => {
    const entries = ['t1', 't2', 't3'].map((id) => ({
      task: makeTask({ id }),
      visibleSubTasks: [],
      isContextParent: false,
    }));

    service.reorderTaskOrder('Q1', 'all', ['t1', 't2', 't3'], 0, 2);
    expect(
      applyCustomTaskOrder(entries, service.customTaskOrder()['Q1:all']).map(
        (e) => e.task.id,
      ),
    ).toEqual(['t2', 't3', 't1']);

    service.insertTaskInOrder('Q1', 'all', ['t2', 't3', 't1'], 't4', 1);
    expect(service.customTaskOrder()['Q1:all']).toEqual(['t2', 't4', 't3', 't1']);

    service.setSortBy('priority');
    service.reorderTaskOrder('Q1', 'all', ['t2', 't4', 't3', 't1'], 0, 3);
    expect(service.customTaskOrder()['Q1:all']).toEqual(['t2', 't4', 't3', 't1']);
  });

  it('should reorder groups even when sortBy is active', () => {
    service.setSortBy('priority');
    service.reorderGroupOrder('Q1', 'project', ['p:a', 'p:b', 'p:c'], 2, 0);
    expect(service.getGroupOrder('Q1', 'project')).toEqual(['p:c', 'p:a', 'p:b']);
  });
});
