import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { acceptanceContract, desktopAcceptanceMode } from '../electron/acceptance-mode.mjs';

const { launchDesktopAcceptance, prepareDesktopAcceptance, requireVisibleDesktop } = await import(
  new URL('../scripts/desktop-acceptance.mjs', import.meta.url).href);
const { mkdtemp } = await import(new URL('../scripts/test-profile.mjs', import.meta.url).href);
const request = { DESKTOP_TEST_USER_DATA: 'fixture' };
const foreground = { ...request, DESKTOP_ACCEPTANCE_MODE: 'foreground' };
const approval = { machine: hostname(), reason: 'Native fixture', estimatedMinutes: 1 };

test('normal GUI is unchanged; a test profile opts into strict hidden mode', () => {
  assert.equal(desktopAcceptanceMode({}, hostname()), 'gui');
  assert.equal(desktopAcceptanceMode({ DESKTOP_TEST_NO_FOCUS: '1' }, hostname()), 'gui');
  for (const flag of [undefined, '0', '1']) {
    assert.equal(desktopAcceptanceMode({ ...request, DESKTOP_TEST_NO_FOCUS: flag }, hostname()), 'background');
  }
  assert.equal(desktopAcceptanceMode({ ...request, DESKTOP_ACCEPTANCE_MODE: 'background' }, hostname()), 'background');
  assert.throws(() => desktopAcceptanceMode({ DESKTOP_ACCEPTANCE_MODE: 'background' }, hostname()), /isolated/);
  for (const mode of ['', '0', 'minimize', 'Background']) {
    assert.throws(() => desktopAcceptanceMode({ ...request, DESKTOP_ACCEPTANCE_MODE: mode }, hostname()), /Invalid/);
  }
});

test('foreground and isolated CI require explicit, distinct gates', () => {
  assert.throws(() => requireVisibleDesktop('Native window', {}), /approved foreground/);
  assert.throws(() => requireVisibleDesktop('Native window', foreground), /explicit approval/);
  const approved = (details: unknown) => ({ ...foreground, DESKTOP_ACCEPTANCE_FOREGROUND_APPROVAL: JSON.stringify(details) });
  for (const details of [{ ...approval, machine: 'other' }, { ...approval, reason: ' ' }, { ...approval, estimatedMinutes: '1' }]) {
    assert.throws(() => requireVisibleDesktop('Native window', approved(details)), /explicit approval/);
  }
  assert.equal(requireVisibleDesktop('Native window', approved(approval)), 'foreground');
  const ci = { ...request, DESKTOP_ACCEPTANCE_MODE: 'isolated-ci', GITHUB_ACTIONS: 'true' };
  for (const runner of [undefined, 'self-hosted']) {
    assert.throws(() => requireVisibleDesktop('Native window', { ...ci, RUNNER_ENVIRONMENT: runner }), /GitHub-hosted/);
  }
  assert.equal(requireVisibleDesktop('Native window', { ...ci, RUNNER_ENVIRONMENT: 'github-hosted' }), 'isolated-ci');
});

test('only hosted CI can launch the native fixture with validated flags restored to its filtered environment', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'dfsc-contract-ci-'));
  const options = { args: ['instrumented-fixture-entry.cjs'], env: { DESKTOP_TEST_USER_DATA: profile } };
  const ci = { DESKTOP_ACCEPTANCE_MODE: 'isolated-ci', GITHUB_ACTIONS: 'true' };
  const controller = { ...ci, RUNNER_ENVIRONMENT: 'github-hosted' };
  const visibleReason = 'Instrumented native fixture';
  const calls: unknown[] = [];
  const electron = { launch(options: unknown) { calls.push(options); return {}; } };
  await assert.rejects(launchDesktopAcceptance(electron, options, { visibleReason, controller: {} }), /approved foreground/);
  await assert.rejects(launchDesktopAcceptance(electron, options,
    { visibleReason, controller: { ...ci, RUNNER_ENVIRONMENT: 'self-hosted' } }), /GitHub-hosted/);
  assert.equal(calls.length, 0);
  await launchDesktopAcceptance(electron, options, { visibleReason, controller, onLaunch: () => calls.push('start-clock') });
  assert.deepEqual(calls, ['start-clock', { ...options, env: { ...options.env, ...controller } }]);
});

