import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, link, lstat, mkdir, readFile, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { CapabilityService } from '../electron/capability-service';
import { capabilityFailureCode } from '../electron/capability-failure.mjs';
import { digest, isAgentTeamOriginalFingerprint, isAgentTeamOriginalReceipt, packageFingerprint, recordedPackageFingerprint, writeReceipts } from '../electron/plugin-files.mjs';
import { PluginLibrary } from '../electron/plugin-library.mjs';
import { verifyPackage, withVerifiedPackage } from '../electron/plugin-read-scope.mjs';
import { inspectPluginUpdate, recoverPluginUpdate } from '../electron/plugin-update.mjs';
import type { RpcProcess } from '../electron/runtime';
import type { CapabilityCatalog } from '../src/capabilities';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

const approved = 'b6121b0f8b6d029174fba51bf6e917fdb6961275fbcfb9c13c661c8c5973fd7b';
const sample = process.env.STEP_AGENT_TEAM_APPROVED_SAMPLE;
const { createCapabilitySettings } = await import(pathToFileURL(resolve('electron/capability-settings.mjs')).href);
const { applyPluginUpdate } = await import(pathToFileURL(resolve('electron/plugin-update.mjs')).href);

async function fixture(t: test.TestContext, source?: string) {
  const created = await mkdtemp(join(tmpdir(), 'dfsc-agent-team-state-'));
  const root = await realpath(created);
  t.after(() => removeTestProfile(created));
  const directory = join(root, 'plugins', 'agent-team');
  if (source) {
    await mkdir(join(root, 'plugins'));
    await cp(source, directory, { recursive: true });
  } else {
    await mkdir(join(directory, 'server'), { recursive: true });
    await writeFile(join(directory, 'step.plugin.json'), JSON.stringify({ id: 'agent-team', version: '2.0.0' }));
    await writeFile(join(directory, 'README.md'), '# Package\n');
    await writeFile(join(directory, 'server/main.mjs'), 'export const main = true;\n');
  }
  const original = await packageFingerprint(directory);
  return { root, directory, original, state: join(directory, 'state') };
}

async function stateFile(directory: string, name = 'teams.json', value = '{"teams":{}}') {
  await mkdir(join(directory, 'state'), { recursive: true });
  await writeFile(join(directory, 'state', name), value);
}

function receipt(fingerprint = approved, id = 'agent-team') {
  return { instance: randomUUID(), folder: 'agent-team', id, source: 'fixture-source',
    marketplace: 'fixture', fingerprint, state: 'installed' as const };
}

async function profile(t: test.TestContext, withState: boolean, source?: string) {
  const f = await fixture(t, source);
  for (const path of ['desktop-plugins', 'marketplaces', 'agent']) await mkdir(join(f.root, path));
  const previous = receipt();
  await writeReceipts(f.root, { version: 1, installations: [previous] });
  if (withState) await stateFile(f.directory);
  const old = { HOME: process.env.HOME, STEPCODE_STORAGE_ROOT_DIR: process.env.STEPCODE_STORAGE_ROOT_DIR,
    STEP_CODING_AGENT_DIR: process.env.STEP_CODING_AGENT_DIR };
  Object.assign(process.env, { HOME: f.root, STEPCODE_STORAGE_ROOT_DIR: f.root, STEP_CODING_AGENT_DIR: join(f.root, 'agent') });
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const manifest = async (directory: string) => ({
    manifest: JSON.parse(await readFile(join(directory, 'step.plugin.json'), 'utf8')), errors: [],
  });
  let uninstalls = 0;
  const upstream = {
    async listInstalledStepPlugins() {
      const { manifest: installed } = await manifest(f.directory);
      return { plugins: [{ id: installed.id, rootPath: f.directory, name: installed.id,
        version: installed.version, mcpServers: [], warnings: [] }], warnings: [] };
    },
    readStepPluginManifest: manifest,
    async uninstallPlugin() { uninstalls++; },
    readStepConfig() { return {}; },
    async listMarketplaceSources() { return []; },
    async discoverStepPluginResourcePaths() { return { skillPaths: [], warnings: [] }; },
    SettingsManager: { fromStorage() { return {}; } },
    DefaultPackageManager: class { async resolve() { return { skills: [] }; } },
  };
  const manager = createCapabilitySettings(upstream, { root: f.root });
  return { ...f, previous, manager, upstream, uninstalls: () => uninstalls };
}

