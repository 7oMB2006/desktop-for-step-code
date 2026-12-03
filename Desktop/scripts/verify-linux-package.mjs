import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { extractFile } from '@electron/asar';
import { defaultRuntimeBaseline, readRuntimeBaseline } from './runtime-baseline.mjs';

const root = resolve(process.argv[2]);
const resources = join(root, 'resources');
const archive = join(resources, 'app.asar');
const digest = b => createHash('sha256').update(b).digest('hex');
const source = JSON.parse(await readFile('package.json', 'utf8'));
const packaged = JSON.parse(extractFile(archive, 'package.json').toString('utf8'));
assert.equal(packaged.version, source.version);
const manifest = JSON.parse(await readFile(join(resources, 'runtime/manifest.json'), 'utf8'));
const { manifest: pin } = await readRuntimeBaseline(defaultRuntimeBaseline);
assert.equal(manifest.platform, 'linux');
assert.equal(manifest.arch, 'x64');
assert.equal(manifest.commit, pin.commit);
assert.deepEqual(manifest.patchedSourceHashes, { ...pin.patchedSources, ...pin.platforms?.linux?.patchedSources });
if (pin.patchIds)
  assert.deepEqual(manifest.patches, [...pin.patchIds, ...(pin.platforms?.linux?.patchIds ?? [])]);

const checked = new Set();
async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await walk(path);
    else {
      assert.ok(!entry.isSymbolicLink(), `Unexpected source symlink ${path}`);
      const extra = source.build.extraResources.find(({ from }) => path === from || path.startsWith(`${from}/`));
      const target = extra ? await readFile(join(resources, extra.to, relative(extra.from, path)))
        : extractFile(archive, path);
      assert.equal(digest(target), digest(await readFile(path)), `${path} differs in the package`);
      checked.add(path);
    }
  }
}
await walk('dist');
await walk('runtime');
for (const file of ['playwright-preview-helper.cjs', 'node_modules/@playwright/mcp/package.json',
  'node_modules/playwright/package.json', 'node_modules/playwright-core/package.json']) {
  assert.ok(checked.has(`dist/playwright-preview/${file}`), `Missing Playwright package resource: ${file}`);
}
for (const path of ['dfsc', 'resources/runtime/node/node'])
  assert.ok((await stat(join(root, path))).mode & 0o111, `${path} not executable`);
const node = join(resources, 'runtime/node/node');
assert.equal(digest(await readFile(node)), manifest.nodeSha256);
assert.equal(execFileSync(node, ['-p', 'process.platform + "/" + process.arch'], { encoding: 'utf8' }).trim(), 'linux/x64');
for (const path of ['terminal-runtime/host.cjs', 'terminal-runtime/node_modules/node-pty/build/Release/pty.node']) {
  assert.equal(digest(await readFile(join(resources, path))), digest(await readFile(path)), `${path} differs in the package`);
  checked.add(path);
}
execFileSync(node, ['-e', 'require(process.argv[1])', join(resources, 'terminal-runtime/node_modules/node-pty')]);
execFileSync(node, ['-e', `
  const { createRequire } = require('node:module');
  const helper = createRequire(process.argv[1]);
  const mcp = createRequire(helper.resolve('@playwright/mcp/package.json'));
  require('node:assert/strict').equal(typeof helper('@playwright/mcp').createConnection, 'function');
  require('node:assert/strict').equal(typeof mcp('playwright').chromium.connectOverCDP, 'function');
`, join(resources, 'playwright-preview/playwright-preview-helper.cjs')]);
console.log(JSON.stringify({ checkedFiles: checked.size, runtime: manifest, nativePty: true,
  playwrightModules: true, executableModes: true }, null, 2));
