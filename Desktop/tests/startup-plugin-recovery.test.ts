import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChevronDown, FileText, Hourglass, RotateCcw, TriangleAlert, X } from 'lucide-react';
import ts from 'typescript';
import { capabilityFailureCode } from '../electron/capability-failure.mjs';
import { PluginFileError } from '../electron/plugin-files.mjs';
import { startupCommandAllowed, type StartupFailure, type StartupRecoveryState } from '../src/startup-recovery-contract';
import { startupPluginUpdateRecoveryNotice } from '../src/startup-recovery-copy';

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

const javascript = (source: string, jsx = false) => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: jsx ? ts.JsxEmit.React : undefined },
}).outputText;

const main = ts.createSourceFile('main.ts', readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const ready = find(main, node => ts.isCallExpression(node)
  && node.expression.getText(main) === 'app.whenReady().then') as ts.CallExpression;
const body = (ready.arguments[0] as ts.ArrowFunction).body as ts.Block;
const statements = body.statements.map(node => node.getText(main));
const first = statements.indexOf("startupCheckpoint('capability-recovery');");
const last = statements.indexOf("startupCheckpoint('capabilities');");
assert.ok(first >= 0 && last > first, 'Exercise the actual startup capability recovery sequence');
const recoverySequence = statements.slice(first, last + 1).join('\n');
const failureCatch = find(main, node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
  && node.expression.name.text === 'catch' && ts.isCallExpression(node.expression.expression)
  && node.expression.expression.expression.getText(main) === 'app.whenReady().then') as ts.CallExpression;
const failureHandler = failureCatch.arguments[0].getText(main);

type FixtureOptions = {
  failAt?: 'capability-recovery' | 'recover' | 'capabilities';
  error?: unknown;
  window?: boolean;
  background?: boolean;
  legacyNoFocus?: boolean;
  cancelled?: boolean;
  frontendStarted?: boolean;
};
function mainFixture(options: FixtureOptions = {}) {
  const state = {
    ...options, stages: [] as string[], failures: [] as StartupFailure[], logs: [] as unknown[][],
    dialogs: [] as string[], recoveryCalls: 0, frontendInvalidations: 0, lanStops: 0, workerStops: 0, finish: () => {},
  };
  const quit = new Promise<void>(resolve => { state.finish = resolve; });
  const create = new Function('state', 'capabilityFailureCode', 'startupPluginUpdateRecoveryNotice', javascript(`
    let startupFailure = 'INIT_FAILED', quitting = false, quitPending = false;
    const startupCancelled = Boolean(state.cancelled);
    const noAcceptanceFocus = Boolean(state.background || state.legacyNoFocus);
    const startupWindow = state.window === false ? undefined : {
      active: true, fail(code) { state.failures.push(code); },
    };
    const startupCheckpoint = stage => {
      state.stages.push(stage);
      if (state.failAt === stage) throw state.error;
    };
    const capabilityService = { async recover() {
      state.recoveryCalls++;
      if (state.failAt === 'recover') throw state.error;
    }, async stop() {} };
    const crashLog = { async record(...args) { state.logs.push(args); } };
    const dialog = { showErrorBox(_title, message) { state.dialogs.push(message); } };
    const closed = { async close() {} }, stopped = { async stop() {} }, shutdown = { async shutdown() {} };
    const pluginFrontends = state.frontendStarted ? { invalidate() { state.frontendInvalidations++; } } : undefined;
    const pluginReloads = closed, historyReaders = closed, sessionImports = closed, pluginHosts = closed;
    const remote = shutdown, externalConnectors = shutdown, admin = stopped, collaboration = stopped;
    const workerHost = { async shutdown() { state.workerStops++; } };
    const webRemote = { async stop() { state.lanStops++; } };
    const runtimes = { async stopAll() {} }, terminals = runtimes, hookRuntime = { async dispose() {} };
    const app = { quit() { state.finish(); } };
    return async () => {
      try { ${recoverySequence} }
      catch (error) { await (${failureHandler})(error); }
    };
  `));
  return { state, quit, run: create(state, capabilityFailureCode, startupPluginUpdateRecoveryNotice) as () => Promise<void> };
}

test('only capability recovery classifies the fixed update recovery error for the startup window', async () => {
  for (const error of [
    new PluginFileError('update-recovery-required'),
    new Error('capability:update-recovery-required'),
    Object.assign(new Error('C:\\private\\secret-config'), { code: 'update-recovery-required' }),
  ]) {
    const f = mainFixture({ failAt: 'recover', error });
    await f.run();
    assert.deepEqual(f.state.stages, ['capability-recovery']);
    assert.equal(f.state.recoveryCalls, 1);
    assert.deepEqual(f.state.failures, ['PLUGIN_UPDATE_RECOVERY_REQUIRED']);
    assert.equal(f.state.logs[0][1], error);
  }
  for (const failAt of ['capability-recovery', 'capabilities'] as const) {
    const f = mainFixture({ failAt, error: new PluginFileError('update-recovery-required') });
    await f.run();
    assert.deepEqual(f.state.failures, ['INIT_FAILED']);
  }
});

test('other startup recovery errors stay generic and successful recovery continues', async () => {
  for (const error of [
    new Error('capability:update-recovery-required with private details'),
    Object.assign(new Error('C:\\private\\secret-config'), { code: 'EACCES' }),
    new PluginFileError('stale'),
  ]) {
    const f = mainFixture({ failAt: 'recover', error });
    await f.run();
    assert.deepEqual(f.state.failures, ['INIT_FAILED']);
  }
  const f = mainFixture();
  await f.run();
  assert.deepEqual(f.state.stages, ['capability-recovery', 'capabilities']);
  assert.equal(f.state.recoveryCalls, 1);
  assert.deepEqual(f.state.failures, []);
});

test('the native fallback uses the same safe notice and retains headless shutdown', async () => {
  for (const mode of [{}, { background: true }, { legacyNoFocus: true }]) {
    const error = Object.assign(new Error('C:\\private\\secret-config'), { code: 'update-recovery-required' });
    const f = mainFixture({ failAt: 'recover', error, window: false, ...mode });
    await f.run();
    await f.quit;
    assert.deepEqual(f.state.failures, []);
    assert.deepEqual(f.state.dialogs, mode.background || mode.legacyNoFocus ? [] : [startupPluginUpdateRecoveryNotice]);
    assert.equal(f.state.logs[0][1], error);
    assert.equal(f.state.lanStops, 1);
    assert.equal(f.state.workerStops, 1);
  }
  const other = mainFixture({ failAt: 'capabilities', error: new Error('other startup failure'), window: false, frontendStarted: true });
  await other.run();
  await other.quit;
  assert.deepEqual(other.state.dialogs, ['Error: other startup failure']);
  assert.equal(other.state.frontendInvalidations, 1);
  assert.equal(other.state.workerStops, 1);
});

const renderer = ts.createSourceFile('StartupRecovery.tsx',
  readFileSync(new URL('../src/StartupRecovery.tsx', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const recovery = find(renderer, node => ts.isFunctionDeclaration(node) && node.name?.text === 'Recovery');
const createRecovery = new Function('React', 'useState', 'useEffect', 'bridge', 'ChevronDown', 'FileText',
  'Hourglass', 'RotateCcw', 'TriangleAlert', 'X', 'startupPluginUpdateRecoveryNotice',
  javascript(`return (${recovery.getText(renderer)});`, true));
const state: StartupRecoveryState = {
  surface: 'recovery', stage: 'capability-recovery', elapsed: 1000,
  version: '1.0.5', platform: 'win32-x64', busy: false,
};
function render(state: StartupRecoveryState) {
  const Component = createRecovery(React, () => [state, () => {}], () => {},
    { command() {}, subscribe() {} }, ChevronDown, FileText, Hourglass, RotateCcw, TriangleAlert, X,
    startupPluginUpdateRecoveryNotice);
  return renderToStaticMarkup(React.createElement(Component));
}

test('the actual recovery UI shows preservation guidance without raw errors', () => {
  const blocked = { ...state, failure: 'PLUGIN_UPDATE_RECOVERY_REQUIRED' as const,
    error: 'C:\\private\\secret-config', message: 'SECRET_TOKEN' };
  const html = render(blocked);
  assert.ok(html.includes(startupPluginUpdateRecoveryNotice));
  assert.match(html, /code: PLUGIN_UPDATE_RECOVERY_REQUIRED/);
  assert.match(html, /退出应用/);
  assert.match(html, /重试启动/);
  assert.doesNotMatch(html, /继续等待|SECRET_TOKEN|private|secret-config/);
  assert.equal(startupCommandAllowed('continue', blocked), false);
  assert.equal(startupCommandAllowed('retry', blocked), true);
  assert.equal(startupCommandAllowed('close', blocked), true);
});

test('ordinary startup and stop failures retain their existing guidance', () => {
  for (const failure of ['INIT_FAILED', 'SHELL_LOAD_FAILED', 'SHELL_RENDERER_GONE'] as const) {
    const html = render({ ...state, failure });
    assert.match(html, /工作区未能就绪，可以重新启动。/);
    assert.ok(!html.includes(startupPluginUpdateRecoveryNotice));
  }
  assert.match(render({ ...state, failure: 'STOP_FAILED' }), /关闭未完成，请重试关闭或重新启动。/);
  assert.match(render({ ...state, failure: 'PLUGIN_UPDATE_RECOVERY_REQUIRED', busy: true }),
    /正在安全关闭，完成后执行所选操作。/);
});
