import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { packageFingerprint, writeReceipts } from '../electron/plugin-files.mjs';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

const filesModule = fileURLToPath(new URL('../electron/plugin-files.mjs', import.meta.url));
const updateModule = fileURLToPath(new URL('../electron/plugin-update.mjs', import.meta.url));
const approved = 'b6121b0f8b6d029174fba51bf6e917fdb6961275fbcfb9c13c661c8c5973fd7b';
const sample = process.env.STEP_AGENT_TEAM_APPROVED_SAMPLE;

// The child runs the actual package reader with deterministic filesystem events.
const harness = String.raw`
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { SourceTextModule, SyntheticModule } from 'node:vm';

const [scenario, root, source, expected, updateSource, profileRoot] = process.argv.slice(1);
const state = path.join(root, 'state'), target = path.join(state, 'teams.json');
const hooks = { sizes: new Map(), links: new Set(), missingOnce: new Set(), closed: [] };
const missing = () => Object.assign(new Error('Fixture path is missing'), { code: 'ENOENT' });
// APFS reports the entry count through a directory's nlink. Exercise that on every host.
const withDirectoryEntryCount = async (name, info) => {
  if (name === state && ['atomic', 'lock-disappears'].includes(scenario) && typeof info.nlink === 'bigint')
    info.nlink = BigInt((await fs.readdir(name)).length + 2);
  return info;
};
const wrapped = {
  ...fs,
  async lstat(...args) {
    const value = await fs.lstat(...args), name = String(args[0]), size = hooks.sizes.get(name);
    if (size !== undefined && typeof value.size === 'number') value.size = size;
    if (hooks.links.has(name)) {
      value.isFile = () => false;
      value.isSymbolicLink = () => true;
    }
    await hooks.afterLstat?.(name);
    return withDirectoryEntryCount(name, value);
  },
  async realpath(...args) {
    const name = String(args[0]);
    await hooks.beforeRealpath?.(name);
    if (hooks.links.has(name) || hooks.missingOnce.delete(name)) throw missing();
    return fs.realpath(...args);
  },
  async open(...args) {
    const handle = await fs.open(...args), name = String(args[0]);
    return new Proxy(handle, {
      get(object, key) {
        if (key === 'stat') return async (...statArgs) =>
          withDirectoryEntryCount(name, await object.stat(...statArgs));
        if (key === 'read') return async (...readArgs) => {
          const result = await object.read(...readArgs);
          await hooks.afterRead?.(name, result.bytesRead);
          return result;
        };
        if (key === 'close') return async () => { await object.close(); hooks.closed.push(name); };
        const value = Reflect.get(object, key, object);
        return typeof value === 'function' ? value.bind(object) : value;
      },
    });
  },
  async opendir(...args) {
    const directory = await fs.opendir(...args), name = String(args[0]);
    return {
      async *[Symbol.asyncIterator]() {
        for await (const entry of directory) {
          await hooks.beforeEntry?.(name, entry.name);
          yield entry;
        }
      },
    };
  },
};
const sources = {
  'node:crypto': crypto,
  'node:fs/promises': wrapped,
  'node:path': path,
  './theme-composition.mjs': { parseThemeComposition() { throw new Error('Unexpected theme read'); } },
};
const module = new SourceTextModule(readFileSync(source, 'utf8'));
const linker = specifier => {
  if (specifier === './plugin-files.mjs') return module;
  const values = sources[specifier];
  assert.ok(values, 'unexpected import: ' + specifier);
  return new SyntheticModule(Object.keys(values), function () {
    for (const [name, value] of Object.entries(values)) this.setExport(name, value);
  });
};
await module.link(linker);
await module.evaluate();
const fingerprint = () => module.namespace.recordedPackageFingerprint(root, 'agent-team',
  'b6121b0f8b6d029174fba51bf6e917fdb6961275fbcfb9c13c661c8c5973fd7b');
let triggered = 0;
if (scenario === 'atomic') {
  hooks.beforeEntry = async (directory, name) => {
    if (directory !== state || name !== 'teams.json' || triggered++) return;
    const temporary = path.join(state, 'teams.json.123.tmp');
    await fs.writeFile(temporary, '{"new":true}');
    await fs.rename(temporary, target);
    await fs.writeFile(path.join(state, 'teams.json.lock'), '{}');
  };
  assert.equal(await fingerprint(), expected);
  assert.equal(await fs.readFile(target, 'utf8'), '{"new":true}');
} else if (scenario === 'lock-disappears') {
  const lock = path.join(state, 'teams.json.lock');
  await fs.writeFile(lock, '{}');
  hooks.beforeEntry = async (directory, name) => {
    if (directory !== state || name !== 'teams.json.lock' || triggered++) return;
    await fs.unlink(lock);
  };
  assert.equal(await fingerprint(), expected);
} else if (scenario === 'retry-realpath') {
  hooks.beforeRealpath = async name => {
    if (name !== target || triggered++) return;
    hooks.missingOnce.add(name);
  };
  assert.equal(await fingerprint(), expected);
} else if (scenario === 'dangling-link') {
  hooks.beforeRealpath = async name => {
    if (name !== target || ++triggered !== 3) return;
    hooks.links.add(name);
  };
  await assert.rejects(fingerprint(), { code: 'stale' });
  assert.equal(triggered, 3);
} else if (scenario === 'directory-replaced') {
  const previous = path.join(path.dirname(root), 'saved-state');
  hooks.afterRead = async (name, bytesRead) => {
    if (name !== path.join(root, 'step.plugin.json') || !bytesRead || triggered++) return;
    await fs.rename(state, previous);
    await fs.mkdir(state);
    await fs.writeFile(path.join(state, 'teams.json'), '{"replacement":true}');
  };
  await assert.rejects(fingerprint(), { code: 'stale' });
  assert.equal(await fs.readFile(path.join(previous, 'teams.json'), 'utf8'), '{"old":true}');
} else if (scenario === 'single-size') {
  hooks.sizes.set(target, 128 * 1024 * 1024 + 1);
  await assert.rejects(fingerprint(), { code: 'stale' });
} else if (scenario === 'combined-size') {
  const backup = path.join(state, 'teams.json.corrupt-123');
  await fs.writeFile(backup, '{}');
  hooks.sizes.set(target, 80 * 1024 * 1024);
  hooks.sizes.set(backup, 60 * 1024 * 1024);
  await assert.rejects(fingerprint(), { code: 'stale' });
} else if (scenario === 'recovery-atomic') {
  const update = new SourceTextModule(readFileSync(updateSource, 'utf8'));
  await update.link(linker);
  await update.evaluate();
  hooks.afterRead = async (name, bytesRead) => {
    if (name !== path.join(profileRoot, 'desktop-plugins', 'update-transaction.json') || !bytesRead || triggered) return;
    triggered++;
    const temporary = path.join(state, 'teams.json.123.tmp');
    await fs.writeFile(temporary, '{"new":"updated while recovering"}');
    await fs.rename(temporary, target);
  };
  await assert.rejects(update.namespace.recoverPluginUpdate(profileRoot), { code: 'update-recovery-required' });
  assert.equal(await fs.readFile(target, 'utf8'), '{"new":"updated while recovering"}');
} else throw new Error('Unknown scenario');
if (!['single-size', 'combined-size'].includes(scenario)) assert.ok(triggered > 0, 'event must occur');
if (scenario !== 'recovery-atomic') assert.ok(hooks.closed.includes(state), 'state directory handle must close');
`;

