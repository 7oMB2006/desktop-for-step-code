import assert from 'node:assert/strict';
import { awaitingTurnMessage } from '../src/message-events';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { acceptanceContract, desktopAcceptanceMode } from '../electron/acceptance-mode.mjs';
import { backgroundScheme } from '../electron/plugin-background';
import { residentCandidateProof } from '../electron/resident-daily-runtime';
import { isDedicatedRuntimeCandidate, isWindowsRuntimeRelease } from '../electron/app-build-info';
import releasePin from '../../patches/v030/manifest.json';
import { commit, tree, patchIds } from '../../patches/v030-candidate/manifest.json';
import { MessageRevision } from '../src/message-revision';
import { NativeStepProfile, nativeStepProfileVariable } from '../electron/native-step-extension';

const main = ts.createSourceFile('main.ts', readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const renderer = ts.createSourceFile('main.tsx', readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(file: ts.SourceFile, predicate: (node: ts.Node) => boolean): ts.Node {
  let result: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (predicate(node)) result = node;
    else ts.forEachChild(node, visit);
  };
  visit(file);
  assert.ok(result);
  return result;
}
const javascript = (source: string) => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

const stagedResident = JSON.stringify({ entry: 'step.js', patches: ['desktop-resident-executor-v1'] });
const sha256 = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const candidateProof = { manifestSha256: sha256(stagedResident), entrySha256: sha256('entry'),
  windowsRuntimeJobSha256: sha256('verifier') };
function startupLaunches() {
  const start = main.text.indexOf('const runtimeRoot =');
  const end = main.text.indexOf('const workflowBindings =', start);
  assert.ok(start >= 0 && end > start);
  const run = new Function('app', 'process', 'join', 'resolve', 'readFileSync', 'realpathSync',
    'residentPreviewProfile', 'homedir', 'installCrashLog', 'createHash', 'residentCandidateProof', 'matchesResidentAsset',
    'registerPluginFrontendScheme', 'Menu', 'desktopAcceptanceMode', 'hostname', 'installBackgroundDesktopGuards',
    'acceptanceContract', 'backgroundScheme', 'existsSync', 'mkdirSync', 'isDedicatedRuntimeCandidate',
    'isWindowsRuntimeRelease', 'DFSC_WINDOWS_RELEASE_BASELINE', 'DFSC_WINDOWS_SOURCE_PROOF',
    'nativeStepProfileVariable', 'NativeStepProfile',
    javascript(`${main.text.slice(start, end)}\nreturn runtimeManifest;`));
  return ({ preview = false, taskPreview = false, sshPreview = false, evaluation, dedicated, release, buildPin = 'v018', candidate, staged, requested, resident, invalidAsset, platform = 'win32',
    packaged = true, sourceProof, acceptance = {} }: {
    packaged?: boolean;
    sourceProof?: { baseline: string; manifestSha256: string; entrySha256: string; rehearsal?: boolean; devUrl?: string };
    acceptance?: NodeJS.ProcessEnv;
    release?: { baseline: string; manifestSha256: string; entrySha256: string; rehearsal?: boolean };
    buildPin?: string;
    evaluation?: string;
    dedicated?: { manifestSha256: string; entrySha256: string };
    sshPreview?: boolean;
    taskPreview?: boolean;
    preview?: boolean; candidate?: typeof candidateProof; staged?: string; requested?: string;
    resident?: string; invalidAsset?: string; platform?: 'win32' | 'darwin';
  }) => {
    const events: string[] = [];
    const setup: string[] = [];
    const assets = new Map([
      ['resources/runtime/step.js', candidateProof.entrySha256],
      ['resources/runtime/step/dist/bundle/step.js', candidateProof.entrySha256],
      ['resources/runtime/node/node.exe', sha256('node')],
      ['resources/runtime/windows-resident-job.exe', sha256('job')],
      ['resources/runtime/windows-task-resources.exe', sha256('resources')],
      ['resources/runtime/windows-runtime-job.ps1', candidateProof.windowsRuntimeJobSha256],
    ]);
    const result = () => run({
      isPackaged: packaged, getAppPath: () => 'app', getName: () => 'DFSC', getPath: () => 'daily',
      setName: (name: string) => setup.push(`name:${name}`),
      once: (event: string) => setup.push(`app-event:${event}`),
      setPath: (_: string, profile: string) => events.push(`profile:${profile}`),
      setAppUserModelId: (id: string) => events.push(`shell:${id}`),
    }, {
      platform, arch: platform === 'win32' ? 'x64' : 'arm64', resourcesPath: 'resources',
      env: { ...acceptance, DESKTOP_TEST_USER_DATA: requested, DFSC_RESIDENT_EXECUTOR: resident },
      stderr: { write: (message: string) => events.push(message) },
      exit: (code: number) => { throw new Error(`exit ${code}`); },
    }, (...parts: string[]) => parts.join('/'), (path: string) => path === 'runtime' ? 'resources/runtime' : path, (path: string) => {
      if (path.endsWith('package.json'))
        return JSON.stringify({ dfscResidentPreview: preview, dfscTaskPreview: taskPreview, dfscSshPreview: sshPreview, dfscResidentCandidate: candidate,
          dfscRuntimeEvaluation: evaluation, dfscRuntimeCandidate: dedicated, dfscRuntimeRelease: release });
      setup.push('read manifest');
      if (staged === undefined) throw new Error('manifest missing');
      return Buffer.from(staged);
    }, { native: (path: string) => path }, (profile?: string) => {
      if (!profile || profile === 'daily') throw new Error('separate profile required');
      return profile;
    }, () => 'home', () => {
      events.push('install crash log');
      return { setPhase: (phase: string) => events.push(phase) };
    }, createHash, residentCandidateProof, (path: string, hash: string) => path !== invalidAsset && assets.get(path) === hash,
    (...extra: unknown[]) => {
      assert.deepEqual(extra, [backgroundScheme, 'dfsc-media'].map(scheme => ({
        scheme, privileges: { standard: true, secure: true, stream: true },
      })));
      setup.push('register plugin scheme');
    }, {
      buildFromTemplate: (template: unknown) => template,
      setApplicationMenu: () => setup.push('set menu'),
    }, desktopAcceptanceMode, () => 'fixture', () => setup.push('install background guards'), acceptanceContract, backgroundScheme,
    () => false, (path: string) => events.push(`mkdir:${path}`), isDedicatedRuntimeCandidate, isWindowsRuntimeRelease, buildPin, sourceProof,
      nativeStepProfileVariable, NativeStepProfile);
    return { events, result, setup };
  };
}

test('startup protects preview profiles even with a missing overlay and keeps normal manifest failures logged', () => {
  const launch = startupLaunches();
  for (const staged of [undefined, '{invalid', '{"patches":[]}']) {
    for (const requested of [undefined, 'daily']) {
      const protectedPreview = launch({ preview: true, staged, requested });
      assert.throws(protectedPreview.result, /exit 1/);
      assert.deepEqual(protectedPreview.events, ['separate profile required\n']);
    }
    const isolatedPreview = launch({ preview: true, staged, requested: 'test' });
    assert.throws(isolatedPreview.result, /manifest missing|JSON|missing its staged Step Code overlay/);
    assert.deepEqual(isolatedPreview.events, [
      'profile:test', 'shell:community.stepcode.desktop.resident-preview', 'install crash log', 'reading runtime manifest',
    ]);
  }
  const stock = launch({});
  assert.throws(stock.result, /manifest missing/);
  assert.deepEqual(stock.events, ['shell:community.stepcode.desktop', 'install crash log', 'reading runtime manifest']);
});

test('runtime evaluation requires the bound manifest and background preview profile before reading user data', () => {
  const launch = startupLaunches();
  const staged = JSON.stringify({ evaluationOnly: true, patches: ['desktop-resident-executor-v1'] });
  const options = { preview: true, evaluation: sha256(staged), requested: 'test', staged };
  for (const resident of [undefined, '1']) {
    const valid = launch({ ...options, resident });
    valid.result();
    assert.equal(valid.events[0], 'profile:test');
    assert.ok(valid.setup.includes('install background guards'));
  }
  for (const change of [{ preview: false }, { evaluation: undefined }, { requested: undefined }, { requested: 'daily' },
    { staged: undefined }, { staged: `${staged}\n` }, { candidate: candidateProof }, { taskPreview: true },
    { staged: stagedResident, evaluation: sha256(stagedResident) }]) {
    const invalid = launch({ ...options, ...change });
    assert.throws(invalid.result, /exit 1/);
    assert.equal(invalid.events.length, 1);
    assert.match(invalid.events[0], /Runtime evaluation|separate profile required/);
  }
});

test('Windows release requires the compiled default and cannot cross the rehearsal or Resident boundary', () => {
  const launch = startupLaunches();
  const manifest = { runtimeRelease: 'v030', platform: 'win32', arch: 'x64', node: 'v24.16.0', commit: releasePin.commit,
    tree: releasePin.tree, patches: releasePin.patchIds, entry: 'step/dist/bundle/step.js', nodeSha256: sha256('node'),
    windowsResidentJobSha256: sha256('job'), taskResourceHelperSha256: sha256('resources') };
  const bind = (value: object, rehearsal?: boolean) => {
    const staged = JSON.stringify(value);
    return { staged, release: { baseline: 'v030', manifestSha256: sha256(staged), entrySha256: candidateProof.entrySha256, rehearsal } };
  };
  const shipping = { ...bind(manifest), buildPin: 'v030' };
  const normal = launch(shipping);
  assert.deepEqual(normal.result(), manifest);
  assert.deepEqual(normal.events, ['shell:community.stepcode.desktop', 'install crash log']);
  const isolated = launch({ ...shipping, requested: 'test' });
  assert.deepEqual(isolated.result(), manifest);
  assert.deepEqual(isolated.events, ['profile:test', 'shell:community.stepcode.desktop.resident-preview', 'install crash log']);
  assert.throws(launch({ ...shipping, requested: 'daily' }).result, /exit|separate profile/);
  const source = { packaged: false, staged: shipping.staged, sourceProof: shipping.release, buildPin: 'v030', requested: 'test' };
  const devUrl = 'http://127.0.0.1:5174/';
  const dev = { ...source, requested: undefined, sourceProof: { ...shipping.release, devUrl },
    acceptance: { DESKTOP_DEV_URL: devUrl } };
  const development = launch(dev);
  assert.deepEqual(development.result(), manifest);
  assert.deepEqual(development.events, ['mkdir:daily/DFSC Windows Development Data', 'profile:daily/DFSC Windows Development Data',
    'shell:community.stepcode.desktop.resident-preview', 'install crash log']);
  for (const change of [{ requested: 'daily' }, { acceptance: {} }, { packaged: true },
    { acceptance: { DESKTOP_DEV_URL: 'http://127.0.0.1:5173/' } }, { resident: '1' },
    { sourceProof: { ...shipping.release, devUrl: 'https://example.invalid/' }, acceptance: { DESKTOP_DEV_URL: 'https://example.invalid/' } },
    { sourceProof: shipping.release, requested: 'test' }])
    assert.throws(launch({ ...dev, ...change }).result, /exit 1/);
  const hosted = { DESKTOP_ACCEPTANCE_MODE: 'isolated-ci', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
  for (const acceptance of [{}, hosted]) {
    const fixture = launch({ ...source, acceptance });
    assert.deepEqual(fixture.result(), manifest);
    assert.deepEqual(fixture.events, ['profile:test', 'shell:community.stepcode.desktop.resident-preview', 'install crash log']);
    assert.equal(fixture.setup.includes('install background guards'), acceptance !== hosted);
  }
  for (const change of [{ packaged: true }, { requested: undefined }, { requested: 'daily' }, { resident: '1' },
    { sourceProof: undefined }, { buildPin: 'v018' }, { staged: `${shipping.staged}\n` },
    { invalidAsset: `resources/runtime/${manifest.entry}` }, { acceptance: { ...hosted, RUNNER_ENVIRONMENT: 'self-hosted' } },
    { acceptance: { DESKTOP_ACCEPTANCE_MODE: 'foreground', DESKTOP_ACCEPTANCE_FOREGROUND_APPROVAL:
      JSON.stringify({ machine: 'fixture', reason: 'test', estimatedMinutes: 1 }) } },
    ...[{ releaseRehearsal: true }, { runtimeCandidate: 'v030-candidate' }, { evaluationOnly: true }].map(extra => {
      const { staged, release } = bind({ ...manifest, ...extra }, extra.releaseRehearsal);
      return { staged, sourceProof: release };
    })]) {
    const invalid = launch({ ...source, ...change });
    assert.throws(invalid.result, /exit 1/);
    assert.equal(invalid.events.length, 1);
    assert.doesNotMatch(invalid.events[0], /^profile:|^shell:/);
  }
  const rehearsal = bind({ ...manifest, releaseRehearsal: true }, true);
  const hidden = launch({ ...rehearsal, requested: 'test' });
  hidden.result();
  assert.deepEqual(hidden.events, ['profile:test', 'shell:community.stepcode.desktop.resident-preview', 'install crash log']);
  for (const change of [{ buildPin: 'v018' }, { release: undefined }, { staged: undefined }, { staged: `${shipping.staged}\n` },
    { preview: true }, { taskPreview: true }, { candidate: candidateProof }, { dedicated: shipping.release },
    { resident: '1' }, { evaluation: sha256(shipping.staged) }, { platform: 'darwin' as const },
    { release: { ...shipping.release, entrySha256: sha256('wrong') } },
    { release: { ...shipping.release, baseline: 'v018' } }, rehearsal, { ...rehearsal, requested: 'daily' },
    bind({ ...manifest, releaseRehearsal: true }), bind(manifest, true),
    ...[{ runtimeCandidate: 'v030-candidate' }, { dailyCandidate: true }, { evaluationOnly: true }, { tree: 'other' },
      { patchedTree: tree }, { commit: 'other' }, { patches: [...manifest.patches, 'desktop-resident-executor-v1'] }]
      .map(extra => bind({ ...manifest, ...extra })),
    ...[manifest.entry, 'node/node.exe', 'windows-resident-job.exe', 'windows-task-resources.exe']
      .map(file => ({ invalidAsset: `resources/runtime/${file}` }))]) {
    const invalid = launch({ ...shipping, ...change });
    assert.throws(invalid.result, /exit 1/);
    assert.equal(invalid.events.length, 1);
    assert.match(invalid.events[0], /Runtime release|Runtime evaluation|separate profile required/);
  }
});

test('dedicated candidate binds both sides before profile selection and never admits resident execution', () => {
  const launch = startupLaunches();
  const manifest = { runtimeCandidate: 'v030-candidate', platform: 'win32', arch: 'x64', commit, tree,
    entry: 'step/dist/bundle/step.js', nodeSha256: sha256('node'), windowsResidentJobSha256: sha256('job'),
    taskResourceHelperSha256: sha256('resources'),
    patches: patchIds };
  const bind = (value: object) => {
    const staged = JSON.stringify(value);
    return { staged, dedicated: { manifestSha256: sha256(staged), entrySha256: candidateProof.entrySha256 } };
  };
  const options = { ...bind(manifest), requested: 'test' };
  const valid = launch(options);
  assert.deepEqual(valid.result(), manifest);
  assert.deepEqual(valid.events, ['profile:test', 'shell:community.stepcode.desktop.resident-preview', 'install crash log']);
  assert.ok(valid.setup.includes('install background guards'));
  for (const change of [{ dedicated: undefined }, { requested: undefined }, { requested: 'daily' }, { platform: 'darwin' as const },
    { staged: undefined }, { staged: `${options.staged}\n` }, { candidate: candidateProof }, { preview: true },
    { taskPreview: true }, { resident: '1' }, { evaluation: sha256(options.staged) }, bind({ ...manifest, evaluationOnly: true }),
    bind({ ...manifest, commit: '0'.repeat(40) }), bind({ ...manifest, tree: '0'.repeat(40) }),
    bind({ ...manifest, patchedTree: tree }), bind({ ...manifest, patches: [...patchIds, 'unexpected'] }),
    bind({ ...manifest, patches: [...manifest.patches, 'desktop-resident-executor-v1'] }),
    ...manifest.patches.map(id => bind({ ...manifest, patches: manifest.patches.filter(other => id !== other) })),
    ...[manifest.entry, 'node/node.exe', 'windows-resident-job.exe', 'windows-task-resources.exe']
      .map(file => ({ invalidAsset: `resources/runtime/${file}` }))]) {
    const invalid = launch({ ...options, ...change });
    assert.throws(invalid.result, /exit 1/);
    assert.equal(invalid.events.length, 1);
    assert.match(invalid.events[0], /Runtime candidate|Runtime evaluation|separate profile required/);
  }
});

test('only a marked task preview with its verified overlay can provision a separate interactive profile', () => {
  const launch = startupLaunches();
  const staged = JSON.stringify({ evaluationOnly: true, patches: ['desktop-resident-executor-v1', 'desktop-cli-task-jobs-v1'] });
  const options = { preview: true, taskPreview: true, staged };
  const interactive = launch(options);
  interactive.result();
  assert.deepEqual(interactive.events, ['mkdir:daily/DFSC Runtime Tasks Preview Data',
    'profile:daily/DFSC Runtime Tasks Preview Data', 'shell:community.stepcode.desktop.runtime-tasks-preview', 'install crash log']);
  const automated = launch({ ...options, requested: 'test' });
  automated.result();
  assert.equal(automated.events[0], 'profile:test');
  assert.ok(automated.setup.includes('install background guards'));
  for (const change of [{ preview: false }, { staged: stagedResident }, { requested: 'daily' }, { requested: '' }])
    assert.throws(launch({ ...options, ...change }).result, /exit 1/);
});

test('SSH preview isolates interactive and automated profiles before logging or locking', () => {
  const launch = startupLaunches();
  const options = { sshPreview: true, staged: '{"patches":[]}' };
  const interactive = launch(options);
  interactive.result();
  assert.deepEqual(interactive.events, ['mkdir:daily/DFSC SSH Preview Data', 'profile:daily/DFSC SSH Preview Data',
    'shell:community.stepcode.desktop.ssh-preview', 'install crash log']);
  const automated = launch({ ...options, requested: 'fixture' });
  automated.result();
  assert.equal(automated.events[0], 'profile:fixture');
  assert.ok(automated.setup.includes('install background guards'));
  for (const change of [{ requested: 'daily' }, { requested: '' }, { staged: stagedResident }, { resident: '1' }])
    assert.throws(launch({ ...options, ...change }).result, /exit 1/);
});

test('daily candidate validates its overlay and launch mode before setting up any profile', () => {
  const launch = startupLaunches();
  const valid = { candidate: candidateProof, staged: stagedResident };
  for (const { options, message } of [
    { options: { staged: undefined }, message: /does not match its staged Windows runtime/ },
    { options: { staged: `${stagedResident}\n` }, message: /does not match its staged Windows runtime/ },
    { options: { preview: true }, message: /does not match its staged Windows runtime/ },
    { options: { invalidAsset: 'resources/runtime/step.js' }, message: /missing verified runtime files/ },
    { options: { invalidAsset: 'resources/runtime/windows-runtime-job.ps1' }, message: /missing verified runtime files/ },
    { options: { resident: '1' }, message: /not with DFSC_RESIDENT_EXECUTOR/ },
    { options: { requested: 'daily' }, message: /separate profile required/ },
  ]) {
    const rejected = launch({ ...valid, ...options });
    assert.throws(rejected.result, /exit 1/);
    assert.equal(rejected.events.length, 1);
    assert.match(rejected.events[0], message);
  }
  const daily = launch(valid);
  assert.deepEqual(daily.result(), JSON.parse(stagedResident));
  assert.deepEqual(daily.events, ['shell:community.stepcode.desktop', 'install crash log']);
  const isolated = launch({ ...valid, requested: 'test' });
  assert.deepEqual(isolated.result(), JSON.parse(stagedResident));
  assert.deepEqual(isolated.events, ['profile:test', 'shell:community.stepcode.desktop.resident-preview', 'install crash log']);
  const unmarked = launch({ staged: stagedResident });
  assert.throws(unmarked.result, /exit 1/);
  assert.deepEqual(unmarked.events, ['separate profile required\n']);
});

test('Darwin refuses resident startup before initializing the app or reading the runtime manifest', () => {
  const launch = startupLaunches();
  for (const options of [{ preview: true }, { resident: '1', requested: 'test' }]) {
    const rejected = launch({ platform: 'darwin', ...options });
    assert.throws(rejected.result, /exit 1/);
    assert.deepEqual(rejected.events, ['Darwin resident execution refused: native writer retirement is unconfirmed\n']);
    assert.deepEqual(rejected.setup, []);
  }
  const stock = launch({ platform: 'darwin', staged: '{"patches":[]}' });
  assert.deepEqual(stock.result(), { patches: [] });
  assert.deepEqual(stock.setup, ['name:Desktop for Step Code', 'register plugin scheme', 'set menu', 'read manifest']);
  const isolated = launch({ platform: 'darwin', requested: 'test', staged: '{"patches":[]}' });
  assert.deepEqual(isolated.result(), { patches: [] });
  assert.deepEqual(isolated.setup, ['install background guards', 'app-event:will-finish-launching',
    'name:Desktop for Step Code', 'register plugin scheme', 'set menu', 'read manifest']);
});

test('only stock and hosted source acceptance can probe native toasts outside background mode', () => {
  const expression = find(main, node => ts.isNewExpression(node)
    && node.expression.getText(main) === 'DesktopNotifications') as ts.NewExpression;
  const factory = (expression.arguments![0] as ts.ObjectLiteralExpression).properties.find(
    node => ts.isPropertyAssignment(node) && node.name.getText(main) === 'create') as ts.PropertyAssignment;
  assert.ok(factory);
  const declaration = (name: string) => find(main, node => ts.isVariableDeclaration(node)
    && node.name.getText(main) === name).getText(main);
  const create = new Function('residentPreview', 'residentRequested', 'residentDaily', 'testUserData',
    'process', 'Notification', 'app', 'join', 'resolve', 'backgroundAcceptance', 'dedicatedCandidate', 'releaseRehearsal', 'sourceRelease',
    'releaseBound', 'requestedProfile', 'acceptanceMode', 'sshPreview', 'nativeStepProfile',
    javascript(`const ${declaration('isolatedPreview')}, ${declaration('isolatedWindowsShell')};
      return (${factory.initializer.getText(main)});`));
  const options = { title: 'Approval requested', body: 'Review in the app', silent: true };
  for (const { platform, preview, request, daily, testProfile, background, source, release, mode, sshPreview, native, expected } of [
    { platform: 'win32', preview: false, request: false, sshPreview: true, expected: [] },
    { platform: 'win32', preview: false, request: false, native: true, testProfile: 'native', expected: [] },
    { platform: 'win32', preview: false, request: false, release: true, testProfile: 'test', expected: [] },
    { platform: 'win32', preview: false, request: false, release: true, testProfile: 'test', mode: 'isolated-ci', expected: [] },
    { platform: 'win32', preview: false, request: false, release: true, expected: ['probe', options] },
    { platform: 'win32', preview: false, request: false, source: true, testProfile: 'test', expected: [] },
    { platform: 'win32', preview: false, request: false, source: true, testProfile: 'test', mode: 'isolated-ci', expected: ['probe', options] },
    { platform: 'win32', preview: false, request: false, source: true, testProfile: 'test', mode: 'background', background: true, expected: [] },
    { platform: 'win32', preview: false, request: false, background: true, expected: [] },
    { platform: 'win32', preview: true, request: false, expected: [] },
    { platform: 'win32', preview: true, request: true, expected: [] },
    { platform: 'win32', preview: false, request: true, expected: [] },
    { platform: 'win32', preview: false, request: false, daily: true, testProfile: 'test', expected: [] },
    { platform: 'win32', preview: false, request: false, daily: true, expected: [] },
    { platform: 'win32', preview: false, request: false, expected: ['probe', options] },
    { platform: 'darwin', preview: false, request: false, expected: ['probe', { ...options, icon: 'resources/icon.png' }] },
  ]) {
    const calls: unknown[] = [];
    class NativeNotification {
      static isSupported() { calls.push('probe'); return true; }
      constructor(received: unknown) { calls.push(received); }
    }
    const result = create(preview, request, daily, testProfile, { platform, resourcesPath: 'resources' }, NativeNotification,
      { isPackaged: !source }, (...parts: string[]) => parts.join('/'), (path: string) => path, background, false, false, source,
      release || source, testProfile, mode ?? 'gui', sshPreview, native ? { desktop: 'native' } : undefined)(options);
    assert.equal(Boolean(result), expected.length > 0);
    assert.deepEqual(calls, expected);
  }
});

test('main-window activation keeps ordinary GUI behavior and does nothing in background acceptance', () => {
  const show = find(main, node => ts.isFunctionDeclaration(node) && node.name?.text === 'showMainWindow');
  const invoke = new Function('window', 'backgroundAcceptance', 'noAcceptanceFocus',
    javascript(`const startupCancelled = false, startupWindow = undefined, quitPending = false;
      let restoreRequested = false;
      ${show.getText(main)}
      showMainWindow();`));
  const calls: string[] = [];
  const window = {
    isDestroyed: () => false, isMinimized: () => true,
    restore: () => calls.push('restore'), show: () => calls.push('show'), focus: () => calls.push('focus'),
  };
  invoke(window, true, true);
  assert.deepEqual(calls, []);
  invoke(window, false, false);
  assert.deepEqual(calls, ['restore', 'show', 'focus']);
});

test('quit tracing stays opt-in in background and legacy no-focus fixtures, never ordinary GUI', () => {
  const declarations = ['backgroundAcceptance', 'legacyNoFocus', 'noAcceptanceFocus', 'traceFixtureQuit']
    .map(name => find(main, node => ts.isVariableDeclaration(node) && node.name.getText(main) === name).getText(main));
  const enabled = new Function('acceptanceMode', 'process',
    javascript(`const ${declarations.join(', ')}; return traceFixtureQuit;`));
  const check = (env: NodeJS.ProcessEnv) => enabled(desktopAcceptanceMode(env, 'fixture'), { env });
  const profile = { DESKTOP_TEST_USER_DATA: 'fixture' };
  const ci = { ...profile, DESKTOP_ACCEPTANCE_MODE: 'isolated-ci', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
  const trace = { CI_DFSC_QUIT_TRACE: '1' };
  const noFocus = { DESKTOP_TEST_NO_FOCUS: '1' };
  assert.equal(check({ ...trace, ...noFocus }), false);
  assert.equal(check(profile), false);
  assert.equal(check({ ...profile, ...trace }), true);
  assert.equal(check({ ...ci, ...trace }), false);
  assert.equal(check({ ...ci, ...trace, ...noFocus }), true);
});

for (const method of ['cloneSession', 'branchSession']) {
  test(`actual main ${method} copies Workflow bindings from authoritative history even when the UI snapshot is empty`, async () => {
    const clause = find(main, node => ts.isCaseClause(node)
      && node.expression.getText(main) === `'${method}'`) as ts.CaseClause;
    const calls: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration =>
        declaration.name.getText(main) === 'copiedHistory')) calls.push(node.getText(main));
      if (ts.isExpressionStatement(node) && ts.isAwaitExpression(node.expression)
        && ts.isCallExpression(node.expression.expression)
        && ['modelSelections.copyHistory', 'workflowBindings.copyHistory', 'runtimes.read']
          .includes(node.expression.expression.expression.getText(main))) calls.push(node.getText(main));
      ts.forEachChild(node, visit);
    };
    visit(clause);
    const start = calls.findIndex(call => call.includes('modelSelections.copyHistory'));
    assert.ok(start >= 0);
    const statements = calls.slice(start);
    const history = [{ role: 'assistant', content: [{ type: 'toolCall', id: 'interrupted', name: 'workflow' }] }];
    const order: string[] = [];
    const worker = { state: { sessionId: 'copy' }, messages: [] as object[], rpc: {
      request: async (method: string) => {
        assert.equal(method, 'get_messages');
        order.push('history');
        return { messages: history };
      },
    } };
    let copied = false;
    const run = new Function('worker', 'source', 'sessionId', 'modelSelections', 'workflowBindings', 'runtimes',
      javascript(`return (async () => { ${statements.join('\n')} })();`));
    await run(worker, { state: { sessionId: 'original' } }, 'original',
      { copyHistory: async () => { order.push('model'); } },
      { copyHistory: async (from: string, to: string, messages: object[]) => {
        assert.equal(from, 'original'); assert.equal(to, 'copy');
        assert.deepEqual(messages, history, 'an empty startup snapshot cannot filter out Workflow bindings');
        assert.deepEqual(worker.messages, [], 'binding transfer cannot rely on a publishable UI snapshot');
        copied = true; order.push('bindings');
      } },
      { read: async (owner: typeof worker) => {
        assert.equal(owner, worker);
        order.push(copied ? 'hydrate' : 'history');
        worker.messages = history;
      } });
    assert.deepEqual(order, ['model', 'history', 'bindings', 'hydrate']);
  });
}

