import { ObsidianVaultEntry } from '../../../../electron/shared-with-frontend/obsidian-vault.model';

export interface TextEditResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export interface ParsedFrontmatter {
  body: string;
  tags: string[];
  aliases: string[];
}

export interface OutlineHeading {
  level: number;
  text: string;
  lineIndex: number;
}

export const WIKILINK_URI_PREFIX = 'obsidian-wikilink://';

export const extractNoteTitle = (content: string, fallback: string): string => {
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) {
    return fallback;
  }
  const cleaned = firstLine.replace(/^#+\s*/, '').trim();
  return cleaned || fallback;
};

export const extractNoteSnippet = (content: string): string => {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length <= 1) {
    return '';
  }
  return lines[1].replace(/^[-*#>\s]+/, '').slice(0, 90);
};

export const parseFrontmatter = (content: string): ParsedFrontmatter => {
  if (!content.startsWith('---')) {
    return { body: content, tags: [], aliases: [] };
  }
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { body: content, tags: [], aliases: [] };
  }

  const yaml = match[1];
  const body = content.slice(match[0].length);
  const tags: string[] = [];
  const aliases: string[] = [];

  const parseListField = (fieldName: string, target: string[]): void => {
    const inlineMatch = yaml.match(new RegExp(`^${fieldName}:\\s*\\[(.*?)\\]`, 'm'));
    if (inlineMatch) {
      inlineMatch[1]
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)
        .forEach((v) => target.push(v));
      return;
    }

    const blockMatch = yaml.match(
      new RegExp(`^${fieldName}:\\s*\\r?\\n((?:\\s+-\\s+.+\\r?\\n?)+)`, 'm'),
    );
    if (blockMatch) {
      blockMatch[1]
        .split(/\r?\n/)
        .map((line) =>
          line
            .replace(/^\s*-\s*/, '')
            .trim()
            .replace(/^['"]|['"]$/g, ''),
        )
        .filter(Boolean)
        .forEach((v) => target.push(v));
      return;
    }

    const singleMatch = yaml.match(new RegExp(`^${fieldName}:\\s*([^\\r\\n\\[]+)`, 'm'));
    if (singleMatch) {
      singleMatch[1]
        .split(/[\s,]+/)
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)
        .forEach((v) => target.push(v));
    }
  };

  parseListField('tags', tags);
  parseListField('aliases', aliases);

  return { body, tags, aliases };
};

export const preprocessObsidianWikilinks = (markdown: string): string =>
  markdown.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, rawTarget, rawAlias) => {
    const target = String(rawTarget).trim();
    const label = rawAlias ? String(rawAlias).trim() : target;
    return `[${label}](${WIKILINK_URI_PREFIX}${encodeURIComponent(target)})`;
  });

export const resolveObsidianWikilink = (
  entries: readonly ObsidianVaultEntry[],
  target: string,
): string | null => {
  const clean = target.split('#')[0].trim().replace(/\.md$/i, '').toLowerCase();
  if (!clean) {
    return null;
  }

  const allFiles: ObsidianVaultEntry[] = [];
  const collect = (list: readonly ObsidianVaultEntry[]): void => {
    for (const entry of list) {
      if (entry.isDirectory) {
        if (entry.children) {
          collect(entry.children);
        }
      } else {
        allFiles.push(entry);
      }
    }
  };
  collect(entries);

  const exactRel = allFiles.find(
    (f) => f.relativePath.replace(/\.md$/i, '').toLowerCase() === clean,
  );
  if (exactRel) {
    return exactRel.relativePath;
  }

  const byBasename = allFiles.find(
    (f) => f.name.replace(/\.md$/i, '').toLowerCase() === clean,
  );
  return byBasename ? byBasename.relativePath : null;
};

export const extractOutline = (markdown: string): OutlineHeading[] => {
  const headings: OutlineHeading[] = [];
  const lines = markdown.split(/\r?\n/);
  let inCodeFence = false;

  lines.forEach((line, idx) => {
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      return;
    }
    if (inCodeFence) {
      return;
    }
    const match = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (match) {
      headings.push({
        level: match[1].length,
        text: match[2].trim(),
        lineIndex: idx,
      });
    }
  });

  return headings;
};

export const toggleCheckboxAtIndex = (
  markdown: string,
  checkboxIndex: number,
): string => {
  let currentIdx = 0;
  return markdown.replace(/^(\s*[-*+]\s+\[)([ xX])(\])/gm, (full, pre, mark, post) => {
    if (currentIdx++ === checkboxIndex) {
      const nextMark = mark === ' ' ? 'x' : ' ';
      return `${pre}${nextMark}${post}`;
    }
    return full;
  });
};

