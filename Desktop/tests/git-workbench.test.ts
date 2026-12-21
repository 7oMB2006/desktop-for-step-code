import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { GitWorkbenchService } from '../electron/git-workbench';

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec('git', ['--literal-pathspecs', '-C', cwd, ...args],
  { windowsHide: true, timeout: 10_000 })).stdout.trimEnd();
const confirm = async () => true;
const lines = Array.from({ length: 32 }, (_, index) => `line ${index + 1}`);
const body = (entries: string[]) => entries.join('\n') + '\n';

async function configure(root: string, hooks: string) {
  await git(root, 'config', 'user.name', 'Fixture Author');
  await git(root, 'config', 'user.email', 'fixture@example.invalid');
  await git(root, 'config', 'commit.gpgsign', 'false');
  await git(root, 'config', 'core.autocrlf', 'false');
  await git(root, 'config', 'core.hooksPath', hooks);
}

async function fixture(t: TestContext, options: { unborn?: boolean } = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-git-workbench-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'fixture repo');
  const hooks = join(dir, 'fixture hooks');
  await mkdir(root);
  await git(root, 'init', '--initial-branch=main');
  await configure(root, hooks);
  if (!options.unborn) {
    await writeFile(join(root, 'file.txt'), body(lines));
    await writeFile(join(root, '.gitignore'), 'ignored.txt\n');
    await git(root, 'add', '--', 'file.txt', '.gitignore');
    await git(root, 'commit', '-m', 'Initial');
  }
  return { dir, root, hooks, service: new GitWorkbenchService() };
}

test('an unreadable remote does not hide local branches and worktrees', async t => {
  const { root, service } = await fixture(t);
  await writeFile(join(root, '.git', 'config'), Buffer.from('\n[remote "bad"]\nurl = https://example.invalid/\xff\n', 'latin1'),
    { flag: 'a' });
  const details = await service.details(root);
  assert.deepEqual(details.unavailable, ['remotes']);
  assert.equal(details.branches[0].name, 'main');
  assert.equal(details.worktrees[0].branch, 'main');
});

test('a collapsed folder cannot be staged and its children remain individually reviewable', async t => {
  const { root, service } = await fixture(t);
  await mkdir(join(root, 'new folder'));
  const path = 'new folder/[one].txt';
  await writeFile(join(root, path), 'selected\n');
  await writeFile(join(root, 'new folder', 'o.txt'), 'other\n');
  await assert.rejects(service.prepare(root, { kind: 'stage-file', path: 'new folder/' }));
  await assert.rejects(service.prepare(root, { kind: 'stage-file', path: 'new folder' }));
  assert.equal((await service.diff(root, 'untracked', path)).added, 1);
  const approval = await service.prepare(root, { kind: 'stage-file', path });
  await service.apply(root, approval.id, confirm);
  assert.equal(await git(root, 'diff', '--cached', '--name-only'), path);
});

test('a profile pins author and committer only for the approved commit', async t => {
  const { root, service } = await fixture(t);
  await writeFile(join(root, 'file.txt'), 'change\n');
  await git(root, 'add', 'file.txt');
  const author = { name: 'Second', email: 'second@example.test' };
  const identity = { scope: { workspace: root }, id: 'test', revision: 'rev', author, once: true };
  const op = { kind: 'commit', message: 'Profile', identity } as const;
  const resolve = async () => ({ login: 'second', author: { ...author } });
  const stale = await service.prepare(root, op, resolve);
  const before = await git(root, 'rev-parse', 'HEAD');
  await assert.rejects(service.apply(root, stale.id, async () => { author.name = 'Changed'; return true; }));
  assert.equal(await git(root, 'rev-parse', 'HEAD'), before);
  author.name = 'Second';
  const approval = await service.prepare(root, op, resolve);
  assert.equal(approval.commit?.author, 'Second <second@example.test>');
  assert.equal(approval.commit?.committer, 'Second <second@example.test>');
  assert.match(approval.detail, /Committer: Second <second@example.test>/);
  assert.match(approval.detail, /One-time author profile: @second/);
  assert.equal((await service.apply(root, approval.id, confirm)).status, 'applied');
  assert.equal(await git(root, 'log', '-1', '--format=%an %ae %cn %ce'), 'Second second@example.test Second second@example.test');
  assert.equal(await git(root, 'config', 'user.name'), 'Fixture Author');
  assert.equal(await git(root, 'config', 'user.email'), 'fixture@example.invalid');
});

