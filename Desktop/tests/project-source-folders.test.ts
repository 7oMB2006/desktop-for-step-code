import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  foldersOutsideCwd, isAvailableSourceFolder, otherProjectUsesPrimary, sourceFolderOnDisk, sourceFoldersInput,
} from '../electron/project-source-folders';
import { forgetSessionWorkspace, moveSessionToWorkspace, relocatedWorkspace, relocateWorkspace,
  removeWorkspace, sessionProject } from '../electron/workspace-management';
import { MAX_PROJECT_SOURCE_FOLDERS, projectSourceFolders } from '../src/project-source-folders';
import type { Preferences } from '../src/contracts';

test('folder input requires bounded absolute paths and rejects aliases and control characters', () => {
  const primary = resolve('source-A');
  const extra = resolve('source-B');
  assert.deepEqual(sourceFoldersInput({ primary, additional: [extra] }), { primary, additional: [extra] });
  assert.throws(() => sourceFoldersInput({ primary, additional: [`${primary}/`] }), /duplicate/);
  if (process.platform === 'win32')
    assert.throws(() => sourceFoldersInput({ primary, additional: [primary.toUpperCase().replaceAll('\\', '/')] }), /duplicate/);
  for (const input of [null, { primary: 'relative', additional: [] }, { primary, additional: [null] },
    { primary, additional: [`${extra}\nnew section`] },
    { primary, additional: Array.from({ length: MAX_PROJECT_SOURCE_FOLDERS }, (_, index) => `${extra}${index}`) }])
    assert.throws(() => sourceFoldersInput(input), /invalid/);
});

test('only available canonical directories are used, without creating a missing folder', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-project-sources-')));
  const directory = join(root, 'sources');
  try {
    await mkdir(directory);
    await writeFile(join(root, 'file.txt'), '');
    assert.equal(await sourceFolderOnDisk(directory), directory);
    assert.ok(await isAvailableSourceFolder(directory));
    assert.equal(await isAvailableSourceFolder(join(root, 'file.txt')), false);
    await rename(directory, join(root, 'moved'));
    assert.equal(await isAvailableSourceFolder(directory), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

const prefs = (): Preferences => ({
  language: 'en', theme: 'dark', workspaces: ['D:\\Shop', 'D:\\Other'],
  workspaceSourceFolders: {
    'd:/shop': { primary: 'D:\\Web', additional: ['D:\\Shop', 'D:\\Shared'] },
    'd:/other': { primary: 'D:\\Other', additional: ['D:\\Shared'] },
  },
  workspaceSessionProjects: { current: 'D:\\Shop', isolated: 'D:\\Shop', independent: null },
});

test('shared directories are never ownership aliases and cannot become another primary', () => {
  const p = prefs();
  assert.equal(sessionProject(p, 'legacy', 'D:\\Shop', 'win32'), 'D:\\Shop');
  assert.equal(sessionProject(p, 'historical', 'D:\\Shared', 'win32'), undefined);
  assert.equal(sessionProject(p, 'new', 'D:\\Web', 'win32'), undefined);
  assert.equal(sessionProject(p, 'current', 'D:\\Web', 'win32'), 'D:\\Shop');
  assert.equal(sessionProject(p, 'independent', 'D:\\Other', 'win32'), undefined);
  assert.ok(otherProjectUsesPrimary(p, 'D:\\Other', 'D:\\Web', 'win32'));
  assert.ok(otherProjectUsesPrimary(p, 'D:\\Other', 'D:\\Shop', 'win32'));
  assert.equal(otherProjectUsesPrimary(p, 'D:\\Other', 'D:\\Shared', 'win32'), false);
});

test('promotion changes the project default but neither ownership nor execution redirects of existing conversations', () => {
  const p = prefs();
  const before = { ...p, workspaceSourceFolders: {}, workspaceSessionRedirects: { moved: 'D:\\Shop' } };
  const promoted = { ...before, workspaceSourceFolders: p.workspaceSourceFolders };
  assert.equal(projectSourceFolders(promoted, 'd:/SHOP/', 'win32').primary, 'D:\\Web');
  assert.equal(sessionProject(promoted, 'legacy', 'D:\\Shop', 'win32'), 'D:\\Shop');
  assert.equal(relocatedWorkspace('D:\\Shop', promoted, 'legacy'), 'D:\\Shop');
  assert.equal(relocatedWorkspace('D:\\Old', promoted, 'moved'), 'D:\\Shop');
  const moved = moveSessionToWorkspace(promoted, { id: 'one', path: 'history', cwd: 'D:\\Other' }, 'D:\\Shop', 'win32');
  assert.equal(sessionProject(moved, 'one', 'D:\\Web', 'win32'), 'D:\\Shop');
  assert.equal(relocatedWorkspace('D:\\Other', moved, 'one'), 'D:\\Web');
});

test('project removal, primary relocation, and history deletion leave unrelated associations intact', () => {
  const p = { ...prefs(), workspaceSessionRedirects: { current: 'D:\\Web', unmanaged: 'D:\\Shared' } };
  const relocated = relocateWorkspace(p, 'D:\\Shop', 'D:\\Repos\\Web', [
    { id: 'current', cwd: 'D:\\Web', workspacePath: 'D:\\Shop' },
    { id: 'old', cwd: 'D:\\Shop', workspacePath: 'D:\\Shop' },
  ], 'win32');
  assert.deepEqual(relocated.workspaces, p.workspaces);
  assert.equal(projectSourceFolders(relocated, 'D:\\Shop', 'win32').primary, 'D:\\Repos\\Web');
  assert.equal(relocatedWorkspace('D:\\Web', relocated, 'current'), 'D:\\Repos\\Web');
  assert.equal(relocatedWorkspace('D:\\Shop', relocated, 'old'), 'D:\\Shop');
  assert.equal(sessionProject(relocated, 'current', 'D:\\Repos\\Web', 'win32'), 'D:\\Shop');
  const removed = removeWorkspace(relocated, 'D:\\Shop', 'win32');
  assert.deepEqual(projectSourceFolders(removed, 'D:\\Other', 'win32').additional, ['D:\\Shared']);
  assert.equal(relocatedWorkspace('D:\\Web', removed, 'current'), 'D:\\Repos\\Web');
  assert.equal(sessionProject({ ...removed, workspaces: p.workspaces }, 'current', 'D:\\Repos\\Web', 'win32'), undefined);
  assert.equal(forgetSessionWorkspace(removed, 'current'), true);
  assert.equal(forgetSessionWorkspace(removed, 'current'), false);
  assert.deepEqual(removed.workspaceSessionRedirects, { unmanaged: 'D:\\Shared' });
});

test('an isolated worktree never receives the checkout it replaces or directories within that checkout', () => {
  const folders = { primary: 'D:\\Web', additional: ['D:\\Web\\src', 'D:\\', 'D:\\Shared'] };
  assert.deepEqual(foldersOutsideCwd(folders, 'D:/web/', undefined, 'win32'), ['D:\\Web\\src', 'D:\\', 'D:\\Shared']);
  assert.deepEqual(foldersOutsideCwd(folders, 'D:\\worktrees\\task', 'd:/Web', 'win32'), ['D:\\Shared']);
});
