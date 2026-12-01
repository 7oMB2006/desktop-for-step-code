export interface SkillMigrationCandidate {
  id: string;
  name: string;
  description: string;
  location: string;
  conflict: boolean;
}

export interface SkillMigrationScan {
  candidates: SkillMigrationCandidate[];
  skipped: number;
  unreadableRoots?: number;
}

export interface SkillMigrationPreview {
  fingerprint: string;
  document: string;
  files: { path: string; size: number }[];
  omitted: number;
}

export interface SkillMigrationSelection {
  id: string;
  fingerprint: string;
  name: string;
}

export interface SkillMigrationResult {
  id: string;
  name: string;
  status: 'imported' | 'conflict' | 'changed' | 'failed';
}

export interface SkillMigrationBridge {
  skillMigrationScan(source?: SkillMigrationSource): Promise<SkillMigrationScan | null>;
  skillMigrationPreview(id: string): Promise<SkillMigrationPreview>;
  skillMigrationFile(id: string, fingerprint: string, path: string): Promise<string | null>;
  skillMigrationApply(items: SkillMigrationSelection[]): Promise<SkillMigrationResult[]>;
}
import type { ImportSource } from './session-import';

export const skillMigrationSources = ['step-cli', 'codex', 'claude-code', 'opencode', 'dsh', 'zcode'] as const satisfies readonly ImportSource[];
export type SkillMigrationSource = typeof skillMigrationSources[number];
export const hasLocalSkills = (value: unknown): value is SkillMigrationSource =>
  skillMigrationSources.some(source => source === value);
