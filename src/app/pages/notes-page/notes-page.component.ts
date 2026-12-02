import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  OnDestroy,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Store } from '@ngrx/store';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { MatDialog } from '@angular/material/dialog';
import {
  MatMenu,
  MatMenuContent,
  MatMenuItem,
  MatMenuTrigger,
} from '@angular/material/menu';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { MarkdownComponent } from 'ngx-markdown';
import { firstValueFrom } from 'rxjs';
import { map } from 'rxjs/operators';
import { Note } from '../../features/note/note.model';
import { NoteService } from '../../features/note/note.service';
import { selectUnarchivedProjects } from '../../features/project/store/project.selectors';
import { TaskService } from '../../features/tasks/task.service';
import { SnackService } from '../../core/snack/snack.service';
import { DialogConfirmComponent } from '../../ui/dialog-confirm/dialog-confirm.component';
import { T } from '../../t.const';
import { ObsidianVaultService } from './obsidian-vault.service';
import { ObsidianVaultEntry } from '../../../../electron/shared-with-frontend/obsidian-vault.model';
import {
  applyLinePrefix,
  collectAllFolderPaths,
  continueListOnEnter,
  extractNoteSnippet,
  extractNoteTitle,
  extractOutline,
  indentSelectedLines,
  OutlineHeading,
  ParsedFrontmatter,
  parseFrontmatter,
  preprocessObsidianWikilinks,
  resolveObsidianWikilink,
  TextEditResult,
  toggleCheckboxAtIndex,
  WIKILINK_URI_PREFIX,
  wrapSelection,
} from './notes-markdown.util';

export type NotesFilter = 'all' | 'pinned' | 'global';
export type NotesSortMode = 'modified' | 'created' | 'title';
export type EditorViewMode = 'edit' | 'split' | 'preview';

export interface FlatVaultRow {
  entry: ObsidianVaultEntry;
  depth: number;
  isExpanded: boolean;
}

export const NOTE_ACCENT_COLORS: readonly (string | null)[] = [
  null,
  '#ef5350',
  '#ffa726',
  '#66bb6a',
  '#42a5f5',
  '#ab47bc',
];

const AUTOSAVE_DEBOUNCE_MS = 350;
const MIN_PANE_WIDTH = 180;
const MAX_PANE_WIDTH = 440;

export { extractNoteSnippet, extractNoteTitle } from './notes-markdown.util';

@Component({
  selector: 'notes-page',
  templateUrl: './notes-page.component.html',
  styleUrls: ['./notes-page.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatIcon,
    MatTooltip,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    MatMenuTrigger,
    TranslatePipe,
    MarkdownComponent,
  ],
})
export class NotesPageComponent implements OnInit, OnDestroy {
  private _noteService = inject(NoteService);
  private _store = inject(Store);
  private _taskService = inject(TaskService);
  private _snackService = inject(SnackService);
  private _matDialog = inject(MatDialog);
  private _translate = inject(TranslateService);
  private _breakpointObserver = inject(BreakpointObserver);
  readonly obsidianVault = inject(ObsidianVaultService);

  readonly editorTextarea = viewChild<ElementRef<HTMLTextAreaElement>>('editorTextarea');
  readonly previewContainer = viewChild<ElementRef<HTMLElement>>('previewContainer');
  readonly appNoteMenuTrigger = viewChild<MatMenuTrigger>('appNoteMenuTrigger');
  readonly obsidianMenuTrigger = viewChild<MatMenuTrigger>('obsidianMenuTrigger');

  readonly T = T;
  readonly accentColors = NOTE_ACCENT_COLORS;

  readonly isMobile = toSignal(
    this._breakpointObserver
      .observe('(max-width: 768px)')
      .pipe(map((result) => result.matches)),
    { initialValue: typeof window !== 'undefined' && window.innerWidth <= 768 },
  );

  readonly notes = toSignal(this._noteService.notes$, { initialValue: [] as Note[] });
  readonly projects = this._store.selectSignal(selectUnarchivedProjects);

  // Layout & ergonomics
  readonly isLeftSidebarOpen = signal(true);
  readonly leftSidebarWidth = signal(260);
  readonly rightSidebarWidth = signal(270);
  readonly isOutlineOpen = signal(false);

