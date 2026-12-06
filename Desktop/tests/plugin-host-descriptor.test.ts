import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CapabilityService } from '../electron/capability-service';
import type { RpcProcess } from '../electron/runtime';

type RecoveryGuard = (id: string, recover: () => Promise<void>) => Promise<void>;

function fixture(root = resolve('fixture-profile'), guardRecovery?: RecoveryGuard) {
  const directory = resolve(root, 'plugins/example');
  const descriptor = { root: directory, kind: 'installed', provenance: 'recorded', id: 'example',
    name: 'example', instance: randomUUID(), fingerprint: 'a'.repeat(64) };
  const calls: Array<{ type: string; args?: Record<string, unknown>; timeout?: number }> = [];
  let stopped = 0;
  const state: {
    requestError?: Error; stopError?: Error;
    beforeStop?(type: string, args?: Record<string, unknown>): Promise<void>;
  } = {};
  const service = new CapabilityService({ root, node: 'unused', runtime: 'unused', environment: () => ({}), guardRecovery,
    createWorker: () => {
      let request: (typeof calls)[number];
      return {
        start() {},
        async stopManagement() {
          stopped++;
          if (state.stopError) throw state.stopError;
          await state.beforeStop?.(request.type, request.args);
        },
        async request(type: string, args?: Record<string, unknown>, timeout?: number) {
          request = { type, args, timeout };
          calls.push(request);
          if (state.requestError) throw state.requestError;
          return descriptor;
        },
      } as unknown as RpcProcess;
    },
  });
  return { service, descriptor, calls, directory, state, stopped: () => stopped,
    attach: <T>(consumer: string, action: () => Promise<T>) =>
      service.withHostDescriptor('example', directory, consumer, action, { resident: true }) };
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

function beforeRelease<T>(operation: Promise<T>, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(message)), 5000);
    void operation.then(resolve, reject).finally(() => clearTimeout(timeout));
  });
}

async function isolated(t: test.TestContext, guardRecovery?: RecoveryGuard) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-host-queue-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return { ...fixture(root, guardRecovery), root };
}

test('host attachment requests only the narrow native descriptor and never the presentation catalog', async () => {
  const f = fixture();
  try {
    let admitted = 0;
    await f.service.withHostDescriptor('example', f.directory, 'tools', async descriptor => {
      admitted++;
      assert.equal(descriptor.fingerprint, f.descriptor.fingerprint);
      assert.match(descriptor.ref, /^[a-f0-9-]{36}$/);
    });
    assert.equal(admitted, 1);
    assert.deepEqual(f.calls, [{ type: 'host-descriptor',
      args: { input: { pluginId: 'example', root: f.directory, consumer: 'tools' } }, timeout: 30000 }]);
    assert.equal(f.stopped(), 1);
  } finally { await f.service.stop(); }
});

test('descriptor identity and receipt fields must match before a host can launch', async () => {
  for (const change of [
    { id: 'other' }, { root: resolve('other') }, { provenance: 'unknown' },
    { kind: 'available' }, { instance: '' }, { fingerprint: 'invalid' },
  ]) {
    const f = fixture();
    Object.assign(f.descriptor, change);
    try {
      await assert.rejects(f.service.withHostDescriptor('example', f.directory, 'tools',
        async () => assert.fail('Invalid descriptor cannot reach the launch action')), /host-unavailable/);
      assert.equal(f.stopped(), 1);
    } finally { await f.service.stop(); }
  }
});

test('a held host handshake does not block a peer launch or its empty recovery check', async t => {
  const f = await isolated(t);
  const held = deferred(), started = deferred();
  const first = f.attach('tools', async () => { started.release(); await held.promise; });
  try {
    await beforeRelease(started.promise, 'First resident handshake did not start');
    const second = f.service.recover('session-navigation').then(() => f.attach('tools', async () => 'peer'));
    assert.equal(await beforeRelease(second, 'Peer launch waited for the held session'), 'peer');
    assert.equal(f.calls.length, 2);
  } finally { held.release(); await first; await f.service.stop(); }
});

test('a queued mutation waits all earlier handshakes and later launches wait for its confirmed exit', async t => {
  const f = await isolated(t);
  await f.service.initialize();
  const firstHeld = deferred(), firstStarted = deferred(), secondHeld = deferred(), secondStarted = deferred();
  const writerStopped = deferred(), writerExit = deferred();
  f.state.beforeStop = async type => {
    if (type === 'mutate') { writerStopped.release(); await writerExit.promise; }
  };
  const first = f.attach('first', async () => { firstStarted.release(); await firstHeld.promise; });
  const second = f.attach('second', async () => { secondStarted.release(); await secondHeld.promise; });
  const writer = f.service.mutate({ action: 'plugin-toggle', id: 'example', enabled: false });
  const third = f.attach('third', async () => 'third');
  try {
    await beforeRelease(Promise.all([firstStarted.promise, secondStarted.promise]), 'Host handshakes did not overlap');
    assert.deepEqual(f.calls.map(call => call.type), ['initialize', 'host-descriptor', 'host-descriptor']);
    firstHeld.release();
    await first;
    assert.deepEqual(f.calls.map(call => call.type), ['initialize', 'host-descriptor', 'host-descriptor']);
    secondHeld.release();
    await beforeRelease(writerStopped.promise, 'Mutation did not run after both handshakes');
    assert.deepEqual(f.calls.map(call => call.type), ['initialize', 'host-descriptor', 'host-descriptor', 'mutate']);
    writerExit.release();
    await writer;
    assert.equal(await third, 'third');
  } finally {
    firstHeld.release(); secondHeld.release(); writerExit.release();
    await Promise.allSettled([first, second, writer, third]);
    await f.service.stop();
  }
});

