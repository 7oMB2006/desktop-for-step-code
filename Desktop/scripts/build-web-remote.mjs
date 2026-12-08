import { build } from 'vite';
import { cp } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export async function buildWebRemote(outDir = resolve('dist/web-remote')) {
  await build({ root: 'web-remote', base: './', publicDir: false,
    build: { outDir, emptyOutDir: true, assetsInlineLimit: 0 } });
  await cp('public/StepCode.svg', join(outDir, 'StepCode.svg'));
}
