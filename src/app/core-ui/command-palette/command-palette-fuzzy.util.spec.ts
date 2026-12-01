import {
  countMatchesByCategory,
  filterCommandPaletteItems,
  scoreCommandPaletteItem,
  scoreTextMatch,
} from './command-palette-fuzzy.util';
import { CommandPaletteItem } from './command-palette.model';

const makeItem = (
  overrides: Partial<CommandPaletteItem> &
    Pick<CommandPaletteItem, 'id' | 'category' | 'title'>,
): CommandPaletteItem => ({
  icon: 'bolt',
  action: () => {},
  ...overrides,
});

describe('command-palette-fuzzy.util', () => {
  describe('scoreTextMatch', () => {
    it('ranks exact > prefix > word-boundary > substring > fuzzy subsequence', () => {
      const exact = scoreTextMatch('Settings', 'settings');
      const prefix = scoreTextMatch('Settings Page', 'settings');
      const boundary = scoreTextMatch('Open Settings', 'settings');
      const substring = scoreTextMatch('Resettings', 'settings');
      const fuzzy = scoreTextMatch('Set up things', 'settings');

      expect(exact).toBeGreaterThan(prefix);
      expect(prefix).toBeGreaterThan(boundary);
      expect(boundary).toBeGreaterThan(substring);
      expect(substring).toBeGreaterThan(fuzzy);
      expect(fuzzy).toBeGreaterThan(0);
    });

    it('returns 0 when query does not match', () => {
      expect(scoreTextMatch('Today', 'xyz')).toBe(0);
    });

    it('matches fuzzy acronyms across word boundaries', () => {
      expect(scoreTextMatch('Enter focus mode', 'efm')).toBeGreaterThan(0);
    });
  });

  describe('scoreCommandPaletteItem', () => {
    it('matches keywords and subtitles when title does not match', () => {
      const item = makeItem({
        id: 'dark-mode',
        category: 'actions',
        title: 'Toggle dark / light mode',
        keywords: ['theme', 'appearance'],
      });

      expect(scoreCommandPaletteItem(item, 'theme')).toBeGreaterThan(0);
    });

    it('ranks undone tasks above done tasks for identical titles', () => {
      const undone = makeItem({
        id: 't1',
        category: 'tasks',
        title: 'Write report',
        isDone: false,
      });
      const done = makeItem({
        id: 't2',
        category: 'tasks',
        title: 'Write report',
        isDone: true,
      });

      expect(scoreCommandPaletteItem(undone, 'write')).toBeGreaterThan(
        scoreCommandPaletteItem(done, 'write'),
      );
    });
  });

  describe('filterCommandPaletteItems', () => {
    const items: CommandPaletteItem[] = [
      makeItem({ id: 'a1', category: 'actions', title: 'Enter focus mode' }),
      makeItem({ id: 'n1', category: 'navigation', title: 'Planner' }),
      makeItem({ id: 't1', category: 'tasks', title: 'Plan Q4 roadmap' }),
      makeItem({
        id: 't2',
        category: 'tasks',
        title: 'Plan Q3 retro',
        isDone: true,
      }),
    ];

    it('filters by selected category', () => {
      const results = filterCommandPaletteItems(items, 'plan', 'navigation');
      expect(results.map((r) => r.id)).toEqual(['n1']);
    });

    it('searches across all categories in "all" mode', () => {
      const results = filterCommandPaletteItems(items, 'plan', 'all');
      expect(results.map((r) => r.id)).toEqual(['n1', 't1', 't2']);
    });

    it('omits done tasks from initial empty-query "all" preview', () => {
      const results = filterCommandPaletteItems(items, '', 'all');
      expect(results.map((r) => r.id)).toEqual(['a1', 'n1', 't1']);
    });
  });

  describe('countMatchesByCategory', () => {
    it('counts matches per category for a query', () => {
      const items: CommandPaletteItem[] = [
        makeItem({ id: 'a1', category: 'actions', title: 'Sync now' }),
        makeItem({ id: 'n1', category: 'navigation', title: 'Settings' }),
        makeItem({ id: 't1', category: 'tasks', title: 'Sync database' }),
      ];

      expect(countMatchesByCategory(items, 'sync')).toEqual({
        all: 2,
        tasks: 1,
        navigation: 0,
        actions: 1,
      });
    });
  });
});