test('the commit approval shows distinct author and committer and rejects a later identity change', async t => {
  const { root, service } = await fixture(t);
  await git(root, 'config', 'committer.name', 'Fixture Committer');
  await git(root, 'config', 'committer.email', 'committer@example.invalid');
  await writeFile(join(root, 'file.txt'), 'change\n');
  await git(root, 'add', '--', 'file.txt');
  const head = await git(root, 'rev-parse', 'HEAD');
  const approval = await service.prepare(root, { kind: 'commit', message: 'Identity preview' });
  assert.equal(approval.commit?.author, 'Fixture Author <fixture@example.invalid>');
  assert.equal(approval.commit?.committer, 'Fixture Committer <committer@example.invalid>');
  assert.match(approval.detail, /Author: Fixture Author <fixture@example.invalid>\nCommitter: Fixture Committer <committer@example.invalid>/);
  await assert.rejects(service.apply(root, approval.id, async () => {
    await git(root, 'config', 'committer.email', 'different@example.invalid');
    return true;
  }), /changed/);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head);
});

test('text hunk operations preserve both remaining hunks and unrelated staged content', async t => {
  const { root, service } = await fixture(t);
  const next = [...lines];
  next[2] = 'approved change';
  next[27] = 'keep unstaged';
  await writeFile(join(root, 'file.txt'), body(next));
  await writeFile(join(root, '-中文 现有.txt'), 'other staged work\n');
  await git(root, 'add', '--', '-中文 现有.txt');

  const diff = await service.diff(root, 'unstaged', 'file.txt');
  assert.equal(diff.hunks.length, 2);
  assert.equal(diff.rows[diff.hunks[0].rowStart].kind, 'hunk');
  const prepared = await service.prepare(root, { kind: 'stage-hunk', path: diff.path, hunkId: diff.hunks[0].id });
  assert.equal((await service.apply(root, prepared.id, confirm)).status, 'applied');
  assert.match(await git(root, 'diff', '--cached', '--', 'file.txt'), /approved change/);
  assert.doesNotMatch(await git(root, 'diff', '--cached', '--', 'file.txt'), /keep unstaged/);
  assert.match(await git(root, 'diff', '--', 'file.txt'), /keep unstaged/);
  assert.equal(await git(root, 'show', ':-中文 现有.txt'), 'other staged work');

  const staged = await service.diff(root, 'staged', 'file.txt');
  const unstage = await service.prepare(root, { kind: 'unstage-hunk', path: staged.path, hunkId: staged.hunks[0].id });
  await service.apply(root, unstage.id, confirm);
  assert.equal(await git(root, '-c', 'core.quotepath=false', 'diff', '--cached', '--name-only'), '-中文 现有.txt');
  assert.equal(await readFile(join(root, 'file.txt'), 'utf8'), body(next));
  assert.equal(await git(root, 'show', ':-中文 现有.txt'), 'other staged work');
});

