import { Project } from '../../project/project.model';
import { Tag } from '../../tag/tag.model';
import { TODAY_TAG } from '../../tag/tag.const';
import { TaskWithSubTasks } from '../../tasks/task.model';
import { getTaskPriority } from '../../tasks/task-priority.const';

export type ArrangeGroupMode = 'lists' | 'tag' | 'priority';
export type ArrangeFilterMode = 'unscheduled' | 'noDate' | 'all';

export interface ArrangeTaskItem {
  task: TaskWithSubTasks;
  color: string;
}

export interface ArrangeTaskGroup {
  key: string;
  label: string;
  color: string | null;
  items: ArrangeTaskItem[];
}

const DEFAULT_PILL_COLOR = '#4772fa';

const PRIORITY_BUCKETS: ReadonlyArray<{
  key: string;
  label: string;
  color: string | null;
  level: 3 | 2 | 1 | null;
}> = [
  { key: 'priority:high', label: 'High', color: '#e5484d', level: 3 },
  { key: 'priority:medium', label: 'Medium', color: '#f59e0b', level: 2 },
  { key: 'priority:low', label: 'Low', color: '#4772fa', level: 1 },
  { key: 'priority:none', label: 'None', color: null, level: null },
];

export const getProjectColorForTask = (
  task: TaskWithSubTasks,
  projectMap: ReadonlyMap<string, Project>,
  fallbackColor: string = DEFAULT_PILL_COLOR,
): string => {
  if (task.projectId) {
    const project = projectMap.get(task.projectId);
    if (project?.theme?.primary) {
      return project.theme.primary;
    }
  }
  return fallbackColor;
};

export const filterArrangeTasks = (
  tasks: readonly TaskWithSubTasks[],
  filterMode: ArrangeFilterMode,
  showDone: boolean,
): TaskWithSubTasks[] =>
  tasks.filter((task) => {
    if (task.parentId) {
      return false;
    }
    if (!showDone && task.isDone) {
      return false;
    }
    if (filterMode === 'unscheduled') {
      return !task.dueWithTime;
    }
    if (filterMode === 'noDate') {
      return !task.dueWithTime && !task.dueDay;
    }
    return true;
  });

export const groupTasksForArrange = (
  tasks: readonly TaskWithSubTasks[],
  mode: ArrangeGroupMode,
  filterMode: ArrangeFilterMode,
  showDone: boolean,
  projects: readonly Project[],
  tags: readonly Tag[],
  fallbackColor: string = DEFAULT_PILL_COLOR,
): ArrangeTaskGroup[] => {
  const projectMap = new Map<string, Project>();
  for (const project of projects) {
    projectMap.set(project.id, project);
  }

  const filtered = filterArrangeTasks(tasks, filterMode, showDone);
  const items: ArrangeTaskItem[] = filtered.map((task) => ({
    task,
    color: getProjectColorForTask(task, projectMap, fallbackColor),
  }));

  if (mode === 'priority') {
    const groups: ArrangeTaskGroup[] = [];
    for (const bucket of PRIORITY_BUCKETS) {
      const matching = items.filter(
        ({ task }) => getTaskPriority(task.priority) === bucket.level,
      );
      if (matching.length > 0) {
        groups.push({
          key: bucket.key,
          label: bucket.label,
          color: bucket.color,
          items: matching,
        });
      }
    }
    return groups;
  }

  if (mode === 'tag') {
    const visibleTags = tags.filter((tag) => tag.id !== TODAY_TAG.id);
    const byTag = new Map<string, ArrangeTaskItem[]>();
    for (const tag of visibleTags) {
      byTag.set(tag.id, []);
    }
    const untagged: ArrangeTaskItem[] = [];

    for (const item of items) {
      const nonTodayTagIds = (item.task.tagIds || []).filter(
        (id) => id !== TODAY_TAG.id && byTag.has(id),
      );
      if (nonTodayTagIds.length === 0) {
        untagged.push(item);
      } else {
        for (const tagId of nonTodayTagIds) {
          byTag.get(tagId)!.push(item);
        }
      }
    }

    const groups: ArrangeTaskGroup[] = [];
    for (const tag of visibleTags) {
      const tagItems = byTag.get(tag.id);
      if (tagItems && tagItems.length > 0) {
        groups.push({
          key: `tag:${tag.id}`,
          label: tag.title,
          color: tag.color || tag.theme?.primary || null,
          items: tagItems,
        });
      }
    }
    if (untagged.length > 0) {
      groups.push({
        key: 'tag:none',
        label: 'No Tag',
        color: null,
        items: untagged,
      });
    }
    return groups;
  }

  // mode === 'lists' (Projects)
  const byProject = new Map<string, ArrangeTaskItem[]>();
  const noProject: ArrangeTaskItem[] = [];
  for (const project of projects) {
    byProject.set(project.id, []);
  }
  for (const item of items) {
    const pid = item.task.projectId;
    if (pid && byProject.has(pid)) {
      byProject.get(pid)!.push(item);
    } else if (pid) {
      byProject.set(pid, [item]);
    } else {
      noProject.push(item);
    }
  }

  const groups: ArrangeTaskGroup[] = [];
  for (const project of projects) {
    const projectItems = byProject.get(project.id);
    if (projectItems && projectItems.length > 0) {
      groups.push({
        key: `list:${project.id}`,
        label: project.title,
        color: project.theme?.primary || null,
        items: projectItems,
      });
    }
  }
  // Include any remaining projects not in the ordered list
  for (const [pid, projectItems] of byProject.entries()) {
    if (!projectMap.has(pid) && projectItems.length > 0) {
      groups.push({
        key: `list:${pid}`,
        label: pid,
        color: null,
        items: projectItems,
      });
    }
  }
  if (noProject.length > 0) {
    groups.push({
      key: 'list:none',
      label: 'No List',
      color: null,
      items: noProject,
    });
  }
  return groups;
};
