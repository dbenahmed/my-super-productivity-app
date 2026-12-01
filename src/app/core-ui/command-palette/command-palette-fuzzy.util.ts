import {
  CommandPaletteCategory,
  CommandPaletteItem,
  CommandPaletteItemCategory,
} from './command-palette.model';

const DEFAULT_MAX_RESULTS = 40;
const EMPTY_ALL_CATEGORY_LIMIT = 8;

const isWordBoundary = (text: string, index: number): boolean => {
  if (index === 0) {
    return true;
  }
  const prev = text[index - 1];
  return prev === ' ' || prev === '-' || prev === '_' || prev === '/' || prev === ':';
};

/**
 * Scores how well `query` matches `text`. Returns 0 when there is no match.
 * Prefers exact > prefix > word-boundary prefix > substring > fuzzy subsequence.
 */
export const scoreTextMatch = (text: string, query: string): number => {
  if (!text || !query) {
    return 0;
  }
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();

  if (lowerText === lowerQuery) {
    return 1000;
  }
  if (lowerText.startsWith(lowerQuery)) {
    return 850 + Math.min(50, Math.round((lowerQuery.length / lowerText.length) * 50));
  }

  const substrIdx = lowerText.indexOf(lowerQuery);
  if (substrIdx !== -1) {
    const boundaryBonus = isWordBoundary(lowerText, substrIdx) ? 150 : 0;
    const positionBonus = Math.max(0, 60 - substrIdx);
    return 550 + boundaryBonus + positionBonus;
  }

  // Subsequence fuzzy match (e.g. "fmo" -> "Focus Mode")
  let qIdx = 0;
  let score = 0;
  let consecutive = 0;
  for (let i = 0; i < lowerText.length && qIdx < lowerQuery.length; i++) {
    if (lowerText[i] === lowerQuery[qIdx]) {
      consecutive += 1;
      const consecutiveBonus = consecutive * 8;
      score += 15 + consecutiveBonus;
      if (isWordBoundary(lowerText, i)) {
        score += 30;
      }
      qIdx += 1;
    } else {
      consecutive = 0;
    }
  }

  if (qIdx < lowerQuery.length) {
    return 0;
  }

  // Slight preference for shorter titles when fuzzy scores tie
  return Math.max(1, 120 + score - Math.min(80, lowerText.length));
};

export const scoreCommandPaletteItem = (
  item: CommandPaletteItem,
  rawQuery: string,
): number => {
  const query = rawQuery.trim();
  if (!query) {
    return item.isDone ? 1 : 10;
  }

  const titleScore = scoreTextMatch(item.title, query);
  const subtitleScore = item.subtitle
    ? Math.round(scoreTextMatch(item.subtitle, query) * 0.55)
    : 0;

  let keywordScore = 0;
  if (item.keywords && item.keywords.length > 0) {
    for (const kw of item.keywords) {
      const s = Math.round(scoreTextMatch(kw, query) * 0.65);
      if (s > keywordScore) {
        keywordScore = s;
      }
    }
  }

  const best = Math.max(titleScore, subtitleScore, keywordScore);
  if (best === 0) {
    return 0;
  }

  // Keep undone tasks ranked ahead of completed tasks for equal matches
  return item.isDone ? Math.max(1, Math.round(best * 0.6)) : best;
};

export const filterCommandPaletteItems = (
  items: readonly CommandPaletteItem[],
  rawQuery: string,
  category: CommandPaletteCategory,
  maxResults: number = DEFAULT_MAX_RESULTS,
): CommandPaletteItem[] => {
  const query = rawQuery.trim();
  const scoped =
    category === 'all' ? items : items.filter((item) => item.category === category);

  if (!query) {
    if (category === 'all') {
      // Balanced initial preview across categories like WebStorm Search Everywhere
      const byCategory: Record<CommandPaletteItemCategory, CommandPaletteItem[]> = {
        actions: [],
        navigation: [],
        tasks: [],
      };
      for (const item of scoped) {
        if (item.isDone) {
          continue;
        }
        const bucket = byCategory[item.category];
        if (bucket.length < EMPTY_ALL_CATEGORY_LIMIT) {
          bucket.push(item);
        }
      }
      return [...byCategory.actions, ...byCategory.navigation, ...byCategory.tasks].slice(
        0,
        maxResults,
      );
    }

    const undone = scoped.filter((i) => !i.isDone);
    const done = scoped.filter((i) => i.isDone);
    return [...undone, ...done].slice(0, maxResults);
  }

  const scored: { item: CommandPaletteItem; score: number }[] = [];
  for (const item of scoped) {
    const score = scoreCommandPaletteItem(item, query);
    if (score > 0) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxResults).map((entry) => entry.item);
};

export const countMatchesByCategory = (
  items: readonly CommandPaletteItem[],
  rawQuery: string,
): Record<CommandPaletteCategory, number> => {
  const query = rawQuery.trim();
  const counts: Record<CommandPaletteCategory, number> = {
    all: 0,
    tasks: 0,
    navigation: 0,
    actions: 0,
  };

  for (const item of items) {
    const matches = !query ? !item.isDone : scoreCommandPaletteItem(item, query) > 0;
    if (matches) {
      counts[item.category] += 1;
      counts.all += 1;
    }
  }

  return counts;
};
