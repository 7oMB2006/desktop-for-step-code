import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

const run = promisify(execFile);

export async function buildWindowsResidentJob(
  output, source = fileURLToPath(new URL('../electron/windows-resident-job.cs', import.meta.url)),
) {
  return buildWindowsHelper(output, source, 'windows-resident-job');
}

export async function buildWindowsWorkerRead(output) {
  return buildWindowsHelper(output, fileURLToPath(new URL('../electron/windows-worker-read.cs', import.meta.url)), 'windows-worker-read');
}

export async function buildWindowsWorkerEdit(output) {
  return buildWindowsHelper(output, fileURLToPath(new URL('../electron/windows-worker-read.cs', import.meta.url)), 'windows-worker-edit');
}

export async function buildWindowsWorkerKey(output) {
  return buildWindowsHelper(output, fileURLToPath(new URL('../electron/windows-worker-key.cs', import.meta.url)), 'windows-worker-key');
}

async function buildWindowsHelper(output, source, name) {
  if (process.platform !== 'win32') throw new Error(`Build ${name} on Windows`);
  const compiler = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const buildDir = await mkdtemp(join(dirname(output), `.${name}-`));
  const candidate = join(buildDir, `${name}.exe`);
  try {
    await run(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+',
      ...(name === 'windows-worker-edit' ? ['/define:WORKER_EDIT'] : []),
      ...(name === 'windows-worker-key' ? ['/reference:System.Security.dll'] : []), `/out:${candidate}`, source], {
      windowsHide: true, timeout: 120_000,
    });
    const bytes = await readFile(candidate);
    if (bytes.readUInt16LE() !== 0x5a4d) throw new Error(`${name} build did not produce an executable`);
    await rename(candidate, output);
    return createHash('sha256').update(bytes).digest('hex');
  } finally {
    await removeTestProfile(buildDir);
  }
}
