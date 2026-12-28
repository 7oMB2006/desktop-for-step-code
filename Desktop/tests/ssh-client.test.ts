import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseSshHello, sshClientArgs, sshExitReason, SshWorkspaceClient } from '../electron/ssh-client';
import { SshHosts, scanSshKey, sshCandidates, sshExecutable, sshFingerprint, sshHostInput } from '../electron/ssh-hosts';
import { needsHostStart, retryDelay } from '../src/ssh-devices';
import { deploymentCommand, parseDeployment } from '../electron/ssh-deploy';
import { stepLoginUrl } from '../electron/ssh-client';

test('SSH labels use only observed project sessions, without making additional remote calls', async () => {
  const client = new SshWorkspaceClient(tmpdir());
  const info = { hostId: randomUUID(), id: randomUUID(), epoch: randomUUID() };
  const target = { hostId: info.hostId, projectId: 'a'.repeat(32), sessionId: 'same' };
  const session = { id: target.sessionId, projectId: target.projectId };
  const calls: string[] = [];
  let sessions = [session];
  const rpc = { alive: true, request: async (op: string) => {
    calls.push(op);
    return op === 'project.catalog' ? [{ id: target.projectId, sessions }] : sessions;
  } };
  client['attached'].set(info.hostId, { info, host: { id: info.hostId }, rpc, forwards: new Map() } as never);
  assert.equal(client.hasLabelTarget(target), false);
  await client.call(info.id, 'project.catalog', { epoch: info.epoch });
  assert.equal(client.hasLabelTarget(target), true);
  assert.equal(client.hasLabelTarget({ ...target, hostId: randomUUID() }), false);
  assert.equal(client.hasLabelTarget({ ...target, projectId: 'b'.repeat(32) }), false);
  sessions = [];
  await client.call(info.id, 'project.catalog', { epoch: info.epoch });
  assert.equal(client.hasLabelTarget(target), false);
  sessions = [session];
  await client.call(info.id, 'session.list', { epoch: info.epoch, projectId: target.projectId });
  client['attached'].clear();
  assert.equal(client.hasLabelTarget(target), true);
  assert.deepEqual(calls, ['project.catalog', 'project.catalog', 'session.list']);
  client.detachAll();
  assert.equal(client.hasLabelTarget(target), false);
});

test('file previews require a filtering host and a clean reply before renderer delivery', async () => {
  const client = new SshWorkspaceClient(tmpdir());
  const epoch = randomUUID();
  const base = { version: 1, epoch, platform: 'linux', arch: 'x64', root: '/project' };
  const args = { epoch, projectId: randomUUID(), path: 'config.json' };
  const info = { ...parseSshHello(base), id: randomUUID(), hostId: randomUUID() };
  const calls: string[] = [];
  const file = { path: args.path, name: args.path, size: 2, text: '{}' };
  const rpc = { alive: true, request: async (op: string) => {
    calls.push(op);
    return op === 'file.read' ? file : [];
  } };
  client['attached'].set(info.hostId, { info, host: { id: info.hostId }, rpc, forwards: new Map() } as never);
  await assert.rejects(client.call(info.id, 'file.read', args), /SSH_PREVIEW_UPGRADE/);
  await client.call(info.id, 'file.list', args);
  Object.assign(info, parseSshHello({ ...base, catalog: true, guardedPreview: false }));
  await assert.rejects(client.call(info.id, 'file.read', args), /SSH_PREVIEW_UPGRADE/);
  assert.deepEqual(calls, ['file.list']);
  Object.assign(info, parseSshHello({ ...base, catalog: true }));
  assert.deepEqual(await client.call(info.id, 'file.read', args), file);
  Object.assign(info, parseSshHello({ ...base, guardedPreview: true }));
  file.text = JSON.stringify({ apiKey: `fixture-only-${randomUUID()}` });
  await assert.rejects(client.call(info.id, 'file.read', args), /SSH_INVALID_REPLY/);
});

