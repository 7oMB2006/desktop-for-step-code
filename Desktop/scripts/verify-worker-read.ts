import assert from 'node:assert/strict';
import { link, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directoryIdentity } from '../electron/external-connector-gateway';
import { workerRead } from '../electron/worker-read';
import { buildWindowsWorkerEdit, buildWindowsWorkerRead } from './build-windows-resident-job.mjs';
import { applyWorkerEdit, proposeWorkerEdit } from '../electron/worker-edit';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

async function verify() {
  const profile = await mkdtemp(join(tmpdir(), 'dfsc-read-'));
  const helper = join(profile, 'windows-worker-read.exe');
  const writer = join(profile, 'windows-worker-edit.exe');
  await Promise.all([buildWindowsWorkerRead(helper), buildWindowsWorkerEdit(writer)]);
  const root = join(profile, 'project'), other = join(profile, 'outside');
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(other);
  await writeFile(join(root, 'src', 'test.txt'), 'hello');
  await writeFile(join(other, 'private'), 'not for export');
  await symlink(other, join(root, 'junction'), 'junction');
  await link(join(other, 'private'), join(root, 'hard'));
  await writeFile(join(root, 'large'), Buffer.alloc(65537, 65));
  const identity = await directoryIdentity(root);
  const signal = new AbortController().signal;
  const read = (path: string, current = () => true) => workerRead(helper, identity, 'read', path, current, signal);
  assert.equal(await read('src/test.txt'), 'hello');
  const list = await workerRead(helper, identity, 'list', '.', () => true, signal);
  assert.ok(list.split('\n').includes('src/'));
  assert.ok(!list.includes('junction'));
  for (const path of ['../outside/private', 'junction/private', 'hard', 'large', 'src/test.txt::$DATA',
    'src/./test.txt', 'src/test.txt.', 'NUL', join(other, 'private'), '\\\\server\\share\\file']) {
    await assert.rejects(read(path), /worker:scope/);
  }
  let calls = 0;
  await assert.rejects(read('src/test.txt', () => ++calls === 1), /worker:scope/);
  const target = join(root, 'src', 'test.txt');
  const propose = (path = 'src/test.txt', find = 'hello') =>
    proposeWorkerEdit(helper, identity, path, find, 'changed', () => true, signal);
  for (const path of ['.git/config.txt', 'src/../test.txt', '../outside/private.txt', 'node_modules/test.js'])
    await assert.rejects(propose(path), /scope/);
  await writeFile(join(other, 'outside.txt'), 'hello');
  await link(join(other, 'outside.txt'), join(root, 'link.txt'));
  await assert.rejects(propose('junction/outside.txt'), /scope/);
  await assert.rejects(propose('link.txt'), /scope/);
  await assert.rejects(propose('src/test.txt', 'l'), /scope/);
  const edit = await propose();
  assert.equal(await applyWorkerEdit(helper, identity, edit, () => true), 'stale');
  let checks = 0;
  assert.equal(await applyWorkerEdit(writer, identity, edit, () => ++checks === 1), 'stale');
  assert.equal(checks, 2);
  checks = 0;
  assert.equal(await applyWorkerEdit(writer, identity, edit, () => {
    if (++checks === 2) throw new Error('authority unavailable');
    return true;
  }), 'stale');
  assert.equal(checks, 2);
  const lateLink = join(other, 'late-link.txt');
  await link(target, lateLink);
  assert.equal(await applyWorkerEdit(writer, identity, edit, () => true), 'stale');
  assert.equal(await readFile(lateLink, 'utf8'), 'hello');
  assert.equal(await readFile(target, 'utf8'), 'hello');
  await rename(target, join(root, 'original.txt'));
  await writeFile(target, 'hello');
  assert.equal(await applyWorkerEdit(writer, identity, edit, () => true), 'stale');
  const replaced = await propose();
  await writeFile(target, 'modified by user');
  assert.equal(await applyWorkerEdit(writer, identity, replaced, () => true), 'stale');
  assert.equal(await readFile(target, 'utf8'), 'modified by user');
  const approved = await propose('src/test.txt', 'modified by user');
  assert.equal(await applyWorkerEdit(writer, identity, approved, () => true), 'applied');
  assert.equal(await applyWorkerEdit(writer, identity, approved, () => true), 'stale');
  assert.equal(await readFile(target, 'utf8'), 'changed');
  assert.equal(await readFile(join(other, 'outside.txt'), 'utf8'), 'hello');
  console.log('Windows edit: separate helpers, ambiguous match, links, revocation, identity, content, readback and replay passed');
  await rename(root, join(profile, 'prior'));
  await rename(other, root);
  await assert.rejects(read('private'), /worker:scope/);
  await removeTestProfile(profile);
  console.log('Windows read/list: bounded file, traversal, links, ADS, names, revocation and root replacement passed');
}

void verify().catch(error => { console.error(error); process.exitCode = 1; });
