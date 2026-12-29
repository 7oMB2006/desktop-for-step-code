import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cp, mkdir, readFile, realpath, rename } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

const [runtimeArg, out] = process.argv.slice(2);
assert.ok(process.platform === 'linux' && process.arch === 'x64' && isAbsolute(runtimeArg ?? '') && isAbsolute(out ?? ''),
  'Pass the staged Linux Electron fixture runtime and a fresh absolute output path');
const runtime = await realpath(runtimeArg);
const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
assert.equal(manifest.layout, 'dfsc-linux-electron-fixture-v1');
const desktop = resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const electron = await realpath(require('electron'));
const { createPackage } = require('@electron/asar');
const packageFile = join(desktop, 'package.json');
const { build } = JSON.parse(await readFile(packageFile, 'utf8'));
await mkdir(out);
const assembly = await mkdtemp(join(out, '.assembly-'));
try {
  const app = join(assembly, 'app');
  await mkdir(app);
  await cp(packageFile, join(app, 'package.json'));
  const dist = join(desktop, 'dist');
  await cp(dist, join(app, 'dist'), { recursive: true, filter: path => {
    const root = relative(dist, path).split('/')[0];
    return !['playwright-preview', 'playwright-preview-helper.cjs', 'macos-runtime'].includes(root);
  } });
  const unpacked = join(out, 'linux-unpacked');
  await cp(dirname(electron), unpacked, { recursive: true });
  const executable = join(unpacked, build.productName);
  await rename(join(unpacked, basename(electron)), executable);
  const resources = join(unpacked, 'resources');
  await createPackage(app, join(resources, 'app.asar'));
  for (const { from, to } of build.extraResources) {
    await cp(from === 'runtime' ? runtime : join(desktop, from), join(resources, to), { recursive: true, dereference: true });
  }
  console.log(executable);
} finally { await removeTestProfile(assembly); }
