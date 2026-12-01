import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { extractFile } from '@electron/asar';
import { readRuntimeBaseline } from './runtime-baseline.mjs';
const root = resolve(process.argv[2]);
const resources = join(root, 'resources');
const digest = b => createHash('sha256').update(b).digest('hex');
const manifest = JSON.parse(await readFile(join(resources, 'runtime/manifest.json'), 'utf8'));
const { manifest: pin } = await readRuntimeBaseline();
assert.equal(manifest.platform, 'linux'); assert.equal(manifest.arch, 'x64'); assert.equal(manifest.commit, pin.commit);
assert.deepEqual(manifest.patchedSourceHashes, {...pin.patchedSources, ...pin.platforms?.linux?.patchedSources});
const checked = [];
async function walk(directory) {
  for (const entry of await readdir(directory, {withFileTypes:true})) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await walk(path);
    else {
      assert.ok(!entry.isSymbolicLink(), `Unexpected source symlink ${path}`);
      const target = path === 'dist/keyless-fetch.cjs' ? await readFile(join(resources,'runtime-adapters/keyless-fetch.cjs')) : path.startsWith('dist/') ? extractFile(join(resources, 'app.asar'), path) : await readFile(join(resources, path));
      assert.equal(digest(target), digest(await readFile(path)), path);
      checked.push(path);
    }
  }
}
await walk('dist'); await walk('runtime');
for (const path of ['dfsc', 'resources/runtime/node/node']) assert.ok((await stat(join(root,path))).mode & 0o111, `${path} not executable`);
const node = join(resources, 'runtime/node/node');
assert.equal(digest(await readFile(node)), manifest.nodeSha256);
assert.equal(execFileSync(node, ['-p', 'process.platform + "/" + process.arch'], {encoding:'utf8'}).trim(), 'linux/x64');
const pty = join(resources,'terminal-runtime/node_modules/node-pty/build/Release/pty.node');
assert.equal(digest(await readFile(pty)), digest(await readFile('terminal-runtime/node_modules/node-pty/build/Release/pty.node')));
execFileSync(node, ['-e', 'require(process.argv[1])', pty]);
console.log(JSON.stringify({checkedFiles:checked.length, runtime:manifest, nativePty:true, executableModes:true},null,2));