test('hunks target the exact repeated lines when an omitted hunk shifts line numbers', async t => {
  const { root, service } = await fixture(t);
  const original = ['header', ...Array.from({ length: 80 }, () => 'repeated line'), 'tail'];
  await writeFile(join(root, 'file.txt'), body(original));
  await git(root, 'commit', '-am', 'Repeated lines');
  const replacement = [...original];
  replacement[34] = 'the selected change';
  const insertion = Array.from({ length: 16 }, (_, n) => `inserted ${n}`);
  const edited = [replacement[0], ...insertion, ...replacement.slice(1)];
  await writeFile(join(root, 'file.txt'), body(edited));
  const diff = await service.diff(root, 'unstaged', 'file.txt');
  assert.equal(diff.hunks.length, 2);
  const stage = await service.prepare(root, { kind: 'stage-hunk', path: diff.path, hunkId: diff.hunks[1].id });
  await service.apply(root, stage.id, confirm);
  assert.equal(await git(root, 'show', ':file.txt'), body(replacement).trimEnd());

  await git(root, 'add', '--', 'file.txt');
  const staged = await service.diff(root, 'staged', 'file.txt');
  assert.equal(staged.hunks.length, 2);
  const unstage = await service.prepare(root, { kind: 'unstage-hunk', path: staged.path, hunkId: staged.hunks[1].id });
  await service.apply(root, unstage.id, confirm);
  assert.equal(await git(root, 'show', ':file.txt'), body([original[0], ...insertion, ...original.slice(1)]).trimEnd());
  assert.equal(await readFile(join(root, 'file.txt'), 'utf8'), body(edited));
});

test('text hunk operations preserve CRLF and the absence of a final newline', async t => {
  const { root, service } = await fixture(t);
  const original = 'first\r\nsecond\r\nthird';
  const edited = 'first\r\nsecond\r\nlast';
  await writeFile(join(root, 'file.txt'), original);
  await git(root, 'commit', '-am', 'Original line endings');
  await writeFile(join(root, 'file.txt'), edited);
  const diff = await service.diff(root, 'unstaged', 'file.txt');
  assert.equal(diff.hunks.length, 1);
  const stage = await service.prepare(root, { kind: 'stage-hunk', path: diff.path, hunkId: diff.hunks[0].id });
  await service.apply(root, stage.id, confirm);
  assert.equal(await git(root, 'show', ':file.txt'), edited);

  const staged = await service.diff(root, 'staged', 'file.txt');
  const unstage = await service.prepare(root, { kind: 'unstage-hunk', path: staged.path, hunkId: staged.hunks[0].id });
  await service.apply(root, unstage.id, confirm);
  assert.equal(await git(root, 'show', ':file.txt'), original);
});

test('commit preview freezes the exact index and keeps unstaged work across commit', async t => {
  const { root, service } = await fixture(t);
  const stagedPath = '-中文 with space.txt';
  await writeFile(join(root, stagedPath), 'staged payload\n');
  const stage = await service.prepare(root, { kind: 'stage-file', path: stagedPath });
  await service.apply(root, stage.id, confirm);
  await writeFile(join(root, stagedPath), 'different working copy\n');
  const head = await git(root, 'rev-parse', 'HEAD');

  const review = await service.prepare(root, { kind: 'commit', message: 'Exact staged change\n\nDetails.' });
  assert.deepEqual(review.commit?.files, [{ path: stagedPath, code: 'A' }]);
  assert.equal(review.commit?.author, 'Fixture Author <fixture@example.invalid>');
  assert.equal(review.commit?.head, head);
  assert.equal(review.commit?.branch, 'main');
  assert.ok((await service.previewDiff(root, review.id, stagedPath)).rows.find(row => row.text === 'staged payload'));

  const result = await service.apply(root, review.id, confirm);
  assert.equal(result.commit, await git(root, 'rev-parse', 'HEAD'));
  assert.equal(await git(root, 'rev-parse', 'HEAD^{tree}'), review.commit?.tree);
  assert.equal(await git(root, 'show', `HEAD:${stagedPath}`), 'staged payload');
  assert.equal(await git(root, 'show', '-s', '--format=%B', 'HEAD'), 'Exact staged change\n\nDetails.');
  assert.equal(await readFile(join(root, stagedPath), 'utf8'), 'different working copy\n');
  assert.equal(await git(root, 'diff', '--cached', '--name-only'), '');
  await assert.rejects(service.apply(root, review.id, confirm), /expired/);
});

