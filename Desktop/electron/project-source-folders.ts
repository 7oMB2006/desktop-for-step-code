import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { MAX_PROJECT_SOURCE_FOLDERS, projectSourceFolders, type ProjectSourceFolders } from '../src/project-source-folders';
import type { Preferences } from '../src/contracts';
import { workspaceKey } from './workspace-management';

export function sourceFoldersInput(input: unknown): ProjectSourceFolders {
  const value = input as ProjectSourceFolders | null;
  const isPath = (path: unknown): path is string => typeof path === 'string' && path.length <= 2048
    && isAbsolute(path) && !/[\u0000-\u001f\u007f]/u.test(path);
  if (!value || !isPath(value.primary) || !Array.isArray(value.additional)
    || value.additional.length >= MAX_PROJECT_SOURCE_FOLDERS || !value.additional.every(isPath))
    throw new Error('project-folders:invalid');
  const paths = [value.primary, ...value.additional];
  if (new Set(paths.map(path => workspaceKey(path))).size !== paths.length) throw new Error('project-folders:duplicate');
  return { primary: value.primary, additional: [...value.additional] };
}

export async function sourceFolderOnDisk(path: string) {
  const canonical = await realpath(path);
  if (!(await stat(canonical)).isDirectory()) throw new Error('project-folders:unavailable');
  return canonical;
}

export async function isAvailableSourceFolder(path: string) {
  return sourceFolderOnDisk(path).then(canonical => workspaceKey(canonical) === workspaceKey(path), () => false);
}

export function otherProjectUsesPrimary(preferences: Preferences, project: string, directory: string,
  platform: string = process.platform) {
  return preferences.workspaces.some(path => workspaceKey(path, platform) !== workspaceKey(project, platform)
    && [path, projectSourceFolders(preferences, path, platform).primary].some(candidate =>
      workspaceKey(candidate, platform) === workspaceKey(directory, platform)));
}

export function foldersOutsideCwd(folders: ProjectSourceFolders, cwd: string, taskProject?: string,
  platform: string = process.platform) {
  const key = workspaceKey(cwd, platform);
  const original = taskProject && workspaceKey(taskProject, platform);
  return [folders.primary, ...folders.additional].filter(path => {
    const folder = workspaceKey(path, platform);
    return folder !== key && (!original || (folder !== original && !folder.startsWith(`${original}/`) && !original.startsWith(`${folder}/`)));
  });
}