test('remote authorization accepts only a Step region and opaque flow ID', () => {
  assert.equal(stepLoginUrl('step_plan', 'a_1.b-2'), 'https://platform.stepfun.com/cli-login-remote?flow_id=a_1.b-2');
  assert.equal(stepLoginUrl('step_plan_oversea', 'abc'), 'https://platform.stepfun.ai/cli-login-remote?flow_id=abc');
  for (const value of ['foo&next=bar', 'https://example.invalid', 'x'.repeat(129), '', 2])
    assert.throws(() => stepLoginUrl('step_plan', value));
  assert.throws(() => stepLoginUrl('other', 'abc'));
});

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
  Host broken
    User -oBad
  Host *
    User wildcard
  Match exec "false"
    User dynamic
  `, home);
  assert.deepEqual(hosts, [{ label: 'mac-mini', hostname: '192.0.2.1', port: 2222, username: 'example', identityFile: join(home, '.ssh/key with spaces') }]);
  assert.deepEqual(sshCandidates('Include ~/.ssh/more\nHost other\n User test', home), []);
});

test('SSH config applies global and Host * defaults in file order, even across repeated aliases', () => {
  const home = tmpdir();
  const hosts = sshCandidates(`User first
Host mini
  HostName 192.0.2.8
  HostName 192.0.2.9
  User ignored!
Host lab
  Port 2200
  Port 22
Host *
  Port 2222
  IdentityFile "~/.ssh/team key"
Host MINI
  Port 23
Host desktop
  Port 24`, home);
  const shared = { username: 'first', identityFile: join(home, '.ssh/team key') };
  assert.deepEqual(hosts, [
    { ...shared, label: 'mini', hostname: '192.0.2.8', port: 2222 },
    { ...shared, label: 'lab', hostname: 'lab', port: 2200 },
    { ...shared, label: 'desktop', hostname: 'desktop', port: 2222 },
  ]);
});

test('SSH config never guesses among identities or uses a conditional route as a direct host', () => {
  const basic = 'Host mini\n User dev\n';
  for (const suffix of ['Host *\n ProxyJump gateway', 'Match exec "false"\n Port 2222',
    'Host m*\n IdentityFile ~/.ssh/team', 'IdentityFile ~/.ssh/a\n IdentityFile ~/.ssh/b',
    'IdentityFile ~/.ssh/a\n Host *\n IdentityFile ~/.ssh/b', 'IdentityAgent ~/.ssh/agent.sock',
    'CanonicalizeHostname yes\n CanonicalDomains example.invalid', 'Include ~/.ssh/more\nHost other\n User dev']) {
    assert.deepEqual(sshCandidates(basic + suffix, tmpdir()), [], suffix);
  }
  assert.equal(sshCandidates(basic + 'IdentityFile none', tmpdir())[0].identityFile, undefined);
});

test('network reconnect backs off through a reboot but stops on host, authentication or identity errors', () => {
  for (const code of ['SSH_DISCONNECTED', 'SSH_UNREACHABLE', 'SSH_REQUEST_TIMEOUT'])
    assert.deepEqual([0, 1, 2, 3, 4, 5, 100].map(i => retryDelay(code, i)), [2000, 5000, 15000, 30000, 60000, 60000, 60000]);
  for (const code of ['SSH_INVALID_REPLY', 'SSH_AUTH_FAILED', 'SSH_HOST_NOT_RUNNING', 'SSH_HOST_KEY_REJECTED', 'SSH_INCOMPATIBLE_HOST'])
    for (const attempt of [0, 5]) assert.equal(retryDelay(code, attempt), undefined);
  assert.ok(needsHostStart({ managed: true, error: 'SSH_HOST_NOT_RUNNING' }));
  assert.ok(!needsHostStart({ managed: false, error: 'SSH_HOST_NOT_RUNNING' }));
  assert.ok(!needsHostStart({ managed: true, error: 'SSH_UNREACHABLE' }));
});

test('an early remote program exit is not a network outage or a reason to restart a host', () => {
  assert.equal(sshExitReason('bad config', 1, true), 'SSH_HOST_START_FAILED');
  assert.equal(retryDelay(sshExitReason('', 0, true), 0), undefined);
  assert.equal(sshExitReason('', 0, false), 'SSH_DISCONNECTED');
  assert.equal(sshExitReason('Connection reset by peer', 255, true), 'SSH_UNREACHABLE');
  assert.equal(sshExitReason('dfsc-ssh: SSH_HOST_NOT_RUNNING', 1, true), 'SSH_HOST_NOT_RUNNING');
  assert.equal(sshExitReason('Host key verification failed.', 255, true), 'SSH_HOST_KEY_REJECTED');
  assert.equal(sshExitReason('Permission denied (publickey).', 255, true), 'SSH_AUTH_FAILED');
});

test('deployment commands only accept allowlisted platforms and pinned hex digests', () => {
  assert.equal(parseDeployment('darwin-arm64 manual\n').installed, 'manual');
  assert.equal(parseDeployment('linux-x64 none\n').installed, 'none');
  for (const output of ['linux-x64 none\nnoise', 'Welcome\ndarwin-arm64 none\n', 'linux-x64 none\nlinux-x64 manual\n', '']) {
    assert.throws(() => parseDeployment(output), { message: 'SSH_HOST_CHECK_OUTPUT' });
  }
  assert.throws(() => deploymentCommand('linux-x64', '$(false)'));
  assert.throws(() => deploymentCommand('linux-x64', 'a'.repeat(64), 'bad'));
  assert.throws(() => deploymentCommand('bad' as 'linux-x64', 'a'.repeat(64)));
});

import { sshBridgeCommand } from '../src/ssh-workspace';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

const key = (byte: number) => Buffer.concat([Buffer.from('0000000b7373682d6564323535313900000020', 'hex'),
  Buffer.alloc(32, byte)]).toString('base64');
const input = { label: 'Fixture', hostname: 'SSH.invalid', port: 2222, username: 'dfsc-test' };

const silent = { code: 1, stdout: '', stderr: '' };
const incompatible = { ...silent, stderr: '# host\r\nchoose_kex: unsupported KEX method example\r\n' };
const scanned = `# host:2222 SSH-2.0-OpenSSH\nhost ssh-ed25519 ${key(1)}\n`;

