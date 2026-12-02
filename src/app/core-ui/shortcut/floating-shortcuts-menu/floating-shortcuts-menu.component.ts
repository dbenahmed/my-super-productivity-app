import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  HostListener,
  inject,
  signal,
} from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { TranslatePipe } from '@ngx-translate/core';
import { KeyboardConfig } from '@sp/keyboard-config';
import { IS_ELECTRON } from '../../../app.constants';
import { GlobalConfigService } from '../../../features/config/global-config.service';
import { T } from '../../../t.const';

interface CuratedShortcutDef {
  key: keyof KeyboardConfig;
  label: string;
  electronOnly?: boolean;
}

export interface ShortcutMenuItem {
  label: string;
  combo: string;
}

const CURATED_SHORTCUTS: readonly CuratedShortcutDef[] = [
  {
    key: 'globalQuickCapture',
    label: T.GCF.KEYBOARD.GLOBAL_QUICK_CAPTURE,
    electronOnly: true,
  },
  { key: 'openCommandPalette', label: T.GCF.KEYBOARD.OPEN_COMMAND_PALETTE },
  { key: 'addNewTask', label: T.GCF.KEYBOARD.ADD_NEW_TASK },
  { key: 'showSearchBar', label: T.GCF.KEYBOARD.SHOW_SEARCH_BAR },
  { key: 'goToWorkView', label: T.GCF.KEYBOARD.GO_TO_WORK_VIEW },
  { key: 'goToPlanner', label: T.GCF.KEYBOARD.GO_TO_PLANNER },
  { key: 'goToFocusMode', label: T.GCF.KEYBOARD.GO_TO_FOCUS_MODE },
  { key: 'togglePlay', label: T.GCF.KEYBOARD.TOGGLE_PLAY },
  { key: 'taskToggleDone', label: T.GCF.KEYBOARD.TASK_TOGGLE_DONE },
  { key: 'taskSchedule', label: T.GCF.KEYBOARD.TASK_SCHEDULE },
  { key: 'taskAddSubTask', label: T.GCF.KEYBOARD.TASK_ADD_SUB_TASK },
  { key: 'taskEditTags', label: T.GCF.KEYBOARD.TASK_EDIT_TAGS },
  { key: 'showHelp', label: T.GCF.KEYBOARD.SHOW_HELP },
];

@Component({
  selector: 'floating-shortcuts-menu',
  templateUrl: './floating-shortcuts-menu.component.html',
  styleUrls: ['./floating-shortcuts-menu.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
})
export class FloatingShortcutsMenuComponent {
  private _configService = inject(GlobalConfigService);
  private _matDialog = inject(MatDialog);
  private _elRef = inject(ElementRef<HTMLElement>);

  readonly T: typeof T = T;
  readonly isOpen = signal(false);

  readonly shortcuts = computed<ShortcutMenuItem[]>(() => {
    const keyboard = this._configService.cfg()?.keyboard as
      | Record<string, string | null | undefined>
      | undefined;
    if (!keyboard) {
      return [];
    }

    const items: ShortcutMenuItem[] = [];
    for (const def of CURATED_SHORTCUTS) {
      if (def.electronOnly && !IS_ELECTRON) {
        continue;
      }
      const combo = keyboard[def.key as string];
      if (combo) {
        items.push({ label: def.label, combo });
      }
    }
    return items;
  });

  toggle(): void {
    this.isOpen.update((open) => !open);
  }

  close(): void {
    this.isOpen.set(false);
  }

  async openAllShortcuts(): Promise<void> {
    this.close();
    const { DialogKeyboardShortcutsComponent } =
      await import('../dialog-keyboard-shortcuts/dialog-keyboard-shortcuts.component');
    this._matDialog.open(DialogKeyboardShortcutsComponent, { restoreFocus: true });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.isOpen()) {
      return;
    }
    const target = event.target as Node | null;
    if (target && !this._elRef.nativeElement.contains(target)) {
      this.close();
    }
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscape(event: Event): void {
    if (!this.isOpen()) {
      return;
    }
    event.stopPropagation();
    this.close();
  }
}