test('approval cancellation, lock files and post-confirmation index or file changes leave repository intact', async t => {
  const { root, service } = await fixture(t);
  const path = join(root, 'file.txt');
  await writeFile(path, 'pending change\n');
  const pending = await service.prepare(root, { kind: 'stage-file', path: 'file.txt' });
  assert.deepEqual(await service.apply(root, pending.id, async () => false), { status: 'cancelled' });
  const lockPath = join(root, '.git', 'index.lock');
  await writeFile(lockPath, 'owned by fixture neighbour');
  const locked = await service.prepare(root, { kind: 'stage-file', path: 'file.txt' });
  await assert.rejects(service.apply(root, locked.id, confirm), /already using/);
  assert.equal(await readFile(lockPath, 'utf8'), 'owned by fixture neighbour');
  await rm(lockPath);
  const stale = await service.prepare(root, { kind: 'stage-file', path: 'file.txt' });
  await assert.rejects(service.apply(root, stale.id, async () => {
    await writeFile(path, 'updated externally\n');
    return true;
  }), /changed/);
  assert.equal(await git(root, 'diff', '--cached', '--name-only'), '');

  await git(root, 'add', '--', 'file.txt');
  const review = await service.prepare(root, { kind: 'commit', message: 'Only this' });
  const initialHead = await git(root, 'rev-parse', 'HEAD');
  await assert.rejects(service.apply(root, review.id, async () => {
    await writeFile(join(root, 'extra.txt'), 'additional staging\n');
    await git(root, 'add', '--', 'extra.txt');
    return true;
  }), /changed/);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), initialHead);
  assert.equal(await git(root, 'show', ':extra.txt'), 'additional staging');

  const moved = await service.prepare(root, { kind: 'commit', message: 'Invalid context' });
  await assert.rejects(service.apply(root, moved.id, confirm, () => false), /selected project/);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), initialHead);
});

test('approval rejects same-path replacement of the checkout or its Git directory', async t => {
  for (const target of ['checkout', 'Git directory']) await t.test(target, async t => {
    const { dir, root, service } = await fixture(t);
    const path = target === 'checkout' ? root : join(root, '.git');
    const oldPath = join(dir, 'retained');
    await writeFile(join(root, 'file.txt'), 'pending change\n');
    const approval = await service.prepare(root, { kind: 'stage-file', path: 'file.txt' });
    await assert.rejects(service.apply(root, approval.id, async () => {
      await rename(path, oldPath);
      await cp(oldPath, path, { recursive: true });
      return true;
    }), /changed/);
    assert.equal(await git(root, 'diff', '--cached', '--name-only'), '');
  });
});

test('unborn index can stage, unstage and commit; detached commit never moves a branch', async t => {
  const { root, service } = await fixture(t, { unborn: true });
  await writeFile(join(root, 'file.txt'), 'initial\n');
  const request = { kind: 'stage-file', path: 'file.txt' } as const;
  await service.apply(root, (await service.prepare(root, request)).id, confirm);
  const unstage = await service.prepare(root, { kind: 'unstage-file', path: 'file.txt' });
  await service.apply(root, unstage.id, confirm);
  assert.equal(await git(root, 'diff', '--cached', '--name-only'), '');
  await service.apply(root, (await service.prepare(root, request)).id, confirm);

  const initial = await service.prepare(root, { kind: 'commit', message: 'Root commit' });
  assert.equal(initial.commit?.head, null);
  assert.equal(initial.commit?.branch, 'main');
  const initialResult = await service.apply(root, initial.id, confirm);
  assert.equal(await git(root, 'rev-parse', 'refs/heads/main'), initialResult.commit);
  await git(root, 'switch', '--detach');
  await writeFile(join(root, 'file.txt'), 'new detached content\n');
  await git(root, 'add', '--', 'file.txt');

  const detached = await service.prepare(root, { kind: 'commit', message: 'Detached commit' });
  assert.equal(detached.commit?.branch, null);
  const result = await service.apply(root, detached.id, confirm);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), result.commit);
  assert.equal(await git(root, 'rev-parse', 'refs/heads/main'), initialResult.commit);
  await assert.rejects(git(root, 'symbolic-ref', '-q', 'HEAD'));
});

