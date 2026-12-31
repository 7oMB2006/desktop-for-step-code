import { copyFile, mkdir, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export async function marketplaceRuntime(root: string) {
  const runtime = join(root, 'test-runtime');
  await mkdir(runtime);
  const cached = resolve(process.env.DESKTOP_TEST_RUNTIME ?? 'runtime');
  for (const folder of ['step', 'node'])
    await symlink(join(cached, folder), join(runtime, folder), process.platform === 'win32' ? 'junction' : 'dir');
  for (const file of ['capability-admin.mjs', 'capability-failure.mjs', 'marketplace-refresh.mjs',
    'capability-settings.mjs', 'plugin-files.mjs', 'plugin-read-scope.mjs', 'plugin-release.mjs',
    'plugin-hooks.mjs', 'hooks-schema.mjs', 'hook-runtime-schema.mjs',
    'theme-composition.mjs', 'plugin-update.mjs', 'plugin-configuration.mjs', 'plugin-schema-update.mjs',
    'windows-runtime-job.ps1'])
    await copyFile(resolve('electron', file), join(runtime, file));
  return runtime;
}