test('failed session-copy startup removes history only after the copy no longer owns a runtime', async () => {
  const clause = find(main, node => ts.isCaseClause(node) && node.expression.getText(main) === "'cloneSession'");
  const cleanup = find(main, node => ts.isCatchClause(node) && node.parent.pos > clause.pos && node.end < clause.end);
  const execute = new Function('copyPath', 'runtimes', 'deleteManagedSessionFile', javascript(`
    const dataRoot = 'data', copyOpened = false, join = (...parts) => parts.join('/');
    return (async () => {
      try { throw new Error('copy startup failed'); } ${cleanup.getText(main)}
    })();
  `));
  for (const retiring of [true, false]) {
    const copies: string[] = [];
    await assert.rejects(execute('copy.jsonl', { hasSessionRetirement(id: unknown, path: string) {
      assert.equal(id, undefined);
      assert.equal(path, 'copy.jsonl');
      return retiring;
    } }, async (root: string, path: string) => copies.push(`${root}/${path}`)), /copy startup failed/);
    assert.deepEqual(copies, retiring ? [] : ['data/sessions/copy.jsonl']);
  }
});

function submitCallback(constructor: 'RemoteManager' | 'ExternalConnectorTasks') {
  const expression = find(main, node => ts.isNewExpression(node)
    && node.expression.getText(main) === constructor) as ts.NewExpression;
  const property = (expression.arguments![0] as ts.ObjectLiteralExpression).properties.find(node =>
    ts.isPropertyAssignment(node) && node.name.getText(main) === 'submit') as ts.PropertyAssignment;
  assert.ok(property);
  return property.initializer.getText(main);
}
function submissionFixture(kind: 'remote' | 'external') {
  const worker = { id: 'runtime-a', rpc: {}, state: { sessionId: 'session-a' }, status: 'connected',
    permissionPreset: 'ask', pendingUI: new Map<string, unknown>(), failed: false };
  const sessionNavigation = { busy: false };
  const state = {
    ready: undefined as (() => Promise<void>) | undefined, readiness: 0, valid: true, externalOwned: false,
    enqueued: [] as { worker: object; message: string; payload: object }[],
    accepted: [] as string[], resumed: [] as object[], drained: [] as object[],
  };
  const runtimes = {
    workers: new Map<string, object>([[worker.id, worker]]),
    async assertExecutionReady(candidate: object) {
      assert.equal(candidate, worker);
      state.readiness++;
      await state.ready?.();
    },
  };
  const pendingMessages = {
    enqueue(candidate: object, message: string, payload: object) {
      state.enqueued.push({ worker: candidate, message, payload });
      return 'queue-1';
    },
    resumed(candidate: object) { state.resumed.push(candidate); },
    async drain(candidate: object) { state.drained.push(candidate); },
  };
  const create = new Function('runtimes', 'pendingMessages', 'sessionNavigation', 'externalTasks', javascript(`
    const transition = false, settingsMutation = false, undoBusy = false, quitting = false;
    const quitPending = false, updateInstalling = false, providerSettingsPending = false;
    return ${submitCallback(kind === 'remote' ? 'RemoteManager' : 'ExternalConnectorTasks')};
  `));
  const submit = create(runtimes, pendingMessages, sessionNavigation,
    { retains: () => state.externalOwned }) as (
      worker: object, message: string, accepted: (id: string) => void, extra: unknown, valid?: () => boolean,
    ) => Promise<void>;
  return { worker, state, runtimes, sessionNavigation,
    submit: (images?: unknown[]) => {
      const accepted = (id: string) => { state.accepted.push(id); };
      const valid = () => state.valid;
      return kind === 'remote' ? submit(worker, 'fixture message', accepted, images, valid)
        : submit(worker, 'fixture message', accepted, valid);
    } };
}
function unaccepted(f: ReturnType<typeof submissionFixture>) {
  assert.deepEqual(f.state.enqueued, []);
  assert.deepEqual(f.state.accepted, []);
  assert.deepEqual(f.state.resumed, []);
  assert.deepEqual(f.state.drained, []);
}
const identityChanges: [string, (fixture: ReturnType<typeof submissionFixture>) => void][] = [
  ['removal', f => { f.runtimes.workers.delete(f.worker.id); }],
  ['worker replacement', f => { f.runtimes.workers.set(f.worker.id, { ...f.worker }); }],
  ['transport replacement', f => { f.worker.rpc = {}; }],
  ['session replacement', f => { f.worker.state.sessionId = 'session-b'; }],
  ['disconnection', f => { f.worker.status = 'disconnected'; }],
  ['navigation', f => { f.sessionNavigation.busy = true; }],
  ['new approval', f => { f.worker.pendingUI.set('approval', {}); }],
];
for (const kind of ['remote', 'external'] as const) {
  test(`actual main ${kind} rejects startup-not-ready before accepting or enqueueing`, async () => {
    const f = submissionFixture(kind);
    f.state.ready = async () => { throw new Error('STARTUP_NOT_READY'); };
    await assert.rejects(f.submit(), /STARTUP_NOT_READY/);
    assert.equal(f.state.readiness, 1);
    unaccepted(f);
  });
  test(`actual main ${kind} validates a failed runtime before starting readiness`, async () => {
    const f = submissionFixture(kind);
    f.worker.failed = true;
    await assert.rejects(f.submit(), /Review the session|connector:unavailable/);
    assert.equal(f.state.readiness, 0);
    unaccepted(f);
  });
  for (const [name, change] of identityChanges) {
    test(`actual main ${kind} rechecks ${name} after readiness awaits`, { timeout: 10000 }, async () => {
      const f = submissionFixture(kind);
      let entered!: () => void, release!: () => void;
      const entering = new Promise<void>(resolve => { entered = resolve; });
      const held = new Promise<void>(resolve => { release = resolve; });
      f.state.ready = async () => { entered(); await held; };
      const outcome = assert.rejects(f.submit(), /identity changed|Review the session|connector:unavailable/);
      await entering;
      unaccepted(f);
      change(f);
      release();
      await outcome;
      unaccepted(f);
    });
  }
  test(`actual main ${kind} accepts only after the unchanged runtime becomes ready`, { timeout: 10000 }, async () => {
    const f = submissionFixture(kind), images = [{ type: 'image', data: 'fixture' }];
    let entered!: () => void, release!: () => void;
    const entering = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    f.state.ready = async () => { entered(); await held; };
    const outcome = f.submit(images);
    await entering;
    unaccepted(f);
    release();
    await outcome;
    assert.equal(f.state.readiness, 1);
    assert.deepEqual(f.state.enqueued, [{ worker: f.worker, message: 'fixture message',
      payload: { message: 'fixture message', ...(kind === 'remote' ? { images } : {}) } }]);
    assert.deepEqual(f.state.accepted, ['queue-1']);
    assert.deepEqual(f.state.resumed, [f.worker]);
    assert.deepEqual(f.state.drained, [f.worker]);
  });
}
for (const [name, change] of [
  ['revoked task', (f: ReturnType<typeof submissionFixture>) => { f.state.valid = false; }],
  ['permission downgrade', (f: ReturnType<typeof submissionFixture>) => { f.worker.permissionPreset = 'full-access'; }],
] as const) {
  test(`actual main external rechecks ${name} after readiness awaits`, { timeout: 10000 }, async () => {
    const f = submissionFixture('external');
    let entered!: () => void, release!: () => void;
    const entering = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    f.state.ready = async () => { entered(); await held; };
    const outcome = assert.rejects(f.submit(), /connector:unavailable/);
    await entering;
    change(f);
    release();
    await outcome;
    unaccepted(f);
  });
}
test('actual main Remote rechecks external ownership after readiness awaits', { timeout: 10000 }, async () => {
  const f = submissionFixture('remote');
  let entered!: () => void, release!: () => void;
  const entering = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  f.state.ready = async () => { entered(); await held; };
  const outcome = assert.rejects(f.submit(), /This session belongs to an external task/);
  await entering;
  f.state.externalOwned = true;
  release();
  await outcome;
  unaccepted(f);
});

