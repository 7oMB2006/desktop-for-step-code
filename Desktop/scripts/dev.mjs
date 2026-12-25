import { spawn } from 'node:child_process';
import { build } from 'esbuild';
import { createServer } from 'vite';
import electron from 'electron';
import './icons.mjs';
import { buildWorkerAssets } from './build-worker-assets.mjs';
import './build-playwright-preview.mjs';
import { buildWebRemote } from './build-web-remote.mjs';
import { defaultRuntimeBaseline, windowsReleaseBaseline } from './runtime-baseline.mjs';
const proof = defaultRuntimeBaseline === windowsReleaseBaseline
  ? await (await import('./release-runtime.mjs')).checkWindowsRuntime('runtime', defaultRuntimeBaseline)
  : undefined;
await buildWebRemote();
const define = await buildWorkerAssets();
const server = await createServer({ server: { host: '127.0.0.1', port: 5173, strictPort: false } });
await server.listen();
const url = server.resolvedUrls.local[0];
if (proof) define.DFSC_WINDOWS_SOURCE_PROOF = JSON.stringify({ ...proof, devUrl: url });
try {
  await build({ entryPoints: ['electron/main.ts', 'electron/preload.ts', 'electron/tray-preload.ts', 'electron/startup-preload.ts', 'electron/plugin-frontend-preload.ts', 'electron/hook-runner-worker.ts', 'electron/hook-local-worker.ts'], outdir: 'dist', outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], define });
} catch (error) {
  await server.close();
  throw error;
}
console.log(`Desktop renderer: ${url}`);
const env = { ...process.env, DESKTOP_DEV_URL: url };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.'], { env, stdio: 'inherit', windowsHide: true });
child.on('exit', async code => { await server.close(); process.exit(code ?? 0); });
process.on('SIGINT', () => child.kill());
