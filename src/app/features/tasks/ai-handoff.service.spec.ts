import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { AI_WAITING_STORAGE_KEY, AiHandoffService } from './ai-handoff.service';
import { TagService } from '../tag/tag.service';
import { TaskService } from './task.service';
import { Tag } from '../tag/tag.model';
import { DEFAULT_TASK, TaskCopy } from './task.model';

describe('AiHandoffService', () => {
  let service: AiHandoffService;
  let tagsSignal: ReturnType<typeof signal<Tag[]>>;
  let currentTaskIdSignal: ReturnType<typeof signal<string | null>>;
  let pauseCurrentSpy: jasmine.Spy;

  const makeTask = (overrides: Partial<TaskCopy> = {}): TaskCopy => ({
    ...DEFAULT_TASK,
    id: 't1',
    projectId: 'p1',
    title: 'Draft report',
    ...overrides,
  });

  beforeEach(() => {
    localStorage.removeItem(AI_WAITING_STORAGE_KEY);
    tagsSignal = signal<Tag[]>([]);
    currentTaskIdSignal = signal<string | null>(null);
    pauseCurrentSpy = jasmine.createSpy('pauseCurrent');

    TestBed.configureTestingModule({
      providers: [
        AiHandoffService,
        {
          provide: TagService,
          useValue: {
            tags: tagsSignal,
          },
        },
        {
          provide: TaskService,
          useValue: {
            currentTaskId: currentTaskIdSignal,
            pauseCurrent: pauseCurrentSpy,
          },
        },
      ],
    });

    service = TestBed.inject(AiHandoffService);
  });

  afterEach(() => {
    localStorage.removeItem(AI_WAITING_STORAGE_KEY);
  });

  it('should mark task as Waiting on AI without touching tags and pause active timer', () => {
    const task = makeTask({ id: 't-active', tagIds: ['user-tag'] });
    currentTaskIdSignal.set('t-active');

    service.toggleAiWaiting(task);

    expect(service.isWaitingOnAi(task)).toBeTrue();
    expect(task.tagIds).toEqual(['user-tag']);
    expect(pauseCurrentSpy).toHaveBeenCalled();

    // Preserved even if all user tags are deleted
    tagsSignal.set([]);
    expect(service.isWaitingOnAi(task)).toBeTrue();
  });

  it('should toggle off Waiting on AI without calling pauseCurrent', () => {
    const task = makeTask({ id: 't2' });
    service.toggleAiWaiting(task);
    expect(service.isWaitingOnAi(task)).toBeTrue();

    service.toggleAiWaiting(task);
    expect(service.isWaitingOnAi(task)).toBeFalse();
    expect(pauseCurrentSpy).not.toHaveBeenCalled();
  });

  it('should migrate legacy ai-waiting tag taskIds once on initial load', () => {
    localStorage.removeItem(AI_WAITING_STORAGE_KEY);
    TestBed.resetTestingModule();

    tagsSignal = signal<Tag[]>([
      {
        id: 'legacy-tag',
        title: 'ai-waiting',
        taskIds: ['migrated-1'],
        created: 0,
        icon: 'smart_toy',
        color: '#7c3aed',
        advancedCfg: { worklogExportSettings: {} as never },
        theme: {} as never,
      },
    ]);

    TestBed.configureTestingModule({
      providers: [
        AiHandoffService,
        { provide: TagService, useValue: { tags: tagsSignal } },
        {
          provide: TaskService,
          useValue: {
            currentTaskId: signal<string | null>(null),
            pauseCurrent: jasmine.createSpy('pauseCurrent'),
          },
        },
      ],
    });

    const migratedService = TestBed.inject(AiHandoffService);
    const migratedTask = makeTask({ id: 'migrated-1', tagIds: [] });
    expect(migratedService.isWaitingOnAi(migratedTask)).toBeTrue();
  });
});