  // App Notes state
  readonly searchQuery = signal('');
  readonly activeFilter = signal<NotesFilter>('all');
  readonly projectFilterId = signal<string>('');
  readonly sortMode = signal<NotesSortMode>('modified');
  readonly selectedNoteId = signal<string | null>(null);
  readonly draftContent = signal('');
  readonly viewMode = signal<EditorViewMode>('split');

  // Context menu state
  readonly contextMenuPos = signal<{ x: number; y: number }>({ x: 0, y: 0 });
  readonly contextNote = signal<Note | null>(null);
  readonly contextObsidianEntry = signal<ObsidianVaultEntry | null>(null);

  // Obsidian Vault state
  readonly isObsidianPanelOpen = signal(this.obsidianVault.isSupported);
  readonly obsidianSearchQuery = signal('');
  readonly expandedFolders = signal<ReadonlySet<string>>(new Set());
  readonly activeObsidianPath = signal<string | null>(null);
  readonly obsidianContent = signal('');
  readonly obsidianSavedContent = signal('');
  readonly isObsidianEditing = signal(false);
  readonly isObsidianLoadingFile = signal(false);
  readonly isObsidianSaving = signal(false);

  private _autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  private _dirtyNoteId: string | null = null;
  private _resizeCleanup: (() => void) | null = null;

  readonly projectsById = computed(() => new Map(this.projects().map((p) => [p.id, p])));

  readonly filteredNotes = computed<Note[]>(() => {
    const query = this.searchQuery().trim().toLowerCase();
    const filter = this.activeFilter();
    const projFilter = this.projectFilterId();
    const sort = this.sortMode();
    const untitled = this._translate.instant(T.F.NOTES_PAGE.UNTITLED);

    return [...this.notes()]
      .filter((note) => {
        if (filter === 'pinned' && !note.isPinnedToToday) {
          return false;
        }
        if (filter === 'global' && note.projectId !== null) {
          return false;
        }
        if (projFilter && note.projectId !== projFilter) {
          return false;
        }
        if (query && !note.content.toLowerCase().includes(query)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.isPinnedToToday !== b.isPinnedToToday) {
          return a.isPinnedToToday ? -1 : 1;
        }
        if (sort === 'title') {
          return extractNoteTitle(a.content, untitled).localeCompare(
            extractNoteTitle(b.content, untitled),
            undefined,
            { sensitivity: 'base' },
          );
        }
        if (sort === 'created') {
          return b.created - a.created;
        }
        return (b.modified || b.created) - (a.modified || a.created);
      });
  });

  readonly selectedNote = computed<Note | null>(() => {
    if (this.activeObsidianPath()) {
      return null;
    }
    const id = this.selectedNoteId();
    if (!id) {
      return null;
    }
    return this.notes().find((n) => n.id === id) ?? null;
  });

  readonly isSelectedNoteLocked = computed<boolean>(() => !!this.selectedNote()?.isLock);

  readonly activeContent = computed<string>(() =>
    this.activeObsidianPath() ? this.obsidianContent() : this.draftContent(),
  );

  readonly obsidianFrontmatter = computed<ParsedFrontmatter>(() =>
    this.activeObsidianPath()
      ? parseFrontmatter(this.obsidianContent())
      : { body: '', tags: [], aliases: [] },
  );

  readonly renderedPreviewContent = computed<string>(() => {
    if (this.activeObsidianPath()) {
      return preprocessObsidianWikilinks(this.obsidianFrontmatter().body);
    }
    return this.draftContent();
  });

  readonly outlineHeadings = computed<OutlineHeading[]>(() => {
    const source = this.activeObsidianPath()
      ? this.obsidianFrontmatter().body
      : this.draftContent();
    return extractOutline(source);
  });

  readonly wordCount = computed<number>(() => {
    const trimmed = this.activeContent().trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  });

  readonly charCount = computed<number>(() => this.activeContent().length);

  readonly isObsidianDirty = computed<boolean>(
    () =>
      !!this.activeObsidianPath() &&
      this.isObsidianEditing() &&
      this.obsidianContent() !== this.obsidianSavedContent(),
  );

