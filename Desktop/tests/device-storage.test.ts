import assert from 'node:assert/strict';
import { access, link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { DeviceStorage } from '../electron/device-storage';

const now = Date.UTC(2026, 11, 2);
const old = new Date(now - 8 * 24 * 60 * 60 * 1000);
const recent = new Date(now - 2 * 24 * 60 * 60 * 1000);
const measure = (bytes: number | null, limited = false) => ({ bytes, limited });
const directoryLink = process.platform === 'win32' ? 'junction' : 'dir';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(settle => { resolve = settle; });
  return { promise, resolve };
}

type BrowserFixture = { bytes: number; after: number; fail: boolean; measure?: () => Promise<number> };

async function fixture(t: TestContext, packaged = true) {
  const tempRoot = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(tempRoot, 'dfsc-device-storage-')));
  assert.equal(dirname(root), tempRoot);
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const profileRoot = join(root, 'profile');
  const installRoot = join(root, 'install');
  const runtimeRoot = join(installRoot, 'resources', 'runtime');
  await mkdir(profileRoot);
  const browsers: Record<'personal' | 'agent', BrowserFixture> = {
    personal: { bytes: 23, after: 0, fail: false }, agent: { bytes: 29, after: 0, fail: false },
  };
  const cleared: string[] = [];
  const storage = new DeviceStorage({ profileRoot, installRoot: packaged ? installRoot : undefined, runtimeRoot, now: () => now,
    browserCache: profile => ({
      getCacheSize: async () => browsers[profile].measure?.() ?? browsers[profile].bytes,
      clearCache: async () => {
        cleared.push(profile);
        if (browsers[profile].fail) throw new Error('Simulated cache failure');
        browsers[profile].bytes = browsers[profile].after;
      },
    }),
  });
  const file = async (path: string, size: number, mtime?: Date) => {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, Buffer.alloc(size, 'a'));
    if (mtime) await utimes(target, mtime, mtime);
    return target;
  };
  return { root, profileRoot, storage, browsers, cleared, file };
}

test('app, bundled runtime and profile areas use distinct logical bytes', async t => {
  const { storage, file, root, profileRoot } = await fixture(t);
  await Promise.all([
    file('install/app.exe', 2),
    file('install/resources/runtime/node.exe', 3),
    file('profile/step-runtime/sessions/saved.jsonl', 5),
    file('profile/step-runtime/plugins/package.js', 7),
    file('profile/step-runtime/marketplaces/catalog.json', 11),
    file('profile/workspaces/independent/code.ts', 13),
    file('profile/task-worktrees/project/task/code.ts', 37),
    file('profile/workers-v1/tasks.sqlite', 41),
    file('profile/workers-v1/tasks.sqlite-wal', 3),
    file('profile/workers-v1/worktrees/example/code.ts', 5),
    file('profile/step-runtime/compile-cache/cache', 17),
    file('profile/app-updates/download-cache/installer.exe', 19),
    file('profile/step-runtime/auth.json', 23),
    file('profile/cache/image-previews/image-preview.png', 29),
    file('profile/preferences.json', 31),
  ]);
  await mkdir(join(profileRoot, 'worker-launch-v1'));
  await symlink(join(root, 'install/resources'), join(profileRoot, 'worker-launch-v1/resources'), directoryLink);
  const scan = storage.snapshot();
  assert.equal(storage.snapshot(), scan, 'a refresh joins the in-flight disk scan');
  const result = await scan;
  assert.equal(result.scannedAt, now);
  assert.deepEqual(result.areas, {
    app: measure(2), runtime: measure(3), sessions: measure(5), plugins: measure(18),
    workspaces: measure(13), worktrees: measure(37), workers: measure(49), 'runtime-cache': measure(17), updates: measure(19), other: measure(83),
  });
  assert.deepEqual(result.cleanups, {
    'image-previews': measure(29), 'browser-personal': measure(23), 'browser-agent': measure(29), 'crash-logs': measure(0),
  });
});

test('unpackaged, missing and invalid roots stay distinguishable', async t => {
  const { storage, file } = await fixture(t, false);
  await file('profile/step-runtime/sessions', 8);
  const { areas, folders } = await storage.snapshot();
  assert.deepEqual(areas.app, measure(null));
  assert.deepEqual(areas.runtime, measure(0));
  assert.deepEqual(areas.sessions, measure(null, true));
  assert.deepEqual(areas.plugins, measure(0));
  assert.deepEqual(folders, []);
  for (const id of ['app', 'runtime', 'sessions']) assert.equal(await storage.resolveFolder(id), undefined);
});

