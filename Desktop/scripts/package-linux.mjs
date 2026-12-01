import assert from 'node:assert/strict';
import { build, Platform, Arch } from 'electron-builder';
import { cp, mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { defaultRuntimeBaseline, readRuntimeBaseline } from './runtime-baseline.mjs';
assert.equal(process.platform, 'linux'); assert.equal(process.arch, 'x64');
const source = resolve('.');
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const runtime = JSON.parse(await readFile('runtime/manifest.json', 'utf8'));
assert.equal(runtime.platform, 'linux');
assert.equal(runtime.arch, 'x64');
const { manifest: pin } = await readRuntimeBaseline(defaultRuntimeBaseline);
assert.equal(runtime.commit, pin.commit, 'Restage the current default runtime before packaging Linux');
assert.deepEqual(runtime.patchedSourceHashes, { ...pin.patchedSources, ...pin.platforms?.linux?.patchedSources });
const output = resolve(process.argv[2] ?? 'release/linux-experimental');
await mkdir(output, { recursive: true });
const stage = await mkdtemp(join(output, '.stage-'));
try {
  for (const name of ['dist', 'runtime', 'terminal-runtime', 'build', 'scripts'])
    await cp(join(source, name), join(stage, name), { recursive: true });
  const { dependencies, devDependencies, pnpm, packageManager, scripts, build: config, ...metadata } = manifest;
  await writeFile(join(stage, 'package.json'), JSON.stringify(metadata, null, 2));
  await build({ projectDir: stage, targets: Platform.LINUX.createTarget('dir', Arch.x64), publish: 'never', config: {
    ...config, npmRebuild: false, linux: { executableName: 'dfsc', category: 'Development', icon: join(source, 'build/icon.png') },
    electronVersion: devDependencies.electron, electronDist: join(source, 'node_modules/electron/dist'),
    directories: { output },
  } });
  const archive = join(output, `DFSC-${manifest.version}-experimental-linux-x86_64.tar.gz`);
  execFileSync('tar', ['-czf', archive, '-C', output, 'linux-unpacked']);
  console.log(archive);
} finally { await rm(stage, { recursive: true, force: true }); }