  readonly vaultName = computed<string>(() => {
    const p = this.obsidianVault.vaultPath();
    if (!p) {
      return '';
    }
    const parts = p.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || p;
  });

  readonly flatVaultRows = computed<FlatVaultRow[]>(() => {
    const query = this.obsidianSearchQuery().trim().toLowerCase();
    const expanded = this.expandedFolders();
    const rows: FlatVaultRow[] = [];

    const visit = (entries: ObsidianVaultEntry[], depth: number): void => {
      for (const entry of entries) {
        if (entry.isDirectory) {
          if (query) {
            visit(entry.children ?? [], depth);
          } else {
            const isExpanded = expanded.has(entry.relativePath);
            rows.push({ entry, depth, isExpanded });
            if (isExpanded && entry.children) {
              visit(entry.children, depth + 1);
            }
          }
        } else if (
          !query ||
          entry.name.toLowerCase().includes(query) ||
          entry.relativePath.toLowerCase().includes(query)
        ) {
          rows.push({ entry, depth: query ? 0 : depth, isExpanded: false });
        }
      }
    };

    visit(this.obsidianVault.entries(), 0);
    return rows;
  });

  ngOnInit(): void {
    if (this.isMobile()) {
      this.viewMode.set('edit');
    }
    const first = this.filteredNotes()[0];
    if (first) {
      void this.selectAppNote(first);
    }
    if (this.obsidianVault.isSupported && this.obsidianVault.vaultPath()) {
      void this.obsidianVault.refresh();
    }
  }

  ngOnDestroy(): void {
    this._flushAutosave();
    this._resizeCleanup?.();
  }

  getNoteTitle(note: Note): string {
    return extractNoteTitle(
      note.content,
      this._translate.instant(T.F.NOTES_PAGE.UNTITLED),
    );
  }

  getNoteSnippet(note: Note): string {
    return extractNoteSnippet(note.content);
  }

  getProjectTitle(projectId: string | null): string | null {
    if (!projectId) {
      return null;
    }
    return this.projectsById().get(projectId)?.title ?? null;
  }

  getFileDisplayName(relativePath: string): string {
    const parts = relativePath.split('/');
    return parts[parts.length - 1] || relativePath;
  }

  async selectAppNote(note: Note): Promise<void> {
    if (!(await this._confirmDiscardObsidianChanges())) {
      return;
    }
    this._flushAutosave();
    this.activeObsidianPath.set(null);
    this.isObsidianEditing.set(false);
    this.selectedNoteId.set(note.id);
    this.draftContent.set(note.content);
    if (this.isMobile()) {
      this.isLeftSidebarOpen.set(false);
    }
  }

  async createNewNote(): Promise<void> {
    if (!(await this._confirmDiscardObsidianChanges())) {
      return;
    }
    this._flushAutosave();
    this.activeObsidianPath.set(null);
    this.isObsidianEditing.set(false);

    const existingIds = new Set(this.notes().map((n) => n.id));
    this._noteService.add(
      {
        projectId: this.projectFilterId() || null,
        isPinnedToToday: this.activeFilter() === 'pinned',
        content: '',
      },
      true,
    );

    const created = this.notes().find((n) => !existingIds.has(n.id));
    if (created) {
      this.selectedNoteId.set(created.id);
      this.draftContent.set(created.content);
      if (this.viewMode() === 'preview') {
        this.viewMode.set('edit');
      }
      if (this.isMobile()) {
        this.isLeftSidebarOpen.set(false);
      }
      setTimeout(() => this.editorTextarea()?.nativeElement.focus(), 0);
    }
  }

  duplicateNote(note: Note): void {
    const existingIds = new Set(this.notes().map((n) => n.id));
    this._noteService.add(
      {
        projectId: note.projectId,
        isPinnedToToday: false,
        content: note.content,
        backgroundColor: note.backgroundColor,
      },
      true,
    );
    const created = this.notes().find((n) => !existingIds.has(n.id));
    if (created) {
      void this.selectAppNote(created);
    }
  }