test('folder shortcuts map only to exact owned directories, even when empty', async t => {
  const { root, profileRoot, storage } = await fixture(t);
  const targets = {
    app: process.platform === 'darwin' ? join(root, 'install', 'Contents') : join(root, 'install'),
    runtime: join(root, 'install', 'resources', 'runtime'),
    sessions: join(profileRoot, 'step-runtime', 'sessions'),
    workspaces: join(profileRoot, 'workspaces', 'independent'),
    worktrees: join(profileRoot, 'task-worktrees'),
    'runtime-cache': join(profileRoot, 'step-runtime', 'compile-cache'),
    updates: join(profileRoot, 'app-updates', 'download-cache'),
    'image-previews': join(profileRoot, 'cache', 'image-previews'),
    'crash-logs': join(profileRoot, 'logs'),
  };
  for (const path of Object.values(targets)) await mkdir(path, { recursive: true });
  const snapshot = await storage.snapshot();
  assert.deepEqual(snapshot.folders, Object.keys(targets));
  assert.deepEqual(snapshot.cleanups['image-previews'], measure(0));
  assert.equal(JSON.stringify(snapshot).includes(profileRoot), false);
  for (const [id, path] of Object.entries(targets)) assert.equal(await storage.resolveFolder(id), path);
  for (const id of ['plugins', 'other', 'browser-personal', 'browser-agent', '__proto__', '../logs', targets.sessions, null])
    await assert.rejects(storage.resolveFolder(id), /Unknown device storage folder/);
});

test('folder shortcuts revalidate the path after scanning and refuse a missing or redirected directory', async t => {
  const { root, profileRoot, storage } = await fixture(t, false);
  const logs = join(profileRoot, 'logs');
  const displaced = join(root, 'displaced-logs');
  await mkdir(logs);
  assert.deepEqual((await storage.snapshot()).folders, ['crash-logs']);
  await rename(logs, displaced);
  assert.equal(await storage.resolveFolder('crash-logs'), undefined);
  await symlink(displaced, logs, directoryLink);
  assert.equal(await storage.resolveFolder('crash-logs'), undefined);
  assert.deepEqual((await storage.snapshot()).folders, []);
});

test('path junctions neither contribute outside bytes nor authorize a cleanup', async t => {
  const { root, profileRoot, storage, file } = await fixture(t, false);
  const foreignPreview = await file('foreign/image-previews/image-preview.png', 100);
  await file('profile/workspaces/independent/owned.ts', 5);
  await symlink(join(root, 'foreign'), join(profileRoot, 'cache'), directoryLink);
  await symlink(join(root, 'foreign'), join(profileRoot, 'workspaces', 'independent', 'linked'), directoryLink);
  const result = await storage.snapshot();
  assert.deepEqual(result.areas.workspaces, measure(5, true));
  assert.deepEqual(result.cleanups['image-previews'], measure(null, true));
  assert.deepEqual(result.folders, ['workspaces']);
  assert.equal(await storage.resolveFolder('image-previews'), undefined);
  assert.deepEqual(await storage.clear('image-previews'), {
    status: 'failed', removedBytes: null, remaining: measure(null, true),
  });
  assert.equal((await readFile(foreignPreview)).length, 100);
});

test('crash log cleanup skips recent, unfinished, unknown and hardlinked files', async t => {
  const { profileRoot, storage, file } = await fixture(t, false);
  const stem = 'crash-2026-11-20T11-22-33-444Z-';
  const expired = await file(`profile/logs/${stem}deadbeef.log`, 11, old);
  const preserved = await Promise.all([
    file(`profile/logs/${stem}defea7ed.log`, 13, recent),
    file(`profile/logs/${stem}defea7ed.log.12ab34cd.tmp`, 17, old),
    file('profile/logs/support.log', 19, old),
    file(`profile/logs/nested/${stem}deadbeef.log`, 23, old),
    file('profile/step-runtime/sessions/chat.jsonl', 29, old),
    file('outside-a-log.log', 31, old),
  ]);
  const linked = join(profileRoot, 'logs', `${stem}12ab34cd.log`);
  await link(preserved.at(-1)!, linked);
  assert.deepEqual((await storage.snapshot()).cleanups['crash-logs'], measure(11, true));
  assert.deepEqual(await storage.clear('crash-logs'), { status: 'partial', removedBytes: 11, remaining: measure(0, true) });
  await assert.rejects(access(expired), { code: 'ENOENT' });
  await Promise.all([...preserved, linked].map(path => access(path)));
});

test('clearing fixed image cache files waits for an active reveal and leaves other exports untouched', async t => {
  const { storage, file } = await fixture(t, false);
  const image = await file('profile/cache/image-previews/image-preview.jpg', 7);
  const output = await file('profile/cache/image-previews/user-copy.jpg', 11);
  const attachment = await file('profile/cache/session-attachment-exports/export.png', 13);
  const running = deferred<void>(), hold = deferred<void>();
  const reveal = storage.withImagePreviews(async () => { running.resolve(); await hold.promise; });
  await running.promise;
  const clear = storage.clear('image-previews');
  try { assert.equal((await readFile(image)).length, 7); }
  finally { hold.resolve(); }
  await reveal;
  assert.deepEqual(await clear, { status: 'cleared', removedBytes: 7, remaining: measure(0) });
  await assert.rejects(access(image), { code: 'ENOENT' });
  await Promise.all([access(output), access(attachment)]);
});