test('the exception is limited to the exact original Agent Team receipt', () => {
  assert.equal(isAgentTeamOriginalFingerprint(approved), true);
  assert.equal(isAgentTeamOriginalFingerprint('a'.repeat(64)), false);
  assert.equal(isAgentTeamOriginalReceipt('agent-team', approved), true);
  for (const [id, fingerprint] of [
    ['other', approved], ['Agent-Team', approved], ['agent-team', 'a'.repeat(64)],
    ['agent-team', approved.toUpperCase()], ['agent-team ', approved],
  ]) assert.equal(isAgentTeamOriginalReceipt(id, fingerprint), false);
  assert.equal(capabilityFailureCode({ code: 'plugin-state-preservation-required' }), 'plugin-state-preservation-required');
});

test('only the recorded exception ignores the allowed mutable state files', async t => {
  const f = await fixture(t);
  for (const [name, value] of [
    ['teams.json', '{"version":3}'], ['teams.json.lock', '{"pid":123}'],
    ['teams.json.123.tmp', '{"pending":true}'], ['teams.json.corrupt-1796450000000', 'corrupt'],
  ]) await stateFile(f.directory, name, value);
  const full = await packageFingerprint(f.directory);
  assert.notEqual(full, f.original);
  assert.equal(await recordedPackageFingerprint(f.directory, 'agent-team', approved), f.original);
  assert.equal(await recordedPackageFingerprint(f.directory, 'other', approved), full);
  assert.equal(await recordedPackageFingerprint(f.directory, 'agent-team', 'a'.repeat(64)), full);
  const state = await readFile(join(f.state, 'teams.json'));
  await writeFile(join(f.state, 'teams.json'), '{"version":4,"teams":{"kept":true}}');
  assert.equal(await recordedPackageFingerprint(f.directory, 'agent-team', approved), f.original);
  assert.notDeepEqual(await readFile(join(f.state, 'teams.json')), state);
  await writeFile(join(f.directory, 'server/main.mjs'), 'export const main = false;\n');
  assert.notEqual(await recordedPackageFingerprint(f.directory, 'agent-team', approved), f.original);
});

for (const name of ['unexpected.json', 'teams.json.abc.tmp', 'teams.json..tmp', 'teams.json.2.tmp.extra',
  'teams.json.corrupt-', 'teams.json.corrupt-latest']) {
  test(`mutable state rejects an unexpected file: ${name}`, async t => {
    const f = await fixture(t);
    await stateFile(f.directory, name);
    await assert.rejects(recordedPackageFingerprint(f.directory, 'agent-team', approved), /stale/);
  });
}

test('mutable state rejects directories, hard links and directory junctions', async t => {
  const nested = await fixture(t);
  await mkdir(join(nested.state, 'teams.json'), { recursive: true });
  await assert.rejects(recordedPackageFingerprint(nested.directory, 'agent-team', approved), /stale/);

  const hard = await fixture(t);
  await mkdir(hard.state);
  const outside = join(hard.root, 'outside.json');
  await writeFile(outside, 'do not read');
  await link(outside, join(hard.state, 'teams.json'));
  await assert.rejects(recordedPackageFingerprint(hard.directory, 'agent-team', approved), /stale/);
  assert.equal(await readFile(outside, 'utf8'), 'do not read');

  const junction = await fixture(t);
  const external = join(junction.root, 'external');
  await mkdir(external);
  await symlink(external, junction.state, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(recordedPackageFingerprint(junction.directory, 'agent-team', approved), /stale/);
});

test('mutable state rejects file symlinks where the host permits creating them', async t => {
  const f = await fixture(t);
  await mkdir(f.state);
  const outside = join(f.root, 'outside.json');
  await writeFile(outside, 'outside');
  try { await symlink(outside, join(f.state, 'teams.json'), 'file'); }
  catch (error) {
    if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      t.skip('Creating file symlinks requires host privileges');
      return;
    }
    throw error;
  }
  await assert.rejects(recordedPackageFingerprint(f.directory, 'agent-team', approved), /stale/);
  assert.equal(await readFile(outside, 'utf8'), 'outside');
});

test('mutable state entries are bounded', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  await mkdir(f.state);
  for (let i = 0; i < 1025; i++) await writeFile(join(f.state, `teams.json.${i}.tmp`), '');
  await assert.rejects(recordedPackageFingerprint(f.directory, 'agent-team', approved), /stale/);
});

