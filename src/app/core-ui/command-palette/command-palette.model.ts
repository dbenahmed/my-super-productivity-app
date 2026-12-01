export type CommandPaletteCategory = 'all' | 'tasks' | 'navigation' | 'actions';

export type CommandPaletteItemCategory = Exclude<CommandPaletteCategory, 'all'>;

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
  action: () => void | Promise<void>;
  secondaryAction?: () => void | Promise<void>;
}

export const COMMAND_PALETTE_CATEGORIES: readonly CommandPaletteCategory[] = [
  'all',
  'tasks',
  'navigation',
  'actions',
] as const;
