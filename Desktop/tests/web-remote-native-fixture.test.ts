import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = ts.createSourceFile('verify-web-remote-electron.mjs',
  readFileSync(new URL('../scripts/verify-web-remote-electron.mjs', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
function load(name: string, dependencies: Record<string, unknown>) {
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration);
  return new Function(...Object.keys(dependencies), `${declaration.getText(source)}; return ${name};`)(...Object.values(dependencies));
}

test('native catalog acceptance checks decoded Windows paths and rejects undeclared fields', () => {
  const check = load('assertWebCatalog', { assert });
  const catalog = {
    projects: [{ id: 'project', name: 'Allowed project' }],
    sessions: [{ id: 'a'.repeat(43), name: 'Native named session', projectId: 'project' }], truncated: false,
  };
  check(catalog, ['C:\\private\\project']);
  for (const name of ['C:\\private\\project', 'C:/private/project']) {
    const leaked = JSON.parse(JSON.stringify({ ...catalog, projects: [{ id: 'project', name }] }));
    assert.throws(() => check(leaked, ['C:\\private\\project']), /must not leak/);
  }
  assert.throws(() => check({ ...catalog, path: 'C:\\private\\project' }, []), /deep-equal/);
  assert.throws(() => check({ ...catalog, sessions: [{ ...catalog.sessions[0], path: 'secret' }] }, []), /deep-equal/);
});

test('native cleanup always closes the model server after an Electron shutdown failure', async () => {
  const calls: string[] = [];
  const original = new Error('original shutdown failure');
  const close = load('closeNativeResources', { closeNativeFixture: async () => { calls.push('electron'); throw original; } });
  const server = {
    closeAllConnections() { calls.push('connections'); },
    close(done: (error?: Error) => void) { calls.push('server'); done(); },
  };
  await assert.rejects(close({}, server, 'fixture'), (error: AggregateError) => {
    assert.deepEqual(error.errors, [original]); return true;
  });
  assert.deepEqual(calls, ['electron', 'connections', 'server']);
});

test('unconfirmed native shutdown retains the profile while preserving both failures', async () => {
  const original = new Error('shutdown timed out'), termination = new Error('termination unavailable');
  const retained: string[] = [];
  const close = load('closeNativeFixture', { assert, process: { pid: 1 },
    closeDesktopFixtureAndWait: async () => { throw original; }, nativeProcessExists: () => true,
    terminateFixtureTree: () => { throw termination; }, retainTestProfile: (profile: string) => retained.push(profile),
  });
  await assert.rejects(close({ evaluate: async () => 3, process: () => ({ pid: 2, exitCode: null, signalCode: null }) }, 'isolated-profile'), (error: AggregateError) => {
    assert.deepEqual(error.errors, [original, termination]); return true;
  });
  assert.deepEqual(retained, ['isolated-profile']);
});

test('confirmed forced termination still fails the native acceptance without retaining its profile', async () => {
  const original = new Error('shutdown timed out'), calls: string[] = [];
  let alive = true;
  const close = load('closeNativeFixture', { assert, process: { pid: 1 },
    closeDesktopFixtureAndWait: async () => { throw original; }, nativeProcessExists: () => alive,
    terminateFixtureTree: () => { calls.push('terminate'); alive = false; },
    retainTestProfile: () => { throw new Error('Confirmed cleanup cannot retain'); },
  });
  await assert.rejects(close({ evaluate: async () => 3, process: () => ({ pid: 2, exitCode: 0, signalCode: null }) }, 'fixture'), error => error === original);
  assert.deepEqual(calls, ['terminate']);
});

test('a dead Windows launcher cannot hide a still-live native Electron process', async () => {
  const original = new Error('launcher exited before Electron');
  const terminated: number[] = [];
  let nativeAlive = true;
  const close = load('closeNativeFixture', { assert, process: { pid: 1 },
    closeDesktopFixtureAndWait: async () => { throw original; },
    nativeProcessExists: (pid: number) => pid === 3 && nativeAlive,
    terminateFixtureTree: (pid: number) => { terminated.push(pid); nativeAlive = false; },
    retainTestProfile: () => { throw new Error('Confirmed native termination should permit cleanup'); },
  });
  await assert.rejects(close({ evaluate: async () => 3, process: () => ({ pid: 2, exitCode: 0, signalCode: null }) }, 'fixture'),
    error => error === original);
  assert.deepEqual(terminated, [3]);
});

test('unknown native identity retains the profile even if its launcher is already gone', async () => {
  const identity = new Error('native inspector disconnected'), retained: string[] = [];
  const close = load('closeNativeFixture', { assert, process: { pid: 1 },
    closeDesktopFixtureAndWait: async () => { throw new Error('Cannot close with unverified identity'); },
    nativeProcessExists: () => false, terminateFixtureTree: () => { throw new Error('Cannot target unknown process'); },
    retainTestProfile: (profile: string) => retained.push(profile),
  });
  await assert.rejects(close({ evaluate: async () => { throw identity; },
    process: () => ({ pid: 2, exitCode: 0, signalCode: null }) }, 'protected-profile'), (error: AggregateError) => {
    assert.equal(error.errors[0], identity);
    assert.match(String(error.errors[1]), /Native Electron identity unavailable/);
    return true;
  });
  assert.deepEqual(retained, ['protected-profile']);
});