for (const withState of [false, true]) {
  test(`update and uninstall reject the original receipt ${withState ? 'with' : 'without'} state`, async t => {
    const f = await profile(t, withState);
    const receiptsPath = join(f.root, 'desktop-plugins/installations.json');
    const before = await readFile(receiptsPath), readme = await readFile(join(f.directory, 'README.md'));
    const update = { action: 'plugin-update', id: 'agent-team', name: 'agent-team', marketplace: 'fixture',
      expectedOldFingerprint: approved, expectedSource: f.previous.source, expectedInstance: f.previous.instance };
    await assert.rejects(f.manager.preflightUpdate(update), { code: 'plugin-state-preservation-required' });
    await assert.rejects(f.manager.mutate(update), { code: 'plugin-state-preservation-required' });
    await assert.rejects(f.manager.mutate({ action: 'plugin-remove', id: 'agent-team' }),
      { code: 'plugin-state-preservation-required' });
    assert.equal(f.uninstalls(), 0);
    assert.deepEqual(await readFile(receiptsPath), before);
    assert.deepEqual(await readFile(join(f.directory, 'README.md')), readme);
    if (withState) assert.equal(await readFile(join(f.state, 'teams.json'), 'utf8'), '{"teams":{}}');
    else await assert.rejects(lstat(f.state), { code: 'ENOENT' });
    await assert.rejects(lstat(join(f.root, 'desktop-plugins/bindings/agent-team.json')), { code: 'ENOENT' });
  });
}

test('the uninstall protection does not extend to another plugin', async t => {
    const f = await profile(t, true);
    f.previous.id = 'another-plugin';
    await writeFile(join(f.directory, 'step.plugin.json'), JSON.stringify({ id: f.previous.id, version: '2.0.0' }));
    await writeReceipts(f.root, { version: 1, installations: [f.previous] });
    await f.manager.mutate({ action: 'plugin-remove', id: f.previous.id });
    assert.equal(f.uninstalls(), 1);
    assert.equal(await readFile(join(f.state, 'teams.json'), 'utf8'), '{"teams":{}}');
});

for (const receiptKind of ['missing', 'empty', 'stale'] as const) for (const withState of [false, true]) {
  test(`uninstall preserves an Agent Team installation with a ${receiptKind} receipt ${withState ? 'with' : 'without'} state`, async t => {
    const f = await profile(t, withState);
    const receiptsPath = join(f.root, 'desktop-plugins/installations.json');
    if (receiptKind === 'missing') await unlink(receiptsPath);
    if (receiptKind === 'empty') await writeReceipts(f.root, { version: 1, installations: [] });
    if (receiptKind === 'stale') {
      f.previous.fingerprint = 'a'.repeat(64);
      await writeReceipts(f.root, { version: 1, installations: [f.previous] });
    }
    const before = await readFile(receiptsPath).catch(() => undefined);
    await assert.rejects(f.manager.mutate({ action: 'plugin-remove', id: 'agent-team' }),
      { code: 'plugin-state-preservation-required' });
    assert.equal(f.uninstalls(), 0);
    assert.deepEqual(await readFile(receiptsPath).catch(() => undefined), before);
    assert.equal(await readFile(join(f.directory, 'README.md'), 'utf8'), '# Package\n');
    if (withState) assert.equal(await readFile(join(f.state, 'teams.json'), 'utf8'), '{"teams":{}}');
    else await assert.rejects(lstat(f.state), { code: 'ENOENT' });
    await assert.rejects(lstat(join(f.root, 'desktop-plugins/bindings/agent-team.json')), { code: 'ENOENT' });
  });
}

test('a different verified Agent Team revision can proceed through Desktop removal', async t => {
  const f = await profile(t, false);
  f.previous.fingerprint = await packageFingerprint(f.directory);
  assert.notEqual(f.previous.fingerprint, approved);
  await writeReceipts(f.root, { version: 1, installations: [f.previous] });
  await f.manager.mutate({ action: 'plugin-remove', id: 'agent-team' });
  assert.equal(f.uninstalls(), 1);
});

