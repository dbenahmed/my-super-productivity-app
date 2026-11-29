import { Project } from '../../project/project.model';
import { Tag } from '../../tag/tag.model';
import { TODAY_TAG } from '../../tag/tag.const';
import { TaskWithSubTasks } from '../../tasks/task.model';
import { groupTasksForArrange } from './arrange-tasks-panel.util';

const makeTask = (overrides: Partial<TaskWithSubTasks> = {}): TaskWithSubTasks =>
  ({
    id: 't1',
    title: 'Sample Task',
    subTaskIds: [],
    subTasks: [],
    tagIds: [],
    projectId: 'p1',
    isDone: false,
    timeEstimate: 0,
    timeSpent: 0,
    timeSpentOnDay: {},
    attachments: [],
    created: 1,
    priority: undefined,
    ...overrides,
  }) as TaskWithSubTasks;

const makeProject = (id: string, title: string, primary = '#4772fa'): Project =>
  ({
    id,
    title,
    theme: { primary },
  }) as unknown as Project;

const makeTag = (id: string, title: string, color = '#10b981'): Tag =>
  ({
    id,
    title,
    color,
    theme: { primary: color },
  }) as unknown as Tag;

describe('arrange-tasks-panel.util', () => {
  const projects = [
    makeProject('p1', 'Inbox', '#4772fa'),
    makeProject('p2', 'Gym Partner', '#9333ea'),
  ];
  const tags = [makeTag('tag1', 'Backend', '#10b981'), makeTag('tag2', 'Urgent')];

  it('filters out subtasks, done tasks when showDone=false, and timed tasks in unscheduled mode', () => {
    const tasks = [
      makeTask({ id: 't1', title: 'Untimed', projectId: 'p1', priority: 3 }),
      makeTask({
        id: 't2',
        title: 'Timed',
        projectId: 'p1',
        dueWithTime: 1700000000000,
      }),
      makeTask({ id: 't3', title: 'Done', projectId: 'p1', isDone: true }),
      makeTask({ id: 't4', title: 'Subtask', parentId: 't1', projectId: 'p1' }),
    ];

    const groups = groupTasksForArrange(
      tasks,
      'lists',
      'unscheduled',
      false,
      projects,
      tags,
    );
    expect(groups.length).toBe(1);
    expect(groups[0].label).toBe('Inbox');
    expect(groups[0].items.map((i) => i.task.id)).toEqual(['t1']);

    const allGroups = groupTasksForArrange(tasks, 'lists', 'all', true, projects, tags);
    expect(allGroups[0].items.map((i) => i.task.id)).toEqual(['t1', 't2', 't3']);
  });

  it('filters out tasks with dueDay in noDate mode', () => {
    const tasks = [
      makeTask({ id: 't1', dueDay: '2026-11-29' }),
      makeTask({ id: 't2', dueDay: undefined, dueWithTime: undefined }),
    ];

    const groups = groupTasksForArrange(tasks, 'lists', 'noDate', false, projects, tags);
    expect(groups.length).toBe(1);
    expect(groups[0].items.map((i) => i.task.id)).toEqual(['t2']);
  });

  it('groups tasks by Priority buckets (High, Medium, Low, None) preserving project pill color', () => {
    const tasks = [
      makeTask({ id: 'h1', priority: 3, projectId: 'p2' }),
      makeTask({ id: 'm1', priority: 2, projectId: 'p1' }),
      makeTask({ id: 'l1', priority: 1, projectId: 'p1' }),
      makeTask({ id: 'n1', priority: undefined, projectId: 'p2' }),
    ];

    const groups = groupTasksForArrange(tasks, 'priority', 'all', false, projects, tags);
    expect(groups.map((g) => g.label)).toEqual(['High', 'Medium', 'Low', 'None']);
    expect(groups[0].items[0].color).toBe('#9333ea');
    expect(groups[1].items[0].color).toBe('#4772fa');
  });

  it('groups tasks by Tag ignoring TODAY_TAG and places untagged tasks in No Tag', () => {
    const tasks = [
      makeTask({ id: 'a', tagIds: [TODAY_TAG.id, 'tag1'] }),
      makeTask({ id: 'b', tagIds: [TODAY_TAG.id] }),
    ];

    const groups = groupTasksForArrange(tasks, 'tag', 'all', false, projects, tags);
    expect(groups.map((g) => g.label)).toEqual(['Backend', 'No Tag']);
    expect(groups[0].items.map((i) => i.task.id)).toEqual(['a']);
    expect(groups[1].items.map((i) => i.task.id)).toEqual(['b']);
  });
});