test('source launch intent is proved offline and only accepts owned fixture profiles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dfsc-contract-unit-'));
  const profile = join(root, 'profile'), entry = join(root, 'dist', 'main.cjs');
  await mkdir(profile);
  await mkdir(join(root, 'dist'));
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'desktop-for-step-code', main: 'dist/main.cjs' }));
  await writeFile(entry, `const contract = "${acceptanceContract}";`);
  const env = { DESKTOP_TEST_USER_DATA: profile, ELECTRON_RUN_AS_NODE: '1', DESKTOP_ACCEPTANCE_MODE: 'foreground' };
  const result = await prepareDesktopAcceptance({ args: [root], env }, { controller: {} });
  assert.equal(result.mode, 'background');
  assert.equal(result.options.env.DESKTOP_ACCEPTANCE_MODE, 'background');
  assert.equal(result.options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.deepEqual(result.options.args, [root, '--noerrdialogs']);
  await prepareDesktopAcceptance({ args: [entry], env }, { controller: {} });
  const resolver = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1';
  const blockedNetwork = await prepareDesktopAcceptance({ args: [root, resolver], env }, { controller: {} });
  assert.deepEqual(blockedNetwork.options.args, [root, resolver, '--noerrdialogs']);
  await assert.rejects(prepareDesktopAcceptance({ args: [root, resolver + ', EXCLUDE example.com'], env },
    { controller: {} }), /launch contract/);
  await assert.rejects(prepareDesktopAcceptance({ args: [root], env: { DESKTOP_TEST_USER_DATA: tmpdir() } },
    { controller: {} }), /not owned/);
  await assert.rejects(prepareDesktopAcceptance({ args: [root, '--unknown'], env }, { controller: {} }), /launch contract/);
  await assert.rejects(prepareDesktopAcceptance({ args: [root], env: { ...env, DESKTOP_DEV_URL: 'http://localhost:3000' } },
    { controller: {} }), /arbitrary dev URL/);
});

test('old packages and unknown entrypoints are rejected before any Electron launch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dfsc-contract-old-'));
  const require = createRequire(import.meta.url);
  const appName = process.platform === 'win32' ? 'Desktop for Step Code.exe' : 'Desktop for Step Code';
  const resources = process.platform === 'darwin' ? join(root, 'Resources') : join(root, 'resources');
  const exeDir = process.platform === 'darwin' ? join(root, 'MacOS') : root;
  const profile = join(root, 'profile'), packageRoot = join(root, 'old-package'), exe = join(exeDir, appName);
  await mkdir(profile);
  await mkdir(packageRoot);
  await mkdir(exeDir, { recursive: true });
  await mkdir(resources);
  await writeFile(exe, '');
  await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: 'desktop-for-step-code', main: 'main.cjs' }));
  await writeFile(join(packageRoot, 'main.cjs'), '/* A valid legacy archive without the launch contract. */');
  await require('@electron/asar').createPackage(packageRoot, join(resources, 'app.asar'));
  let calls = 0;
  const electron = { launch() { calls++; throw new Error('Must refuse before launch'); } };
  const env = { DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
  for (const options of [{ executablePath: exe, env }, { args: [packageRoot], env }, { args: [exe], env }]) {
    await assert.rejects(launchDesktopAcceptance(electron, options, { controller: {} }), /launch contract/);
  }
  assert.equal(calls, 0);
});

test('a renamed or stale public evaluation package is rejected before launch', { skip: process.platform !== 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dfsc-contract-public-evaluation-'));
  const require = createRequire(import.meta.url);
  const profile = join(root, 'profile');
  const app = join(root, 'app');
  await mkdir(profile);
  await mkdir(join(app, 'dist'), { recursive: true });
  await writeFile(join(app, 'dist', 'main.cjs'), `const contract = "${acceptanceContract}"; // Stale main`);
  const variants = [
    { name: 'desktop-for-step-code', dfscResidentPreview: true },
    { name: 'desktop-for-step-code-public-image-evaluation' },
    { name: 'desktop-for-step-code-public-image-evaluation', dfscResidentPreview: true },
  ];
  const electron = { launch() { assert.fail('Unverified evaluation package must not launch'); } };
  for (const [index, metadata] of variants.entries()) {
    const pkg = join(root, `package-${index}`);
    await mkdir(join(pkg, 'resources'), { recursive: true });
    const executablePath = join(pkg, 'DFSC Public Image Evaluation.exe');
    await writeFile(executablePath, '');
    await writeFile(join(app, 'package.json'), JSON.stringify({ ...metadata, main: 'dist/main.cjs' }));
    await require('@electron/asar').createPackage(app, join(pkg, 'resources', 'app.asar'));
    await assert.rejects(launchDesktopAcceptance(electron, { executablePath, env: { DESKTOP_TEST_USER_DATA: profile } },
      { controller: {} }), /launch contract/);
  }
});