for (const withState of [false, true]) {
  test(`the transaction layer independently rejects the original receipt ${withState ? 'with' : 'without'} state`, async t => {
    const f = await profile(t, withState);
    const transaction = randomUUID(), staging = join(f.root, 'desktop-plugins', `update-${transaction}`);
    await mkdir(join(staging, 'candidate'), { recursive: true });
    await writeFile(join(staging, 'candidate/step.plugin.json'), '{"id":"agent-team","version":"3.0.0"}');
    const next = { ...f.previous, fingerprint: await packageFingerprint(join(staging, 'candidate')) };
    const journal = { transaction, previous: f.previous, next, binding: null };
    const before = await readFile(join(f.root, 'desktop-plugins/installations.json'));
    await assert.rejects(applyPluginUpdate(f.root, journal), { code: 'plugin-state-preservation-required' });
    assert.deepEqual(await readFile(join(f.root, 'desktop-plugins/installations.json')), before);
    await assert.rejects(lstat(join(f.root, 'desktop-plugins/update-transaction.json')), { code: 'ENOENT' });
    assert.ok((await lstat(f.directory)).isDirectory());
    if (withState) assert.equal(await readFile(join(f.state, 'teams.json'), 'utf8'), '{"teams":{}}');
  });
}

async function approvedProfile(t: test.TestContext) {
  assert.ok(sample, 'Set STEP_AGENT_TEAM_APPROVED_SAMPLE to the read-only approved package');
  // The sample is only copied into a registered temporary profile; it is never executed.
  const f = await profile(t, false, sample);
  assert.equal(await packageFingerprint(f.directory), approved, 'The explicit sample must be the exact approved package');
  return f;
}

test('the approved package remains recorded and its documentation survives state changes',
  { skip: !sample && 'Set STEP_AGENT_TEAM_APPROVED_SAMPLE to test the exact community package' }, async t => {
    const f = await approvedProfile(t);
    await stateFile(f.directory, 'teams.json', '{"teams":{"one":{"status":"running"}}}');
    const catalog = await f.manager.catalog();
    const plugin = catalog.plugins.find((item: { id: string }) => item.id === 'agent-team');
    assert.equal(plugin.installationSource.status, 'recorded');
    assert.equal(plugin.packageDescriptor.fingerprint, approved);
    const target = await f.manager.targetCatalog({ descriptor: plugin.packageDescriptor });
    assert.equal(target.plugins[0].packageDescriptor.provenance, 'recorded');
    const library = new PluginLibrary(f.root);
    const projected = await library.project(catalog as CapabilityCatalog);
    const ref = projected.plugins[0].package!.ref;
    assert.ok((await library.document({ ref, path: 'README.md' })).text.length > 0);
    const descriptor = library.referenceSnapshot(ref).descriptor;
    await withVerifiedPackage(descriptor, async scope => {
      await stateFile(f.directory, 'teams.json', '{"teams":{"one":{"status":"done"}}}');
      await verifyPackage(descriptor, scope);
    });
    assert.ok((await library.document({ ref, path: 'README.md' })).text.length > 0);
    for (const changed of [
      { ...descriptor, kind: 'available' as const },
      { ...descriptor, provenance: 'unknown' as const },
      { ...descriptor, instance: undefined },
      { ...descriptor, id: 'other' },
      { ...descriptor, fingerprint: '0'.repeat(64) },
    ]) await assert.rejects(verifyPackage(changed), /stale/);

    const service = new CapabilityService({ root: f.root, node: 'unused', runtime: 'unused', environment: () => ({}),
      createWorker: () => ({
        start() {}, async stopManagement() {},
        async request(type: string, args: { input?: unknown }) {
          assert.equal(type, 'target-catalog');
          return f.manager.targetCatalog(args.input);
        },
      } as unknown as RpcProcess),
    });
    t.after(() => service.stop());
    const serviceLibrary = (service as unknown as { library: PluginLibrary }).library;
    const serviceView = await serviceLibrary.project(catalog as CapabilityCatalog);
    await assert.rejects(service.preflightRemoval({ id: 'agent-team', ref: serviceView.plugins[0].package!.ref }),
      /capability:plugin-state-preservation-required/);
    await writeFile(join(f.directory, 'README.md'), '# Changed package\n');
    await assert.rejects(library.document({ ref, path: 'README.md' }), /stale/);
    assert.equal(await readFile(join(f.state, 'teams.json'), 'utf8'), '{"teams":{"one":{"status":"done"}}}');
  });