function rendererFixture() {
  const registration = find(renderer, node => ts.isCallExpression(node)
    && node.expression.getText(renderer) === 'bridge.onEvent'
    && node.arguments[0]?.getText(renderer).includes('set_editor_text')) as ts.CallExpression;
  const navigationPending = { current: { session: { id: 'session-b' } } as object | null };
  const switching = { current: false }, viewId = { current: 'runtime-a' };
  const view = { current: { sessionId: 'session-a', draft: 'Selected B draft' } };
  const state = { requests: [] as Record<string, unknown>[], draft: view.current.draft,
    ownerUpdates: [] as { identity: object; text: string }[], metrics: [] as unknown[], clocks: [] as number[],
    data: { runtimeId: 'runtime-a', state: { sessionId: 'session-a', desktopStartup: undefined as unknown } } };
  const messageRevision = { current: new MessageRevision() };
  messageRevision.current.acceptSnapshot({ runtimeId: 'runtime-a', runtimeRevision: 1 });
  const composer = { client: { update(identity: object, change: (value: object) => { text: string }) {
    state.ownerUpdates.push({ identity, text: change({}).text });
  } } };
  const create = new Function('navigationPending', 'switching', 'viewId', 'view', 'state', 'composer', 'messageRevision', 'awaitingTurnMessage', javascript(`
    const isMini = false, metricsBySession = { current: new Map() };
    const updateRunMetrics = (_previous, event) => event;
    const setRunMetrics = value => state.metrics.push(value);
    const setClock = value => state.clocks.push(value);
    const setDraft = value => { state.draft = value; };
    const setData = update => { state.data = update(state.data); };
    const setRequests = update => { state.requests = update(state.requests); };
    return ${registration.arguments[0].getText(renderer)};
  `));
  const receive = create(navigationPending, switching, viewId, view, state, composer, messageRevision, awaitingTurnMessage) as (
    event: Record<string, unknown>,
  ) => void;
  return { receive, state, navigationPending, switching, view, messageRevision };
}
test('startup completion rejects a later stale snapshot and an older startup event', () => {
  const f = rendererFixture();
  f.navigationPending.current = null;
  const ready = { sessionId: 'session-a', modelReady: true };
  f.receive({ type: 'desktop_startup_changed', runtimeId: 'runtime-a', runtimeRevision: 3, startup: ready });
  assert.equal(f.state.data.state.desktopStartup, ready);
  assert.equal(f.messageRevision.current.acceptSnapshot({ runtimeId: 'runtime-a', runtimeRevision: 2 }), false,
    'an older in-flight snapshot cannot restore pending tools after completion');
  f.receive({ type: 'desktop_startup_changed', runtimeId: 'runtime-a', runtimeRevision: 2,
    startup: { ...ready, modelReady: false } });
  assert.equal(f.state.data.state.desktopStartup, ready);
});
test('startup completion follows queued snapshot ownership before the view ref has rendered', () => {
  const f = rendererFixture();
  f.navigationPending.current = null;
  f.view.current.sessionId = 'previous-session';
  const ready = { sessionId: 'session-a', modelReady: true };
  f.receive({ type: 'desktop_startup_changed', runtimeId: 'runtime-a', runtimeRevision: 3, startup: ready });
  assert.equal(f.state.data.state.desktopStartup, ready);
});
test('startup events cannot cross failed-reading, switching, runtime or session ownership', () => {
  for (const kind of ['reading', 'switching', 'runtime', 'session']) {
    const f = rendererFixture();
    if (kind !== 'reading') f.navigationPending.current = null;
    if (kind === 'switching') f.switching.current = true;
    f.receive({ type: 'desktop_startup_changed', runtimeId: kind === 'runtime' ? 'runtime-b' : 'runtime-a',
      runtimeRevision: 3, startup: { sessionId: kind === 'session' ? 'session-b' : 'session-a', modelReady: true } });
    assert.equal(f.state.data.state.desktopStartup, undefined, kind);
  }
});
test('failed reading suppresses old runtime approval events until authoritative navigation resumes', () => {
  const f = rendererFixture();
  assert.equal(f.switching.current, false, 'The failed navigation has already released its transient switch lock');
  for (const method of ['select', 'input', 'editor', 'confirm']) {
    f.receive({ type: 'extension_ui_request', method, id: method,
      runtimeId: 'runtime-a', sessionId: 'session-a' });
  }
  assert.equal(f.state.requests.length, 0, 'Old authoritative runtime approvals cannot overlay the selected reading');
  f.navigationPending.current = null;
  f.receive({ type: 'extension_ui_request', method: 'confirm', id: 'current-approval',
    runtimeId: 'runtime-a', sessionId: 'session-a' });
  assert.deepEqual(f.state.requests.map(request => request.id), ['current-approval']);
});
test('failed reading keeps old runtime editor updates in their owning composer without replacing the visible draft', () => {
  const f = rendererFixture();
  const event = { type: 'extension_ui_request', method: 'set_editor_text', text: 'A draft',
    runtimeId: 'runtime-a', sessionId: 'session-a' };
  f.receive(event);
  assert.equal(f.state.draft, 'Selected B draft');
  assert.equal(f.view.current.draft, 'Selected B draft');
  assert.deepEqual(f.state.ownerUpdates, [{ identity: { sessionId: 'session-a' }, text: 'A draft' }]);
  f.navigationPending.current = null;
  f.receive(event);
  assert.equal(f.state.draft, 'A draft');
});
test('failed reading records old runtime metrics without displaying them on the selected reading', () => {
  const f = rendererFixture();
  f.receive({ type: 'agent_start', runtimeId: 'runtime-a', sessionId: 'session-a' });
  assert.deepEqual(f.state.metrics, []);
  assert.deepEqual(f.state.clocks, []);
});

