import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatIcon } from '@angular/material/icon';
import { TaskService } from '../task.service';
import { parseTimeSpentChanges } from '../short-syntax';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';

@Component({
  selector: 'quick-add-bar',
  standalone: true,
  imports: [FormsModule, MatIcon, MsToStringPipe],
  template: `
    <form
      class="tt-quick-add"
      (ngSubmit)="submit()"
    >
      <mat-icon
        class="tt-quick-add__icon"
        aria-hidden="true"
        >add</mat-icon
      >
      <input
        class="tt-quick-add__input"
        type="text"
        name="quickAddTitle"
        autocomplete="off"
        placeholder="Add task... (e.g. Review PR ~15m, Draft spec ~1h)"
        [ngModel]="draft()"
        (ngModelChange)="draft.set($event)"
        (keydown.escape)="clear($event)"
        data-testid="quick-add-input"
      />
      @if (detectedEstimateMs(); as estMs) {
        <span
          class="tt-quick-add__est-chip tabular-nums"
          title="Detected time estimate"
        >
          {{ estMs | msToString }}
        </span>
      }
      @if (draft().trim()) {
        <button
          type="submit"
          class="tt-quick-add__submit"
          aria-label="Add task"
        >
          Add
        </button>
      }
    </form>
  `,
  styles: [
    `
      :host {
        display: block;
        margin-bottom: var(--tt-space-3);
      }

      .tt-quick-add {
        display: flex;
        align-items: center;
        gap: var(--tt-space-2);
        min-height: var(--tt-row-height);
        padding: 0 var(--tt-space-3);
        background: var(--tt-bg-surface);
        border: 1px solid var(--tt-border);
        border-radius: var(--tt-radius);
        transition:
          border-color var(--transition-duration-xs) ease,
          background-color var(--transition-duration-xs) ease;

        &:focus-within {
          background: var(--tt-bg-main);
          border-color: var(--tt-accent);
        }
      }

      .tt-quick-add__icon {
        font-size: 18px;
        width: 18px;
        height: 18px;
        color: var(--tt-accent);
        flex-shrink: 0;
      }

      .tt-quick-add__input {
        flex: 1;
        min-width: 0;
        height: 36px;
        border: none;
        outline: none;
        background: transparent;
        color: var(--tt-text-primary);
        font-family: inherit;
        font-size: var(--tt-font-title);

        &::placeholder {
          color: var(--tt-text-muted);
        }
      }

      .tt-quick-add__est-chip {
        flex-shrink: 0;
        padding: 2px 7px;
        border-radius: var(--tt-radius-pill);
        background: var(--tt-accent-soft);
        color: var(--tt-accent);
        font-size: var(--tt-font-xs);
        font-weight: var(--font-weight-semibold);
      }

      .tt-quick-add__submit {
        flex-shrink: 0;
        padding: 4px 10px;
        border: none;
        border-radius: var(--tt-radius-sm);
        background: var(--tt-accent);
        color: var(--tt-accent-contrast);
        font-family: inherit;
        font-size: var(--tt-font-meta);
        font-weight: var(--font-weight-medium);
        cursor: pointer;

        &:hover {
          background: var(--tt-accent-hover);
        }
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuickAddBarComponent {
  private readonly _taskService = inject(TaskService);

  readonly draft = signal('');

  readonly detectedEstimateMs = computed(() => {
    const raw = this.draft().trim();
    if (!raw) return 0;
    const parsed = parseTimeSpentChanges({ title: raw });
    return parsed.timeEstimate ?? 0;
  });

  submit(): void {
    const raw = this.draft().trim();
    if (!raw) return;

    const parsed = parseTimeSpentChanges({ title: raw });
    const title = parsed.title?.trim() || raw;
    const additional =
      parsed.timeEstimate && parsed.timeEstimate > 0
        ? { timeEstimate: parsed.timeEstimate }
        : {};

    this._taskService.add(title, false, additional);
    this.draft.set('');
  }

  clear(ev: Event): void {
    if (this.draft()) {
      ev.stopPropagation();
      this.draft.set('');
    }
  }
}