  toggleLock(note: Note): void {
    this._noteService.update(note.id, {
      isLock: !note.isLock,
      modified: Date.now(),
    });
  }

  setNoteColor(note: Note, color: string | null): void {
    this._noteService.update(note.id, {
      backgroundColor: color ?? undefined,
      modified: Date.now(),
    });
  }

  onDraftInput(value: string): void {
    if (this.activeObsidianPath()) {
      this.obsidianContent.set(value);
      return;
    }
    const note = this.selectedNote();
    if (!note || note.isLock) {
      return;
    }
    this.draftContent.set(value);
    this._dirtyNoteId = note.id;
    if (this._autosaveTimer) {
      clearTimeout(this._autosaveTimer);
    }
    this._autosaveTimer = setTimeout(() => this._flushAutosave(), AUTOSAVE_DEBOUNCE_MS);
  }

  onEditorKeyDown(ev: KeyboardEvent): void {
    const mod = ev.ctrlKey || ev.metaKey;
    const key = ev.key.toLowerCase();

    if (mod && key === 's' && !ev.shiftKey) {
      ev.preventDefault();
      if (this.activeObsidianPath() && this.isObsidianEditing()) {
        void this.saveObsidianFile();
      } else {
        this._flushAutosave();
      }
      return;
    }

    if (mod && key === 'b') {
      ev.preventDefault();
      this.applyBold();
      return;
    }

    if (mod && key === 'i') {
      ev.preventDefault();
      this.applyItalic();
      return;
    }

    if (mod && ev.shiftKey && key === 's') {
      ev.preventDefault();
      this.applyStrikethrough();
      return;
    }

    if (mod && key === 'k') {
      ev.preventDefault();
      this.insertLink();
      return;
    }

    if (ev.key === 'Tab') {
      ev.preventDefault();
      this._applyEdit((text, start, end) =>
        indentSelectedLines(text, start, end, ev.shiftKey),
      );
      return;
    }

    if (ev.key === 'Enter' && !mod && !ev.shiftKey && !ev.altKey) {
      const textarea = this.editorTextarea()?.nativeElement;
      if (textarea && textarea.selectionStart === textarea.selectionEnd) {
        const res = continueListOnEnter(this.activeContent(), textarea.selectionStart);
        if (res) {
          ev.preventDefault();
          this._commitTextEdit(res);
        }
      }
    }
  }

  // Rich Markdown formatting toolbar actions
  applyHeading(level: 1 | 2 | 3): void {
    const hashes = '#'.repeat(level) + ' ';
    this._applyEdit((text, start, end) =>
      applyLinePrefix(text, start, end, hashes, /^#{1,6}\s+/),
    );
  }

  applyBold(): void {
    this._applyEdit((text, start, end) =>
      wrapSelection(text, start, end, '**', '**', 'bold'),
    );
  }

  applyItalic(): void {
    this._applyEdit((text, start, end) =>
      wrapSelection(text, start, end, '_', '_', 'italic'),
    );
  }

  applyStrikethrough(): void {
    this._applyEdit((text, start, end) =>
      wrapSelection(text, start, end, '~~', '~~', 'strikethrough'),
    );
  }

  applyBulletList(): void {
    this._applyEdit((text, start, end) =>
      applyLinePrefix(text, start, end, '- ', /^(\s*[-*+]\s+|\s*\d+\.\s+)/),
    );
  }

  applyNumberedList(): void {
    this._applyEdit((text, start, end) =>
      applyLinePrefix(text, start, end, '1. ', /^(\s*[-*+]\s+|\s*\d+\.\s+)/),
    );
  }

  applyTaskList(): void {
    this._applyEdit((text, start, end) =>
      applyLinePrefix(text, start, end, '- [ ] ', /^(\s*[-*+]\s+(\[[ xX]\]\s+)?)/),
    );
  }

  applyQuote(): void {
    this._applyEdit((text, start, end) =>
      applyLinePrefix(text, start, end, '> ', /^>\s?/),
    );
  }

  applyInlineCode(): void {
    this._applyEdit((text, start, end) =>
      wrapSelection(text, start, end, '`', '`', 'code'),
    );
  }

  applyCodeBlock(): void {
    this._applyEdit((text, start, end) =>
      wrapSelection(text, start, end, '\n```\n', '\n```\n', 'code'),
    );
  }

  insertLink(): void {
    this._applyEdit((text, start, end) =>
      wrapSelection(text, start, end, '[', '](https://)', 'link text'),
    );
  }

  insertImage(): void {
    this._applyEdit((text, start, end) =>
      wrapSelection(text, start, end, '![', '](https://)', 'alt text'),
    );
  }

  insertTable(): void {
    const table = '\n| Column 1 | Column 2 |\n| --- | --- |\n| Value 1 | Value 2 |\n';
    this._applyEdit((text, start, end) => ({
      text: text.slice(0, start) + table + text.slice(end),
      selectionStart: start + table.length,
      selectionEnd: start + table.length,
    }));
  }

  insertDivider(): void {
    const divider = '\n\n---\n\n';
    this._applyEdit((text, start, end) => ({
      text: text.slice(0, start) + divider + text.slice(end),
      selectionStart: start + divider.length,
      selectionEnd: start + divider.length,
    }));
  }

  onPreviewClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target) {
      return;
    }

