// Cross-check a specific set of trusted local reports. Never auto-pick the newest attempt.
import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256, sha256File, sha256Tree } from '../../Desktop/scripts/verification-artifacts.mjs';
import { inventory } from '../public-ed1d6c0/verify-regression.mjs';

export function passedChecks(tap, minimum) {
  const names = [...tap.matchAll(/^ok \d+ - (.+)$/gm)].map(match => match[1]);
  assert.ok(names.length >= minimum);
  assert.match(tap, new RegExp(`^# pass ${names.length}$`, 'm'));
  for (const key of ['fail', 'skipped', 'cancelled', 'todo']) assert.match(tap, new RegExp(`^# ${key} 0$`, 'm'));
  return names;
}

export const featureModes = ['default', 'guard', 'progress', 'local', 'json-guard'];

export function checkFeatures(results) {
  assert.deepEqual(Object.keys(results), featureModes);
  for (const mode of featureModes) {
    const local = mode === 'local';
    const stops = mode === 'guard' || mode === 'json-guard';
    const executed = local ? ['LocalToolSearch', 'cron_list'] : Array(stops ? 3 : 4).fill('read_file');
    const { initialTools } = results[mode];
    assert.ok(Number.isSafeInteger(initialTools) && initialTools > 0);
    assert.deepEqual(results[mode], {
      calls: executed.length + 1, initialTools, notices: stops || mode === 'progress' ? [4] : [],
      executed, outcome: stops ? 'repeated_reasoning_no_progress' : 'completed',
    });
  }
  assert.ok(results.local.initialTools < results.default.initialTools);
}

export async function auditEvidence({ output, checks, desktop, receipt, manifest, previous, tests }) {
  const json = async path => JSON.parse(await readFile(path, 'utf8'));
  const kinds = ['acceptance', 'comparison', 'features', 'regression'];
  const [core, comparison, features, regression] = await Promise.all(kinds.map(async (kind, i) => {
    assert.match(checks[i], new RegExp(`^${kind}-[a-zA-Z0-9]+$`));
    const dir = join(output, checks[i]);
    assert.equal(await realpath(dir), dir);
    return json(join(dir, kind === 'regression' ? 'report.json' : `${kind}.json`));
  }));
  const source = await json(join(output, 'source-receipt.json'));
  assert.equal(source.kind, 'local-background-runtime-candidate');
  assert.deepEqual(source.runtime, manifest);
  assert.deepEqual(source.runtimeCandidate, receipt.runtimeCandidate);
  for (const record of [source, core, comparison, features, regression])
    assert.equal(record.runtimeTreeSha256, receipt.runtimeTreeSha256);
  for (const record of [core, regression]) {
    assert.equal(record.exeSha256, receipt.sha256);
    assert.equal(record.appAsarSha256, receipt.appAsarSha256);
  }
  assert.equal(core.tree, manifest.tree);
  assert.equal(core.runtimeCandidate, manifest.runtimeCandidate);
  assert.deepEqual(core.restart, ['--legacy']);
  assert.equal(core.rollback, 'frozen v018 profile');
  assert.deepEqual(core.workers, ['usage', 'sqlite', 'image']);
  assert.equal(core.lark, 'offline');
  assert.equal(core.provider, 'loopback fixture');
  const background = core.background;
  assert.deepEqual(background, await json(join(output, checks[0], 'results.json')));
  assert.equal(background.target, 'package');
  assert.equal(background.mode, 'background');
  assert.equal(background.launches, 2);
  assert.equal(background.secondInstance, true);
  assert.equal(background.failure, undefined);
  assert.ok(background.windows.samples > 0);
  assert.ok(background.windows.observedWindowOwners.length >= 2);
  assert.deepEqual(background.windows.visibleWindowOwners, []);
  assert.deepEqual(background.windows.foregroundOwners, []);

  assert.equal(comparison.tree, manifest.tree);
  assert.equal(comparison.controlHash, await sha256Tree(previous));
  assert.deepEqual(comparison.tests, tests);
  const names = {};
  for (const side of ['v018', 'candidate']) {
    const tap = await readFile(join(output, checks[1], `${side}.tap`), 'utf8');
    names[side] = passedChecks(tap, tests.length);
    assert.deepEqual(comparison.reports[side], { passed: names[side].length, sha256: sha256(tap) });
  }
  assert.deepEqual(names.candidate, names.v018, 'The two sides did not run the same checks');

  assert.deepEqual(features.runtimeCandidate, receipt.runtimeCandidate);
  assert.equal(features.scriptSha256, await sha256File(new URL('verify-features.mjs', import.meta.url)));
  checkFeatures(features.results);
  assert.deepEqual(regression.runtimeCandidate, receipt.runtimeCandidate);
  assert.equal(regression.mode, 'background');
  assert.equal(regression.complete, true, 'Expected a complete packaged regression');
  assert.equal(regression.packageRechecked, true);
  assert.deepEqual(regression.inventory, inventory);
  assert.deepEqual(regression.selected, inventory);
  assert.deepEqual(regression.results, await Promise.all(inventory.map(async name => ({
    name, scriptSha256: await sha256File(join(desktop, `scripts/verify-${name}.mjs`)), status: 0, signal: null,
  }))));
  console.log(`Matched local evidence: ${background.windows.samples} window samples, ${names.v018.length} checks per runtime, ${featureModes.length} feature scenarios, ${inventory.length} packaged checks. No tests rerun.`);
}
