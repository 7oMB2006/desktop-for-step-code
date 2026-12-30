import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { installNativeStepRuntimeObserver } from './native-step-runtime-observer.mjs';

function windowsFixture(stdout, spawnError) {
  const cwd = path.resolve('项目 workspace');
  const app = {};
  const child = { pid: 12, stdout };
  const cp = { spawn() { if (spawnError) throw spawnError; return child; } };
  const process = { getBuiltinModule: name => name === 'node:path' ? path : cp };
  vm.runInNewContext('(' + installNativeStepRuntimeObserver.toString() + ')', { process, Buffer })({ app }, cwd);
  const job = 'Local\\DFSC-00000000-0000-0000-0000-000000000001';
  const spec = Buffer.from(JSON.stringify({ job, args: ['C:\\DFSC\\step\\dist\\bundle\\step.js', '--mode', 'rpc'] })).toString('base64');
  return {
    child, job, spawn: () => cp.spawn('powershell.exe', ['-Spec', spec], { cwd }),
    starts: Reflect.get(app, Symbol.for('native-step-smoke-processes')),
    routes: Reflect.get(app, Symbol.for('native-step-smoke-route-starts')),
  };
}

test('serialized Windows observer returns the spawned child and reads the split Job acknowledgment', () => {
  const stdout = new EventEmitter();
  const fixture = windowsFixture(stdout);
  assert.equal(fixture.spawn(), fixture.child);
  const line = JSON.stringify({ type: 'dfsc_runtime_job', job: fixture.job, pid: 13 }) + '\r\n';
  stdout.emit('data', Buffer.from(line.slice(0, 24)));
  assert.equal(fixture.starts[0].cliPid, undefined);
  stdout.emit('data', Buffer.from(line.slice(24)));
  assert.equal(fixture.starts[0].cliPid, 13);
  assert.equal(fixture.starts[0].launcherPid, 12);
  assert.equal(fixture.routes.workspaceCLI, 1);
  assert.equal(fixture.routes.observerFailures, 0);
});

test('missing Job stdout is recorded without throwing after spawn', () => {
  const fixture = windowsFixture(null);
  assert.equal(fixture.spawn(), fixture.child);
  assert.equal(fixture.starts[0].cliPid, undefined);
  assert.equal(fixture.routes.observerFailures, 1);
});

test('an actual spawn error is preserved and never reported as a started worker', () => {
  const failure = new Error('spawn refused');
  const fixture = windowsFixture(new EventEmitter(), failure);
  assert.throws(fixture.spawn, error => error === failure);
  assert.equal(fixture.starts.length, 0);
});
