export type CommandPaletteCategory = 'all' | 'tasks' | 'navigation' | 'actions';

export type CommandPaletteItemCategory = Exclude<CommandPaletteCategory, 'all'>;

export type CommandPaletteMode =
  | { type: 'root' }
  | { type: 'task-actions'; taskId: string }
  | { type: 'task-move-project'; taskId: string }
  | { type: 'task-edit-tags'; taskId: string };

export interface CommandPaletteItem {
  id: string;
  category: CommandPaletteItemCategory;
  title: string;
  subtitle?: string;
  icon: string;
  iconColor?: string;
  shortcut?: string | null;
  keywords?: string[];
  isDone?: boolean;
  taskId?: string;
  keepOpen?: boolean;
  action: () => void | Promise<void>;
  secondaryAction?: () => void | Promise<void>;
  drillDown?: () => void;
}

export const COMMAND_PALETTE_CATEGORIES: readonly CommandPaletteCategory[] = [
  'all',
  'tasks',
  'navigation',
  'actions',
] as const;
