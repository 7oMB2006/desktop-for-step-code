import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { RetentionApprovals } from '../electron/worker-approval';
import { WorkerAcp } from '../electron/worker-acp';
import { WorkerMcp } from '../electron/worker-mcp';

const target = { caller: 'a', revision: 'one', taskId: 'task', attemptId: 'turn', projectId: 'project',
  worker: 'explorer', version: 'version' };
const keys = generateKeyPairSync('ed25519');
const key = keys.publicKey.export({ format: 'jwk' }).x!;
const signed = (text: string) => sign(null, Buffer.from(text + '\napprove'), keys.privateKey).toString('base64url');

test('retention proof binds every target field, decision, trust epoch and expiry; single use', () => {
  let now = 10;
  const approvals = new RetentionApprovals(() => now);
  assert.deepEqual(approvals.challenge(target), { route: 'local' });
  approvals.pin('a', 'one', key);
  assert.deepEqual(approvals.challenge({ ...target, revision: 'two' }), { route: 'local' });
  const challenge = approvals.challenge(target);
  assert.equal(challenge.route, 'signed');
  assert.deepEqual(approvals.challenge(target), challenge);
  const proof = signed(challenge.text);
  for (const field of Object.keys(target))
    assert.throws(() => approvals.consume({ ...target, [field]: 'other' }, challenge.nonce, true, proof), /stale/);
  assert.throws(() => approvals.consume(target, challenge.nonce, false, proof), /stale/);
  assert.throws(() => approvals.consume(target, challenge.nonce, true, signed('other')), /stale/);
  const current = approvals.consume(target, challenge.nonce, true, proof);
  assert.equal(current(), true);
  assert.throws(() => approvals.consume(target, challenge.nonce, true, proof), /stale/);
  approvals.pin('a', 'one', key);
  assert.equal(current(), false);
  const another = approvals.challenge(target);
  assert.equal(another.route, 'signed');
  now = another.expires;
  assert.throws(() => approvals.consume(target, another.nonce, true, signed(another.text)), /stale/);
  now--;
  assert.throws(() => approvals.consume(target, another.nonce, true, signed(another.text)), /stale/);
  approvals.clear('a');
  assert.deepEqual(approvals.challenge(target), { route: 'local' });
});

test('elapsed deadline remains binding when the wall clock is stalled', () => {
  let elapsed = 0;
  const approvals = new RetentionApprovals(() => 10, () => elapsed);
  approvals.pin('a', 'one', key);
  const item = approvals.challenge(target);
  assert.equal(item.route, 'signed');
  elapsed = 120000;
  assert.throws(() => approvals.consume(target, item.nonce, true, signed(item.text)), /stale/);
  assert.notDeepEqual(approvals.challenge(target), item);
});

test('ACP and MCP disconnect abort pending retention transport without retry', async () => {
  for (const mode of ['acp', 'mcp']) {
    let calls = 0;
    const relay = async (_op: unknown, signal?: AbortSignal) => {
      calls++;
      assert.ok(signal);
      await new Promise<void>(done => signal.addEventListener('abort', () => done(), { once: true }));
      throw Error('worker:unconfirmed');
    };
    const agent = mode === 'acp' ? new WorkerAcp({
      async checkDirectory() { throw Error(); }, async run() { throw Error(); }, retention: relay,
    }, () => {}) : new WorkerMcp(relay);
    const call = (method: string, params: object) => agent.receive({ jsonrpc: '2.0', method, params, id: 1 });
    await call('initialize', { protocolVersion: mode === 'acp' ? 1 : '2025-11-25',
      _meta: { 'dfsc.dev/retention-approval': 1 } });
    if (mode === 'mcp') await agent.receive({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const ref = { taskId: 'task', attemptId: 'turn' };
    const pending = mode === 'acp' ? call('_dfsc/retention_challenge', ref)
      : call('tools/call', { name: 'dfsc_retention_challenge', arguments: ref });
    agent.close();
    assert.match(JSON.stringify(await pending), /unconfirmed|do not replay/);
    assert.equal(calls, 1);
  }
});

test('ACP retention review is opt-in and rejects unsupported authority fields before admission', async () => {
  let count = 0;
  for (const enabled of [false, true]) {
    const acp = new WorkerAcp({
      async checkDirectory() { throw Error(); }, async run() { throw Error(); },
      async retention(op) { count++; assert.equal(op.method, 'retention_challenge'); return { route: 'local' }; },
    }, () => {});
    const call = (method: string, params: object) => acp.receive({ jsonrpc: '2.0', method, params, id: 1 });
    await call('initialize', { protocolVersion: 1, _meta: { 'dfsc.dev/retention-approval': Number(enabled) } });
    const ref = { taskId: 'task', attemptId: 'turn' };
    const reply = await call('_dfsc/retention_challenge', ref);
    assert.ok(reply && (enabled ? 'result' in reply : 'error' in reply));
    await call('_dfsc/retention_response', { ...ref, approve: true, userApproved: true });
    assert.equal(count, Number(enabled));
  }
});
