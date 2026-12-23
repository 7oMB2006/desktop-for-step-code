import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { parseRepositoryStatus, repositoryStatus, repositoryStatusForWorkbench, untrackedChildren } from '../electron/repository-status.ts';

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec('git', ['-C', cwd, ...args], { windowsHide: true })).stdout.trim();

async function fixture(t: TestContext) {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-repository-status-')));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, 'root');
  await mkdir(root);
  await git(root, 'init', '--initial-branch=main');
  await git(root, 'config', 'user.name', 'Fixture');
  await git(root, 'config', 'user.email', 'fixture@example.invalid');
  await git(root, 'config', 'commit.gpgsign', 'false');
  await git(root, 'config', 'core.autocrlf', 'false');
  await git(root, 'config', 'core.hooksPath', join(sandbox, 'no-hooks'));
  await writeFile(join(root, 'file.txt'), 'initial\n');
  await writeFile(join(root, '.gitignore'), 'ignored.txt\n');
  await git(root, 'add', '--', 'file.txt', '.gitignore');
  await git(root, 'commit', '-m', 'Base');
  return { sandbox, root };
}

test('hosting hint follows local fetch remotes and stays neutral for mixed or unknown hosts', async t => {
  const { root } = await fixture(t);
  async function hint() {
    const status = await repositoryStatusForWorkbench(root);
    assert.equal(status.state, 'ready');
    assert.ok(!JSON.stringify(status).includes('private-name'));
    return status.hosting;
  }
  assert.equal(await hint(), undefined);
  await git(root, 'remote', 'add', 'origin', 'https://github.com/team/private-name.git');
  assert.equal(await hint(), 'github');
  await git(root, 'remote', 'add', 'other', 'git@gitlab.com:team/sub/private-name.git');
  assert.equal(await hint(), undefined);
  await git(root, 'remote', 'remove', 'origin');
  assert.equal(await hint(), 'gitlab');
  await git(root, 'remote', 'set-url', 'other', 'https://gitlab.com.example.org/team/private-name.git');
  assert.equal(await hint(), undefined);
});

test('status separates index and worktree for the same file, excludes ignored paths and does not write the index', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'file.txt'), 'staged\n');
  await git(root, 'add', '--', 'file.txt');
  await writeFile(join(root, 'file.txt'), 'unstaged\n');
  await writeFile(join(root, '-中文 space.txt'), 'untracked\n');
  await writeFile(join(root, 'ignored.txt'), 'ignored\n');
  await mkdir(join(root, 'subdir'));
  const index = join(root, '.git', 'index');
  const before = await readFile(index);
  const result = await repositoryStatus(join(root, 'subdir'));
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.root, root);
  assert.equal(result.branch, 'main');
  assert.equal(result.head, await git(root, 'rev-parse', 'HEAD'));
  assert.deepEqual(result.staged, [{ path: 'file.txt', code: 'M' }]);
  assert.deepEqual(result.unstaged, [{ path: 'file.txt', code: 'M' }]);
  assert.deepEqual(result.untracked, [{ path: '-中文 space.txt', code: '?' }]);
  assert.deepEqual(await readFile(index), before);
});

test('linked Git worktrees share a common directory without sharing status or index', async t => {
  const { sandbox, root } = await fixture(t);
  const linked = join(sandbox, 'second worktree');
  await git(root, 'worktree', 'add', '-b', 'feature', linked);
  await git(linked, 'branch', '--set-upstream-to=main');
  await git(linked, 'commit', '--allow-empty', '-m', 'Ahead');
  await writeFile(join(linked, 'file.txt'), 'different checkout\n');
  const [original, feature] = await Promise.all([repositoryStatus(root), repositoryStatus(linked)]);
  assert.equal(original.state, 'ready');
  assert.equal(feature.state, 'ready');
  if (original.state !== 'ready' || feature.state !== 'ready') return;
  assert.equal(original.branch, 'main');
  assert.deepEqual(original.unstaged, []);
  assert.equal(feature.root, linked);
  assert.equal(feature.branch, 'feature');
  assert.equal(feature.commonDir, original.commonDir);
  assert.notEqual(feature.gitDir, original.gitDir);
  assert.deepEqual(feature.unstaged, [{ path: 'file.txt', code: 'M' }]);
  assert.equal(feature.upstream, 'main');
  assert.equal(feature.ahead, 1);
  assert.equal(feature.behind, 0);
});