async function recoveryFixture(t: test.TestContext, phase: 'prepared' | 'committed', withState: boolean,
  version: 1 | 2 = 1) {
  const f = await approvedProfile(t), transaction = randomUUID();
  const staging = join(f.root, 'desktop-plugins', `update-${transaction}`), backup = join(staging, 'previous');
  const target = f.directory, candidate = join(staging, 'candidate');
  await mkdir(staging);
  if (withState) await stateFile(target, 'teams.json', '{"preserve":"original"}');
  await rename(target, backup);
  await cp(sample!, target, { recursive: true });
  await writeFile(join(target, 'README.md'), '# Candidate\n');
  const next = { ...f.previous, fingerprint: await packageFingerprint(target) };
  const journal = { version, transaction, previous: f.previous, next, binding: null, phase,
    ...(version === 2 ? { nextBinding: null, snapshot: null } : {}) };
  await writeReceipts(f.root, { version: 1, installations: [phase === 'committed' ? next : f.previous] });
  const journalPath = join(f.root, 'desktop-plugins/update-transaction.json');
  await writeFile(journalPath, JSON.stringify(journal));
  return { ...f, staging, backup, target, candidate, next, journalPath };
}

async function syntheticRecovery(t: test.TestContext, options: {
  version: 1 | 2; phase: 'prepared' | 'committed'; backup: boolean; withState: boolean; id?: string;
}) {
  const f = await profile(t, false), transaction = randomUUID();
  const previous = { ...f.previous, id: options.id ?? f.previous.id };
  const next = { ...previous, fingerprint: 'a'.repeat(64) };
  const staging = join(f.root, 'desktop-plugins', `update-${transaction}`);
  const candidate = join(staging, 'candidate'), discard = join(staging, 'discard'), backup = join(staging, 'previous');
  await mkdir(candidate, { recursive: true });
  await mkdir(discard);
  await writeFile(join(candidate, 'sentinel'), 'candidate');
  await writeFile(join(discard, 'sentinel'), 'discard');
  const paths = [
    join(f.directory, 'step.plugin.json'), join(f.directory, 'README.md'),
    join(candidate, 'sentinel'), join(discard, 'sentinel'),
  ];
  if (options.withState) {
    for (const name of ['teams.json', 'teams.json.lock', 'teams.json.123.tmp', 'teams.json.corrupt-123']) {
      await stateFile(f.directory, name, `preserved ${name}`);
      paths.push(join(f.state, name));
    }
  }
  if (options.backup) {
    await cp(f.directory, backup, { recursive: true });
    paths.push(join(backup, 'README.md'));
    if (options.withState) {
      for (const name of ['teams.json', 'teams.json.lock', 'teams.json.123.tmp', 'teams.json.corrupt-123'])
        paths.push(join(backup, 'state', name));
    }
  }
  await writeReceipts(f.root, { version: 1, installations: [options.phase === 'committed' ? next : previous] });
  const receiptsPath = join(f.root, 'desktop-plugins/installations.json');
  paths.push(receiptsPath);
  let binding = null, extra = {};
  if (options.version === 2) {
    const schemaHash = 'b'.repeat(64), oldRevision = 'c'.repeat(64), newRevision = 'd'.repeat(64);
    const snapshot = (revision: string) => ({ version: 1, instance: previous.instance, id: previous.id,
      revision, schemaHash, values: { preserved: revision } });
    const oldSnapshot = snapshot(oldRevision), newSnapshot = snapshot(newRevision);
    binding = { version: 1, instance: previous.instance, id: previous.id, fingerprint: previous.fingerprint,
      schemaHash, revision: oldRevision, contentHash: digest(JSON.stringify(oldSnapshot)) };
    const nextBinding = { ...binding, fingerprint: next.fingerprint, revision: newRevision,
      contentHash: digest(JSON.stringify(newSnapshot)) };
    extra = { nextBinding, snapshot: { revision: newRevision, contentHash: nextBinding.contentHash } };
    const bindings = join(f.root, 'desktop-plugins/bindings');
    const settings = join(f.root, 'desktop-plugins/settings', previous.instance);
    await mkdir(bindings);
    await mkdir(settings, { recursive: true });
    const bindingPath = join(bindings, `${previous.folder}.json`);
    const oldPath = join(settings, `${oldRevision}.json`), newPath = join(settings, `${newRevision}.json`);
    await writeFile(bindingPath, JSON.stringify(options.phase === 'committed' ? nextBinding : binding));
    await writeFile(oldPath, JSON.stringify(oldSnapshot));
    await writeFile(newPath, JSON.stringify(newSnapshot));
    paths.push(bindingPath, oldPath, newPath);
  }
  const journal = { version: options.version, transaction, previous, next, binding, phase: options.phase, ...extra };
  const journalPath = join(f.root, 'desktop-plugins/update-transaction.json');
  await writeFile(journalPath, JSON.stringify(journal));
  paths.push(journalPath);
  const before = await Promise.all(paths.map(path => readFile(path)));
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await inspectPluginUpdate(f.root), { id: previous.id, fingerprint: digest(before.at(-1)!) });
    await assert.rejects(recoverPluginUpdate(f.root), { code: 'update-recovery-required' });
    assert.deepEqual(await Promise.all(paths.map(path => readFile(path))), before);
    assert.ok((await lstat(staging)).isDirectory());
    if (!options.backup) await assert.rejects(lstat(backup), { code: 'ENOENT' });
  }
}

