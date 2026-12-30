import childProcess, { type SpawnOptions } from 'node:child_process';
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import type { _electron } from 'playwright';

// Playwright's Windows Electron launcher uses cmd.exe. Keep its debugger and
// shutdown plumbing, but make the verified executable a direct child of the
// fixture that owns the profile lock. Only rewrite this exact launch.
export async function launchNativeStepElectronDirect<T>(
  electron: { launch(options: NonNullable<Parameters<typeof _electron.launch>[0]>): Promise<T> },
  options: NonNullable<Parameters<typeof _electron.launch>[0]>,
) {
  const { executablePath, args = [] } = options;
  assert.ok(executablePath && isAbsolute(executablePath), 'Expected the verified Electron executable');
  const argv = ['--inspect=0', '--remote-debugging-port=0', ...args];
  const shellCommand = [executablePath, ...argv].map(arg => `"${arg.replace(/"/g, '\\"')}"`).join(' ');
  const spawn = childProcess.spawn;
  childProcess.spawn = function (this: typeof childProcess, command: string, args: readonly string[], spawnOptions?: SpawnOptions) {
    if (command === shellCommand && Array.isArray(args) && args.length === 0 && spawnOptions?.shell === true) {
      return spawn(executablePath, argv, { ...spawnOptions, shell: false });
    }
    return Reflect.apply(spawn, this, arguments);
  } as typeof childProcess.spawn;
  try { return await electron.launch(options); }
  finally { childProcess.spawn = spawn; }
}
