import { Signal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject } from 'rxjs';
import { Note } from '../../features/note/note.model';
import { NoteService } from '../../features/note/note.service';
import { TaskService } from '../../features/tasks/task.service';
import { SnackService } from '../../core/snack/snack.service';
import { Project } from '../../features/project/project.model';
import { ObsidianVaultEntry } from '../../../../electron/shared-with-frontend/obsidian-vault.model';
import { NotesPageComponent } from './notes-page.component';
import { ObsidianVaultService } from './obsidian-vault.service';
import {
  applyLinePrefix,
  continueListOnEnter,
  extractNoteSnippet,
  extractNoteTitle,
  extractOutline,
  indentSelectedLines,
  parseFrontmatter,
  preprocessObsidianWikilinks,
  resolveObsidianWikilink,
  toggleCheckboxAtIndex,
  wrapSelection,
} from './notes-markdown.util';

describe('NotesPageComponent & Markdown Utilities', () => {
  let notes$: BehaviorSubject<Note[]>;
  let noteServiceSpy: jasmine.SpyObj<NoteService>;
  let taskServiceSpy: jasmine.SpyObj<TaskService>;
  let snackServiceSpy: jasmine.SpyObj<SnackService>;
  let obsidianVaultMock: {
    isSupported: boolean;
    vaultPath: ReturnType<typeof signal<string | null>>;
    entries: ReturnType<typeof signal<ObsidianVaultEntry[]>>;
    recentFiles: ReturnType<typeof signal<string[]>>;
    isLoading: ReturnType<typeof signal<boolean>>;
    error: ReturnType<typeof signal<string | null>>;
    refresh: jasmine.Spy;
    pickVault: jasmine.Spy;
    clearVault: jasmine.Spy;
    readFile: jasmine.Spy;
    writeFile: jasmine.Spy;
    openInObsidian: jasmine.Spy;
    revealInExplorer: jasmine.Spy;
  };

  const note1: Note = {
    id: 'n1',
    projectId: null,
    isPinnedToToday: true,
    content: '# Sprint Plan\nShip notes page',
    created: 100,
    modified: 200,
  };

  const note2: Note = {
    id: 'n2',
    projectId: 'p1',
    isPinnedToToday: false,
    content: 'Meeting notes\nDiscuss roadmap',
    created: 150,
    modified: 300,
  };

  const setup = (
    initialNotes: Note[] = [note1, note2],
    vaultEntries: ObsidianVaultEntry[] = [],
  ): NotesPageComponent => {
    notes$ = new BehaviorSubject<Note[]>(initialNotes);
    noteServiceSpy = jasmine.createSpyObj<NoteService>(
      'NoteService',
      ['add', 'update', 'remove', 'moveToOtherProject'],
      { notes$ },
    );
    taskServiceSpy = jasmine.createSpyObj<TaskService>('TaskService', ['add']);
    snackServiceSpy = jasmine.createSpyObj<SnackService>('SnackService', ['open']);
    obsidianVaultMock = {
      isSupported: true,
      vaultPath: signal<string | null>('/Users/me/Vault'),
      entries: signal<ObsidianVaultEntry[]>(vaultEntries),
      recentFiles: signal<string[]>([]),
      isLoading: signal(false),
      error: signal<string | null>(null),
      refresh: jasmine.createSpy('refresh').and.resolveTo(),
      pickVault: jasmine.createSpy('pickVault').and.resolveTo(null),
      clearVault: jasmine.createSpy('clearVault'),
      readFile: jasmine.createSpy('readFile').and.resolveTo({
        content:
          '---\ntags: [work, planning]\naliases: [Sprint]\n---\n# Daily\nSee [[Plan]]',
        modifiedMs: 1,
      }),
      writeFile: jasmine.createSpy('writeFile').and.resolveTo({ modifiedMs: 2 }),
      openInObsidian: jasmine.createSpy('openInObsidian').and.resolveTo(),
      revealInExplorer: jasmine.createSpy('revealInExplorer').and.resolveTo(),
    };

    const projectsSig = signal<Project[]>([{ id: 'p1', title: 'Work' } as Project]);
    const mockStore = {
      selectSignal: <K>(): Signal<K> => projectsSig as unknown as Signal<K>,
    };

    TestBed.configureTestingModule({
      providers: [
        { provide: NoteService, useValue: noteServiceSpy },
        { provide: Store, useValue: mockStore },
        { provide: TaskService, useValue: taskServiceSpy },
        { provide: SnackService, useValue: snackServiceSpy },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        { provide: TranslateService, useValue: { instant: (k: string) => k } },
        { provide: ObsidianVaultService, useValue: obsidianVaultMock },
      ],
    });

    return TestBed.runInInjectionContext(() => new NotesPageComponent());
  };

  it('should extract note titles, snippets, outline headings, and parse frontmatter', () => {
    expect(extractNoteTitle('# My Heading\nBody', 'Untitled')).toBe('My Heading');
    expect(extractNoteTitle('   \n  ', 'Untitled')).toBe('Untitled');
    expect(extractNoteSnippet('# Title\n- Second line')).toBe('Second line');

    const fm = parseFrontmatter(
      '---\ntags: [alpha, beta]\naliases: [One]\n---\n# H1\n## H2',
    );
    expect(fm.tags).toEqual(['alpha', 'beta']);
    expect(fm.aliases).toEqual(['One']);
    expect(fm.body).toBe('# H1\n## H2');

    expect(extractOutline('# Top\n```\n# Ignored\n```\n## Sub')).toEqual([
      { level: 1, text: 'Top', lineIndex: 0 },
      { level: 2, text: 'Sub', lineIndex: 4 },
    ]);
  });

  it('should preprocess and resolve Obsidian wikilinks', () => {
    const md = preprocessObsidianWikilinks('Link to [[Plan]] and [[Docs/Spec|The Spec]]');
    expect(md).toContain('[Plan](obsidian-wikilink://Plan)');
    expect(md).toContain('[The Spec](obsidian-wikilink://Docs%2FSpec)');

    const entries: ObsidianVaultEntry[] = [
      {
        name: 'Projects',
        relativePath: 'Projects',
        isDirectory: true,
        children: [
          { name: 'Plan.md', relativePath: 'Projects/Plan.md', isDirectory: false },
        ],
      },
    ];
    expect(resolveObsidianWikilink(entries, 'Plan')).toBe('Projects/Plan.md');
    expect(resolveObsidianWikilink(entries, 'Missing')).toBeNull();
  });

  it('should toggle checkboxes, wrap formatting, indent, and continue lists on Enter', () => {
    expect(toggleCheckboxAtIndex('- [ ] One\n- [x] Two', 0)).toBe('- [x] One\n- [x] Two');
    expect(toggleCheckboxAtIndex('- [ ] One\n- [x] Two', 1)).toBe('- [ ] One\n- [ ] Two');

    expect(wrapSelection('hello', 0, 5, '**').text).toBe('**hello**');
    expect(applyLinePrefix('item', 0, 4, '- ').text).toBe('- item');
    expect(indentSelectedLines('a\nb', 0, 3, false).text).toBe('  a\n  b');
    expect(indentSelectedLines('  a\n  b', 0, 7, true).text).toBe('a\nb');

    const nextTask = continueListOnEnter('- [ ] First', 11);
    expect(nextTask?.text).toBe('- [ ] First\n- [ ] ');

    const nextNum = continueListOnEnter('1. First', 8);
    expect(nextNum?.text).toBe('1. First\n2. ');
  });

  it('should sort, filter by pinned/global/project/search, and toggle lock/color', () => {
    const component = setup();
    expect(component.filteredNotes().map((n) => n.id)).toEqual(['n1', 'n2']);

    component.projectFilterId.set('p1');
    expect(component.filteredNotes().map((n) => n.id)).toEqual(['n2']);

    component.projectFilterId.set('');
    component.activeFilter.set('pinned');
    expect(component.filteredNotes().map((n) => n.id)).toEqual(['n1']);

    component.toggleLock(note1);
    expect(noteServiceSpy.update).toHaveBeenCalledWith(
      'n1',
      jasmine.objectContaining({ isLock: true }),
    );

    component.setNoteColor(note1, '#42a5f5');
    expect(noteServiceSpy.update).toHaveBeenCalledWith(
      'n1',
      jasmine.objectContaining({ backgroundColor: '#42a5f5' }),
    );
  });

  it('should open Obsidian file read-only with frontmatter chips and support edit + save', async () => {
    const component = setup(
      [note1],
      [{ name: 'Daily.md', relativePath: 'Daily.md', isDirectory: false }],
    );

    await component.openObsidianFile('Daily.md');
    expect(component.activeObsidianPath()).toBe('Daily.md');
    expect(component.isObsidianEditing()).toBe(false);
    expect(component.obsidianFrontmatter().tags).toEqual(['work', 'planning']);
    expect(component.renderedPreviewContent()).toContain(
      '[Plan](obsidian-wikilink://Plan)',
    );

    component.toggleObsidianEditMode();
    expect(component.isObsidianEditing()).toBe(true);

    component.onDraftInput('# Daily\nUpdated');
    expect(component.isObsidianDirty()).toBe(true);

    await component.saveObsidianFile();
    expect(obsidianVaultMock.writeFile).toHaveBeenCalledWith(
      'Daily.md',
      '# Daily\nUpdated',
    );
    expect(component.isObsidianEditing()).toBe(false);
  });

  it('should expand and collapse all vault folders and create task from note', async () => {
    const component = setup(
      [note1],
      [
        {
          name: 'Projects',
          relativePath: 'Projects',
          isDirectory: true,
          children: [
            { name: 'Plan.md', relativePath: 'Projects/Plan.md', isDirectory: false },
          ],
        },
      ],
    );

    component.expandAllFolders();
    expect(component.flatVaultRows().map((r) => r.entry.relativePath)).toEqual([
      'Projects',
      'Projects/Plan.md',
    ]);

    component.collapseAllFolders();
    expect(component.flatVaultRows().map((r) => r.entry.relativePath)).toEqual([
      'Projects',
    ]);

    await component.selectAppNote(note1);
    component.createTaskFromNote();
    expect(taskServiceSpy.add).toHaveBeenCalledWith('Sprint Plan', false, {
      notes: note1.content,
    });
  });
});
