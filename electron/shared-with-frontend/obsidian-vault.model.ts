export interface ObsidianVaultEntry {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  children?: ObsidianVaultEntry[];
  modifiedMs?: number;
}

export interface ObsidianFileReadResult {
  content: string;
  modifiedMs: number;
}

export interface ObsidianFileWriteResult {
  modifiedMs: number;
}
