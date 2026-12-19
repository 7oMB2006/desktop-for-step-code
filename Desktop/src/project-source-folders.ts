import type { Preferences } from './contracts';
import { normalizedWorkspaceKey } from './workspace-key';

export const MAX_PROJECT_SOURCE_FOLDERS = 12;

export interface ProjectSourceFolders {
  primary: string;
  additional: string[];
}

export interface ProjectSourceEditorState {
  editId: string;
  folders: ProjectSourceFolders;
  unavailable: string[];
}

export function projectSourceFolders(preferences: Pick<Preferences, 'workspaceSourceFolders'>, project: string,
  platform: string): ProjectSourceFolders {
  return preferences.workspaceSourceFolders?.[normalizedWorkspaceKey(project, platform)] ?? { primary: project, additional: [] };
}