test('keyscan retries silent expiry and unsupported KEX once with a longer Windows fallback', async () => {
  const banner = '# host:2222 SSH-2.0-OpenSSH_10.2\r\n';
  for (const failure of [silent, incompatible, { ...silent, stdout: banner },
    { ...silent, code: null, killed: true, stderr: banner }]) {
    const calls: [string, number][] = [];
    let time = 0;
    const result = await scanSshKey(input, {
      fallback: 'git-keyscan', now: () => time,
      run: async (exe, host, seconds) => {
        calls.push([exe, seconds]);
        assert.deepEqual(host, input);
        if (calls.length === 1) { time += failure === incompatible ? 20 : 5070; throw failure; }
        return { stdout: scanned };
      },
    });
    assert.equal(result, key(1));
    assert.deepEqual(calls, [[sshExecutable('ssh-keyscan'), 5], ['git-keyscan', 16]]);
  }
});

test('keyscan never retries a fast empty failure, a different diagnostic, partial output or ambiguous keys', async () => {
  for (const [failure, elapsed] of [[silent, 50], [{ ...silent, stderr: 'unexpected' }, 5100],
    [{ ...incompatible, stdout: scanned }, 5100], [{ stdout: 'invalid' }, 5100],
    [{ stdout: scanned + `host ssh-ed25519 ${key(2)}\n` }, 5100]] as const) {
    let calls = 0;
    await assert.rejects(scanSshKey(input, {
      fallback: 'git-keyscan', now: () => calls * elapsed,
      run: async () => { calls++; if ('code' in failure) throw failure; return failure; },
    }), /SSH_HOST_KEY_UNAVAILABLE/);
    assert.equal(calls, 1);
  }
});

test('keyscan keeps the primary diagnosis when the fallback is missing and reports a second timeout', async () => {
  for (const [fallback, secondary, message] of [[null, silent, 'SSH_KEYSCAN_INCOMPATIBLE'],
    ['git-keyscan', { code: 'ENOENT' }, 'SSH_KEYSCAN_INCOMPATIBLE'],
    ['git-keyscan', silent, 'SSH_KEYSCAN_TIMEOUT']] as const) {
    let calls = 0;
    await assert.rejects(scanSshKey(input, {
      fallback, now: () => calls * 16000,
      run: async () => { throw ++calls === 1 ? incompatible : secondary; },
    }), { message });
    assert.equal(calls, fallback ? 2 : 1);
  }
});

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
  assert.throws(() => store.verifiedProbe(probed.probeId, sshFingerprint(key(2))), /SSH_FINGERPRINT_MISMATCH/);
  const verified = store.verifiedProbe(probed.probeId, probed.fingerprint);
  assert.equal(verified.publicKey, publicKey);
  assert.equal(verified.hostname, 'ssh.invalid');
  assert.deepEqual(await store.hosts(), []);
  const saved = await store.saveHost(probed.probeId, probed.fingerprint);
  assert.equal((await store.require(saved.id)).publicKey, publicKey);
  assert.equal(Object.hasOwn(saved, 'publicKey'), false);
  await assert.rejects(store.saveHost(probed.probeId, probed.fingerprint), /SSH_HOST_PROBE_EXPIRED/);
  assert.throws(() => store.verifiedProbe(probed.probeId, probed.fingerprint), /SSH_HOST_PROBE_EXPIRED/);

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