export const wrapSelection = (
  text: string,
  start: number,
  end: number,
  prefix: string,
  suffix: string = prefix,
  placeholder: string = '',
): TextEditResult => {
  const selected = text.slice(start, end);
  const inner = selected || placeholder;
  const next = text.slice(0, start) + prefix + inner + suffix + text.slice(end);
  const cursorStart = start + prefix.length;
  return {
    text: next,
    selectionStart: cursorStart,
    selectionEnd: cursorStart + inner.length,
  };
};

export const applyLinePrefix = (
  text: string,
  start: number,
  end: number,
  prefix: string,
  stripPattern?: RegExp,
): TextEditResult => {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nextNewline = text.indexOf('\n', end);
  const lineEnd = nextNewline === -1 ? text.length : nextNewline;
  const block = text.slice(lineStart, lineEnd);
  const lines = block.split('\n');

  const transformed = lines
    .map((line, i) => {
      const cleaned = stripPattern ? line.replace(stripPattern, '') : line;
      const effectivePrefix = prefix === '1. ' ? `${i + 1}. ` : prefix;
      return effectivePrefix + cleaned;
    })
    .join('\n');

  const next = text.slice(0, lineStart) + transformed + text.slice(lineEnd);
  return {
    text: next,
    selectionStart: lineStart,
    selectionEnd: lineStart + transformed.length,
  };
};

export const indentSelectedLines = (
  text: string,
  start: number,
  end: number,
  outdent: boolean,
): TextEditResult => {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nextNewline = text.indexOf('\n', end);
  const lineEnd = nextNewline === -1 ? text.length : nextNewline;
  const block = text.slice(lineStart, lineEnd);

  const transformed = block
    .split('\n')
    .map((line) => (outdent ? line.replace(/^( {1,2}|\t)/, '') : `  ${line}`))
    .join('\n');

  const next = text.slice(0, lineStart) + transformed + text.slice(lineEnd);
  return {
    text: next,
    selectionStart: lineStart,
    selectionEnd: lineStart + transformed.length,
  };
};

export const continueListOnEnter = (
  text: string,
  cursorPos: number,
): TextEditResult | null => {
  const lineStart = text.lastIndexOf('\n', cursorPos - 1) + 1;
  const lineBeforeCursor = text.slice(lineStart, cursorPos);

  const taskMatch = lineBeforeCursor.match(/^(\s*[-*+]\s+\[[ xX]\]\s+)(.*)$/);
  if (taskMatch) {
    if (!taskMatch[2].trim()) {
      const next = text.slice(0, lineStart) + text.slice(cursorPos);
      return { text: next, selectionStart: lineStart, selectionEnd: lineStart };
    }
    const insert = `\n${taskMatch[1].replace(/\[[xX]\]/, '[ ]')}`;
    const next = text.slice(0, cursorPos) + insert + text.slice(cursorPos);
    const pos = cursorPos + insert.length;
    return { text: next, selectionStart: pos, selectionEnd: pos };
  }

  const bulletMatch = lineBeforeCursor.match(/^(\s*[-*+]\s+)(.*)$/);
  if (bulletMatch) {
    if (!bulletMatch[2].trim()) {
      const next = text.slice(0, lineStart) + text.slice(cursorPos);
      return { text: next, selectionStart: lineStart, selectionEnd: lineStart };
    }
    const insert = `\n${bulletMatch[1]}`;
    const next = text.slice(0, cursorPos) + insert + text.slice(cursorPos);
    const pos = cursorPos + insert.length;
    return { text: next, selectionStart: pos, selectionEnd: pos };
  }

  const numMatch = lineBeforeCursor.match(/^(\s*)(\d+)(\.\s+)(.*)$/);
  if (numMatch) {
    if (!numMatch[4].trim()) {
      const next = text.slice(0, lineStart) + text.slice(cursorPos);
      return { text: next, selectionStart: lineStart, selectionEnd: lineStart };
    }
    const nextNum = Number(numMatch[2]) + 1;
    const insert = `\n${numMatch[1]}${nextNum}${numMatch[3]}`;
    const next = text.slice(0, cursorPos) + insert + text.slice(cursorPos);
    const pos = cursorPos + insert.length;
    return { text: next, selectionStart: pos, selectionEnd: pos };
  }

  return null;
};

export const collectAllFolderPaths = (
  entries: readonly ObsidianVaultEntry[],
): string[] => {
  const paths: string[] = [];
  const visit = (list: readonly ObsidianVaultEntry[]): void => {
    for (const entry of list) {
      if (entry.isDirectory) {
        paths.push(entry.relativePath);
        if (entry.children) {
          visit(entry.children);
        }
      }
    }
  };
  visit(entries);
  return paths;
};
