import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { defaultRuntimeBaseline, readRuntimeBaseline } from '../Desktop/scripts/runtime-baseline.mjs';

const [checkoutArg, destination, ...extra] = process.argv.slice(2);
assert.ok(checkoutArg && destination && isAbsolute(checkoutArg) && isAbsolute(destination) && extra.length === 0,
  'Pass the pinned Step Code checkout and a fresh absolute fixture directory');
const checkout = await realpath(checkoutArg);
const { manifest } = await readRuntimeBaseline(defaultRuntimeBaseline);
const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { timeout: 15000 });
assert.equal(git('rev-parse', 'HEAD').toString().trim(), manifest.commit);
const parent = await realpath(join(destination, '..'));
const outputFromCheckout = relative(checkout, parent);
assert.ok(outputFromCheckout === '..' || outputFromCheckout.startsWith(`..${sep}`) || isAbsolute(outputFromCheckout),
  'Use a fixture output outside the upstream checkout');

const example = 'packages/coding-agent/examples/extensions/with-deps';
const files = await Promise.all(['.gitignore', 'index.ts', 'package.json', 'package-lock.json'].map(async name => {
  const original = git('show', `${manifest.commit}:${example}/${name}`);
  assert.deepEqual(await readFile(join(checkout, example, name)), original, `${name} differs from the official fixture`);
  return { name, original };
}));
await mkdir(destination);
for (const { name, original } of files) await writeFile(join(destination, name), original, { flag: 'wx' });
console.log(`Copied the unchanged official with-deps fixture at ${manifest.commit}.`);