for (const scenario of ['atomic', 'lock-disappears', 'retry-realpath', 'dangling-link',
  'directory-replaced', 'single-size', 'combined-size']) {
  test(`Agent Team state tolerates or rejects the deterministic ${scenario} race`, async t => {
    const created = await mkdtemp(join(tmpdir(), 'dfsc-agent-team-race-'));
    t.after(() => removeTestProfile(created));
    const directory = join(await realpath(created), 'plugins', 'agent-team');
    await mkdir(join(directory, 'server'), { recursive: true });
    await writeFile(join(directory, 'step.plugin.json'), '{"id":"agent-team"}');
    await writeFile(join(directory, 'server/main.mjs'), 'export const main = true;\n');
    const expected = await packageFingerprint(directory);
    await mkdir(join(directory, 'state'));
    await writeFile(join(directory, 'state/teams.json'), '{"old":true}');
    const result = spawnSync(process.execPath,
      ['--experimental-vm-modules', '--no-warnings', '--input-type=module', '-e', harness,
        scenario, directory, filesModule, expected], { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    if (scenario !== 'directory-replaced')
      assert.ok((await readFile(join(directory, 'state/teams.json'), 'utf8')).length > 0);
  });
}

test('prepared recovery preserves an atomic state update before any backup exists',
  { skip: !sample && 'Set STEP_AGENT_TEAM_APPROVED_SAMPLE to test the exact community package' }, async t => {
    const created = await mkdtemp(join(tmpdir(), 'dfsc-agent-team-recovery-race-'));
    t.after(() => removeTestProfile(created));
    const root = await realpath(created), directory = join(root, 'plugins', 'agent-team');
    await mkdir(join(root, 'plugins'));
    await cp(sample!, directory, { recursive: true });
    assert.equal(await packageFingerprint(directory), approved);
    await mkdir(join(directory, 'state'));
    await writeFile(join(directory, 'state/teams.json'), '{"old":true}');
    const transaction = randomUUID(), staging = join(root, 'desktop-plugins', `update-${transaction}`);
    const candidate = join(staging, 'candidate');
    await mkdir(candidate, { recursive: true });
    await writeFile(join(candidate, 'step.plugin.json'), '{"id":"agent-team","version":"3.0.0"}');
    const previous = { instance: randomUUID(), folder: 'agent-team', id: 'agent-team', source: 'fixture',
      marketplace: 'fixture', fingerprint: approved, state: 'installed' as const };
    const next = { ...previous, fingerprint: await packageFingerprint(candidate) };
    await writeReceipts(root, { version: 1, installations: [previous] });
    const journalPath = join(root, 'desktop-plugins/update-transaction.json');
    await writeFile(journalPath, JSON.stringify({ version: 1, transaction, previous, next, binding: null, phase: 'prepared' }));
    const result = spawnSync(process.execPath,
      ['--experimental-vm-modules', '--no-warnings', '--input-type=module', '-e', harness,
        'recovery-atomic', directory, filesModule, approved, updateModule, root], { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(await readFile(join(directory, 'state/teams.json'), 'utf8'), '{"new":"updated while recovering"}');
    assert.equal(JSON.parse(await readFile(journalPath, 'utf8')).transaction, transaction);
    assert.equal(await readFile(join(candidate, 'step.plugin.json'), 'utf8'), '{"id":"agent-team","version":"3.0.0"}');
  });
