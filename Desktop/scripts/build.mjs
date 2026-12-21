import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { build as viteBuild } from 'vite';
import { cp, mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import './icons.mjs';
import './build-terminal.mjs';
import './build-playwright-preview.mjs';
import { buildWebRemote } from './build-web-remote.mjs';
import { buildWindowsWorkerKey } from './build-windows-resident-job.mjs';
const usagePreview = process.env.DESKTOP_USAGE_OVERVIEW_PREVIEW === '1';
const define = { DESKTOP_USAGE_OVERVIEW_PREVIEW: JSON.stringify(usagePreview) };
const assetHash = async path => createHash('sha256').update(await readFile(path)).digest('hex');
define.DFSC_NATIVE_JOB_HASH = JSON.stringify(await assetHash('electron/windows-runtime-job.ps1'));
define.DFSC_NATIVE_TERMINAL_HASH = JSON.stringify(await assetHash('terminal-runtime/host.cjs'));
await build({ entryPoints: ['electron/worker-entry.ts'], outfile: 'dist/dfsc.cjs', bundle: true, platform: 'node', format: 'cjs' });
if (process.platform === 'win32') await buildWindowsWorkerKey('dist/windows-worker-key.exe');
await build({ entryPoints: ['electron/main.ts', 'electron/preload.ts', 'electron/tray-preload.ts', 'electron/startup-preload.ts', 'electron/plugin-frontend-preload.ts', 'electron/keyless-fetch.ts', 'electron/macos-update-helper.ts', 'electron/hook-runner-worker.ts', 'electron/hook-local-worker.ts'], outdir: 'dist', outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], sourcemap: true, define });
await viteBuild({ base: './', define, build: { outDir: 'dist/renderer', emptyOutDir: true, rolldownOptions: { input: ['index.html', 'tray-menu.html', 'startup-logo.html', ...(usagePreview ? ['tests/fixtures/usage-overview.html'] : [])] } } });
await buildWebRemote();
await mkdir('dist/licenses', { recursive: true });
await cp('electron/feedback-upstream/LICENSE', 'dist/licenses/step-feedback.txt');
await cp('src/assets/providers/NOTICE.txt', 'dist/licenses/provider-marks.txt');
for (const name of ['NOTICE.txt', 'dsh-license.txt', 'step-code-license.txt', 'zcode-license.txt', 'zcode-notice.txt'])
  await cp(`src/assets/migration/${name}`, `dist/licenses/migration-${name.toLowerCase()}`);
await cp('src/assets/icons/NOTICE.txt', 'dist/licenses/tabler-icons.txt');
await cp('public/fonts/Orbitron-OFL.txt', 'dist/licenses/Orbitron-OFL.txt');
await mkdir('dist/file-opening', { recursive: true });
await cp('dist/macos-update-helper.cjs', 'dist/file-opening/macos-update-helper.cjs');
if (process.platform === 'darwin') {
  execFileSync('/usr/bin/xcrun', ['swiftc', '-target', 'arm64-apple-macosx13.5', '-O', 'electron/file-applications-macos.swift', '-o', 'dist/file-opening/file-applications-macos']);
  await mkdir('dist/macos-runtime', { recursive: true });
  execFileSync('/usr/bin/xcrun', ['clang', '-target', 'arm64-apple-macosx13.5', '-O2',
    'electron/preview-listener-macos.c', '-o', 'dist/macos-runtime/preview-listener']);
}
for (const name of ['file-associations.cs', 'file-associations.ps1'])
  await cp(`electron/${name}`, `dist/file-opening/${name}`);
for (const [source, name] of [
  ['three/LICENSE', 'three.txt'],
  ['tldts/LICENSE', 'tldts.txt'],
  ['tldts-core/LICENSE', 'tldts-core.txt'],
  ['@number-flow/react/LICENSE.md', 'number-flow-react.txt'],
  ['@tanstack/react-virtual/LICENSE', 'tanstack-virtual.txt'],
  ['qrcode.react/LICENSE', 'qrcode-react.txt'],
  ['@peculiar/x509/LICENSE', 'peculiar-x509.txt'],
  ['reflect-metadata/LICENSE', 'reflect-metadata.txt'],
  ['reflect-metadata/CopyrightNotice.txt', 'reflect-metadata-notice.txt'],
  ['asn1js/LICENSE', 'asn1js.txt'],
  ['tsyringe/LICENSE', 'tsyringe.txt'],
  ['tslib/LICENSE.txt', 'tslib.txt'],
  ['tslib/CopyrightNotice.txt', 'tslib-notice.txt'],
  ['react-colorful/LICENSE', 'react-colorful.txt'],
  ['number-flow/LICENSE.md', 'number-flow.txt'],
  ['esm-env/LICENSE', 'esm-env.txt'],
  ['@xterm/xterm/LICENSE', 'xterm.txt'],
  ['@xterm/addon-fit/LICENSE', 'xterm-addon-fit.txt'],
  ['node-pty/LICENSE', 'node-pty.txt'],
  ['node-pty/deps/winpty/LICENSE', 'winpty.txt'],
  ['linkedom/LICENSE', 'linkedom.txt'],
  ['unified/license', 'unified.txt'],
  ['remark-parse/license', 'remark-parse.txt'],
  ['mermaid/LICENSE', 'mermaid.txt'],
  ['postcss/LICENSE', 'postcss.txt'],
  ['semver/LICENSE', 'semver.txt'],
  ['@xmldom/xmldom/LICENSE', 'xmldom.txt'],
  ['csv-parse/LICENSE', 'csv-parse.txt'],
  ['pdfjs-dist/LICENSE', 'pdfjs.txt'],
  ['yauzl/LICENSE', 'yauzl.txt'],
  ['pend/LICENSE', 'pend.txt'],
  ['electron-updater/LICENSE', 'electron-updater.txt'],
  ['builder-util-runtime/LICENSE', 'builder-util-runtime.txt'],
]) await cp(`node_modules/${source}`, `dist/licenses/${name}`);
await cp('build/qrcodegen.LICENSE.txt', 'dist/licenses/qrcodegen.txt');
for (const name of ['asn1-asym-key', 'asn1-cms', 'asn1-csr', 'asn1-ecc', 'asn1-pfx', 'asn1-pkcs8',
  'asn1-pkcs9', 'asn1-rsa', 'asn1-schema', 'asn1-x509', 'asn1-x509-attr', 'asn1-x509-post-quantum', 'utils'])
  await cp(`node_modules/@peculiar/${name}/LICENSE`, `dist/licenses/peculiar-${name}.txt`);