test('browser cleanup is per HTTP partition and reports failed or re-created cache honestly', async t => {
  const { storage, browsers, cleared } = await fixture(t, false);
  for (const id of ['../logs', 'app', 'runtime-cache', '__proto__', { id: 'browser-agent' }, undefined])
    await assert.rejects(storage.clear(id), /Unknown device storage cleanup/);
  assert.deepEqual(cleared, []);
  browsers.personal.after = 3;
  assert.deepEqual(await storage.clear('browser-personal'), { status: 'partial', removedBytes: 20, remaining: measure(3) });
  assert.equal(browsers.agent.bytes, 29);
  browsers.agent.fail = true;
  assert.deepEqual(await storage.clear('browser-agent'), { status: 'failed', removedBytes: null, remaining: measure(29) });
  assert.deepEqual(cleared, ['personal', 'agent']);
  browsers.agent.bytes = -1;
  assert.deepEqual((await storage.snapshot()).cleanups['browser-agent'], measure(null, true));
});

test('a confirmation expires while waiting behind an earlier cleanup', { timeout: 5000 }, async t => {
  const { storage, browsers, cleared } = await fixture(t, false);
  const measuring = deferred<void>(), measurement = deferred<number>();
  browsers.personal.measure = () => {
    delete browsers.personal.measure;
    measuring.resolve();
    return measurement.promise;
  };
  const first = storage.clear('browser-personal');
  await measuring.promise;
  let current = true;
  const second = storage.clear('browser-agent', () => {
    if (!current) throw new Error('Stale cleanup confirmation');
  });
  const rejected = assert.rejects(second, /Stale cleanup confirmation/);
  current = false;
  measurement.resolve(23);
  await Promise.all([first, rejected]);
  assert.deepEqual(cleared, ['personal']);
  assert.equal(browsers.agent.bytes, 29);
});

test('a confirmation expires while waiting behind an active image reveal', { timeout: 5000 }, async t => {
  const { storage, file } = await fixture(t, false);
  const image = await file('profile/cache/image-previews/image-preview.png', 7);
  const revealing = deferred<void>(), hold = deferred<void>(), cleanupStarted = deferred<void>();
  const reveal = storage.withImagePreviews(async () => { revealing.resolve(); await hold.promise; });
  await revealing.promise;
  let current = true;
  const cleanup = storage.clear('image-previews', () => {
    if (!current) throw new Error('Stale cleanup confirmation');
    cleanupStarted.resolve();
  });
  const rejected = assert.rejects(cleanup, /Stale cleanup confirmation/);
  await cleanupStarted.promise;
  current = false;
  hold.resolve();
  await Promise.all([reveal, rejected]);
  assert.equal((await readFile(image)).length, 7);
});

test('browser cleanup rechecks confirmation after measuring before clearing', { timeout: 5000 }, async t => {
  const { storage, browsers, cleared } = await fixture(t, false);
  const measuring = deferred<void>(), measurement = deferred<number>();
  browsers.personal.measure = () => {
    measuring.resolve();
    return measurement.promise;
  };
  let current = true;
  const cleanup = storage.clear('browser-personal', () => {
    if (!current) throw new Error('Stale cleanup confirmation');
  });
  const rejected = assert.rejects(cleanup, /Stale cleanup confirmation/);
  await measuring.promise;
  current = false;
  measurement.resolve(23);
  await rejected;
  assert.deepEqual(cleared, []);
  assert.equal(browsers.personal.bytes, 23);
});

test('a completed cleanup detaches an older scan without losing a newer in-flight scan', { timeout: 5000 }, async t => {
  const { storage, browsers, file } = await fixture(t, false);
  await file('profile/cache/image-previews/image-preview.png', 7);
  const measurements = [0, 1].map(() => ({ started: deferred<void>(), value: deferred<number>() }));
  let requests = 0;
  browsers.personal.measure = () => {
    const measurement = measurements[requests++];
    if (!measurement) return Promise.resolve(23);
    measurement.started.resolve();
    return measurement.value.promise;
  };
  const old = storage.snapshot();
  try {
    await measurements[0].started.promise;
    assert.equal((await storage.clear('image-previews')).removedBytes, 7);
    const fresh = storage.snapshot();
    assert.notEqual(fresh, old);
    await measurements[1].started.promise;
    measurements[0].value.resolve(23);
    await old;
    assert.equal(storage.snapshot(), fresh);
    measurements[1].value.resolve(23);
    assert.deepEqual((await fresh).cleanups['image-previews'], measure(0));
    assert.equal(requests, 2);
  } finally {
    for (const measurement of measurements) measurement.value.resolve(23);
  }
});
