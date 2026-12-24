import { createRequire } from 'node:module';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { hostname } from 'node:os';
import { acceptanceContract, desktopAcceptanceMode } from '../electron/acceptance-mode.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';

const require = createRequire(import.meta.url);
const appName = process.platform === 'win32' ? 'Desktop for Step Code.exe' : 'Desktop for Step Code';
const acceptedSwitch = /^(?:--disable-backgrounding-occluded-windows|--disable-renderer-backgrounding|--disable-background-networking|--disable-features=CalculateNativeWinOcclusion|--proxy-server=http:\/\/127\.0\.0\.1:9|--host-resolver-rules=MAP \* ~NOTFOUND, EXCLUDE 127\.0\.0\.1)$/u;
const unsupported = 'Target does not implement the background acceptance launch contract. Rebuild from current DFSC source or run on isolated CI.';

export function requireVisibleDesktop(reason, controller = process.env) {
  const mode = desktopAcceptanceMode({ ...controller, DESKTOP_TEST_USER_DATA: 'pending' }, hostname());
  if (mode === 'background') throw new Error(`${reason} requires an explicitly approved foreground run or isolated CI`);
  return mode;
}

async function verifyTarget(executablePath, args, cwd) {
  try {
    const electronBinary = await realpath(require('electron'));
    const executable = executablePath ? await realpath(executablePath) : electronBinary;
    if (!(await stat(executable)).isFile()) throw new Error(unsupported);
    let main;
    if (executable !== electronBinary) {
      const taskPreview = process.platform === 'win32' && basename(executable) === 'DFSC Runtime Tasks Preview.exe';
      const publicEvaluation = process.platform === 'win32' && basename(executable) === 'DFSC Public Image Evaluation.exe';
      if ((!taskPreview && !publicEvaluation && basename(executable) !== appName)
          || args.some(arg => !acceptedSwitch.test(arg))) throw new Error(unsupported);
      const archive = join(dirname(executable), process.platform === 'darwin' ? '../Resources/app.asar' : 'resources/app.asar');
      const { extractFile } = require('@electron/asar');
      const metadata = JSON.parse(extractFile(archive, 'package.json'));
      const expectedName = taskPreview ? 'dfsc-runtime-tasks-preview'
        : publicEvaluation ? 'desktop-for-step-code-public-image-evaluation' : 'desktop-for-step-code';
      if (metadata.name !== expectedName || metadata.main !== 'dist/main.cjs') throw new Error(unsupported);
      main = extractFile(archive, metadata.main);
      if ((taskPreview || publicEvaluation) && (metadata.dfscResidentPreview !== true
          || taskPreview && metadata.dfscTaskPreview !== true
          || publicEvaluation && metadata.dfscTaskPreview !== undefined
          || !main.equals(await readFile(new URL('../dist/main.cjs', import.meta.url))))) throw new Error(unsupported);
    } else {
      const [entry, ...switches] = args;
      if (!entry || entry.startsWith('-') || switches.some(arg => !acceptedSwitch.test(arg))) throw new Error(unsupported);
      const entryPath = await realpath(resolve(cwd, entry));
      const entryIsDirectory = (await stat(entryPath)).isDirectory();
      const target = entryIsDirectory ? entryPath : basename(dirname(entryPath)) === 'dist'
        ? dirname(dirname(entryPath)) : dirname(entryPath);
      const metadata = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));
      if (!['desktop-for-step-code', 'dfsc-plugin-center-verification'].includes(metadata.name)
        || !['dist/main.cjs', 'main.cjs'].includes(metadata.main)) throw new Error(unsupported);
      const path = await realpath(join(target, metadata.main));
      if (relative(target, path) !== join(...metadata.main.split('/')) || !entryIsDirectory && path !== entryPath) {
        throw new Error(unsupported);
      }
      main = await readFile(path);
    }
    if (!main.includes(Buffer.from(`"${acceptanceContract}"`))) throw new Error(unsupported);
    return executable;
  } catch (error) {
    throw new Error(unsupported, { cause: error });
  }
}

/** Resolve the fixture mode and prove the exact source entry or package before
 * starting Electron. An after-launch probe alone lets old builds flash first. */
export async function prepareDesktopAcceptance(options, { controller = process.env, visibleReason } = {}) {
  const env = { ...options.env };
  const profile = env.DESKTOP_TEST_USER_DATA;
  if (!profile || !isAbsolute(profile) || !(await stat(profile)).isDirectory()) {
    throw new Error('Desktop acceptance requires an existing absolute, isolated DESKTOP_TEST_USER_DATA directory');
  }
  // Some fixture subprocesses select retention before allocating their profile.
  const { ownedTestProfile } = await import('./test-profile.mjs');
  const profileRoot = await ownedTestProfile(profile);
  const mode = desktopAcceptanceMode({ ...controller, DESKTOP_TEST_USER_DATA: profile }, hostname());
  if (visibleReason) requireVisibleDesktop(visibleReason, controller);
  for (const key of Object.keys(env))
    if (/^(ELECTRON_RUN_AS_NODE|ELECTRON_NO_ASAR|NODE_OPTIONS)$/iu.test(key)) delete env[key];
  env.DESKTOP_ACCEPTANCE_MODE = mode;
  if (mode === 'foreground') env.DESKTOP_ACCEPTANCE_FOREGROUND_APPROVAL = controller.DESKTOP_ACCEPTANCE_FOREGROUND_APPROVAL;
  if (mode === 'isolated-ci') {
    env.GITHUB_ACTIONS = controller.GITHUB_ACTIONS;
    env.RUNNER_ENVIRONMENT = controller.RUNNER_ENVIRONMENT;
    // Existing isolated jobs still exercise native show, menus, dialogs and other OS semantics.
    return { mode, profileRoot, options: { ...options, env } };
  }
  if (env.DESKTOP_DEV_URL) throw new Error('An arbitrary dev URL is not supported by the acceptance launcher');
  const executablePath = await verifyTarget(options.executablePath, options.args ?? [], options.cwd ?? process.cwd());
  return { mode, profileRoot, options: { ...options, executablePath, env,
    args: [...(options.args ?? []), '--noerrdialogs'] } };
}

export async function launchDesktopAcceptance(electron, options, settings) {
  const prepared = await prepareDesktopAcceptance(options, settings);
  settings?.onLaunch?.();
  const app = await electron.launch(prepared.options);
  if (prepared.mode === 'isolated-ci') return app;
  try {
    const actual = await app.evaluate(({ app, BrowserWindow }, contract) => ({
      mode: app[Symbol.for(contract)],
      profile: app.getPath('userData'),
      windowExposed: BrowserWindow.getAllWindows().some(window => window.isVisible() || window.isFocused()),
    }), acceptanceContract);
    if (actual.mode !== prepared.mode
      || await realpath(actual.profile) !== await realpath(prepared.options.env.DESKTOP_TEST_USER_DATA)
      || prepared.mode === 'background' && actual.windowExposed) {
      throw new Error('Electron did not confirm its acceptance mode, isolated profile and native window state');
    }
    return app;
  } catch (error) {
    try { await closeDesktopFixtureAndWait(app); }
    catch (cleanup) {
      const { retainTestProfile } = await import('./test-profile.mjs');
      retainTestProfile(prepared.profileRoot);
      throw new AggregateError([error, cleanup], 'Desktop launch contract and fixture shutdown failed');
    }
    throw error;
  }
}
