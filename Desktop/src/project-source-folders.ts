import type { Preferences, Session } from './contracts';
import { normalizedWorkspaceKey } from './workspace-key';

export const MAX_PROJECT_SOURCE_FOLDERS = 12;

export function canMoveToProject(session: Session, preferences: Preferences, project: string, platform: string) {
  const key = (path: string) => normalizedWorkspaceKey(path, platform);
  return session.independent || key(project) !== key(session.workspacePath ?? session.cwd)
    || (!preferences.workspaceSessionWorktrees?.[session.id]
      && key(session.cwd) !== key(projectSourceFolders(preferences, project, platform).primary));
}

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
