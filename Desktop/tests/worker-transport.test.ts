import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { connectWorker, createWorkerIdentity, listenWorkers, workerPipe } from '../electron/worker-transport';
import { requestWorker, serveWorkerChannel } from '../electron/worker-channel';

test('worker endpoints reject supplied paths and remote pipe names', () => {
  for (const id of ['../socket', '\\\\remote\\pipe\\abc', '127.0.0.1:1234', ''])
    assert.throws(() => workerPipe(id), /invalid-endpoint/);
});

test('the operation channel routes by certificate, never by caller-supplied fields or exception text',
  { skip: process.platform !== 'win32', timeout: 15000 }, async t => {
    const endpoint = randomBytes(16).toString('hex');
    const [host, a, b] = await Promise.all([
      createWorkerIdentity('host'), createWorkerIdentity('client'), createWorkerIdentity('client'),
    ]);
    const calls: string[] = [];
    const server = await serveWorkerChannel(endpoint, host, new Map([['a', a.cert], ['b', b.cert]]),
      async (caller, op) => {
        calls.push(caller);
        if (op.method === 'result') throw new Error('private host diagnostics');
        return { projects: [caller] };
      });
    t.after(() => server.close());
    const client = { endpoint, identity: a, hostCert: host.cert };
    assert.deepEqual(await requestWorker(client, { method: 'discover' }), { projects: ['a'] });
    assert.deepEqual(await requestWorker({ ...client, identity: b }, { method: 'discover' }), { projects: ['b'] });
    const forged = { method: 'discover', caller: 'b' } as const;
    await assert.rejects(requestWorker(client, forged), /worker:invalid-input/);
    await assert.rejects(requestWorker(client, { method: 'result', taskId: 'other' }), { message: 'worker:unconfirmed' });
    assert.deepEqual(calls, ['a', 'b', 'a']);
  });

test('Windows pipe requires the paired host and exact caller and revokes live clients',
  { skip: process.platform !== 'win32', timeout: 15000 }, async t => {
    const id = randomBytes(16).toString('hex');
    const [host, fake, client, other] = await Promise.all([
      createWorkerIdentity('host'), createWorkerIdentity('host'), createWorkerIdentity('client'), createWorkerIdentity('client'),
    ]);
    const callers: string[] = [];
    const server = await listenWorkers(id, host, new Map([['paired', client.cert]]), (caller, socket) => {
      callers.push(caller);
      socket.write('connected');
    });
    t.after(() => server.close());
    await assert.rejects(connectWorker(id, fake.cert, client), /connection-failed/);
    const handshake = async (identity: typeof client) => {
      const socket = await connectWorker(id, host.cert, identity);
      await new Promise<void>((resolve, reject) => {
        socket.once('data', data => data.toString() === 'connected' ? resolve() : reject(new Error('bad handshake')));
        socket.once('close', () => reject(new Error('not admitted')));
      });
      return socket;
    };
    await assert.rejects(handshake(other), /not admitted|connection-failed/);
    const live = await handshake(client);
    const closed = new Promise(resolve => live.once('close', resolve));
    server.revoke('paired');
    await closed;
    await assert.rejects(handshake(client), /not admitted|connection-failed/);
    assert.deepEqual(callers, ['paired']);
  });