for (const version of [1, 2] as const) for (const phase of ['prepared', 'committed'] as const)
  for (const backup of [false, true]) for (const withState of [false, true]) {
    test(`synthetic v${version} ${phase} recovery preserves files (backup=${backup}, state=${withState})`, async t => {
      await syntheticRecovery(t, { version, phase, backup, withState });
    });
  }

test('the original package fingerprint blocks recovery even if the journal misidentifies its plugin', async t => {
  await syntheticRecovery(t, { version: 2, phase: 'prepared', backup: true, withState: true, id: 'misidentified' });
});

for (const version of [1, 2] as const) for (const withState of [false, true]) {
  test(`version ${version} prepared recovery preserves the approved previous package ${withState ? 'with' : 'without'} state`,
    { skip: !sample && 'Set STEP_AGENT_TEAM_APPROVED_SAMPLE to test recovery of the exact package' }, async t => {
      const f = await recoveryFixture(t, 'prepared', withState, version);
      const before = await readFile(f.journalPath);
      await assert.rejects(recoverPluginUpdate(f.root), { code: 'update-recovery-required' });
      assert.deepEqual(await readFile(f.journalPath), before);
      assert.equal(await readFile(join(f.target, 'README.md'), 'utf8'), '# Candidate\n');
      assert.equal(await recordedPackageFingerprint(f.backup, 'agent-team', approved), approved);
      if (withState) assert.equal(await readFile(join(f.backup, 'state/teams.json'), 'utf8'), '{"preserve":"original"}');
      else await assert.rejects(lstat(join(f.backup, 'state')), { code: 'ENOENT' });
      assert.ok((await lstat(f.staging)).isDirectory());
      assert.deepEqual(JSON.parse(await readFile(join(f.root, 'desktop-plugins/installations.json'), 'utf8')).installations,
        [f.previous]);
    });

  test(`version ${version} committed recovery retains the approved backup ${withState ? 'with' : 'without'} state`,
    { skip: !sample && 'Set STEP_AGENT_TEAM_APPROVED_SAMPLE to test recovery of the exact package' }, async t => {
      const f = await recoveryFixture(t, 'committed', withState, version);
      const before = await readFile(f.journalPath);
      await assert.rejects(recoverPluginUpdate(f.root), { code: 'update-recovery-required' });
      assert.deepEqual(await readFile(f.journalPath), before);
      assert.equal(await readFile(join(f.target, 'README.md'), 'utf8'), '# Candidate\n');
      assert.equal(await recordedPackageFingerprint(f.backup, 'agent-team', approved), approved);
      if (withState) assert.equal(await readFile(join(f.backup, 'state/teams.json'), 'utf8'), '{"preserve":"original"}');
      assert.deepEqual(JSON.parse(await readFile(join(f.root, 'desktop-plugins/installations.json'), 'utf8')).installations,
        [f.next]);
    });
}

