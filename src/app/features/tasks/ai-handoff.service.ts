import { computed, inject, Injectable, signal } from '@angular/core';
import { TagService } from '../tag/tag.service';
import { TaskService } from './task.service';
import { TaskCopy } from './task.model';

export const AI_WAITING_STORAGE_KEY = 'sp_tt_ai_waiting_task_ids';
const LEGACY_AI_WAITING_TAG_TITLE = 'ai-waiting';

const readStoredAiWaitingIds = (tagService: TagService | null): Set<string> => {
  try {
    const raw = localStorage.getItem(AI_WAITING_STORAGE_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((id): id is string => typeof id === 'string'));
      }
      return new Set<string>();
    }
  } catch {
    return new Set<string>();
  }

  // One-time import from legacy `ai-waiting` tag so existing handoffs survive tag deletion.
  const legacyTag = tagService
    ?.tags()
    .find((tag) => tag.title.trim().toLowerCase() === LEGACY_AI_WAITING_TAG_TITLE);
  const seeded = new Set<string>(legacyTag?.taskIds ?? []);
  writeStoredAiWaitingIds(seeded);
  return seeded;
};

const writeStoredAiWaitingIds = (ids: ReadonlySet<string>): void => {
  try {
    localStorage.setItem(AI_WAITING_STORAGE_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // Ignore storage errors in restricted environments
  }
};

/**
 * Tracks tasks handed off to an AI workflow independently of user tags so
 * renaming or deleting tags (such as `ai job` or `ai-waiting`) never clears
 * the Waiting on AI state on Inbox, Today, Projects, Planner, Calendar, or Matrix.
 */
@Injectable({
  providedIn: 'root',
})
export class AiHandoffService {
  private readonly _tagService = inject(TagService, { optional: true });
  private readonly _taskService = inject(TaskService);

  readonly aiWaitingTaskIds = signal<ReadonlySet<string>>(
    readStoredAiWaitingIds(this._tagService),
  );

  readonly aiWaitingCount = computed(() => this.aiWaitingTaskIds().size);

  isWaitingOnAi(task: Readonly<TaskCopy> | null | undefined): boolean {
    if (!task) return false;
    return this.aiWaitingTaskIds().has(task.id);
  }

  toggleAiWaiting(task: Readonly<TaskCopy>): void {
    const currentlyWaiting = this.aiWaitingTaskIds().has(task.id);
    const next = new Set(this.aiWaitingTaskIds());

    if (currentlyWaiting) {
      next.delete(task.id);
    } else {
      next.add(task.id);
      if (this._taskService.currentTaskId() === task.id) {
        this._taskService.pauseCurrent();
      }
    }

    this.aiWaitingTaskIds.set(next);
    writeStoredAiWaitingIds(next);
  }

  reloadFromStorage(): void {
    this.aiWaitingTaskIds.set(readStoredAiWaitingIds(this._tagService));
  }
}