test('a detached approval cannot detach a branch checked out at the same SHA', async t => {
  const { root, service } = await fixture(t);
  const first = await git(root, 'rev-parse', 'HEAD');
  await git(root, 'switch', '--detach');
  await writeFile(join(root, 'file.txt'), 'new detached content\n');
  await git(root, 'add', '--', 'file.txt');
  const review = await service.prepare(root, { kind: 'commit', message: 'Detached commit' });
  let checks = 0;
  await assert.rejects(service.apply(root, review.id, confirm, async () => {
    if (++checks === 3) await git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    return true;
  }), /changed/);
  assert.equal(await git(root, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
  assert.equal(await git(root, 'rev-parse', 'HEAD'), first);
  assert.equal(await git(root, 'show', ':file.txt'), 'new detached content');
});

test('un-staging a rename restores both names to index state and never touches worktree files', async t => {
  const { root, service } = await fixture(t);
  const renamed = 'renamed 中文.txt';
  await git(root, 'mv', '--', 'file.txt', renamed);
  const diff = await service.diff(root, 'staged', renamed);
  assert.equal(diff.hunks.length, 0);
  assert.equal(diff.reason, 'no-text-change');
  const prepared = await service.prepare(root, { kind: 'unstage-file', path: renamed });
  await service.apply(root, prepared.id, confirm);
  assert.equal(await git(root, 'diff', '--cached', '--name-only'), '');
  assert.equal(await git(root, 'show', ':file.txt'), body(lines).trimEnd());
  await assert.rejects(readFile(join(root, 'file.txt')));
  assert.equal(await readFile(join(root, renamed), 'utf8'), body(lines));
});

test('binary paths support whole-file staging and conflicts block an ordinary commit', async t => {
  const { root, service } = await fixture(t);
  const binary = Buffer.from([0x00, 0x01, 0xff]);
  await writeFile(join(root, 'binary.dat'), binary);
  assert.equal((await service.diff(root, 'untracked', 'binary.dat')).reason, 'binary');
  const stage = await service.prepare(root, { kind: 'stage-file', path: 'binary.dat' });
  await service.apply(root, stage.id, confirm);
  assert.equal((await service.diff(root, 'staged', 'binary.dat')).reason, 'binary');
  const preview = await service.prepare(root, { kind: 'commit', message: 'Binary fixture' });
  assert.deepEqual(preview.commit?.files, [{ path: 'binary.dat', code: 'A' }]);
  assert.equal((await service.previewDiff(root, preview.id, 'binary.dat')).reason, 'binary');
  await service.apply(root, preview.id, confirm);

  await git(root, 'switch', '-c', 'feature');
  await writeFile(join(root, 'file.txt'), 'feature branch\n');
  await git(root, 'commit', '-am', 'Feature branch');
  await git(root, 'switch', 'main');
  await writeFile(join(root, 'file.txt'), 'main branch\n');
  await git(root, 'commit', '-am', 'Main branch');
  await assert.rejects(git(root, 'merge', '--no-edit', 'feature'));
  const conflict = await service.diff(root, 'conflicts', 'file.txt');
  assert.equal(conflict.reason, 'unsupported');
  assert.deepEqual(conflict.hunks, []);
  await assert.rejects(service.prepare(root, { kind: 'commit', message: 'Cannot commit' }), /conflicts/);
  await writeFile(join(root, 'file.txt'), 'resolved content\n');
  const resolution = await service.prepare(root, { kind: 'stage-file', path: 'file.txt' });
  await service.apply(root, resolution.id, confirm);
  assert.equal(await git(root, 'show', ':file.txt'), 'resolved content');
  await assert.rejects(service.prepare(root, { kind: 'commit', message: 'Requires Git merge continuation' }), /in progress/);
});

test('an existing native split index can stage and build the exact approved tree', async t => {
  const { root, service } = await fixture(t);
  await git(root, 'config', 'core.splitIndex', 'true');
  await git(root, 'update-index', '--split-index');
  await writeFile(join(root, 'file.txt'), 'stage through split index\n');
  const stage = await service.prepare(root, { kind: 'stage-file', path: 'file.txt' });
  await service.apply(root, stage.id, confirm);
  const review = await service.prepare(root, { kind: 'commit', message: 'Exact split-index staging' });
  await service.apply(root, review.id, confirm);
  assert.equal(await git(root, 'rev-parse', 'HEAD^{tree}'), review.commit?.tree);
  assert.equal(await git(root, 'show', 'HEAD:file.txt'), 'stage through split index');
});

test('parallel linked worktrees have isolated index writes and refuse an occupied branch', async t => {
  const { dir, root, service } = await fixture(t);
  const second = join(dir, 'second worktree');
  await git(root, 'worktree', 'add', '-b', 'feature', second);
  await writeFile(join(root, 'main.txt'), 'main\n');
  await writeFile(join(second, 'linked.txt'), 'linked\n');
  const [mainStage, linkedStage] = await Promise.all([
    service.prepare(root, { kind: 'stage-file', path: 'main.txt' }),
    service.prepare(second, { kind: 'stage-file', path: 'linked.txt' }),
  ]);
  await Promise.all([service.apply(root, mainStage.id, confirm), service.apply(second, linkedStage.id, confirm)]);
  assert.equal(await git(root, 'diff', '--cached', '--name-only'), 'main.txt');
  assert.equal(await git(second, 'diff', '--cached', '--name-only'), 'linked.txt');
  const details = await service.details(root);
  assert.equal(details.commonDir, join(root, '.git'));
  assert.equal(details.worktrees.find(tree => tree.branch === 'main')?.path, details.root);
  assert.equal(details.branches.find(branch => branch.name === 'feature')?.checkedOutAt, second);
  const create = await service.prepare(root, { kind: 'create-branch', branch: 'another' });
  await service.apply(root, create.id, confirm);
  assert.equal(await git(root, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(await git(root, 'rev-parse', 'another'), await git(root, 'rev-parse', 'main'));
  await git(root, 'reset', '--quiet', 'HEAD', '--', 'main.txt');
  await assert.rejects(service.prepare(root, { kind: 'switch-branch', branch: 'feature' }), /another worktree/);
  await assert.rejects(service.prepare(root, { kind: 'create-branch', branch: 'feature' }), /already uses/);
  await assert.rejects(service.prepare(root, { kind: 'create-branch', branch: '-bad' }), /invalid/);
  const change = await service.prepare(root, { kind: 'switch-branch', branch: 'another' });
  await service.apply(root, change.id, confirm);
  assert.equal(await git(root, 'symbolic-ref', '--short', 'HEAD'), 'another');
  assert.equal(await readFile(join(root, 'main.txt'), 'utf8'), 'main\n');
});

test('native hooks and signing requirements stop the exact commit before the ref moves', async t => {
  const { root, hooks, service } = await fixture(t);
  const initial = await git(root, 'rev-parse', 'HEAD');
  await mkdir(hooks, { recursive: true });
  const veto = join(hooks, 'pre-commit');
  await writeFile(veto, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await chmod(veto, 0o755);
  await writeFile(join(root, 'file.txt'), 'revision to block\n');
  await git(root, 'add', '--', 'file.txt');
  const review = await service.prepare(root, { kind: 'commit', message: 'Must pass native hook' });
  await assert.rejects(service.apply(root, review.id, confirm), /pre-commit hook stopped/);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), initial);
  await rm(veto);
  await git(root, 'config', 'commit.gpgsign', 'true');
  await git(root, 'config', 'gpg.program', 'unavailable-fixture-signing-command');
  const signed = await service.prepare(root, { kind: 'commit', message: 'Must sign' });
  await assert.rejects(service.apply(root, signed.id, confirm), /could not complete/);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), initial);
  assert.equal(await git(root, 'show', ':file.txt'), 'revision to block');
});

test('fetch, fast-forward pull and normal push update only explicit local-fixture refs', async t => {
  const { dir, root, service } = await fixture(t);
  const bare = join(dir, 'bare remote');
  await mkdir(bare);
  await git(bare, 'init', '--bare', '--initial-branch=main');
  await git(root, 'remote', 'add', 'origin', bare);
  await git(root, 'push', '--set-upstream', 'origin', 'main');
  const other = join(dir, 'other clone');
  await git(dir, 'clone', '--', bare, other);
  await configure(other, join(dir, 'no hooks for other'));
  await writeFile(join(other, 'remote.txt'), 'remote content\n');
  await git(other, 'add', '--', 'remote.txt');
  await git(other, 'commit', '-m', 'Remote change');
  await git(other, 'push', 'origin', 'main');
  const details = await service.details(root);
  assert.deepEqual(details.upstream, { remote: 'origin', branch: 'main' });
  assert.equal(details.remotes[0]?.transport, 'local');

  const fetch = await service.prepare(root, { kind: 'fetch', remote: 'origin' });
  await service.apply(root, fetch.id, confirm);
  const remoteHead = await git(other, 'rev-parse', 'HEAD');
  assert.equal(await git(root, 'rev-parse', 'refs/remotes/origin/main'), remoteHead);
  assert.notEqual(await git(root, 'rev-parse', 'HEAD'), remoteHead);
  await git(root, 'branch', 'same-base');
  const originalHead = await git(root, 'rev-parse', 'HEAD');
  const switched = await service.prepare(root, { kind: 'pull', remote: 'origin', branch: 'main' });
  let checks = 0;
  await assert.rejects(service.apply(root, switched.id, confirm, async () => {
    if (++checks === 5) await git(root, 'switch', 'same-base');
    return true;
  }), /changed/);
  assert.equal(await git(root, 'symbolic-ref', '--short', 'HEAD'), 'same-base');
  assert.equal(await git(root, 'rev-parse', 'HEAD'), originalHead);
  await git(root, 'switch', 'main');
  await git(root, 'config', 'branch.main.mergeOptions', '--squash');
  const pull = await service.prepare(root, { kind: 'pull', remote: 'origin', branch: 'main' });
  await service.apply(root, pull.id, confirm);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), remoteHead);
  assert.equal(await git(root, 'status', '--porcelain'), '');

  await git(root, 'commit', '--allow-empty', '-m', 'Local change');
  const push = await service.prepare(root, { kind: 'push', remote: 'origin', branch: 'published' });
  await service.apply(root, push.id, confirm);
  assert.equal(await git(bare, 'rev-parse', 'refs/heads/published'), await git(root, 'rev-parse', 'HEAD'));
  assert.equal(await git(bare, 'rev-parse', 'refs/heads/main'), remoteHead);

  await git(other, 'commit', '--allow-empty', '-m', 'Diverging upstream');
  await git(other, 'push', 'origin', 'main');
  const divergent = await service.prepare(root, { kind: 'pull', remote: 'origin', branch: 'main' });
  const before = await git(root, 'rev-parse', 'HEAD');
  await assert.rejects(service.apply(root, divergent.id, confirm), /cannot be fast-forwarded/);
  assert.equal(await git(root, 'rev-parse', 'HEAD'), before);
  const nonFastForward = await service.prepare(root, { kind: 'push', remote: 'origin', branch: 'main' });
  await assert.rejects(service.apply(root, nonFastForward.id, confirm), /could not complete the push/);
  assert.equal(await git(bare, 'rev-parse', 'refs/heads/main'), await git(other, 'rev-parse', 'HEAD'));

  const unsafeBranch = 'blocked$&';
  await git(bare, 'update-ref', `refs/heads/${unsafeBranch}`, remoteHead);
  await git(root, 'symbolic-ref', `refs/remotes/origin/${unsafeBranch}`, 'refs/heads/untargeted');
  const unsafeFetch = await service.prepare(root, { kind: 'fetch', remote: 'origin' });
  await assert.rejects(service.apply(root, unsafeFetch.id, confirm), /tracking ref is symbolic/);
  const unsafePush = await service.prepare(root, { kind: 'push', remote: 'origin', branch: unsafeBranch });
  await assert.rejects(service.apply(root, unsafePush.id, confirm), /tracking ref is symbolic/);
  await assert.rejects(git(root, 'rev-parse', '--verify', 'refs/heads/untargeted'));
  assert.equal(await git(bare, 'rev-parse', `refs/heads/${unsafeBranch}`), remoteHead);
});