function rendererHandoffFixture() {
  const registration = find(renderer, node => ts.isCallExpression(node)
    && node.expression.getText(renderer) === 'bridge.onEvent'
    && node.arguments[0]?.getText(renderer).includes('set_editor_text')) as ts.CallExpression;
  const declaration = (name: string) => `const ${find(renderer, node => ts.isVariableDeclaration(node)
    && node.name.getText(renderer) === name).getText(renderer)};`;
  const pending = { current: { sequence: 7, session: { id: 'session-b' }, reading: { messages: [] } } as object | null };
  const switching = { current: false }, preview = { current: { follow: false, top: 180 } as object | undefined };
  const saved = { current: new Map([['session-b', { draft: 'Unsent B', quotes: [], attachments: [] }]]) };
  const coldRequests = { current: new Map([['session-b', new AbortController()], ['session-a', new AbortController()]]) };
  const state = { snapshot: {} as object, target: { sessionId: 'session-b', failed: true } as object | null,
    installed: [] as object[], cancelled: [] as number[], cancelledCold: [] as string[], aborted: 0, loading: false, remembered: 0, restored: 0, sendsCancelled: 0,
    sitesOpen: true, sshOpen: true };
  const create = new Function('navigationPending', 'switching', 'previewPosition', 'composerBySession', 'coldRequests', 'state', javascript(`
    const isMini = false, pendingPresentationRestores = { current: 0 }, viewId = { current: 'runtime-a' };
    const bridge = { snapshot: async () => state.snapshot,
      coldCancel: async id => { state.cancelledCold.push(id); },
      cancelSessionReading: async sequence => { state.cancelled.push(sequence); } };
    const markdownPreparation = { current: { abort: () => { state.aborted++; } } };
    const setPreparedMarkdown = () => {};
    const setNavigationTarget = value => { state.target = value; };
    const setLoading = value => { state.loading = value; };
    const cancelFirstSend = () => { state.sendsCancelled++; };
    const finishSettingsClose = () => {}, setRemoteOpen = () => {}, setUtilityView = () => {}, setScheduledOpen = () => {};
    const setSitesOpen = value => { state.sitesOpen = value; };
    const setSshOpen = value => { state.sshOpen = value; };
    const setPluginsOpen = () => {}, setFulltextOpen = () => {}, setDetails = () => {}, setExpandedRightPanel = () => {};
    const rememberView = () => { state.remembered++; };
    const installSnapshot = value => { state.installed.push(value); return true; };
    const restoreWindowPresentation = () => { state.restored++; }, followLayout = () => {};
    const flushSync = action => action(), running = [];
    const run = action => { const operation = action(); running.push(operation); return operation; };
    ${declaration('leaveReading')}
    ${declaration('refresh')}
    return { receive: ${registration.arguments[0].getText(renderer)}, refresh, settle: () => Promise.all(running) };
  `));
  const handler = create(pending, switching, preview, saved, coldRequests, state) as {
    receive(event: Record<string, unknown>): void; refresh(): Promise<void>; settle(): Promise<unknown>;
  };
  return { ...handler, pending, switching, preview, saved, coldRequests, state };
}
for (const draft of [false, true]) {
  test(`authoritative ${draft ? 'draft' : 'session'} view handoff leaves failed reading and preserves its draft`, async () => {
    const f = rendererHandoffFixture();
    const snapshot = draft ? { draftId: 'draft-c' } : { runtimeId: 'runtime-c', state: { sessionId: 'session-c' } };
    f.state.snapshot = snapshot;
    f.receive({ type: 'desktop_view_changed', surface: 'main', restorePresentation: true });
    await f.settle();
    assert.equal(f.pending.current, null);
    assert.equal(f.state.target, null);
    assert.equal(f.preview.current, undefined);
    assert.equal(f.switching.current, false);
    assert.equal(f.state.loading, false);
    assert.equal(f.state.sitesOpen, false);
    assert.deepEqual(f.state.cancelled, [7]);
    assert.deepEqual(f.state.cancelledCold, ['session-b']);
    assert.ok(f.coldRequests.current.get('session-b')?.signal.aborted);
    assert.equal(f.coldRequests.current.get('session-a')?.signal.aborted, false);
    assert.equal(f.state.aborted, 1);
    assert.deepEqual(f.state.installed, [snapshot]);
    assert.equal(f.state.sendsCancelled, 1);
    assert.equal(f.state.sshOpen, false, 'A local view handoff returns to the local conversation');
    assert.equal(f.state.restored, 1);
    assert.equal(f.state.remembered, 0, 'The B reading viewport must not overwrite the previous A view memory');
    assert.equal(f.saved.current.get('session-b')?.draft, 'Unsent B');
    assert.equal((f.saved.current.get('session-b') as { top?: number })?.top, 180);
  });
}
test('an ordinary refresh cannot abandon a failed reading or release its pending selection', async () => {
  const f = rendererHandoffFixture();
  f.state.snapshot = { runtimeId: 'runtime-a', state: { sessionId: 'session-a' } };
  await f.refresh();
  assert.notEqual(f.pending.current, null);
  assert.notEqual(f.state.target, null);
  assert.equal(f.state.installed.length, 0);
  assert.equal(f.state.sshOpen, true);
  assert.equal(f.state.cancelled.length, 0);
  assert.equal(f.state.cancelledCold.length, 0);
  assert.equal(f.coldRequests.current.get('session-b')?.signal.aborted, false);
  assert.equal(f.state.aborted, 0);
  assert.equal(f.state.sitesOpen, true);
});
