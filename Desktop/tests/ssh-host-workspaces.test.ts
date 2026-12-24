import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { SshHostWorkspaces } from '../electron/ssh-host-workspaces';

const exec = promisify(execFile);
async function fixture(t: TestContext) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'dfsc-ssh-scopes-'));
  const workspace = join(root, 'workspace'), profile = join(root, 'profile'), outside = join(root, 'outside');
  t.after(async () => {
    const target = await realpath(root);
    assert.equal(dirname(target), temp);
    assert.match(basename(target), /^dfsc-ssh-scopes-[\w-]+$/);
    await rm(target, { recursive: true, force: true });
  });
  await Promise.all([mkdir(workspace), mkdir(profile), mkdir(outside)]);
  const workspaces = await SshHostWorkspaces.create([workspace], profile);
  return { root, workspace, profile, outside, workspaces, id: workspaces.items[0].id };
}

test('SSH file preview is bounded, hides credentials and never follows workspace links', async t => {
  const { workspace, outside, profile, workspaces, id } = await fixture(t);
  const folder = join(workspace, 'public');
  await mkdir(folder);
  await Promise.all([
    writeFile(join(folder, 'notes.txt'), 'example\n'),
    writeFile(join(workspace, '.env'), 'EXAMPLE=not-for-preview\n'),
    writeFile(join(workspace, 'binary.txt'), Buffer.from([0xff, 0xff])),
    writeFile(join(workspace, 'private-key.txt'), '-----BEGIN OPENSSH PRIVATE KEY-----\nfixture-only\n'),
    writeFile(join(workspace, 'oversized.txt'), 'x'.repeat(256 * 1024 + 1)),
    writeFile(join(outside, 'outside.txt'), 'outside\n'),
  ]);
  await symlink(outside, join(workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const list = await workspaces.list(id, '');
  assert.ok(list.entries.some(item => item.name === 'public' && item.kind === 'directory'));
  assert.ok(list.entries.every(item => !['.env', 'linked'].includes(item.name)));
  assert.deepEqual(await workspaces.read(id, 'public/notes.txt'), { path: 'public/notes.txt', text: 'example\n' });
  for (const path of ['../outside/outside.txt', 'public/../.env', '.git/config', '../profile/ssh-sessions.json',
    '/absolute/path', 'linked/outside.txt', 'binary.txt', 'private-key.txt', 'oversized.txt', '.env'])
    await assert.rejects(workspaces.read(id, path), `Host must reject ${path}`);
  await assert.rejects(workspaces.require('not-a-project'), /Unknown workspace/);
  await assert.rejects(SshHostWorkspaces.create([profile], profile), /separate/);
  await assert.rejects(SshHostWorkspaces.create([dirname(workspace)], profile), /separate/);
});

test('SSH Git preview is local to the allowlisted project and excludes content behind links', async t => {
  const { workspace, outside, profile, workspaces, id } = await fixture(t);
  const git = (...args: string[]) => exec('git', ['-c', 'user.name=DFSC Test', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: workspace });
  await git('init', '-q');
  await writeFile(join(workspace, 'notes.txt'), 'before\n');
  await git('add', 'notes.txt');
  await git('commit', '-qm', 'fixture baseline');
  await writeFile(join(workspace, 'notes.txt'), 'after\n');
  const folder = join(workspace, 'subdirectory');
  await mkdir(folder);
  await writeFile(join(outside, 'external.txt'), 'outside\n');
  await symlink(outside, join(workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const view = await workspaces.diff(id, 'HEAD');
  assert.equal(view.state, 'ready');
  assert.equal(view.root, await realpath(workspace));
  assert.ok(view.files.some(file => file.path === 'notes.txt' && file.status === 'M'));
  // Git for Windows can name files beneath a directory junction in ls-files.
  const linked = view.files.find(file => file.path.endsWith('external.txt'));
  if (linked) {
    assert.equal(linked.unavailable, true);
    assert.equal(linked.added, 0);
    const blocked = await workspaces.fileDiff(id, 'HEAD', linked.path);
    assert.deepEqual(blocked.rows, []);
    assert.equal(blocked.reason, 'unsupported');
  }
  const file = await workspaces.fileDiff(id, 'HEAD', 'notes.txt');
  assert.ok(file.rows.some(row => row.text === 'after'));
  await assert.rejects(workspaces.fileDiff(id, 'HEAD', '../outside/external.txt'), /Invalid workspace path/);
  await assert.rejects(workspaces.diff(id, '--output'), /Invalid comparison base/);
  const child = await SshHostWorkspaces.create([folder], profile);
  assert.equal((await child.diff(child.items[0].id, 'HEAD')).state, 'not-git');
});