for (const version of [1, 2] as const) {
  test(`version ${version} prepared recovery preserves the original target when there is no backup`,
    { skip: !sample && 'Set STEP_AGENT_TEAM_APPROVED_SAMPLE to test recovery of the exact package' }, async t => {
      const f = await recoveryFixture(t, 'prepared', true, version);
      await rename(f.target, f.candidate);
      await rename(f.backup, f.target);
      const before = await readFile(f.journalPath);
      await assert.rejects(recoverPluginUpdate(f.root), { code: 'update-recovery-required' });
      assert.equal(await recordedPackageFingerprint(f.target, 'agent-team', approved), approved);
      assert.equal(await readFile(join(f.target, 'state/teams.json'), 'utf8'), '{"preserve":"original"}');
      assert.equal(await readFile(join(f.candidate, 'README.md'), 'utf8'), '# Candidate\n');
      assert.deepEqual(await readFile(f.journalPath), before);
      assert.ok((await lstat(f.staging)).isDirectory());
    });

  test(`version ${version} prepared recovery refuses a candidate when the original backup is missing`,
    { skip: !sample && 'Set STEP_AGENT_TEAM_APPROVED_SAMPLE to test recovery of the exact package' }, async t => {
      const f = await recoveryFixture(t, 'prepared', true, version), saved = join(f.root, 'saved-previous');
      await rename(f.backup, saved);
      const before = await readFile(f.journalPath);
      await assert.rejects(recoverPluginUpdate(f.root), { code: 'update-recovery-required' });
      assert.deepEqual(await readFile(f.journalPath), before);
      assert.equal(await readFile(join(f.target, 'README.md'), 'utf8'), '# Candidate\n');
      assert.equal(await readFile(join(saved, 'state/teams.json'), 'utf8'), '{"preserve":"original"}');
      assert.ok((await lstat(f.staging)).isDirectory());
    });

  test(`version ${version} committed recovery preserves a transaction with no backup`,
    { skip: !sample && 'Set STEP_AGENT_TEAM_APPROVED_SAMPLE to test recovery of the exact package' }, async t => {
      const f = await recoveryFixture(t, 'committed', true, version), saved = join(f.root, 'saved-previous');
      await rename(f.backup, saved);
      const before = await readFile(f.journalPath);
      await assert.rejects(recoverPluginUpdate(f.root), { code: 'update-recovery-required' });
      assert.equal(await readFile(join(f.target, 'README.md'), 'utf8'), '# Candidate\n');
      assert.equal(await readFile(join(saved, 'state/teams.json'), 'utf8'), '{"preserve":"original"}');
      assert.deepEqual(await readFile(f.journalPath), before);
      assert.ok((await lstat(f.staging)).isDirectory());
      assert.deepEqual(JSON.parse(await readFile(join(f.root, 'desktop-plugins/installations.json'), 'utf8')).installations,
        [f.next]);
    });

  for (const phase of ['prepared', 'committed'] as const)
    for (const damage of ['modified-package', 'unexpected-state', 'file', 'junction'] as const) {
      test(`version ${version} ${phase} recovery preserves an abnormal ${damage} backup`,
        { skip: !sample && 'Set STEP_AGENT_TEAM_APPROVED_SAMPLE to test recovery of the exact package' }, async t => {
          const f = await recoveryFixture(t, phase, true, version), saved = join(f.root, 'saved-previous');
          let preserved = f.backup;
          if (damage === 'modified-package') await writeFile(join(f.backup, 'README.md'), '# Modified\n');
          if (damage === 'unexpected-state') await stateFile(f.backup, 'unexpected.json', '{"keep":true}');
          if (damage === 'file' || damage === 'junction') {
            await rename(f.backup, saved);
            preserved = saved;
            if (damage === 'file') await writeFile(f.backup, 'unexpected backup');
            else {
              const external = join(f.root, 'external');
              await mkdir(external);
              await writeFile(join(external, 'sentinel'), 'untouched');
              await symlink(external, f.backup, process.platform === 'win32' ? 'junction' : 'dir');
            }
          }
          const before = await readFile(f.journalPath);
          await assert.rejects(recoverPluginUpdate(f.root));
          assert.deepEqual(await readFile(f.journalPath), before);
          assert.equal(await readFile(join(f.target, 'README.md'), 'utf8'), '# Candidate\n');
          assert.equal(await readFile(join(preserved, 'state/teams.json'), 'utf8'), '{"preserve":"original"}');
          if (damage === 'unexpected-state')
            assert.equal(await readFile(join(f.backup, 'state/unexpected.json'), 'utf8'), '{"keep":true}');
          if (damage === 'junction') assert.equal(await readFile(join(f.root, 'external/sentinel'), 'utf8'), 'untouched');
          assert.ok(await lstat(f.backup));
        });
    }
}
