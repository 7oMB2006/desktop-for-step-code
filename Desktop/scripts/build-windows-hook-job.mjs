import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

const run = promisify(execFile);

export async function buildWindowsHookJob(output, source = fileURLToPath(new URL('../electron/windows-runtime-job.ps1', import.meta.url))) {
  if (process.platform !== 'win32') throw new Error('Build the Windows hook job on Windows');
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const buildDir = await mkdtemp(join(dirname(output), '.windows-hook-job-'));
  const candidate = join(buildDir, 'windows-hook-job.exe');
  try {
    await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', source, '-BuildHookJob', candidate], { windowsHide: true, timeout: 120_000 });
    const bytes = await readFile(candidate);
    if (bytes.readUInt16LE() !== 0x5a4d) throw new Error('Windows hook job build did not produce an executable');
    await rename(candidate, output);
    return createHash('sha256').update(bytes).digest('hex');
  } finally {
    await removeTestProfile(buildDir);
  }
}
