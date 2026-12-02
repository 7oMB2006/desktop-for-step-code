import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HookProjects } from '../electron/hook-projects';

test('Hook project grants require the same registered physical root and current trust', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dfsc-hook-project-'));
  try {
    const project = join(directory, 'project');
    await mkdir(join(project, '.dfsc'), { recursive: true });
    await writeFile(join(project, '.dfsc', 'hooks.json'), '{"rules":[]}');
    let trusted = false, registered = [project];
    const projects = new HookProjects({ registered: () => registered, name: () => 'Selected project', trusted: async () => trusted });
    const [first] = await projects.list();
    assert.equal(first.trusted, false);
    assert.equal(first.ref, await projects.workspace(project));
    await assert.rejects(projects.proposal(first.ref), /hooks:untrusted-project/);
    trusted = true;
    assert.deepEqual(await projects.proposal(first.ref), { rules: [] });
    assert.equal(await projects.workspace(join(project, '.dfsc')), undefined);
    await rename(project, join(directory, 'retired'));
    await mkdir(project);
    assert.equal(await projects.trusted(first.ref), false);
    assert.notEqual(await projects.workspace(project), first.ref);
    const [replacement] = await projects.list();
    const another = join(directory, 'another');
    await mkdir(another);
    registered = [project, another];
    const choices = await projects.list();
    assert.equal(new Set(choices.map(option => option.label)).size, 2);
    assert.ok(!JSON.stringify(choices).includes(directory));
    registered = [];
    assert.equal(await projects.trusted(replacement.ref), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Hook proposals reject linked directories and keep filesystem errors private', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dfsc-hook-link-'));
  try {
    const project = join(directory, 'project'), outside = join(directory, 'private');
    await mkdir(project);
    await mkdir(outside);
    await writeFile(join(outside, 'hooks.json'), '{"private_sentinel":true}');
    await symlink(outside, join(project, '.dfsc'), 'junction');
    const projects = new HookProjects({ registered: () => [project], name: () => undefined, trusted: async () => true });
    const [selected] = await projects.list();
    await assert.rejects(projects.proposal(selected.ref), { message: 'hooks:project-file-unavailable' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
