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
  if (process.platform !== 'win32') throw new Error('Build the Windows resident Job helper on Windows');
  const compiler = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const buildDir = await mkdtemp(join(dirname(output), '.windows-resident-job-'));
  const candidate = join(buildDir, 'windows-resident-job.exe');
  try {
    await run(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+', `/out:${candidate}`, source], {
      windowsHide: true, timeout: 120_000,
    });
    const bytes = await readFile(candidate);
    if (bytes.readUInt16LE() !== 0x5a4d) throw new Error('Windows resident Job build did not produce an executable');
    await rename(candidate, output);
    return createHash('sha256').update(bytes).digest('hex');
  } finally {
    await removeTestProfile(buildDir);
  }
}