test('fetch and push reject a context invalidated during their remote preflight', async t => {
  const { dir, root, service } = await fixture(t);
  const bare = join(dir, 'bare context fixture');
  await mkdir(bare);
  await git(bare, 'init', '--bare', '--initial-branch=main');
  await git(root, 'remote', 'add', 'origin', bare);
  await git(root, 'push', 'origin', 'main');
  await git(root, 'update-ref', '-d', 'refs/remotes/origin/main');
  for (const operation of [
    { kind: 'fetch', remote: 'origin' },
    { kind: 'push', remote: 'origin', branch: 'new-remote-branch' },
  ] as const) {
    const approval = await service.prepare(root, operation);
    let checks = 0;
    await assert.rejects(service.apply(root, approval.id, confirm, () => ++checks < 3), /selected project/);
  }
  await assert.rejects(git(root, 'rev-parse', '--verify', 'refs/remotes/origin/main'));
  await assert.rejects(git(bare, 'rev-parse', '--verify', 'refs/heads/new-remote-branch'));
});

test('remote approval rechecks URLs and rejects fetch refspecs that target local refs', async t => {
  const { dir, root, service } = await fixture(t);
  const url = 'https://example-user:fake-fixture-secret@example.invalid/owner/repo.git?password=fixture-secret';
  await git(root, 'remote', 'add', 'origin', url);
  const details = await service.details(root);
  assert.equal(details.remotes[0]?.pushUrl, 'https://example.invalid/owner/repo.git');
  assert.doesNotMatch(JSON.stringify(details), /fixture-secret|example-user/);
  const approved = await service.prepare(root, { kind: 'push', remote: 'origin', branch: 'main' });
  assert.doesNotMatch(JSON.stringify(approved), /fixture-secret|example-user/);
  await assert.rejects(service.apply(root, approved.id, async () => {
    await git(root, 'remote', 'set-url', 'origin', join(dir, 'different'));
    return true;
  }), /changed/);
  await git(root, 'config', '--add', 'remote.origin.fetch', '+refs/heads/main:refs/heads/local');
  await assert.rejects(service.prepare(root, { kind: 'fetch', remote: 'origin' }), /outside its tracking/);
  await assert.rejects(service.prepare(root, { kind: 'push', remote: 'origin', branch: 'main' }), /outside its tracking/);
  await git(root, 'config', 'remote.Origin/overlapping.url', join(dir, 'different'));
  await assert.rejects(service.prepare(root, { kind: 'fetch', remote: 'origin' }), /share tracking branch paths/);
});

test('an HTTP Git remote cannot opt back into redirects through a URL-specific config', async t => {
  const { root, service } = await fixture(t);
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? '');
    if (request.url?.startsWith('/approved/')) {
      response.writeHead(302, { location: '/redirected/info/refs?service=git-upload-pack' });
    } else response.writeHead(404);
    response.end();
  });
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/approved`;
  await git(root, 'remote', 'add', 'loopback', url);
  await git(root, 'config', `http.${url}.followRedirects`, 'true');
  const fetch = await service.prepare(root, { kind: 'fetch', remote: 'loopback' });
  await assert.rejects(service.apply(root, fetch.id, confirm), /could not fetch/);
  assert.deepEqual(paths, ['/approved/info/refs?service=git-upload-pack']);
});
