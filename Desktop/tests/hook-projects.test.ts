import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HookProjects, nextHookWorkspaceGenerations, restoreHookWorkspaceGenerations } from '../electron/hook-projects';
import { normalizedWorkspaceKey } from '../src/workspace-key';

const key = (path: string) => normalizedWorkspaceKey(path, process.platform);

test('Hook project grants require the same registered physical root and current trust', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dfsc-hook-project-'));
  try {
    const project = join(directory, 'project');
    await mkdir(join(project, '.dfsc'), { recursive: true });
    await writeFile(join(project, '.dfsc', 'hooks.json'), '{"rules":[]}');
    let trusted = false, registered = [project];
    const projects = new HookProjects({ registered: () => registered, generation: () => null,
      name: () => 'Selected project', trusted: async () => trusted });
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
    const projects = new HookProjects({ registered: () => [project], generation: () => null,
      name: () => undefined, trusted: async () => true });
    const [selected] = await projects.list();
    await assert.rejects(projects.proposal(selected.ref), { message: 'hooks:project-file-unavailable' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('offline removal and re-registration cannot recover legacy or new Hook grants after restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dfsc-hook-registration-'));
  try {
    const project = join(directory, 'project'), other = join(directory, 'other'), offline = join(directory, 'offline');
    await mkdir(project);
    await mkdir(other);
    let registered = [project, other];
    let generations = restoreHookWorkspaceGenerations(undefined, registered);
    const reopen = () => new HookProjects({ registered: () => registered, generation: path => generations.get(key(path)),
      name: () => undefined, trusted: async () => true });
    let projects = reopen();
    const root = await realpath(project);
    const info = await stat(root, { bigint: true });
    const legacyRef = createHash('sha256').update(JSON.stringify([
      'dfsc-hook-project-v1', key(root), String(info.dev), String(info.ino), String(info.birthtimeNs),
    ])).digest('hex');
    assert.equal(await projects.workspace(project), legacyRef);
    const untouched = await projects.workspace(other);
    assert.ok(untouched);

    const retired: string[] = [];
    let ref = legacyRef;
    for (let cycle = 0; cycle < 2; ++cycle) {
      retired.push(ref);
      await rename(project, offline);
      projects = reopen(); // No historical in-memory lookup when the directory cannot be resolved.
      assert.equal(await projects.workspace(project), undefined);
      registered = [other];
      const saved = JSON.stringify({ hookWorkspaceGenerations: Object.fromEntries(nextHookWorkspaceGenerations(generations, registered)) });
      generations = restoreHookWorkspaceGenerations(JSON.parse(saved).hookWorkspaceGenerations, registered);
      await rename(offline, project);
      assert.equal(await projects.workspace(project), undefined);

      registered = [project, other];
      generations = nextHookWorkspaceGenerations(generations, registered);
      const persisted = JSON.parse(JSON.stringify(Object.fromEntries(generations)));
      generations = restoreHookWorkspaceGenerations(persisted, registered);
      projects = reopen();
      const current = await projects.workspace(project);
      assert.ok(current && !retired.includes(current));
      for (const older of retired) assert.equal(await projects.authorizedRoot(older), undefined);
      assert.equal(await projects.authorizedRoot(current), root);
      assert.equal(await projects.workspace(other), untouched);
      ref = current;
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('normalizing a registered alias preserves its generation but explicit relocation starts a new one', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dfsc-hook-registration-alias-'));
  try {
    const project = join(directory, 'project'), alias = join(directory, 'alias');
    await mkdir(project);
    await symlink(project, alias, 'junction');
    let registered = [alias];
    let generations = nextHookWorkspaceGenerations(new Map(), registered);
    const projects = new HookProjects({ registered: () => registered, generation: path => generations.get(key(path)),
      name: () => undefined, trusted: async () => true });
    const ref = await projects.workspace(alias);
    assert.ok(ref);
    assert.equal(await projects.workspace(project), ref);

    registered = [project];
    generations = nextHookWorkspaceGenerations(generations, registered, { alias: { from: alias, to: project } });
    assert.equal(await projects.authorizedRoot(ref), await realpath(project));
    assert.equal(await projects.workspace(alias), ref);
    generations = nextHookWorkspaceGenerations(generations, registered, { relocate: project });
    assert.notEqual(await projects.workspace(project), ref);
    assert.equal(await projects.authorizedRoot(ref), undefined);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a project handle resolves only its current primary and never transfers Hook grants on a switch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dfsc-hook-primary-'));
  try {
    const original = join(await realpath(directory), 'original');
    const next = join(await realpath(directory), 'next');
    await mkdir(original);
    await mkdir(next);
    const registered = [original];
    let primary = original;
    let generations = restoreHookWorkspaceGenerations(undefined, registered);
    const reopen = () => new HookProjects({ registered: () => registered, directory: () => primary,
      generation: path => generations.get(key(path)), name: () => 'Stable name', trusted: async root => root === original });
    const initial = reopen();
    const first = await initial.workspace(original);
    assert.ok(first);
    assert.equal(await initial.workspace(next), undefined);
    assert.equal(await initial.authorizedRoot(first), original);

    primary = next;
    generations = nextHookWorkspaceGenerations(generations, registered, { relocate: original });
    const second = await initial.workspace(next);
    assert.ok(second && second !== first);
    assert.equal(await initial.workspace(original), undefined);
    assert.equal(await initial.authorizedRoot(first), undefined);
    assert.deepEqual(await initial.list(), [{ ref: second, label: 'Stable name', trusted: false }]);

    primary = original;
    generations = nextHookWorkspaceGenerations(generations, registered, { relocate: original });
    generations = restoreHookWorkspaceGenerations(Object.fromEntries(generations), registered);
    const restored = reopen();
    assert.notEqual(await restored.workspace(original), first);
    assert.equal(await restored.authorizedRoot(first), undefined);
    assert.equal(await restored.authorizedRoot(second), undefined);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('privately persisted registration metadata never treats a malformed known profile as legacy', () => {
  const first = 'C:\\Users\\test\\Workspace', alias = 'c:/users/test/workspace/';
  const legacy = restoreHookWorkspaceGenerations(undefined, [first], 'win32');
  assert.equal(legacy.get(normalizedWorkspaceKey(alias, 'win32')), null);
  const restored = restoreHookWorkspaceGenerations(Object.fromEntries(legacy), [alias], 'win32');
  assert.deepEqual(restored, legacy);
  const invalid = restoreHookWorkspaceGenerations({ [normalizedWorkspaceKey(alias, 'win32')]: 'invalid' }, [alias], 'win32');
  assert.match(invalid.get(normalizedWorkspaceKey(alias, 'win32'))!, /^[a-f0-9-]{36}$/u);
  assert.notEqual(restoreHookWorkspaceGenerations({}, [alias], 'win32').values().next().value, null);
});
