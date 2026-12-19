import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

export async function closeFixtureInputHelper(scratch, parents) {
  const logs = await readdir(join(scratch, 'AppData/LocalLow/SogouPY/LOG/APP')).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const pids = logs.map(file => Number(/^SGTool_(\d+)\.log$/i.exec(file)?.[1])).filter(pid => Number.isSafeInteger(pid) && pid > 0);
  if (!pids.length) return;
  assert.ok(parents.length && parents.every(pid => Number.isSafeInteger(pid) && pid > 0));
  // Require both the synthetic HOME log and an owned browser parent.
  await promisify(execFile)(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', `
$ErrorActionPreference = 'Stop'
$parents = @(${parents.join(',')})
foreach ($pidValue in @(${pids.join(',')})) {
  $item = Get-CimInstance Win32_Process -Filter "ProcessId = $pidValue"
  if ($item.Name -eq 'SGTool.exe' -and $parents -contains $item.ParentProcessId) { Stop-Process -Id $item.ProcessId }
}`], { windowsHide: true, timeout: 12000 });
}
