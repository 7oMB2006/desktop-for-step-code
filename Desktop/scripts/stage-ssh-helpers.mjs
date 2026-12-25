import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';

export async function stageSshHelpers(runtime, node) {
  await chmod(node, 0o755);
  await cp('electron/ssh-model-admin.mjs', join(runtime, 'ssh-model-admin.mjs'));
  await cp('electron/ssh-goal-input.mjs', join(runtime, 'ssh-goal-input.mjs'));
  await build({
    entryPoints: {
      'ssh-host': 'electron/ssh-host.ts',
      'terminal-runtime/host': 'electron/terminal-host.ts',
    },
    outdir: runtime, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node',
    format: 'cjs', target: 'node24', external: ['node-pty'], legalComments: 'eof',
  });

  const source = 'node_modules/node-pty';
  const target = join(runtime, 'terminal-runtime/node_modules/node-pty');
  await mkdir(target, { recursive: true });
  for (const entry of ['package.json', 'LICENSE', 'lib'])
    await cp(join(source, entry), join(target, entry), { recursive: true });
  if (process.platform === 'darwin') {
    const prebuild = join('prebuilds', `darwin-${process.arch}`);
    await cp(join(source, prebuild), join(target, prebuild), { recursive: true });
    await chmod(join(target, prebuild, 'spawn-helper'), 0o755);
  } else {
    const binary = 'build/Release/pty.node';
    try {
      await mkdir(join(target, 'build/Release'), { recursive: true });
      await cp(join(source, binary), join(target, binary));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw new Error('Install the locked Desktop dependencies with native node-pty build scripts enabled before staging');
    }
  }
  // Load the copied addon with the exact Node binary shipped with the host.
  execFileSync(node, ['-e', 'require(process.argv[1])', target], { stdio: 'inherit' });
}
