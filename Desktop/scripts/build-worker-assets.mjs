import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { buildWindowsWorkerKey } from './build-windows-resident-job.mjs';
import { defaultRuntimeBaseline } from './runtime-baseline.mjs';
import './build-terminal.mjs';

const assetHash = async path => JSON.stringify(createHash('sha256').update(await readFile(path)).digest('hex'));

export async function buildWorkerAssets() {
  await build({ entryPoints: ['electron/worker-entry.ts'], outfile: 'dist/dfsc.cjs', bundle: true, platform: 'node', format: 'cjs' });
  if (process.platform === 'win32') await buildWindowsWorkerKey('dist/windows-worker-key.exe');
  return {
    DFSC_WINDOWS_RELEASE_BASELINE: JSON.stringify(defaultRuntimeBaseline),
    DFSC_WINDOWS_SOURCE_PROOF: 'undefined',
    DFSC_NATIVE_JOB_HASH: await assetHash('electron/windows-runtime-job.ps1'),
    DFSC_NATIVE_TERMINAL_HASH: await assetHash('terminal-runtime/host.cjs'),
  };
}
