// Inventory only. A matching declaration or receipt is not a behavioral pass.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { evaluationRuntimeBaseline, readRuntimeBaseline } from '../../Desktop/scripts/runtime-baseline.mjs';
import { sha256File, sha256Tree } from '../../Desktop/scripts/verification-artifacts.mjs';
import { layers } from './verify-contracts.mjs';

const json = async file => JSON.parse(await readFile(file, 'utf8'));
const inventory = await readFile(new URL('CUTOVER.zh-CN.md', import.meta.url), 'utf8');
const candidate = await json(new URL('manifest.json', import.meta.url));
const { manifest: control } = await readRuntimeBaseline('v018');
const [output, ...rest] = process.argv.slice(2);
assert.ok(!rest.length && (output === undefined || isAbsolute(output)), 'Expected [absolute evaluation output directory]');

const additions = {
  resident: ['desktop-resident-executor-v1'],
  tasks: ['desktop-background-task-rpc-v1', 'desktop-task-resources-v1', 'desktop-cli-task-jobs-v1'],
};
const base = Object.values(layers).flat();
const current = new Set(candidate.evaluationPatchIds);
assert.equal(current.size, candidate.evaluationPatchIds.length, 'Duplicate evaluation marker');
assert.equal(new Set(base).size, base.length, 'Duplicate responsibility');
assert.deepEqual([...base].sort(), [...control.patchIds].sort());
assert.deepEqual([...current].filter(id => !base.includes(id)).sort(), Object.values(additions).flat().sort());
assert.ok(inventory.includes(control.commit) && inventory.includes(candidate.upstreamCommit)
  && inventory.includes(candidate.pluginBridge.patchedTree), 'Inventory refers to a different source tree');

// The first three columns of each contract row describe its ID, owner and declaration.
const expected = [];
for (const group of [layers, additions]) {
  for (const [layer, ids] of Object.entries(group)) {
    assert.ok((layer === 'foundation' ? candidate : candidate[layer]).patchedTree);
    for (const id of ids) expected.push(`${id} ${layer} ${group === additions ? 'new' : current.has(id) ? 'both' : 'old'}`);
  }
}
const rows = [...inventory.matchAll(/^\| `([\w-]+)` \| (\w+) \| (both|old|new) \|/gm)];
assert.deepEqual(rows.map(([, id, layer, status]) => `${id} ${layer} ${status}`).sort(), expected.sort());
const shared = base.filter(id => current.has(id)).length;
console.log(`v018: ${base.length}; evaluation: ${current.size}; both: ${shared}; old: ${base.length - shared}; new: ${current.size - shared}`);

if (output) {
  const { manifest: pin } = await readRuntimeBaseline(evaluationRuntimeBaseline, { allowEvaluation: true });
  const app = join(output, 'package/win-unpacked');
  const runtime = join(app, 'resources/runtime');
  const manifest = await json(join(runtime, 'manifest.json'));
  assert.equal(manifest.evaluationOnly, true);
  assert.equal(manifest.commit, pin.commit);
  assert.equal(manifest.tree, pin.tree);
  assert.equal(manifest.lockfileSha256, pin.lockfileSha256);
  assert.deepEqual(manifest.patches, pin.patchIds);
  assert.deepEqual(manifest.patchSha256, pin.patches);
  assert.deepEqual(manifest.patchedSourceHashes, pin.patchedSources);
  const hashes = {
    exeSha256: await sha256File(join(app, 'Desktop for Step Code.exe')),
    appAsarSha256: await sha256File(join(app, 'resources/app.asar')),
    runtimeTreeSha256: await sha256Tree(runtime),
  };
  console.log(hashes);
  for (const [name, digest] of Object.entries(hashes))
    assert.ok(inventory.includes(`${name}: ${digest}`), `${name} differs; do not reuse package evidence`);
}
console.log('Inventory matched. No behavioral tests or release gates were run.');
