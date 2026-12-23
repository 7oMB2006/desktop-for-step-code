import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { untrackedText } from './repository-diff';
import { repositoryLocation } from './repository-status';
import { redactDiffText } from '../src/review-source';

import type { GitRepositoryGuidance } from '../src/git-workbench-scope';

async function matchingFile(root: string, folder: string, expected: string) {
  try {
    const directory = join(root, folder);
    if (!(await lstat(directory)).isDirectory()) return undefined;
    const files = (await readdir(directory, { withFileTypes: true }))
      .filter(file => file.isFile() && file.name.toLowerCase() === expected.toLowerCase());
    if (files.length !== 1) return undefined;
    return folder ? `${folder}/${files[0].name}` : files[0].name;
  } catch { return undefined; }
}

export async function readGitGuidance(cwd: string): Promise<GitRepositoryGuidance> {
  const location = await repositoryLocation(cwd);
  if (location.state !== 'ready') return { documents: [] };
  const { root } = location;
  const [agent, contributing, ...templates] = await Promise.all([
    matchingFile(root, '', 'AGENTS.md'), matchingFile(root, '', 'CONTRIBUTING.md'),
    ...['.github', '', 'docs'].map(folder => matchingFile(root, folder, 'PULL_REQUEST_TEMPLATE.md')),
  ]);
  const documents = [agent, contributing].filter(path => path !== undefined);
  for (const path of templates) {
    if (!path) continue;
    try {
      const file = await untrackedText(root, path);
      if (file.text?.trim() && file.text.length <= 24_000 && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(file.text))
        return { documents, pullTemplate: { path, body: redactDiffText(file.text) } };
    } catch { /* The repository may be edited while this form is being opened. */ }
  }
  return { documents };
}
