import { TestBed } from '@angular/core/testing';
import { DEFAULT_TASK, TaskCopy } from '../task.model';
import {
  filterAndSortTasks,
  getDurationTier,
  TaskListUiControlService,
} from './task-list-ui-control.service';

const makeTask = (overrides: Partial<TaskCopy>): TaskCopy => ({
  ...DEFAULT_TASK,
  projectId: 'p1',
  ...overrides,
});

describe('TaskListUiControlService', () => {
  let service: TaskListUiControlService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [TaskListUiControlService],
    });
    service = TestBed.inject(TaskListUiControlService);
  });

  it('should sort quickest first and place unestimated tasks at the bottom', () => {
    const tasks = [
      makeTask({ id: 'unest', title: 'No est', timeEstimate: 0 }),
      makeTask({ id: 'long', title: 'Long', timeEstimate: 60 * 60 * 1000 }),
      makeTask({ id: 'quick', title: 'Quick', timeEstimate: 10 * 60 * 1000 }),
    ];

    const sorted = filterAndSortTasks(tasks, 'quickest', 'all');
    expect(sorted.map((t) => t.id)).toEqual(['quick', 'long', 'unest']);
  });

  it('should sort longest first and still place unestimated tasks at the bottom', () => {
    const tasks = [
      makeTask({ id: 'unest', timeEstimate: 0 }),
      makeTask({ id: 'quick', timeEstimate: 15 * 60 * 1000 }),
      makeTask({ id: 'deep', timeEstimate: 90 * 60 * 1000 }),
    ];

    const sorted = filterAndSortTasks(tasks, 'longest', 'all');
    expect(sorted.map((t) => t.id)).toEqual(['deep', 'quick', 'unest']);
  });

  it('should filter by quickWins, deepWork, and unestimated', () => {
    const tasks = [
      makeTask({ id: 'unest', timeEstimate: 0 }),
      makeTask({ id: 'quick', timeEstimate: 15 * 60 * 1000 }),
      makeTask({ id: 'med', timeEstimate: 30 * 60 * 1000 }),
      makeTask({ id: 'deep', timeEstimate: 45 * 60 * 1000 }),
    ];

    expect(filterAndSortTasks(tasks, 'manual', 'quickWins').map((t) => t.id)).toEqual([
      'quick',
    ]);
    expect(filterAndSortTasks(tasks, 'manual', 'deepWork').map((t) => t.id)).toEqual([
      'deep',
    ]);
    expect(filterAndSortTasks(tasks, 'manual', 'unestimated').map((t) => t.id)).toEqual([
      'unest',
    ]);
  });

  it('should sort by priority descending and dueDate ascending with nulls last', () => {
    const tasks = [
      makeTask({ id: 'none', priority: null, dueDay: null }),
      makeTask({ id: 'low', priority: 1, dueDay: '2026-12-05' }),
      makeTask({ id: 'high', priority: 3, dueDay: '2026-12-01' }),
    ];

    expect(filterAndSortTasks(tasks, 'priority', 'all').map((t) => t.id)).toEqual([
      'high',
      'low',
      'none',
    ]);
    expect(filterAndSortTasks(tasks, 'dueDate', 'all').map((t) => t.id)).toEqual([
      'high',
      'low',
      'none',
    ]);
  });

  it('should classify duration tiers accurately', () => {
    expect(getDurationTier(0)).toBeNull();
    expect(getDurationTier(15 * 60 * 1000)).toBe('quick');
    expect(getDurationTier(30 * 60 * 1000)).toBe('medium');
    expect(getDurationTier(45 * 60 * 1000)).toBe('deep');
  });

  it('should clamp daily target hours', () => {
    service.setDailyTargetHours(6);
    expect(service.dailyTargetHours()).toBe(6);
    expect(service.dailyTargetMs()).toBe(6 * 60 * 60 * 1000);
  });
});