test('status captures rename origin and detached HEAD without pretending a branch is checked out', async t => {
  const { root } = await fixture(t);
  await git(root, 'switch', '--detach');
  await git(root, 'mv', '--', 'file.txt', 'new name.txt');
  const result = await repositoryStatus(root);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.branch, null);
  assert.equal(result.head, await git(root, 'rev-parse', 'HEAD'));
  assert.deepEqual(result.staged, [{ path: 'new name.txt', code: 'R', originalPath: 'file.txt' }]);
});

test('unmerged paths are not shown as ordinary staged or unstaged changes', async t => {
  const { root } = await fixture(t);
  await git(root, 'switch', '-c', 'feature');
  await writeFile(join(root, 'file.txt'), 'feature\n');
  await git(root, 'commit', '-am', 'Feature');
  await git(root, 'switch', 'main');
  await writeFile(join(root, 'file.txt'), 'main\n');
  await git(root, 'commit', '-am', 'Main');
  await assert.rejects(git(root, 'merge', '--no-edit', 'feature'));
  const result = await repositoryStatus(root);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.deepEqual(result.conflicts, [{ path: 'file.txt', code: 'UU' }]);
  assert.deepEqual(result.staged, []);
  assert.deepEqual(result.unstaged, []);
});

test('non-repository and unborn repository are distinct', async t => {
  const { sandbox } = await fixture(t);
  assert.deepEqual(await repositoryStatus(sandbox), { state: 'not-git' });
  await git(sandbox, 'init', '--initial-branch=empty');
  const result = await repositoryStatus(sandbox);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.branch, 'empty');
  assert.equal(result.head, null);
});

test('porcelain parser preserves whitespace and fails closed on incomplete records', () => {
  assert.deepEqual(parseRepositoryStatus('? a b\tc\nd\0').untracked, [{ path: 'a b\tc\nd', code: '?' }]);
  assert.throws(() => parseRepositoryStatus('? truncated'));
  assert.throws(() => parseRepositoryStatus('2 R. N... 100644 100644 100644 a b R100 new\0'));
});


test('workbench receives a bounded list and no absolute repository paths', async t => {
  const { root } = await fixture(t);
  await Promise.all(Array.from({ length: 201 }, (_, n) => writeFile(join(root, `file-${n}.txt`), '')));
  const result = await repositoryStatusForWorkbench(root);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.worktreeName, 'root');
  assert.equal(result.linkedWorktree, false);
  assert.equal(result.untracked.length, 200);
  assert.equal(result.totals.untracked, 201);
  for (const field of ['root', 'gitDir', 'commonDir']) assert.ok(!(field in result));
});

test('untracked folders are lazy, literal, paged and respect Git ignores', async t => {
  const { root } = await fixture(t);
  const folder = 'assets [1]/';
  await mkdir(join(root, folder, 'deep'), { recursive: true });
  await writeFile(join(root, folder, 'deep', '中文.txt'), 'test');
  await writeFile(join(root, folder, 'ignored.txt'), 'ignored');
  await Promise.all(Array.from({ length: 201 }, (_, i) => writeFile(join(root, folder, `file ${i}`), '')));
  const status = await repositoryStatusForWorkbench(root);
  assert.equal(status.state, 'ready');
  if (status.state !== 'ready') return;
  assert.equal(status.grouped, true);
  assert.deepEqual(status.untracked, [{ path: folder, code: '?' }]);
  const first = await untrackedChildren(root, folder, 0);
  assert.equal(first.next, 200);
  const second = await untrackedChildren(root, folder, first.next);
  assert.equal(second.next, undefined);
  const paths = new Set([...first.entries, ...second.entries].map(entry => entry.path));
  assert.equal(paths.size, 202);
  assert.ok(paths.has(folder + 'deep/'));
  assert.ok(!paths.has(folder + 'ignored.txt'));
  assert.deepEqual((await untrackedChildren(root, folder + 'deep/', 0)).entries, [{ path: folder + 'deep/中文.txt', code: '?' }]);
  for (const invalid of ['../', '.git/', folder + '../', '/', 'file.txt', 'subdir/'])
    await assert.rejects(untrackedChildren(root, invalid, 0));
});