    const anchor = target.closest('a');
    if (anchor) {
      const href = anchor.getAttribute('href') || '';
      if (href.startsWith(WIKILINK_URI_PREFIX)) {
        event.preventDefault();
        const rawTarget = decodeURIComponent(href.slice(WIKILINK_URI_PREFIX.length));
        const resolved = resolveObsidianWikilink(this.obsidianVault.entries(), rawTarget);
        if (resolved) {
          void this.openObsidianFile(resolved);
        } else {
          this._snackService.open({
            type: 'WARNING',
            msg: T.F.NOTES_PAGE.OBSIDIAN.WIKILINK_NOT_FOUND,
          });
        }
        return;
      }
    }

    if (target instanceof HTMLInputElement && target.type === 'checkbox') {
      const container = this.previewContainer()?.nativeElement;
      if (!container) {
        return;
      }
      const checkboxes = Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      const index = checkboxes.indexOf(target);
      if (index === -1) {
        return;
      }

      if (this.activeObsidianPath()) {
        if (!this.isObsidianEditing()) {
          event.preventDefault();
          return;
        }
        const next = toggleCheckboxAtIndex(this.obsidianContent(), index);
        this.obsidianContent.set(next);
        return;
      }

      const note = this.selectedNote();
      if (!note || note.isLock) {
        event.preventDefault();
        return;
      }
      const next = toggleCheckboxAtIndex(this.draftContent(), index);
      this.draftContent.set(next);
      this._dirtyNoteId = note.id;
      this._flushAutosave();
    }
  }

  jumpToOutlineHeading(heading: OutlineHeading): void {
    const textarea = this.editorTextarea()?.nativeElement;
    if (textarea) {
      const lines = this.activeContent().split(/\r?\n/);
      let offset = 0;
      for (let i = 0; i < heading.lineIndex && i < lines.length; i++) {
        offset += lines[i].length + 1;
      }
      textarea.focus();
      textarea.setSelectionRange(offset, offset);
      return;
    }

    const container = this.previewContainer()?.nativeElement;
    if (container) {
      const headingEls = Array.from(container.querySelectorAll('h1, h2, h3, h4'));
      const match = headingEls.find(
        (el) => el.textContent?.trim().toLowerCase() === heading.text.toLowerCase(),
      );
      match?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  // Right-click context menus
  openAppNoteContextMenu(event: MouseEvent, note: Note): void {
    event.preventDefault();
    event.stopPropagation();
    this.contextNote.set(note);
    this.contextMenuPos.set({ x: event.clientX, y: event.clientY });
    this.appNoteMenuTrigger()?.openMenu();
  }

  openObsidianContextMenu(event: MouseEvent, entry: ObsidianVaultEntry): void {
    if (entry.isDirectory) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.contextObsidianEntry.set(entry);
    this.contextMenuPos.set({ x: event.clientX, y: event.clientY });
    this.obsidianMenuTrigger()?.openMenu();
  }

  async copyObsidianWikilink(entry: ObsidianVaultEntry): Promise<void> {
    const linkName = entry.name.replace(/\.md$/i, '');
    try {
      await navigator.clipboard.writeText(`[[${linkName}]]`);
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.F.NOTES_PAGE.COPIED,
      });
    } catch {
      // clipboard unavailable
    }
  }

  async createTaskFromObsidianEntry(entry: ObsidianVaultEntry): Promise<void> {
    try {
      const res = await this.obsidianVault.readFile(entry.relativePath);
      const title = extractNoteTitle(res.content, entry.name.replace(/\.md$/i, ''));
      this._taskService.add(title, false, { notes: res.content });
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.F.NOTES_PAGE.TASK_CREATED,
      });
    } catch (err) {
      this._snackService.open({
        type: 'ERROR',
        msg: err instanceof Error ? err.message : String(err),
      });
    }
  }

  togglePin(note: Note): void {
    this._noteService.update(note.id, {
      isPinnedToToday: !note.isPinnedToToday,
      modified: Date.now(),
    });
  }

  onProjectChange(note: Note, projectId: string): void {
    const nextProjectId = projectId || null;
    if (nextProjectId === note.projectId) {
      return;
    }
    if (nextProjectId) {
      this._noteService.moveToOtherProject(note, nextProjectId);
    } else {
      this._noteService.update(note.id, { projectId: null, modified: Date.now() });
    }
  }

  async deleteSelectedNote(note: Note): Promise<void> {
    const isConfirm = await firstValueFrom(
      this._matDialog
        .open(DialogConfirmComponent, {
          data: {
            message: T.F.NOTES_PAGE.DELETE_CONFIRM,
          },
        })
        .afterClosed(),
    );
    if (!isConfirm) {
      return;
    }

    this._clearAutosave();
    this._noteService.remove(note);
    if (this.selectedNoteId() === note.id) {
      const next = this.filteredNotes().find((n) => n.id !== note.id) ?? null;
      if (next) {
        void this.selectAppNote(next);
      } else {
        this.selectedNoteId.set(null);
        this.draftContent.set('');
      }
    }
  }

  createTaskFromNote(note?: Note): void {
    const content = note ? note.content.trim() : this.activeContent().trim();
    if (!content) {
      return;
    }
    const fallback =
      !note && this.activeObsidianPath()
        ? this.activeObsidianPath()!.replace(/\.md$/i, '')
        : this._translate.instant(T.F.NOTES_PAGE.UNTITLED);
    const title = extractNoteTitle(content, fallback);
    this._taskService.add(title, false, { notes: content });
    this._snackService.open({
      type: 'SUCCESS',
      msg: T.F.NOTES_PAGE.TASK_CREATED,
    });
  }

  async copyMarkdown(content?: string): Promise<void> {
    const text = content ?? this.activeContent();
    if (!text) {
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.F.NOTES_PAGE.COPIED,
      });
    } catch {
      // clipboard unavailable
    }
  }

  toggleLeftSidebar(): void {
    this.isLeftSidebarOpen.update((v) => !v);
  }

  toggleObsidianPanel(): void {
    this.isObsidianPanelOpen.update((v) => !v);
  }

  toggleOutline(): void {
    this.isOutlineOpen.update((v) => !v);
  }

  toggleFolder(relativePath: string): void {
    this.expandedFolders.update((prev) => {
      const next = new Set(prev);
      if (next.has(relativePath)) {
        next.delete(relativePath);
      } else {
        next.add(relativePath);
      }
      return next;
    });
  }

  expandAllFolders(): void {
    this.expandedFolders.set(
      new Set(collectAllFolderPaths(this.obsidianVault.entries())),
    );
  }

  collapseAllFolders(): void {
    this.expandedFolders.set(new Set());
  }

  async openObsidianFile(
    relativePath: string,
    openInEditMode: boolean = false,
  ): Promise<void> {
    if (
      relativePath !== this.activeObsidianPath() &&
      !(await this._confirmDiscardObsidianChanges())
    ) {
      return;
    }
    this._flushAutosave();
    this.isObsidianLoadingFile.set(true);
    this.isObsidianEditing.set(false);
    this.activeObsidianPath.set(relativePath);
    try {
      const res = await this.obsidianVault.readFile(relativePath);
      this.obsidianContent.set(res.content);
      this.obsidianSavedContent.set(res.content);
      if (openInEditMode) {
        this.isObsidianEditing.set(true);
        setTimeout(() => this.editorTextarea()?.nativeElement.focus(), 0);
      }
    } catch (err) {
      this._snackService.open({
        type: 'ERROR',
        msg: err instanceof Error ? err.message : String(err),
      });
      this.activeObsidianPath.set(null);
    } finally {
      this.isObsidianLoadingFile.set(false);
    }
  }

  toggleObsidianEditMode(): void {
    if (!this.activeObsidianPath()) {
      return;
    }
    const next = !this.isObsidianEditing();
    this.isObsidianEditing.set(next);
    if (next) {
      setTimeout(() => this.editorTextarea()?.nativeElement.focus(), 0);
    } else {
      this.obsidianContent.set(this.obsidianSavedContent());
    }
  }

  async saveObsidianFile(): Promise<void> {
    const relPath = this.activeObsidianPath();
    if (!relPath || this.isObsidianSaving()) {
      return;
    }
    this.isObsidianSaving.set(true);
    try {
      const content = this.obsidianContent();
      await this.obsidianVault.writeFile(relPath, content);
      this.obsidianSavedContent.set(content);
      this.isObsidianEditing.set(false);
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.F.NOTES_PAGE.OBSIDIAN.SAVED,
      });
    } catch (err) {
      this._snackService.open({
        type: 'ERROR',
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.isObsidianSaving.set(false);
    }
  }

  startPaneResize(side: 'left' | 'right', event: PointerEvent): void {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth =
      side === 'left' ? this.leftSidebarWidth() : this.rightSidebarWidth();

    const onMove = (e: PointerEvent): void => {
      const delta = side === 'left' ? e.clientX - startX : startX - e.clientX;
      const clamped = Math.max(
        MIN_PANE_WIDTH,
        Math.min(MAX_PANE_WIDTH, startWidth + delta),
      );
      if (side === 'left') {
        this.leftSidebarWidth.set(clamped);
      } else {
        this.rightSidebarWidth.set(clamped);
      }
    };

    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      this._resizeCleanup = null;
    };

    this._resizeCleanup?.();
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    this._resizeCleanup = onUp;
  }

  private _applyEdit(
    transform: (text: string, start: number, end: number) => TextEditResult,
  ): void {
    const textarea = this.editorTextarea()?.nativeElement;
    if (!textarea) {
      return;
    }
    const res = transform(
      this.activeContent(),
      textarea.selectionStart,
      textarea.selectionEnd,
    );
    this._commitTextEdit(res);
  }

  private _commitTextEdit(res: TextEditResult): void {
    const textarea = this.editorTextarea()?.nativeElement;
    this.onDraftInput(res.text);
    if (textarea) {
      setTimeout(() => {
        textarea.focus();
        textarea.setSelectionRange(res.selectionStart, res.selectionEnd);
      }, 0);
    }
  }

  private async _confirmDiscardObsidianChanges(): Promise<boolean> {
    if (!this.isObsidianDirty()) {
      return true;
    }
    const isConfirm = await firstValueFrom(
      this._matDialog
        .open(DialogConfirmComponent, {
          data: {
            message: T.F.NOTES_PAGE.OBSIDIAN.DISCARD_CONFIRM,
          },
        })
        .afterClosed(),
    );
    return !!isConfirm;
  }

  private _flushAutosave(): void {
    if (this._autosaveTimer) {
      clearTimeout(this._autosaveTimer);
      this._autosaveTimer = null;
    }
    const noteId = this._dirtyNoteId;
    if (!noteId) {
      return;
    }
    this._dirtyNoteId = null;
    this._noteService.update(noteId, {
      content: this.draftContent(),
      modified: Date.now(),
    });
  }

  private _clearAutosave(): void {
    if (this._autosaveTimer) {
      clearTimeout(this._autosaveTimer);
      this._autosaveTimer = null;
    }
    this._dirtyNoteId = null;
  }
}
