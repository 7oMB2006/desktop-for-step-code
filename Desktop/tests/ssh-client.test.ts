import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sshClientArgs } from '../electron/ssh-client';
import { SshHosts, sshCandidates, sshFingerprint, sshHostInput, unsupportedWindowsKeyscan } from '../electron/ssh-hosts';
import { retryDelay } from '../src/ssh-devices';
import { deploymentCommand, parseDeployment } from '../electron/ssh-deploy';

test('SSH suggestions are literal and do not execute or import config directives', () => {
  const home = tmpdir();
  const hosts = sshCandidates(`Host mac-mini
    HostName 192.0.2.1
    User example
    Port=2222
    IdentityFile "~/.ssh/key with spaces"
  Host jump
    User ignored
    ProxyCommand false
  Host *
    User wildcard
  Match exec "false"
    User dynamic
  Host broken
    User -oBad
  `, home);
  assert.deepEqual(hosts, [{ label: 'mac-mini', hostname: '192.0.2.1', port: 2222, username: 'example', identityFile: join(home, '.ssh/key with spaces') }]);
  assert.deepEqual(sshCandidates('Include ~/.ssh/more\nHost other\n User test', home), []);
});

test('automatic reconnect has a bounded network-only retry budget', () => {
  assert.deepEqual([0, 1, 2, 3].map(i => retryDelay('SSH_UNREACHABLE', i)), [2000, 5000, 15000, undefined]);
  for (const code of ['SSH_INVALID_REPLY', 'SSH_AUTH_FAILED', 'SSH_HOST_NOT_RUNNING', 'SSH_HOST_KEY_REJECTED', 'SSH_INCOMPATIBLE_HOST'])
    assert.equal(retryDelay(code, 0), undefined);
});

test('deployment commands only accept allowlisted platforms and pinned hex digests', () => {
  assert.equal(parseDeployment('darwin-arm64 manual\n').installed, 'manual');
  assert.equal(parseDeployment('linux-x64 none\n').installed, 'none');
  assert.throws(() => parseDeployment('linux-x64 none\nnoise'));
  assert.throws(() => deploymentCommand('linux-x64', '$(false)'));
  assert.throws(() => deploymentCommand('linux-x64', 'a'.repeat(64), 'bad'));
  assert.throws(() => deploymentCommand('bad' as 'linux-x64', 'a'.repeat(64)));
});

test('keyscan compatibility retry only applies to empty unsupported KEX failures', () => {
  const failure = { code: 1, stdout: '', stderr: '# host\r\nchoose_kex: unsupported KEX method example\r\n' };
  assert.equal(unsupportedWindowsKeyscan(failure), true);
  assert.equal(unsupportedWindowsKeyscan({ ...failure, stdout: 'unexpected key' }), false);
  assert.equal(unsupportedWindowsKeyscan({ ...failure, stderr: 'timeout' }), false);
  assert.equal(unsupportedWindowsKeyscan({ ...failure, code: 'ENOENT' }), false);
});
import { sshBridgeCommand } from '../src/ssh-workspace';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

const key = (byte: number) => Buffer.concat([Buffer.from('0000000b7373682d6564323535313900000020', 'hex'),
  Buffer.alloc(32, byte)]).toString('base64');
const input = { label: 'Fixture', hostname: 'SSH.invalid', port: 2222, username: 'dfsc-test' };

test('SSH profiles pin an independently supplied Ed25519 fingerprint; key rotation retires the old identity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dfsc ssh profiles '));
  t.after(() => removeTestProfile(directory));
  let publicKey = key(1);
  const store = new SshHosts(directory, async target => {
    assert.equal(target.hostname, 'ssh.invalid');
    return publicKey;
  });
  const probed = await store.inspectHost(input);
  assert.equal(probed.fingerprint, `SHA256:${createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('base64url')
    .replace(/-/g, '+').replace(/_/g, '/')}`);
  await assert.rejects(store.saveHost(probed.probeId, sshFingerprint(key(2))), /SSH_FINGERPRINT_MISMATCH/);
  assert.deepEqual(await store.hosts(), []);
  const saved = await store.saveHost(probed.probeId, probed.fingerprint);
  assert.equal((await store.require(saved.id)).publicKey, publicKey);
  assert.equal(Object.hasOwn(saved, 'publicKey'), false);
  await assert.rejects(store.saveHost(probed.probeId, probed.fingerprint), /SSH_HOST_PROBE_EXPIRED/);

  const labelChange = await store.inspectHost({ ...input, label: 'Renamed' });
  assert.equal((await store.saveHost(labelChange.probeId, labelChange.fingerprint, saved.id)).id, saved.id);
  publicKey = key(2);
  const rotated = await store.inspectHost(input);
  const replacement = await store.saveHost(rotated.probeId, rotated.fingerprint, saved.id);
  assert.notEqual(replacement.id, saved.id);
  await assert.rejects(store.require(saved.id), /SSH_HOST_NOT_FOUND/);
  assert.deepEqual(await new SshHosts(directory).hosts(), [replacement]);
  await store.removeHost(replacement.id);
  assert.equal(JSON.parse(await readFile(join(directory, 'hosts.json'), 'utf8')).hosts.length, 0);
});

test('SSH client uses a dedicated pin and avoids inherited config, shell options and local forwarding defaults', () => {
  for (const patch of [{ hostname: '-oProxyCommand=example' }, { hostname: 'host name' }, { username: 'host@other' },
    { port: 0 }, { identityFile: 'key' }, { identityFile: join(tmpdir(), 'key%h') }]) {
    assert.throws(() => sshHostInput({ ...input, ...patch }), /SSH_INVALID_HOST/);
  }
  assert.throws(() => sshFingerprint('A'.repeat(68)), /SSH_INVALID_HOST_KEY/);
  const host = { ...sshHostInput({ ...input, identityFile: join(tmpdir(), 'fixture identity') }),
    id: randomUUID(), fingerprint: sshFingerprint(key(1)), publicKey: key(1) };
  const known = `known-${randomUUID()}`;
  const bridge = sshClientArgs(host, known);
  for (const option of ['none', 'StrictHostKeyChecking=yes', 'HostKeyAlgorithms=ssh-ed25519', `UserKnownHostsFile=${known}`,
    'GlobalKnownHostsFile=none', 'UpdateHostKeys=no', 'ClearAllForwardings=yes', 'BatchMode=yes', 'IdentityAgent=none',
    'ForwardAgent=no', 'ForwardX11=no']) assert.ok(bridge.includes(option), option);
  assert.deepEqual(bridge.slice(-3), ['--', host.hostname, sshBridgeCommand]);
  const forward = sshClientArgs(host, known, 4321);
  assert.deepEqual(forward.slice(-4), ['-W', '127.0.0.1:4321', '--', host.hostname]);
  const agent = sshClientArgs({ ...host, identityFile: undefined }, known);
  assert.ok(agent.includes('IdentityFile=none'));
  assert.ok(!agent.includes('IdentityAgent=none'));
});