test('a legacy launch retains exclusive ordering with resident startups', async () => {
  const f = fixture();
  const exit = deferred(), entered = deferred();
  const legacy = f.service.withHostDescriptor('example', f.directory, 'legacy', async () => {
    entered.release();
    await exit.promise;
  });
  try {
    await beforeRelease(entered.promise, 'Legacy handshake did not start');
    const resident = f.attach('resident', async () => 'resident');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 1);
    exit.release();
    assert.equal(await beforeRelease(resident, 'Resident did not follow the legacy launch'), 'resident');
  } finally { exit.release(); await legacy; await f.service.stop(); }
});

test('a recovery check cannot pass a writer that leaves a pending journal', async t => {
  const f = await isolated(t);
  await f.service.initialize();
  const stopping = deferred(), exit = deferred();
  f.state.beforeStop = async type => {
    if (type === 'mutate') { stopping.release(); await exit.promise; }
  };
  const writer = f.service.mutate({ action: 'plugin-toggle', id: 'example', enabled: false });
  try {
    await beforeRelease(stopping.promise, 'Mutation did not reach its exit barrier');
    const checked = assert.rejects(f.service.recover('session-navigation'), /update-recovery-required/);
    const directory = join(f.root, 'desktop-plugins');
    await mkdir(directory);
    await writeFile(join(directory, 'update-transaction.json'), '{"incomplete":"preserve"}');
    exit.release();
    await checked;
  } finally { exit.release(); await writer; await f.service.stop(); }
});

test('navigation recovery with an existing journal takes the exclusive guard after active handshakes', async t => {
  let handshakeFinished = false, guarded = 0;
  const f = await isolated(t, async (id, recover) => {
    assert.equal(id, 'example');
    assert.equal(handshakeFinished, true);
    guarded++;
    await recover();
  });
  const held = deferred(), started = deferred();
  const first = f.attach('tools', async () => {
    started.release(); await held.promise; handshakeFinished = true;
  });
  const directory = join(f.root, 'desktop-plugins');
  try {
    await beforeRelease(started.promise, 'First resident handshake did not start');
    await mkdir(join(f.root, 'plugins'));
    await mkdir(directory);
    const previous = { instance: f.descriptor.instance, id: 'example', folder: 'example',
      source: 'fixture', marketplace: 'fixture', state: 'installed', fingerprint: 'a'.repeat(64) };
    await writeFile(join(directory, 'installations.json'), JSON.stringify({ version: 1, installations: [previous] }));
    await writeFile(join(directory, 'update-transaction.json'), JSON.stringify({
      version: 1, transaction: randomUUID(), phase: 'prepared',
      previous, next: { ...previous, fingerprint: 'b'.repeat(64) }, binding: null,
    }));
    const checked = assert.rejects(f.service.recover('session-navigation'), /update-recovery-required/);
    held.release();
    await beforeRelease(checked, 'Navigation recovery did not leave its shared lease to recover the journal');
    assert.equal(guarded, 1);
    assert.equal(f.service.runtimeAvailable, false, 'Recovery without the expected package fails closed');
  } finally { held.release(); await first; await f.service.stop(); }
});

test('an unconfirmed descriptor exit blocks another resident launch already resolving its descriptor', async () => {
  const f = fixture();
  const peerStopping = deferred(), peerExit = deferred();
  let refused = false;
  f.state.beforeStop = async (_type, args) => {
    if ((args?.input as { consumer: string }).consumer === 'peer') {
      peerStopping.release(); await peerExit.promise;
    } else if (!refused) {
      refused = true; throw new Error('unconfirmed management worker');
    }
  };
  const peer = assert.rejects(f.attach('peer', async () => assert.fail('Quarantine must prevent launch')),
    { message: 'capability:management-unavailable' });
  try {
    await beforeRelease(peerStopping.promise, 'Peer did not reach its exit barrier');
    await assert.rejects(f.attach('tools', async () => assert.fail('Unconfirmed management worker must not launch')),
      { message: 'capability:management-unavailable' });
    peerExit.release();
    await peer;
  } finally { peerExit.release(); await peer; await f.service.stop(); }
});

test('a timed-out descriptor closes its management worker and releases the queue without launching', async () => {
  const f = fixture();
  f.state.requestError = new Error('Runtime timed out: host-descriptor');
  try {
    await assert.rejects(f.service.withHostDescriptor('example', f.directory, 'tools',
      async () => assert.fail('Timed-out resolution must not launch')), /timed out/);
    assert.equal(f.stopped(), 1);
    assert.equal(f.service.available, true);
    f.state.requestError = undefined;
    await f.service.withHostDescriptor('example', f.directory, 'tools', async () => {});
    assert.equal(f.calls.length, 2);
    assert.equal(f.stopped(), 2);
  } finally { await f.service.stop(); }
});

test('unconfirmed descriptor-worker shutdown quarantines later launches with a fixed failure code', async () => {
  const f = fixture();
  f.state.stopError = new Error('untrusted worker stderr must not escape');
  try {
    await assert.rejects(f.service.withHostDescriptor('example', f.directory, 'tools',
      async () => assert.fail('Unconfirmed shutdown must not launch')),
    { message: 'capability:management-unavailable' });
    assert.equal(f.service.available, false);
    await assert.rejects(f.service.withHostDescriptor('example', f.directory, 'tools', async () => {}),
      { message: 'capability:management-unavailable' });
    assert.equal(f.calls.length, 1);
  } finally { f.state.stopError = undefined; await f.service.stop(); }
});
