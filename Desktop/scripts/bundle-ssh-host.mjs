import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const [source, destination] = process.argv.slice(2);
assert(source && destination, 'Usage: node scripts/bundle-ssh-host.mjs <staged runtime> <output directory>');
const root = await realpath(source);
const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
const pin = JSON.parse(await readFile(new URL('../../patches/v018/manifest.json', import.meta.url), 'utf8'));
assert.equal(manifest.commit, pin.commit);
assert.equal(manifest.layout, 'dfsc-ssh-host-v1');
assert.equal(manifest.platform, process.platform);
assert.equal(manifest.arch, process.arch);
assert.equal(manifest.node, process.version);
const target = `${process.platform}-${process.arch}`;
assert(['darwin-arm64', 'linux-x64'].includes(target));
for (const name of await readdir(root, { recursive: true })) {
  const item = await lstat(join(root, name));
  assert(item.isDirectory() || item.isFile(), `Not a regular host asset: ${name}`);
}
const node = join(root, 'node/node');
const hash = createHash('sha256');
for await (const chunk of createReadStream(node)) hash.update(chunk);
assert.equal(hash.digest('hex'), manifest.nodeSha256);
execFileSync(node, ['-e', 'require("./terminal-runtime/node_modules/node-pty")'], { cwd: root });
await mkdir(destination, { recursive: true });
const archive = resolve(destination, `${target}.tgz`);
await lstat(archive).then(() => assert.fail('Use a fresh destination'), error => assert.equal(error.code, 'ENOENT'));
execFileSync('/usr/bin/tar', ['-czf', archive, '-C', root, '.'], { env: { PATH: '/usr/bin:/bin', COPYFILE_DISABLE: '1' } });
console.log(archive);
