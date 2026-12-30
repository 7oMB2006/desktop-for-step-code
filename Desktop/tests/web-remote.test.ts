import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, X509Certificate } from 'node:crypto';
import { link, readFile, mkdir, realpath, rename, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server, request as httpsRequest } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { connect } from 'node:net';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import test, { before, after, type TestContext } from 'node:test';
import { styles as numberFlowStyles } from '@number-flow/react';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';
import { parseWebRemoteAction, WEB_REMOTE_IMAGE_BYTES, WEB_REMOTE_OUTPUT_BYTES, type WebRemoteMessage } from '../src/web-remote';
import { androidPairingQr } from '../src/web-remote-android';
import { privateIPv4, parseWebRemoteNetworks, sameWebSubnet } from '../electron/web-remote-network';
import { inspectWebRemoteTLS, readWebRemoteTLSFile, webRemoteAssets, type WebRemoteTLS } from '../electron/web-remote-tls';
import { webTaskAgentActivity, webTasks } from '../electron/web-remote-inspector';
import { mobileModelSelection, mobilePrompt, parseMobileCompose, validWebRemoteMessage } from '../electron/web-remote-compose';
import { webTranscriptPage } from '../electron/web-remote-transcript';
import { remoteSchedules } from '../electron/web-remote-schedules';
import { WebRemoteServer, type WebRemoteHost } from '../electron/web-remote-server';
import type { WebRemoteNetwork, WebRemoteProject } from '../src/web-remote';
import type { CronHost, CronTask, Message, PermissionPreset } from '../src/contracts';
import { emptyUsageOverview } from '../src/usage-overview';

let root: string, tls: WebRemoteTLS, ca: Buffer;
before(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), 'dfsc-web-test-'));
  await import('reflect-metadata');
  const { AuthorityKeyIdentifierExtension, BasicConstraintsExtension, ExtendedKeyUsage, ExtendedKeyUsageExtension,
    KeyUsageFlags, KeyUsagesExtension, PemConverter, SubjectAlternativeNameExtension, SubjectKeyIdentifierExtension,
    X509CertificateGenerator } = await import('@peculiar/x509');
  // Generate the fixture independently of the runner's OpenSSL CLI and its configuration.
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const [caKeys, serverKeys] = await Promise.all([1, 2].map(() => crypto.subtle.generateKey(algorithm, true, ['sign', 'verify'])));
  const issuer = 'CN=DFSC Web Remote test CA';
  const now = Date.now();
  const validity = { notBefore: new Date(now - 60_000), notAfter: new Date(now + 86_400_000), signingAlgorithm: algorithm };
  const anchor = await X509CertificateGenerator.createSelfSigned({
    ...validity, serialNumber: '01', name: issuer, keys: caKeys,
    extensions: [new BasicConstraintsExtension(true, 0, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
      await SubjectKeyIdentifierExtension.create(caKeys.publicKey)],
  });
  const leaf = await X509CertificateGenerator.create({
    ...validity, serialNumber: '02', subject: 'CN=isolated-web-test', issuer,
    publicKey: serverKeys.publicKey, signingKey: caKeys.privateKey,
    extensions: [new BasicConstraintsExtension(false, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
      new SubjectAlternativeNameExtension([{ type: 'ip', value: '10.64.0.2' }, { type: 'ip', value: '127.0.0.1' },
        { type: 'dns', value: 'lan.example.test' }, { type: 'dns', value: '*.wild.example.test' }]),
      await AuthorityKeyIdentifierExtension.create(caKeys.publicKey)],
  });
  ca = Buffer.from(anchor.toString('pem'));
  tls = { cert: Buffer.from(leaf.toString('pem')),
    key: Buffer.from(PemConverter.encode(await crypto.subtle.exportKey('pkcs8', serverKeys.privateKey), 'PRIVATE KEY')) };
  const caCertificate = new X509Certificate(ca), serverCertificate = new X509Certificate(tls.cert);
  assert.ok(caCertificate.ca && serverCertificate.checkIssued(caCertificate) && serverCertificate.verify(caCertificate.publicKey),
    'fixture leaf must chain to the disposable CA');
  await writeFile(join(root, 'server.crt'), tls.cert);
});
after(async () => { if (root) await removeTestProfile(root); });

test('Web IPC actions accept only bounded, explicit operations', () => {
  for (const type of ['chooseCertificate', 'stop', 'armPairing']) assert.equal(parseWebRemoteAction({ type }).type, type);
  assert.deepEqual(parseWebRemoteAction({ type: 'armPairing', client: 'android' }), { type: 'armPairing', client: 'android' });
  assert.equal(parseWebRemoteAction({ type: 'start', networkId: 'n', networkSignature: 'reviewed-network' }).type, 'start');
  assert.deepEqual(parseWebRemoteAction({ type: 'start', networkId: 'n', networkSignature: 'reviewed-network', client: 'android' }),
    { type: 'start', networkId: 'n', networkSignature: 'reviewed-network', client: 'android' });
  assert.throws(() => parseWebRemoteAction({ type: 'start', networkId: 'n', networkSignature: 'network', client: 'browser' }), /invalid-input/);
  assert.equal(parseWebRemoteAction({ type: 'approve', candidateId: 'c', workspaces: ['/project'], tlsReviewed: true }).type, 'approve');
  assert.equal(parseWebRemoteAction({ type: 'approveAndroidWorkspace', candidateId: 'c' }).type, 'approveAndroidWorkspace');
  assert.equal(parseWebRemoteAction({ type: 'approveBrowserWorkspace', candidateId: 'c' }).type, 'approveBrowserWorkspace');
  for (const value of [null, [], { type: 'send' }, { type: 'stop', path: 'secret' }, { type: 'start', networkId: '' },
    { type: 'start', networkId: 'n' }, { type: 'start', networkId: 'n', networkSignature: '' },
    { type: 'start', networkId: 'n', networkSignature: 'x'.repeat(1025) },
    { type: 'start', networkId: 'n', networkSignature: 's', publicNetworkReviewed: true },
    { type: 'approve', candidateId: 'c', workspaces: ['/project'], tlsReviewed: false },
    { type: 'approve', candidateId: 'c', workspaces: ['/project', '/project'], tlsReviewed: true },
    { type: 'approveAndroidWorkspace', candidateId: '' },
    { type: 'approveAndroidWorkspace', candidateId: 'c', workspaces: ['/project'] },
    { type: 'approveAndroidWorkspace', candidateId: 'c', canSend: true },
    { type: 'approveBrowserWorkspace' },
    { type: 'approveBrowserWorkspace', candidateId: 'c', canAutoApprove: true },
    { type: 'armPairing', client: 'web' }, { type: 'revoke' }, { type: '__proto__' }])
    assert.throws(() => parseWebRemoteAction(value), /invalid-input/);
});

test('Android QR contains the precise LAN origin, leaf fingerprint and one-time code', () => {
  const origin = 'https://192.168.20.3:58142', fingerprint = 'ab:'.repeat(31) + 'ab';
  assert.equal(androidPairingQr(origin, fingerprint, '123456'),
    `DFSC-ANDROID/1\n${origin}\n${'AB'.repeat(32)}\n123456`);
  for (const bad of ['http://192.168.20.3:58142', 'https://127.0.0.1:58142', 'https://172.32.0.1:58142',
    'https://192.168.020.3:58142', 'https://192.168.20.3:58142/', 'https://192.168.20.3:58142\n',
    'https://192.168.20.3:443', 'https://192.168.20.3:65536', 'https://lan.example.test:58142'])
    assert.equal(androidPairingQr(bad, fingerprint, '123456'), undefined);
  assert.equal(androidPairingQr(origin, fingerprint.slice(1), '123456'), undefined);
  assert.equal(androidPairingQr(origin, fingerprint, '012345'), undefined);
});

test('Android compose options are explicit, bounded and round-trip into readable Goal and quoted turns', () => {
  const base = { permission: 'ask', expectedPlan: false };
  for (const invalid of [
    { permission: 'ask' }, { ...base, permission: 'skip-approval' }, { ...base, expectedPlan: 0 },
    { ...base, mode: 'plan', review: true }, { ...base, ultracode: true, review: true },
    { ...base, raw: '/plan' }, { ...base, quotes: null }, { ...base, quotes: [{ role: 'tool', text: 'output' }] },
    { ...base, quotes: [{ role: 'assistant', text: 'a'.repeat(8193) }] },
  ]) assert.equal(parseMobileCompose(invalid), undefined);
  for (const unsafe of ['/plan off', ' !echo test', 'Ultracode: manual', 'ultraloop: manual', ' \u202eline'])
    assert.equal(validWebRemoteMessage(unsafe, true), false);
  const options = parseMobileCompose({ ...base, mode: 'goal', ultracode: true,
    quotes: [{ text: 'line 1\n- line 2', role: 'assistant', annotation: 'Check this.\nKeep both lines.' }] })!;
  assert.deepEqual(options.quotes, [{ role: 'assistant', text: 'line 1\n- line 2', annotation: 'Check this.\nKeep both lines.' }]);
  const input: Message = { role: 'custom', customType: 'desktop-goal-input', display: true,
    content: mobilePrompt('Mobile objective', options, 'zh') };
  const history: Message[] = [input, { ...input, display: false }];
  assert.deepEqual(webTranscriptPage(history, 2).messages, []);
  assert.deepEqual(webTranscriptPage(history, 2, undefined, false, true).messages,
    [{ position: 0, role: 'user', text: 'Mobile objective', truncated: false, quotes: options.quotes }]);
});

test('eligible networks include Public and Private physical profiles, private IPv4 and bounded mask', () => {
  const row = { index: 7, name: 'Wi-Fi', profileName: 'Home Wi-Fi', address: '192.168.50.2',
    prefixLength: 24, category: 'Private', profile: 'network-a' };
  const networks = parseWebRemoteNetworks([row, row, { ...row, profile: '' }, { ...row, index: 0 },
    { ...row, category: 'DomainAuthenticated' }, { ...row, address: '127.0.0.1' }, { ...row, prefixLength: 0 }]);
  assert.equal(networks.length, 1);
  const publicNetwork = parseWebRemoteNetworks({ ...row, category: 'Public' })[0];
  assert.equal(publicNetwork.category, 'Public');
  assert.equal(publicNetwork.profileName, 'Home Wi-Fi');
  for (const change of [{ category: 'Public' }, { profile: 'network-b' }, { profileName: 'Another Wi-Fi' },
    { address: '192.168.50.3' }, { prefixLength: 25 }])
    assert.notEqual(networks[0].signature, parseWebRemoteNetworks({ ...row, ...change })[0].signature);
  for (const change of [{ profileName: '' }, { profileName: '\n' }, { category: 'Unknown' }, { category: undefined }])
    assert.deepEqual(parseWebRemoteNetworks({ ...row, ...change }), []);
  assert.equal(parseWebRemoteNetworks({ ...row, profileName: 'Home\nWi-Fi\u202e' })[0].profileName, 'HomeWi-Fi');
  for (const address of ['10.0.0.1', '172.16.0.1', '172.31.255.2', '192.168.1.2']) assert.equal(privateIPv4(address), true);
  for (const address of ['172.32.0.1', '127.0.0.1', '0.0.0.0', '::1', '::ffff:192.168.1.2', '192.168.01.2', '10.256.0.1']) assert.equal(privateIPv4(address), false);
  assert.equal(sameWebSubnet('192.168.50.3', networks[0]), true);
  assert.equal(sameWebSubnet('192.168.51.3', networks[0]), false);
  assert.equal(sameWebSubnet('192.168.50.3', { address: '192.168.50.2', prefixLength: 0 }), false);
});

test('PEM import verifies matching key, validity, server IP and bounded reads without exposing secrets', async () => {
  const metadata = inspectWebRemoteTLS(tls, '10.64.0.2');
  assert.ok(metadata.fingerprint);
  assert.equal(JSON.stringify(metadata).includes('BEGIN'), false);
  assert.throws(() => inspectWebRemoteTLS(tls, '10.64.0.3'), /invalid-certificate/);
  assert.deepEqual(inspectWebRemoteTLS(tls, 'lan.example.test'), metadata);
  assert.throws(() => inspectWebRemoteTLS(tls, 'isolated-web-test'), /invalid-certificate/);
  assert.throws(() => inspectWebRemoteTLS(tls, 'sub.wild.example.test'), /invalid-certificate/);
  assert.throws(() => inspectWebRemoteTLS(tls, '10.64.0.2', Date.parse(metadata.validUntil) + 1), /invalid-certificate/);
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' });
  assert.throws(() => inspectWebRemoteTLS({ ...tls, key: Buffer.from(key) }), /invalid-certificate/);
  await assert.rejects(readWebRemoteTLSFile(join(root, 'server.crt'), 20), /invalid-certificate/);
  await assert.rejects(readWebRemoteTLSFile(root, 65536), /invalid-certificate/);
  assert.deepEqual(await readWebRemoteTLSFile(join(root, 'server.crt'), 65536), tls.cert);
});

test('built assets allow local fonts without opening arbitrary files or exceeding the bundle budget', async () => {
  const directory = await mkdtemp(join(root, 'assets-'));
  const assets = join(directory, 'assets');
  await mkdir(assets);
  await writeFile(join(directory, 'index.html'), '<title>Web Remote</title>');
  await writeFile(join(assets, 'asset.cjs'), 'must not be served');
  await writeFile(join(assets, '.private.svg'), 'must not be served');
  await writeFile(join(assets, 'bad.__proto__'), 'must not be served');
  await Promise.all([
    ...Array.from({ length: 60 }, (_, index) => writeFile(join(assets, `KaTeX-${index}.woff2`), 'fixture font')),
    ...Array.from({ length: 100 }, (_, index) => writeFile(join(assets, `shared-${index}.js`), 'fixture chunk')),
    writeFile(join(assets, 'main.js'), Buffer.alloc(5 * 1024 * 1024)),
  ]);
  const bundle = await webRemoteAssets(directory);
  assert.equal(bundle.size, 162);
  assert.equal(bundle.get('/assets/KaTeX-0.woff2')?.type, 'font/woff2');
  assert.equal(bundle.get('/assets/KaTeX-0.woff2')?.body.toString(), 'fixture font');
  await writeFile(join(assets, 'too-big.js'), Buffer.alloc(8 * 1024 * 1024));
  await assert.rejects(webRemoteAssets(directory), /assets-unavailable/);
});

test('built assets reject a bundle exceeding the entry limit', async () => {
  const directory = await mkdtemp(join(root, 'asset-count-'));
  await writeFile(join(directory, 'index.html'), '<title>Web Remote</title>');
  await Promise.all(Array.from({ length: 192 }, (_, index) => writeFile(join(directory, `chunk-${index}.js`), '')));
  await assert.rejects(webRemoteAssets(directory), /assets-unavailable/);
});

async function fixture(t: TestContext, start = true, category: WebRemoteNetwork['category'] = 'Private', acceptanceHostname?: string) {
  const workspace = await mkdtemp(join(root, 'project-'));
  const other = await mkdtemp(join(root, 'other-'));
  const network: WebRemoteNetwork = { id: '7:10.64.0.2', name: 'isolated', profileName: 'Isolated network',
    category, address: '10.64.0.2', prefixLength: 24, signature: `${category.toLowerCase()}-a` };
  const state = {
    networks: [network], source: '10.64.0.3', available: true,
    projects: [{ workspace, name: 'Allowed project' }, { workspace: other, name: 'Hidden project' }] as WebRemoteProject[],
    sessions: [{ id: 'allowed', cwd: workspace, name: 'Allowed session' }, { id: 'unnamed', cwd: workspace },
      { id: 'hidden', cwd: other, name: 'Hidden session' }],
    blocked: new Set<string>(), reads: 0, pause: undefined as Promise<void> | undefined,
    failure: undefined as Error | undefined, signals: [] as AbortSignal[], clock: Date.now(),
    assetPause: undefined as Promise<void> | undefined, assetReads: 0,
    publicApproved: false, publicPause: undefined as Promise<boolean> | undefined,
    publicConfirmations: [] as WebRemoteNetwork[],
    transcriptCalls: [] as string[], transcriptVersion: 'saved-v1',
    activity: [] as { id: string; cwd: string; status: string; detail?: string }[], activityReads: 0,
    liveTranscripts: [] as { id: string; cwd: string; messages: Message[] }[], liveReads: 0,
    sendRecords: [] as { id: string; status: string }[], sends: [] as { id: string; message: string }[],
    beforeDispatch: undefined as (() => Promise<void>) | undefined,
    beforeRecord: undefined as (() => Promise<void>) | undefined,
    transcriptPause: undefined as (() => Promise<void>) | undefined,
    transcriptMessages: Array.from({ length: 20 }, (_, i): Message => ({ role: i % 2 ? 'assistant' : 'user',
      content: `Line ${i}` })),
  };
  const host: WebRemoteHost = {
    acceptanceHostname,
    networks: async () => state.networks, projects: () => state.projects, registeredProjects: () => state.projects, available: () => state.available,
    confirmPublicNetwork: async network => {
      state.publicConfirmations.push(network); return state.publicPause ?? state.publicApproved;
    },
    refreshSessions: async signal => { state.reads++; state.signals.push(signal); await state.pause;
      if (state.failure) throw state.failure; signal.throwIfAborted(); },
    sessions: () => state.sessions,
    activity: () => { state.activityReads++; return state.activity; },
    liveTranscripts: () => { state.liveReads++; return state.liveTranscripts; },
    recordSend: async (id, status) => { await state.beforeRecord?.(); state.sendRecords.push({ id, status }); },
    sendText: async (id, _cwd, message, recheck, valid) => {
      await state.beforeDispatch?.();
      try { await recheck(); valid(); } catch { return 'not-ready'; }
      assert.equal(state.sendRecords.at(-1)?.status, 'pending');
      state.sends.push({ id, message });
      return 'accepted';
    },
    sessionVisible: id => !state.blocked.has(id),
    transcript: async (id, _cwd, signal) => {
      state.transcriptCalls.push(id); await state.transcriptPause?.(); signal.throwIfAborted();
      return { sessionId: id, version: state.transcriptVersion, messages: state.transcriptMessages };
    },
    assets: async () => { state.assetReads++; await state.assetPause;
      return new Map([['/', { type: 'text/html', body: Buffer.from('<!doctype html><title>isolated</title>') }]]); },
  };
  const manager = new WebRemoteServer(host, () => {}, () => state.clock);
  // Only replace the OS transport in this test: no LAN interface is opened.
  // All Host/Origin/source/auth checks still run through the production listener.
  const original = Server.prototype.listen;
  let server: Server | undefined;
  const listen = t.mock.method(Server.prototype, 'listen', function (this: Server, options: any, ready: () => void) {
    server = this;
    for (const event of ['connection', 'secureConnection']) this.prependListener(event, socket => {
      Object.defineProperty(socket, 'remoteAddress', { configurable: true, get: () => state.source });
    });
    return original.call(this, { ...options, host: '127.0.0.1' }, ready);
  });
  t.after(async () => { await manager.stop(); listen.mock.restore(); await removeTestProfile(workspace); await removeTestProfile(other); });
  manager.setCertificate(tls);
  assert.equal(manager.snapshot().status, 'off', 'import never opens a listener');
  if (start) await manager.start(network.id, network.signature);
  const origin = manager.snapshot().url, authority = origin ? new URL(origin).host : '';
  const port = origin ? Number(new URL(origin).port) : 0;
  async function request(path: string, options: { cookie?: string; csrf?: string; body?: object; headers?: Record<string, string>; method?: string;
    signal?: AbortSignal; trust?: Buffer[]; identity?: string } = {}) {
    const body = options.body ? JSON.stringify(options.body) : undefined;
    return new Promise<{ status: number; headers: Record<string, any>; value: any; text: string; bytes: Buffer }>((resolve, reject) => {
      const req = httpsRequest({ hostname: '127.0.0.1', port, ca: options.trust ?? [ca], rejectUnauthorized: true,
        agent: false, path, signal: options.signal,
        checkServerIdentity: (_hostname, certificate) => checkServerIdentity(options.identity ?? acceptanceHostname ?? network.address, certificate),
        method: options.method ?? (body ? 'POST' : 'GET'),
        headers: { Host: authority, ...(body ? { Origin: origin, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
          ...(options.cookie ? { Cookie: options.cookie } : {}), ...(options.csrf ? { 'X-DFSC-CSRF': options.csrf } : {}), ...options.headers } }, response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const bytes = Buffer.concat(chunks), text = bytes.toString('utf8');
          resolve({ status: response.statusCode!, headers: response.headers,
            value: text && response.headers['content-type']?.includes('json') ? JSON.parse(text) : undefined, text, bytes });
        });
      });
      req.setTimeout(10000, () => req.destroy(new Error('test request timeout')));
      req.on('error', reject); req.end(body);
    });
  }
  const cookie = (response: { headers: Record<string, any> }) => response.headers['set-cookie']?.[0]?.split(';')[0] as string;
  async function bootstrap() {
    const response = await request('/api/bootstrap');
    assert.equal(response.status, 200);
    assert.match(response.headers['set-cookie'][0], /Path=\/; Secure; HttpOnly; SameSite=Strict/);
    return { cookie: cookie(response), csrf: response.value.csrf };
  }
  async function pair(client?: 'android', workspaceAccess = false) {
    const browser = await bootstrap();
    const code = manager.armPairing(client).pairing!.code;
    const paired = await request('/api/pair', { ...browser, body: { code, name: 'Phone', ...(client ? { client, workbench: 1 } : {}),
      ...(workspaceAccess ? (client === 'android' ? { androidWorkspace: 1 } : { browserWorkspace: 1 }) : {}) } });
    assert.equal(paired.status, 200);
    const candidate = manager.snapshot().candidates[0];
    return { browser, candidate };
  }
  async function authorize(roots = [workspace], canSend = false, canControl = false, client?: 'android', canAutoApprove = false, canSchedule = false) {
    const { browser, candidate } = await pair(client);
    await manager.approve(candidate.id, roots, canSend, canControl, canAutoApprove, canSchedule);
    const response = await request('/api/claim', { ...browser, body: {} });
    assert.equal(response.status, 200);
    assert.notEqual(cookie(response), browser.cookie, 'claim rotates the browser credential');
    return { cookie: cookie(response), csrf: response.value.csrf, id: candidate.id, previous: browser, claim: response.value };
  }
  return { manager, state, host, request, bootstrap, pair, authorize, workspace, other, origin, port, server };
}

test('Android certificate provisioning waits for explicit and still-current Public network approval', async t => {
  const f = await fixture(t, false, 'Public');
  const network = f.state.networks[0], reads: string[] = [];
  f.host.androidCertificate = async address => { reads.push(address); return tls; };
  assert.equal((await f.manager.start(network.id, network.signature, 'android')).status, 'off');
  assert.equal(reads.length, 0);
  assert.equal(f.state.assetReads, 0);
  f.state.publicApproved = true;
  f.host.androidCertificate = async address => {
    reads.push(address);
    f.state.networks = [{ ...network, signature: 'changed-during-provisioning' }];
    return tls;
  };
  await assert.rejects(f.manager.start(network.id, network.signature, 'android'), /network-changed/);
  assert.deepEqual(reads, [network.address]);
  assert.equal(f.manager.snapshot().status, 'off');
  assert.equal(f.manager.snapshot().pairing, undefined);
  assert.equal(f.state.assetReads, 0);
});

test('a stopped Android start cannot publish its late certificate or QR', async t => {
  const f = await fixture(t, false), network = f.state.networks[0];
  let provide!: (value: WebRemoteTLS) => void;
  let entered!: () => void;
  const provisioning = new Promise<WebRemoteTLS>(resolve => { provide = resolve; });
  const reached = new Promise<void>(resolve => { entered = resolve; });
  f.host.androidCertificate = () => { entered(); return provisioning; };
  const pending = f.manager.start(network.id, network.signature, 'android');
  await reached;
  await f.manager.stop();
  const browser = await f.manager.start(network.id, network.signature);
  provide(tls);
  await assert.rejects(pending, /busy/);
  assert.equal(f.manager.snapshot().url, browser.url);
  assert.equal(f.manager.snapshot().androidOnly, undefined);
  assert.equal(f.manager.snapshot().pairing, undefined);
});

test('Android preserves native schedule timing and state without allowing stale or incompatible edits', () => {
  const workspace = join(root, 'scheduled');
  const host: CronHost = { runtimeId: 'runtime', workspace, sessionId: 'session',
    name: 'Host', permission: 'ask', trusted: true, busy: false };
  const now = Date.now(), runAt = now - 60_000;
  const interval: CronTask = { id: 'interval', key: 'interval', runtimeId: host.runtimeId, workspace,
    prompt: 'Periodic check', cron: '* * * * *', nextFireAt: now + 60_000,
    createdAt: now - 120_000, recurring: true, durable: true, intervalHours: 2 };
  const once: CronTask = { ...interval, id: 'once', key: 'once', intervalHours: undefined,
    runAt, nextFireAt: runAt, recurring: false, scheduling: 'paused' };
  const mock = { hosts: [host], tasks: [interval, once], issues: [], entries: [] };
  const project = () => remoteSchedules(mock, workspace, true, false,
    fields => createHash('sha256').update(JSON.stringify(fields)).digest('base64url'), () => undefined, value => value);
  const remote = project(), [intervalView, onceView] = remote.view.tasks;
  assert.equal(intervalView.intervalHours, 2);
  assert.equal(onceView.runAt, runAt);
  assert.equal(onceView.scheduling, 'paused');
  assert.ok(intervalView.revision && onceView.revision);
  const edit = { kind: 'update' as const, requestId: randomUUID(), task: intervalView.id, revision: intervalView.revision };
  assert.equal(remote.select({ ...edit, cron: '0 9 * * *' }), undefined);
  assert.equal(remote.select({ ...edit, prompt: 'Changed prompt' })?.task, interval);
  assert.equal(remote.select({ ...edit, task: onceView.id, revision: onceView.revision, paused: false }), undefined);

  interval.scheduling = 'completed';
  const refreshed = project();
  assert.equal(refreshed.view.tasks[0].scheduling, 'completed');
  assert.equal(refreshed.view.tasks[0].revision, undefined);
  assert.equal(refreshed.select({ ...edit, kind: 'delete' }), undefined);
});

test('Project tools check scope before touching the host, and schedule writes require an independent device grant', async t => {
  const f = await fixture(t);
  const now = Date.now();
  const host: CronHost = { runtimeId: 'internal-runtime', workspace: f.workspace, sessionId: 'allowed',
    name: 'Allowed session', permission: 'ask', trusted: true, busy: false };
  const job: CronTask = { id: 'internal-cron', key: 'internal-task', runtimeId: host.runtimeId, workspace: f.workspace,
    prompt: 'Check work', cron: '0 9 * * *', nextFireAt: now + 100000, createdAt: now - 100000, recurring: true, durable: true,
    association: { source: 'created', at: now, sessionId: 'allowed' } };
  let writes = 0;
  const reads: string[] = [];
  f.host.projectUsage = async cwd => { reads.push(cwd); return emptyUsageOverview(); };
  f.host.schedules = async cwd => {
    reads.push(cwd);
    return { hosts: [host], tasks: [job, { ...job, key: 'hidden-task', workspace: f.other, prompt: 'Do not project this' }],
      entries: [{ id: 'internal-history', sessionId: 'allowed', updatedAt: now, at: now, state: 'completed',
        jobId: job.id, createdAt: job.createdAt }], issues: [{ reason: 'untrusted', workspace: f.other }] };
  };
  f.host.writeSchedule = async (cwd, target, task, change, _auto, recheck, valid) => {
    await recheck(); valid();
    assert.equal(cwd, f.workspace); assert.equal(target, host); assert.equal(task, job);
    assert.equal(change.kind, 'update');
    if (change.kind === 'update') job.desktopPausedAt = change.paused ? now : undefined;
    writes++;
  };
  const path = async (auth: Awaited<ReturnType<typeof f.authorize>>) =>
    `/api/project/${(await f.request('/api/catalog', auth)).value.projects[0].id}`;
  const legacy = await f.authorize();
  const legacyPath = await path(legacy);
  assert.equal(legacy.claim.projectTools, undefined);
  assert.equal((await f.request(`${legacyPath}/usage`, legacy)).status, 403);
  const reader = await f.authorize([f.workspace], false, false, 'android');
  const readerPath = await path(reader);
  const writer = await f.authorize([f.workspace], false, false, 'android', false, true);
  const writerPath = await path(writer);
  assert.equal(reader.claim.projectTools, 1);
  assert.equal(writer.claim.canSchedule, true);
  assert.equal(writer.claim.canSend, undefined);
  assert.equal((await f.request(`${writerPath}/usage`, reader)).status, 404);
  assert.equal((await f.request(`${legacyPath}/schedules`, writer)).status, 404);
  assert.deepEqual(reads, []);
  assert.equal((await f.request(`${readerPath}/usage`, reader)).value.days.length, 365);
  const readerJobs = (await f.request(`${readerPath}/schedules`, reader)).value;
  assert.equal(readerJobs.tasks[0].revision, undefined);
  assert.equal(readerJobs.hosts[0].writable, undefined);
  assert.equal(readerJobs.history[0].session.name, 'Allowed session');
  const schedule = await f.request(`${writerPath}/schedules`, writer);
  assert.equal(schedule.value.tasks.length, 1);
  assert.equal(schedule.value.tasks[0].history.length, 1);
  assert.doesNotMatch(schedule.text, /internal-|Do not project this/);
  assert.deepEqual(schedule.value.issues, []);
  assert.ok(reads.every(cwd => cwd === f.workspace));
  const { id: task, revision } = schedule.value.tasks[0];
  const pause = { kind: 'update', task, revision, paused: true, requestId: randomUUID() };
  const write = (body: object) => f.request(`${writerPath}/schedule-write`, { ...writer, body });
  assert.equal((await f.request(`${readerPath}/schedule-write`, { ...reader, body: pause })).status, 403);
  assert.equal((await f.request(`${writerPath}/schedule-write`, { ...writer, csrf: 'wrong', body: pause })).status, 403);
  assert.equal((await write({ ...pause, cwd: f.other })).status, 400);
  assert.equal((await write(pause)).status, 200);
  assert.equal((await write(pause)).value.error, 'already-submitted');
  assert.equal((await write({ ...pause, requestId: randomUUID() })).value.error, 'stale');
  const refreshed = (await f.request(`${writerPath}/schedules`, writer)).value.tasks[0];
  assert.notEqual(refreshed.revision, revision);
  for (const permission of ['approve-for-me', 'full-access'] as const) {
    host.permission = permission;
    const view = (await f.request(`${writerPath}/schedules`, writer)).value;
    assert.equal(view.tasks[0].revision, undefined);
    assert.equal(view.hosts[0].writable, undefined);
  }
  host.busy = true; host.permission = 'ask';
  assert.equal((await write({ ...pause, revision: refreshed.revision, requestId: randomUUID() })).status, 409);
  assert.equal(writes, 1);
});

test('Project tool reads and in-flight schedule dispatch cannot outlive a revoked grant', async t => {
  const f = await fixture(t);
  let enterWrite!: () => void, resumeWrite!: () => void;
  const enteredWrite = new Promise<void>(resolve => { enterWrite = resolve; });
  const holdWrite = new Promise<void>(resolve => { resumeWrite = resolve; });
  f.host.projectUsage = async () => emptyUsageOverview();
  f.host.schedules = async () => ({ hosts: [{ runtimeId: 'one', workspace: f.workspace, name: 'Allowed session',
    sessionId: 'allowed', permission: 'ask', busy: false, trusted: true }], issues: [], entries: [], tasks: [] });
  let dispatched = false;
  f.host.writeSchedule = async (_cwd, _host, _task, _change, _auto, recheck, valid) => {
    enterWrite(); await holdWrite; await recheck(); valid(); dispatched = true;
  };
  const writer = await f.authorize([f.workspace], false, false, 'android', false, true);
  const base = `/api/project/${(await f.request('/api/catalog', writer)).value.projects[0].id}`;
  const list = await f.request(`${base}/schedules`, writer);
  const writing = f.request(`${base}/schedule-write`, { ...writer, body: { kind: 'create', host: list.value.hosts[0].id,
    requestId: randomUUID(), cron: '0 9 * * *', prompt: 'Check scope', recurring: false, durable: true } }).catch(() => undefined);
  try {
    await Promise.race([enteredWrite, writing.then(() => assert.fail('Expected schedule preflight'))]);
    f.manager.revoke(writer.id);
  } finally { resumeWrite(); }
  assert.notEqual((await writing)?.status, 200);
  assert.equal(dispatched, false);
  assert.equal((await f.request(`${base}/schedules`, writer)).status, 401);
  const reading = await f.authorize([f.workspace], false, false, 'android');
  const usageBase = `/api/project/${(await f.request('/api/catalog', reading)).value.projects[0].id}`;
  let enterRead!: () => void, resumeRead!: () => void;
  const enteredRead = new Promise<void>(resolve => { enterRead = resolve; });
  const holdRead = new Promise<void>(resolve => { resumeRead = resolve; });
  f.host.projectUsage = async () => { enterRead(); await holdRead; return emptyUsageOverview(); };
  const result = f.request(`${usageBase}/usage`, reading).catch(() => undefined);
  try {
    await Promise.race([enteredRead, result.then(() => assert.fail('Expected usage scan'))]);
    f.state.projects = f.state.projects.filter(project => project.workspace !== f.workspace);
  } finally { resumeRead(); }
  assert.notEqual((await result)?.status, 200);
  assert.ok(!f.manager.snapshot().devices.some(device => device.id === reading.id));
});

test('takeover requires an independent scoped grant and consumes only the visible decision and turn', async t => {
  const f = await fixture(t);
  let requestId = 'native-request', turn = 'native-turn', decisions = 0, stops = 0;
  f.host.controls = function* (matching) {
    for (const [id, cwd] of [['allowed', f.workspace], ['hidden', f.other]]) if (matching(id, cwd)) {
      yield { id, cwd, localOnly: false, stop: turn,
        decisions: requestId ? [{ id: requestId, kind: 'permission', title: 'Review', text: 'Exact operation', options: ['Allow', 'Deny'] }] : [],
        decide: (token, option, form) => {
          if (token !== requestId || option !== 0 || form !== undefined) return false;
          requestId = ''; decisions++; return true;
        },
        interrupt: async token => {
          if (token !== turn) return false;
          turn = ''; stops++; return true;
        },
      };
    }
  };
  const textOnly = await f.authorize([f.workspace], true);
  const phone = await f.authorize([f.workspace], false, true);
  const second = await f.authorize([f.workspace, f.other], false, true);
  const catalog = (await f.request('/api/catalog', second)).value;
  const allowed = catalog.sessions.find((item: any) => item.name === 'Allowed session').id;
  const hidden = catalog.sessions.find((item: any) => item.name === 'Hidden session').id;
  const url = `/api/transcript/${allowed}`;
  assert.equal((await f.request(`${url}/controls`, textOnly)).status, 403);
  assert.deepEqual((await f.request(`/api/transcript/${hidden}/controls`, phone)).value, { decisions: [], localOnly: false });
  assert.equal((await f.request('/api/bootstrap', phone)).value.canSend, undefined);
  assert.equal((await f.request('/api/bootstrap', phone)).value.canControl, true);
  const firstView = (await f.request(`${url}/controls`, phone)).value;
  const secondView = (await f.request(`${url}/controls`, second)).value;
  assert.notEqual(firstView.decisions[0].id, secondView.decisions[0].id);
  assert.doesNotMatch(JSON.stringify(firstView), /native-request|native-turn/);
  const choose = (auth: typeof phone, id: string) => f.request(`${url}/decision`, { ...auth, body: { id, option: 0 } });
  assert.equal((await choose({ ...phone, csrf: 'invalid' }, firstView.decisions[0].id)).status, 403);
  assert.equal((await choose(second, firstView.decisions[0].id)).status, 409);
  const both = await Promise.all([choose(phone, firstView.decisions[0].id), choose(second, secondView.decisions[0].id)]);
  assert.deepEqual(both.map(item => item.status).sort(), [200, 409]);
  assert.equal(decisions, 1);
  turn = 'next-turn';
  const stop = (id: string) => f.request(`${url}/interrupt`, { ...phone, body: { id } });
  assert.equal((await stop(firstView.stop)).status, 409);
  assert.equal(stops, 0);
  const live = (await f.request(`${url}/controls`, phone)).value;
  assert.deepEqual((await stop(live.stop)).value, { status: 'stopped' });
  assert.equal((await stop(live.stop)).status, 409);
  assert.equal(stops, 1);
});

test('activity observes only scoped status from memory and stops immediately after revocation', async t => {
  const f = await fixture(t);
  const auth = await f.authorize();
  f.state.activity.push(
    { id: 'allowed', cwd: f.workspace, status: 'running', detail: 'private approval payload' },
    { id: 'unnamed', cwd: f.workspace, status: 'idle' },
    { id: 'hidden', cwd: f.other, status: 'waiting' },
  );
  assert.equal((await f.request('/api/activity')).status, 401);
  assert.equal((await f.request('/api/activity', auth.previous)).status, 401);
  assert.equal(f.state.activityReads, 0);
  const running = await f.request('/api/activity', auth);
  assert.equal(running.status, 200);
  assert.equal(running.headers['cache-control'], 'no-store');
  assert.deepEqual(running.value, { sessions: [{ id: running.value.sessions[0].id, status: 'running' }] });
  assert.match(running.value.sessions[0].id, /^[\w-]{43}$/);
  assert.equal(f.state.reads, 0, 'status does not load session metadata');
  assert.deepEqual(f.state.transcriptCalls, []);
  const directory = await f.request('/api/catalog', auth);
  assert.equal(running.value.sessions[0].id, directory.value.sessions[0].id);
  f.state.activity[0].status = 'waiting';
  assert.equal((await f.request('/api/activity', auth)).value.sessions[0].status, 'waiting');
  f.state.activity[0].status = 'completed';
  assert.deepEqual((await f.request('/api/activity', auth)).value, { sessions: [] });
  f.manager.revoke(auth.id);
  const reads = f.state.activityReads;
  assert.equal((await f.request('/api/activity', auth)).status, 401);
  assert.equal(f.state.activityReads, reads);
});

test('text sending is separately approved, scoped, durable before dispatch and deduplicated', async t => {
  const f = await fixture(t);
  const readOnly = await f.authorize([f.workspace, f.other]);
  const writer = await f.authorize([f.workspace], true);
  const catalog = (await f.request('/api/catalog', readOnly)).value.sessions;
  const path = (name: string) => `/api/transcript/${catalog.find((row: { name: string }) => row.name === name).id}`;
  const allowed = path('Allowed session'), hidden = path('Hidden session');
  const id = '00000000-0000-4000-8000-000000000001', message = '普通文本';
  const send = (where: string, auth = writer, body = { id, message }) => f.request(`${where}/send`, { ...auth, body });
  const status = () => f.request(`${allowed}/send-status`, { ...writer, body: { id } });
  assert.equal((await send(allowed, readOnly)).status, 403);
  assert.equal((await send(hidden)).status, 404);
  assert.equal((await send(allowed, { ...writer, csrf: 'wrong' })).status, 403);
  assert.equal((await send(allowed, writer, { id, message: ' /permissions full-access' })).status, 400);
  assert.equal((await send(allowed, writer, { id, message: '!echo no' })).status, 400);
  assert.equal((await status()).status, 404);
  assert.equal((await f.request('/api/bootstrap', writer)).value.canSend, true);
  let start!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  f.state.beforeDispatch = () => { start(); return wait; };
  const first = send(allowed);
  await started;
  assert.deepEqual((await send(allowed)).value, { status: 'pending' });
  assert.equal((await send(allowed, writer, { id, message: 'different' })).status, 409);
  assert.deepEqual((await status()).value, { status: 'pending' });
  release();
  assert.deepEqual((await first).value, { status: 'accepted' });
  assert.deepEqual((await status()).value, { status: 'accepted' });
  assert.deepEqual((await send(allowed)).value, { status: 'accepted' });
  assert.deepEqual(f.state.sends, [{ id: 'allowed', message }]);
  assert.deepEqual(f.state.sendRecords.map(row => row.status), ['pending', 'accepted']);
  assert.ok(!JSON.stringify(f.state.sendRecords).includes(message), 'journal does not store prompts');
});

test('revocation during send preparation prevents dispatch and invalidates the receipt', async t => {
  const f = await fixture(t);
  const writer = await f.authorize([f.workspace], true);
  const catalog = (await f.request('/api/catalog', writer)).value;
  const path = `/api/transcript/${catalog.sessions[0].id}`;
  const id = '00000000-0000-4000-8000-000000000001';
  let start!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  f.state.beforeDispatch = () => { start(); return wait; };
  const sending = f.request(`${path}/send`, { ...writer, body: { id, message: 'Do not dispatch' } });
  const settled = sending.catch(() => undefined);
  await started;
  f.manager.revoke(writer.id);
  release();
  await settled;
  assert.equal((await f.request(`${path}/send-status`, { ...writer, body: { id } })).status, 401);
  assert.deepEqual(f.state.sends, []);
});

test('first send requires a writable registered project and a device grant; lost replies only query the same receipt', async t => {
  const f = await fixture(t);
  f.state.projects[0].canCreate = true;
  let started!: () => void, release!: () => void, settled!: () => void;
  const dispatched = new Promise<void>(resolve => { started = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  const recorded = new Promise<void>(resolve => { settled = resolve; });
  const record = f.host.recordSend!;
  f.host.recordSend = async (id, status) => { await record(id, status); if (status === 'accepted') settled(); };
  f.host.createText = async (cwd, message, recheck, valid) => {
    await recheck(); valid();
    assert.equal(cwd, f.workspace);
    assert.equal(f.state.sendRecords.at(-1)?.status, 'pending');
    const session = { id: 'native-new-session', cwd, name: 'New session' };
    f.state.sessions = [...f.state.sessions, session];
    f.state.sends.push({ id: session.id, message });
    started(); await pending;
    return { status: 'accepted', session };
  };
  const phone = await f.authorize([f.workspace, f.other], true);
  const reader = await f.authorize([f.workspace]);
  const second = await f.authorize([f.workspace], true);
  const catalog = (await f.request('/api/catalog', phone)).value;
  const [allowed, historical] = catalog.projects;
  const readerProject = (await f.request('/api/catalog', reader)).value.projects[0];
  const secondProject = (await f.request('/api/catalog', second)).value.projects[0];
  const where = `/api/project/${allowed.id}`;
  const id = '00000000-0000-4000-8000-000000000001';
  const message = 'First message';
  const body = { id, message };
  assert.deepEqual([allowed.canCreate, historical.canCreate, readerProject.canCreate, secondProject.canCreate],
    [true, undefined, undefined, true]);
  assert.equal((await f.request(`/api/project/${readerProject.id}/send`, { ...reader, body })).status, 403);
  assert.equal((await f.request(`/api/project/${historical.id}/send`, { ...phone, body })).status, 404);
  assert.equal((await f.request(`${where}/send`, { ...second, body })).status, 404);
  assert.equal((await f.request(`${where}/send`, { ...phone, body: { ...body, workspace: f.other } })).status, 400);
  assert.deepEqual(f.state.sends, []);
  const disconnected = new AbortController();
  const first = f.request(`${where}/send`, { ...phone, body, signal: disconnected.signal });
  const lost = assert.rejects(first, /aborted/i);
  try {
    await dispatched;
    assert.deepEqual((await f.request(`${where}/send`, { ...phone, body })).value, { status: 'pending' });
    assert.equal((await f.request(`${where}/send`, { ...phone, body: { id, message: 'different' } })).status, 409);
    disconnected.abort();
    await lost;
  } finally { release(); }
  await recorded;
  const receipt = (await f.request(`${where}/send-status`, { ...phone, body: { id } })).value;
  assert.deepEqual(receipt, { status: 'accepted',
    session: { id: receipt.session.id, projectId: allowed.id, name: 'New session' } });
  assert.match(receipt.session.id, /^[\w-]{43}$/u);
  assert.deepEqual((await f.request(`${where}/send`, { ...phone, body })).value, receipt);
  assert.equal((await f.request(`/api/project/${secondProject.id}/send-status`, { ...second, body: { id } })).status, 404);
  assert.equal(f.state.sends.length, 1);
  assert.deepEqual(f.state.sendRecords.map(row => row.status), ['pending', 'accepted']);

  const transcript = `/api/transcript/${receipt.session.id}`;
  const refreshed = (await f.request('/api/catalog', phone)).value.sessions;
  assert.deepEqual(refreshed.find((row: { id: string }) => row.id === receipt.session.id), receipt.session);
  assert.equal((await f.request(`${transcript}/tasks`, reader)).status, 200);
  assert.equal((await f.request(`${transcript}/changes`, reader)).status, 200);
  assert.equal((await f.request(transcript, reader)).status, 200);
  assert.equal(f.state.reads, 1, 'new resident metadata does not trigger another physical scan');
  f.state.blocked.add('native-new-session');
  assert.equal((await f.request(`${transcript}/tasks`, reader)).status, 404, 'host ownership is checked on the fresh metadata');
});

test('replacing the device authorization during first-send preparation cannot start a prompt', async t => {
  const f = await fixture(t);
  f.state.projects[0].canCreate = true;
  let entered!: () => void, resume!: () => void, stopped!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const finished = new Promise<void>(resolve => { stopped = resolve; });
  f.host.createText = async (_cwd, message, recheck, valid) => {
    entered(); await wait;
    try {
      await recheck(); valid();
      f.state.sends.push({ id: 'must-not-create', message });
      return { status: 'accepted' };
    } catch { return { status: 'not-ready' }; }
    finally { stopped(); }
  };
  const phone = await f.authorize([f.workspace], true);
  const [project] = (await f.request('/api/catalog', phone)).value.projects;
  const where = `/api/project/${project.id}`;
  const id = '00000000-0000-4000-8000-000000000001';
  const first = f.request(`${where}/send`, { ...phone, body: { id, message: 'Revoked' } }).catch(() => undefined);
  await started;
  try { f.manager.revoke(phone.id); } finally { resume(); }
  await finished; await first;
  assert.deepEqual(f.state.sends, []);
  assert.equal((await f.request(`${where}/send-status`, { ...phone, body: { id } })).status, 401);
});

test('live transcript reads only authorized resident prose and never loads saved history', async t => {
  const f = await fixture(t);
  const wider = await f.authorize([f.workspace, f.other]);
  const only = await f.authorize();
  const directory = await f.request('/api/catalog', wider);
  const path = (name: string) => `/api/transcript/${directory.value.sessions.find(
    (entry: { name: string }) => entry.name === name).id}/live`;
  const allowed = path('Allowed session'), hidden = path('Hidden session');
  f.state.liveTranscripts.push({ id: 'hidden', cwd: f.other, messages: [{ role: 'assistant', content: 'secret' }] });
  assert.equal((await f.request(allowed)).status, 401);
  assert.equal(f.state.liveReads, 0);
  assert.equal((await f.request(allowed, only)).value, null, 'cold session has no live snapshot');
  assert.equal((await f.request(hidden, only)).value, null, 'device cannot read outside its approved roots');
  const messages: Message[] = [
    { role: 'user', content: 'Hello', entryId: 'native-entry-id' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'private thought' }, { type: 'text', text: 'Partial' }] },
    { role: 'toolResult', content: 'private result' },
  ];
  f.state.liveTranscripts.push({ id: 'allowed', cwd: f.workspace, messages });
  const snapshot = await f.request(allowed, only);
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.headers['cache-control'], 'no-store');
  assert.deepEqual(snapshot.value, { messages: [
    { position: 0, role: 'user', text: 'Hello', truncated: false },
    { position: 1, role: 'assistant', text: 'Partial', truncated: false },
  ] });
  messages[1].content = 'Partial, then complete.';
  assert.equal((await f.request(allowed, only)).value.messages.at(-1).text, 'Partial, then complete.');
  assert.equal(f.state.reads, 1, 'no extra session index reads');
  assert.deepEqual(f.state.transcriptCalls, []);
  f.state.blocked.add('allowed');
  assert.equal((await f.request(allowed, only)).value, null);
  f.manager.revoke(only.id);
  assert.equal((await f.request(allowed, only)).status, 401);
});

test('transcript pages are scoped, text-only and bound to a saved version and device', async t => {
  const f = await fixture(t);
  f.state.transcriptMessages.push(
    { role: 'toolResult', content: 'secret tool result' },
    { role: 'assistant', display: false, content: 'hidden message' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret thought' }, { type: 'image', data: 'secret bytes' }] },
  );
  const wider = await f.authorize([f.workspace, f.other]);
  const only = await f.authorize();
  const directory = await f.request('/api/catalog', wider);
  const id = (name: string) => directory.value.sessions.find((entry: { name: string }) => entry.name === name).id;
  const path = `/api/transcript/${id('Allowed session')}`;
  assert.equal((await f.request(path)).status, 401);
  assert.equal((await f.request(path, only.previous)).status, 401);
  assert.equal((await f.request(`/api/transcript/${id('Hidden session')}`, only)).status, 404);
  assert.deepEqual(f.state.transcriptCalls, []);
  const latest = await f.request(path, only);
  assert.equal(latest.status, 200);
  assert.equal(latest.headers['cache-control'], 'no-store');
  assert.deepEqual(latest.value.messages.map((entry: { text: string }) => entry.text),
    Array.from({ length: 16 }, (_, i) => `Line ${i + 4}`));
  for (const privateValue of ['secret tool result', 'hidden message', 'secret thought', 'secret bytes', 'saved-v1', f.workspace])
    assert.equal(latest.text.includes(privateValue), false);
  const olderPath = `${path}/${latest.value.older}`;
  assert.equal((await f.request(olderPath, wider)).status, 409);
  const older = await f.request(olderPath, only);
  assert.deepEqual(older.value.messages.map((entry: { text: string }) => entry.text), ['Line 0', 'Line 1', 'Line 2', 'Line 3']);
  assert.equal(older.value.older, undefined);
  f.state.transcriptVersion = 'saved-v2';
  assert.equal((await f.request(olderPath, only)).status, 409);
  f.state.blocked.add('allowed');
  assert.equal((await f.request(path, only)).status, 404);
});

test('Android projects saved and live transcript media as scoped handles and returns the original file bytes', async t => {
  const f = await fixture(t);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12"/></svg>');
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/exsAAAAASUVORK5CYII=', 'base64');
  const report = Buffer.from('# Fixture report\n');
  await Promise.all([writeFile(join(f.workspace, 'chart.svg'), svg), writeFile(join(f.workspace, 'check 100%.md'), report)]);
  f.state.transcriptMessages = [
    { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: image.toString('base64') }] },
    { role: 'assistant', content: '[Details](./not-delivered.md)' },
    { role: 'assistant', content: '![Diagram][chart]\n\n[chart]: ./chart.svg\n\n[Report](./check%20100%25.md) and [Preview](http://localhost:5173/test)' },
  ];
  f.state.liveTranscripts = [{ id: 'allowed', cwd: f.workspace, messages: f.state.transcriptMessages }];
  const device = await f.authorize([f.workspace], false, false, 'android');
  const another = await f.authorize([f.workspace], false, false, 'android');
  const browser = await f.authorize();
  const headers = { 'X-DFSC-Android-Media': '1' };
  const phone = { ...device, headers }, otherPhone = { ...another, headers };
  const sessions = (await f.request('/api/catalog', phone)).value.sessions;
  const path = `/api/transcript/${sessions.find((entry: { name: string }) => entry.name === 'Allowed session').id}`;
  const different = `/api/transcript/${sessions.find((entry: { name: string }) => entry.name !== 'Allowed session').id}`;
  const json = await f.request(path, phone);
  assert.equal(json.status, 200);
  assert.equal(json.text.includes(image.toString('base64')), false, 'attachment bytes stay out of the transcript');
  const [user, earlier, final]: WebRemoteMessage[] = json.value.messages;
  const [attached] = user.images!, [chart] = final.images!, [file, website] = final.outputs!;
  assert.equal(earlier.outputs, undefined);
  assert.equal(user.text, '', 'an image-only message remains visible');
  assert.equal(chart.reference, './chart.svg');
  assert.equal(file.file?.name, 'check 100%.md');
  assert.deepEqual(website, { kind: 'website', label: 'Preview', desktopOnly: true });
  assert.ok([attached.id, chart.id, file.file?.id].every(id => /^[\w-]{43}$/u.test(id!)));
  for (const plain of [await f.request(path, device), await f.request(path, { ...browser, headers })]) {
    assert.equal(plain.status, 200);
    assert.equal(plain.value.messages[0].position, 1);
    assert.equal(plain.value.messages.at(-1).images, undefined);
    assert.equal(plain.value.messages.at(-1).outputs, undefined);
  }
  const live = await f.request(`${path}/live`, phone);
  assert.deepEqual(live.value.transcript.messages, json.value.messages);
  const fileUrl = `${path}/media/${file.file!.id}`, chartUrl = `${path}/media/${chart.id}`, attachUrl = `${path}/media/${attached.id}`;
  const head = await f.request(fileUrl, { ...phone, method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.bytes.length, 0);
  assert.equal(Number(head.headers['content-length']), report.length);
  assert.equal((await f.request(chartUrl, { ...phone, method: 'HEAD' })).status, 404);
  for (const [url, expected, mime] of [[fileUrl, report, 'application/octet-stream'], [chartUrl, svg, 'image/svg+xml'],
    [attachUrl, image, 'image/png']] as const) {
    const payload = await f.request(url, phone);
    assert.equal(payload.status, 200);
    assert.deepEqual(payload.bytes, expected);
    assert.equal(payload.headers['content-disposition'], 'attachment');
    assert.equal(payload.headers['content-type'], mime);
    assert.equal(payload.headers['cache-control'], 'no-store');
  }
  f.state.liveTranscripts = [];
  assert.deepEqual((await f.request(attachUrl, phone)).bytes, image, 'the original attachment can be read without a resident worker');
  const unrelated = await f.request(path, otherPhone);
  assert.notEqual(unrelated.value.messages.at(-1).images[0].id, chart.id);
  for (const [url, auth, status] of [[chartUrl, otherPhone, 404], [`${different}/media/${chart.id}`, phone, 404],
    [chartUrl, device, 403], [chartUrl, { ...browser, headers }, 403], [chartUrl, { headers }, 401]] as const)
    assert.equal((await f.request(url, auth)).status, status);
  f.state.blocked.add('allowed');
  assert.equal((await f.request(chartUrl, phone)).status, 404);
  f.state.blocked.delete('allowed');
  f.manager.revoke(device.id);
  assert.equal((await f.request(fileUrl, { ...phone, method: 'HEAD' })).status, 401);
  assert.equal((await f.request(attachUrl, phone)).status, 401);
});

test('Android transcript media rejects unlisted, outside, linked, unsupported and oversized files', async t => {
  const f = await fixture(t);
  const outside = join(f.other, 'outside.md');
  await writeFile(outside, 'outside');
  await mkdir(join(f.workspace, '.git'));
  await Promise.all([
    link(outside, join(f.workspace, 'hard.md')),
    symlink(f.other, join(f.workspace, 'outside'), process.platform === 'win32' ? 'junction' : 'dir'),
    writeFile(join(f.workspace, '.git', 'private.md'), 'git metadata'),
    writeFile(join(f.workspace, 'bad.svg'), '<html>Not an image</html>'),
    writeFile(join(f.workspace, 'large.svg'), ''),
    writeFile(join(f.workspace, 'large.md'), ''),
    writeFile(join(f.workspace, 'unlisted.md'), 'not in the transcript'),
    writeFile(join(f.workspace, 'script.js'), 'sample text'),
  ]);
  await Promise.all([truncate(join(f.workspace, 'large.svg'), WEB_REMOTE_IMAGE_BYTES + 1),
    truncate(join(f.workspace, 'large.md'), WEB_REMOTE_OUTPUT_BYTES + 1)]);
  f.state.transcriptMessages = [{ role: 'assistant', content: [
    '![Bad](./bad.svg) ![Large](./large.svg)',
    `[Outside](<${outside.replace(/\\/g, '/')}>) [Junction](./outside/outside.md) [Hard](./hard.md)`,
    '[Missing](./missing.md) [Large](./large.md) [Private](./.git/private.md) [Unsupported](./script.js)',
  ].join('\n\n') }];
  const auth = { ...await f.authorize([f.workspace], false, false, 'android'), headers: { 'X-DFSC-Android-Media': '1' } };
  const session = (await f.request('/api/catalog', auth)).value.sessions[0];
  const path = `/api/transcript/${session.id}`;
  const page = await f.request(path, auth);
  const { images, outputs }: WebRemoteMessage = page.value.messages[0];
  assert.deepEqual(images?.map(image => image.name), ['bad.svg', 'large.svg']);
  assert.deepEqual(outputs?.map(output => output.label), ['Outside', 'Junction', 'Hard', 'Missing', 'Large']);
  for (const image of images!) assert.equal((await f.request(`${path}/media/${image.id}`, auth)).status, 404, image.name);
  for (const output of outputs!) {
    const url = `${path}/media/${output.file!.id}`;
    assert.equal((await f.request(url, { ...auth, method: 'HEAD' })).status, 404, output.label);
    assert.equal((await f.request(url, auth)).status, 404, output.label);
  }
  assert.equal((await f.request(`${path}/media/${'a'.repeat(43)}`, auth)).status, 404);
});

test('large mixed transcript entries stay bounded and retain accessible older pages', async t => {
  const f = await fixture(t);
  const large = '\udc00'.repeat(18_000);
  f.state.transcriptMessages = [{ role: 'user', content: 'earlier' }, { role: 'assistant', content: [
    { type: 'text', text: large },
    { type: 'thinking', thinking: 'private thought' },
    { type: 'toolCall', id: 'native-id', name: 'read', arguments: { path: 'private-target' } },
  ] }, { role: 'toolResult', toolCallId: 'native-id', content: 'private output' }];
  const phone = await f.authorize();
  const path = `/api/transcript/${(await f.request('/api/catalog', phone)).value.sessions[0].id}`;
  const latest = await f.request(path, phone);
  assert.equal(latest.status, 200);
  assert.ok(Buffer.byteLength(latest.text) < 120 * 1024);
  assert.equal(latest.value.messages.at(-1).role, 'assistant');
  assert.equal(latest.value.messages.at(-1).truncated, true);
  assert.deepEqual(latest.value.messages.at(-1).parts.at(-1), { type: 'tools', items: [{ kind: 'read', state: 'done' }] });
  assert.doesNotMatch(latest.text, /private|native-id/u);
  assert.ok(latest.value.messages.some((message: { text: string }) => message.text === 'earlier'));
});

test('right inspector exposes only scoped tasks and sanitized in-root receipts after the last user turn', async t => {
  const f = await fixture(t);
  const path = join(f.workspace, 'note.ts'), secret = join(f.workspace, '.env'), outside = join(f.other, 'other.ts');
  const hardlink = join(f.workspace, 'linked.ts');
  for (const file of [path, secret, outside]) await writeFile(file, 'FILE CONTENT MUST NOT BE READ');
  await link(outside, hardlink);
  const receipt = (id: string, target: string, change: string, display?: boolean): Message[] => [
    { role: 'assistant', content: [{ type: 'toolCall', id, name: 'edit', arguments: { path: target } }] },
    { role: 'toolResult', toolCallId: id, display, content: 'RAW RESULT',
      details: { patch: `--- a/old\n+++ b/new\n@@ -1 +1 @@\n-old\n+${change}\n` } },
  ];
  f.state.transcriptMessages = [
    { role: 'user', content: 'previous' }, ...receipt('old', path, 'OLD TURN'),
    { role: 'user', content: 'current', timestamp: 200 },
    ...receipt('allowed', path, 'const apiKey = "never-export-this"'),
    ...receipt('private-key', path, '-----BEGIN OPENSSH PRIVATE KEY-----'),
    ...receipt('secret', secret, 'SECRET PATH'),
    ...receipt('outside', outside, 'OUTSIDE ROOT'),
    ...receipt('link', hardlink, 'LINKED FILE'),
    ...receipt('hidden', path, 'HIDDEN RECEIPT', false),
  ];
  let taskQueries = 0;
  f.host.tasks = async (id, cwd) => {
    taskQueries++;
    assert.equal(id, 'allowed'); assert.equal(cwd, f.workspace);
    return webTasks({ sessionId: id, mcp: [{ name: 'RAW MCP', status: 'connected', toolCount: 1 }], skillCount: 3,
      plan: { id: 'plan', title: 'Run checks' },
      tasks: [{ id: 'old', subject: 'Earlier task', description: '', status: 'completed', updatedAt: 100 },
        { id: 'current', subject: 'Check results', description: 'Authorization: "fixture-token"', status: 'in_progress' }],
    }, f.state.transcriptMessages, 'running');
  };
  const auth = await f.authorize();
  const wide = await f.authorize([f.workspace, f.other]);
  const catalog = (await f.request('/api/catalog', wide)).value.sessions;
  const allowed = `/api/transcript/${catalog[0].id}`, hidden = `/api/transcript/${catalog[2].id}`;
  assert.equal((await f.request(`${allowed}/tasks`)).status, 401);
  assert.equal((await f.request(`${hidden}/tasks`, auth)).status, 404);
  assert.equal((await f.request(`${hidden}/changes`, auth)).status, 404);
  assert.equal(taskQueries, 0);
  const tasks = await f.request(`${allowed}/tasks`, auth);
  assert.equal(tasks.status, 200);
  assert.equal(tasks.value.tasks[0].subject, 'Check results');
  assert.equal(tasks.value.history[0].tasks[0].subject, 'Earlier task');
  assert.doesNotMatch(tasks.text, /fixture-token|RAW MCP/u);
  const changes = await f.request(`${allowed}/changes`, auth);
  assert.equal(changes.status, 200);
  assert.equal(changes.value.incomplete, true);
  assert.deepEqual(changes.value.files.map((file: { path: string }) => file.path), ['note.ts']);
  assert.match(changes.value.files[0].edits[0].rows.at(-1).text, /\[redacted\]/u);
  assert.doesNotMatch(changes.text, /never-export|PRIVATE KEY|MUST NOT|RAW RESULT|OLD TURN|SECRET PATH|OUTSIDE ROOT|LINKED FILE|HIDDEN RECEIPT/u);
  assert.equal((await f.request(`${allowed}/changes`, { ...auth, body: { path } })).status, 404);
  f.manager.revoke(auth.id);
  assert.equal((await f.request(`${allowed}/changes`, auth)).status, 401);
});

test('revoking during a transcript read prevents its response and later paging', async t => {
  const f = await fixture(t);
  const auth = await f.authorize();
  const directory = await f.request('/api/catalog', auth);
  const path = `/api/transcript/${directory.value.sessions[0].id}`;
  let started!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const pause = new Promise<void>(resolve => { release = resolve; });
  f.state.transcriptPause = () => { started(); return pause; };
  const pending = f.request(path, auth).catch(() => undefined);
  try { await entered; f.manager.revoke(auth.id); }
  finally { release(); }
  assert.notEqual((await pending)?.status, 200);
  assert.equal((await f.request(path, auth)).status, 401);
});

test('Private networks need explicit selection but no Public network confirmation', async t => {
  const f = await fixture(t);
  assert.equal(f.manager.snapshot().network?.category, 'Private');
  assert.deepEqual(f.state.publicConfirmations, []);
});

test('DNS acceptance uses the certificate hostname without changing the listener binding or scope', async t => {
  const f = await fixture(t, true, 'Private', 'lan.example.test');
  assert.equal(new URL(f.origin!).hostname, 'lan.example.test');
  assert.equal(f.manager.snapshot().network?.address, '10.64.0.2');
  assert.equal((await f.request('/api/bootstrap', { headers: { Host: `10.64.0.2:${f.port}` } })).status, 403);
  const auth = await f.authorize();
  const catalog = await f.request('/api/catalog', auth);
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.value.projects.map((project: { name: string }) => project.name), ['Allowed project']);
  f.manager.revoke(auth.id);
  assert.equal((await f.request('/api/catalog', auth)).status, 401);
});

test('canceling Public network confirmation opens no listener and does not remember permission', async t => {
  const f = await fixture(t, false, 'Public'), network = f.state.networks[0];
  for (let i = 1; i <= 2; i++) {
    const state = await f.manager.start(network.id, network.signature);
    assert.equal(state.status, 'off');
    assert.equal(state.url, undefined);
    assert.equal(state.network, undefined);
    assert.equal(state.devices.length, 0);
    assert.equal(f.state.assetReads, 0);
    assert.equal(f.state.publicConfirmations.length, i);
    assert.deepEqual(f.state.publicConfirmations[i - 1], network);
  }
});

test('Public approval is bound to the selected network and must be repeated after stop', async t => {
  const f = await fixture(t, false, 'Public'), network = f.state.networks[0];
  f.state.publicApproved = true;
  for (let i = 1; i <= 2; i++) {
    const state = await f.manager.start(network.id, network.signature);
    assert.equal(state.status, 'listening');
    assert.equal(new URL(state.url!).hostname, network.address);
    assert.deepEqual(state.network, network);
    assert.equal(f.state.publicConfirmations.length, i);
    await f.manager.stop();
  }
});

test('stale network selection cannot open a listener or request Public confirmation', async t => {
  const f = await fixture(t, false, 'Public'), network = f.state.networks[0];
  await assert.rejects(f.manager.start(network.id, 'previously-seen-network'), /network-changed/);
  assert.equal(f.manager.snapshot().status, 'off');
  assert.deepEqual(f.state.publicConfirmations, []);
  assert.equal(f.state.assetReads, 0);
});

test('changing networks while Public confirmation is pending invalidates that approval', async t => {
  const f = await fixture(t, false, 'Public'), network = f.state.networks[0];
  let release!: (approved: boolean) => void;
  f.state.publicPause = new Promise(resolve => { release = resolve; });
  const starting = f.manager.start(network.id, network.signature);
  while (!f.state.publicConfirmations.length) await new Promise(resolve => setImmediate(resolve));
  f.state.networks = [{ ...network, signature: 'another-network-at-the-same-address' }];
  release(true);
  await assert.rejects(starting, /network-changed/);
  assert.equal(f.manager.snapshot().status, 'off');
  assert.equal(f.manager.snapshot().url, undefined);
});

test('a late Public decision cannot reopen a stopped listener or stop a newer start', async t => {
  const f = await fixture(t, false, 'Public'), network = f.state.networks[0];
  let release!: (approved: boolean) => void;
  f.state.publicPause = new Promise(resolve => { release = resolve; });
  const pending = f.manager.start(network.id, network.signature);
  while (!f.state.publicConfirmations.length) await new Promise(resolve => setImmediate(resolve));
  await f.manager.stop();
  f.state.publicPause = undefined; f.state.publicApproved = true;
  const current = await f.manager.start(network.id, network.signature);
  release(false);
  await assert.rejects(pending, /busy/);
  assert.equal(f.manager.snapshot().status, 'listening');
  assert.equal(f.manager.snapshot().url, current.url);
  assert.equal(f.state.publicConfirmations.length, 2);
});

test('stopping during network enumeration prevents a late Public confirmation', async t => {
  const f = await fixture(t, false, 'Public'), network = f.state.networks[0];
  let release!: (networks: WebRemoteNetwork[]) => void, reads = 0;
  f.host.networks = () => { reads++; return new Promise(resolve => { release = resolve; }); };
  const starting = f.manager.start(network.id, network.signature);
  assert.equal(reads, 1);
  await f.manager.stop();
  release([network]);
  await assert.rejects(starting, /busy/);
  assert.deepEqual(f.state.publicConfirmations, []);
  assert.equal(f.state.assetReads, 0);
  assert.equal(f.manager.snapshot().status, 'off');
});

test('an old network lookup cannot replace a newer listener network list', async t => {
  const f = await fixture(t, false, 'Public'), network = f.state.networks[0];
  let release!: (networks: WebRemoteNetwork[]) => void, reads = 0;
  f.host.networks = async () => {
    if (++reads === 1) return new Promise(resolve => { release = resolve; });
    return f.state.networks;
  };
  const pending = f.manager.start(network.id, network.signature);
  await f.manager.stop();
  f.state.networks = [{ ...network, profileName: 'Replacement Wi-Fi', signature: 'replacement-network' }];
  f.state.publicApproved = true;
  const current = await f.manager.start(network.id, f.state.networks[0].signature);
  release([network]);
  await assert.rejects(pending, /busy/);
  assert.equal(f.manager.snapshot().url, current.url);
  assert.deepEqual(f.manager.snapshot().networks, f.state.networks);
  assert.equal(f.state.publicConfirmations.length, 1);
});

test('a certificate expiring during Public confirmation cannot open a listener', async t => {
  const f = await fixture(t, false, 'Public'), network = f.state.networks[0];
  let release!: (approved: boolean) => void, listens = 0;
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, 'listen', function(this: Server, options: any, ready: () => void) {
    listens++; return listen.call(this, options, ready);
  });
  f.state.publicPause = new Promise(resolve => { release = resolve; });
  const starting = f.manager.start(network.id, network.signature);
  while (!f.state.publicConfirmations.length) await new Promise(resolve => setImmediate(resolve));
  f.state.clock = Date.parse(f.manager.snapshot().certificate!.validUntil) + 1;
  release(true);
  await assert.rejects(starting, /invalid-certificate/);
  assert.equal(listens, 0);
  assert.equal(f.manager.snapshot().status, 'off');
});

test('a live Public profile change revokes devices and requires confirmation on the replacement network', async t => {
  const f = await fixture(t), auth = await f.authorize();
  f.state.networks = [{ ...f.state.networks[0], category: 'Public', signature: 'public-b' }];
  await f.request('/api/catalog', auth).catch(() => undefined);
  assert.equal(f.manager.snapshot().status, 'off');
  assert.equal(f.manager.snapshot().devices.length, 0);
  const network = f.state.networks[0];
  assert.equal((await f.manager.start(network.id, network.signature)).status, 'off');
  assert.equal(f.state.publicConfirmations.length, 1);
  f.state.publicApproved = true;
  assert.equal((await f.manager.start(network.id, network.signature)).status, 'listening');
  assert.equal(f.state.publicConfirmations.length, 2);
  assert.equal(f.manager.snapshot().devices.length, 0);
});

test('the loopback fixture still requires a trusted CA and the advertised LAN identity', async t => {
  const f = await fixture(t);
  await assert.rejects(f.request('/api/bootstrap', { trust: [] }), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
  await assert.rejects(f.request('/api/bootstrap', { identity: '10.64.0.3' }), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  assert.equal((await f.request('/api/bootstrap')).status, 200);
});

test('HTTPS pairing grants no catalog before Desktop approval and rotates a one-use browser identity', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/catalog')).status, 401);
  const a = await f.pair(), otherBrowser = await f.bootstrap();
  assert.equal((await f.request('/api/catalog', a.browser)).status, 401);
  assert.equal((await f.request('/api/claim', { ...a.browser, body: {} })).value.phase, 'pending');
  assert.equal(f.state.reads, 0, 'preauth does not read session metadata');
  await assert.rejects(f.manager.approveAndroidWorkspace(a.candidate.id), /invalid-scope/);
  await assert.rejects(f.manager.approveBrowserWorkspace(a.candidate.id), /invalid-scope/);
  await f.manager.approve(a.candidate.id, [f.workspace]);
  assert.equal((await f.request('/api/claim', { ...otherBrowser, body: {} })).status, 401, 'another browser cannot claim the code');
  const response = await f.request('/api/claim', { ...a.browser, body: {} });
  assert.equal(response.value.phase, 'ready');
  const cookie = response.headers['set-cookie'][0].split(';')[0];
  assert.notEqual(cookie, a.browser.cookie);
  assert.equal((await f.request('/api/claim', { ...a.browser, body: {} })).status, 403);
  const catalog = await f.request('/api/catalog', { cookie });
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.value.projects.map((p: any) => p.name), ['Allowed project']);
  assert.deepEqual(catalog.value.sessions.map((s: any) => s.name), ['Allowed session', 'Step Code']);
  assert.equal(catalog.text.includes(f.workspace), false);
  assert.equal(catalog.text.includes('Hidden'), false);
  assert.notEqual(catalog.value.sessions[0].id, 'allowed');
  assert.equal(catalog.headers['cache-control'], 'no-store');
  assert.match(catalog.headers['content-security-policy'], /frame-ancestors 'none'/);
  f.manager.revoke(a.candidate.id);
  assert.equal((await f.request('/api/catalog', { cookie })).status, 401);
});

test('browser workspace approval follows current projects and independent chats without granting Android capabilities', async t => {
  const f = await fixture(t);
  const legacy = await f.authorize();
  const later = await mkdtemp(join(root, 'later-project-'));
  t.after(() => removeTestProfile(later));
  const registered: WebRemoteProject[] = [{ workspace: f.workspace, name: 'Registered project', canCreate: true }];
  f.host.registeredProjects = () => registered;
  f.state.sessions = [{ id: 'allowed', cwd: f.workspace, name: 'Project chat' },
    { id: 'independent', cwd: f.other, name: 'Independent chat' }, { id: 'private', cwd: f.other, name: 'Excluded chat' }];
  f.state.blocked.add('private');
  f.host.createText = async (cwd, _message, recheck, valid) => {
    await recheck(); valid();
    assert.equal(cwd, later);
    const session = { id: 'new', cwd, name: 'New project chat' };
    f.state.sessions.push(session);
    return { status: 'accepted', session };
  };
  let decisions = 0;
  f.host.controls = function* (matching) {
    if (matching('independent', f.other)) yield { id: 'independent', cwd: f.other, localOnly: false,
      decisions: [{ id: 'native-request', kind: 'permission', title: 'Review', text: 'Fixture request', options: ['Allow', 'Deny'] }],
      decide: (id, option) => id === 'native-request' && option === 0 && ++decisions === 1 };
  };
  f.host.sendMobile = async () => assert.fail('Browser sends must use the browser text adapter');
  f.host.mobilePermission = async () => assert.fail('Browser cannot edit the permission preset');
  f.host.mobileModels = async () => assert.fail('Browser cannot query the Android model picker');
  f.host.projectUsage = async () => assert.fail('Browser cannot query Android project tools');
  f.host.schedules = async () => assert.fail('Browser cannot query Android schedules');
  f.host.writeSchedule = async () => assert.fail('Browser cannot write Android schedules');

  const { browser, candidate } = await f.pair(undefined, true);
  assert.equal(candidate.workspaceAccess, true);
  assert.equal(candidate.workbench, undefined);
  assert.equal((await f.request('/api/catalog', browser)).status, 401);
  assert.deepEqual((await f.request('/api/claim', { ...browser, body: {} })).value, { phase: 'pending' });
  await assert.rejects(f.manager.approve(candidate.id, [f.workspace], true, true), /invalid-scope/);
  await assert.rejects(f.manager.approveAndroidWorkspace(candidate.id), /invalid-scope/);
  await f.manager.approveBrowserWorkspace(candidate.id);
  await assert.rejects(f.manager.approveBrowserWorkspace(candidate.id), /expired/);
  const claim = await f.request('/api/claim', { ...browser, body: {} });
  assert.deepEqual(claim.value, { phase: 'ready', csrf: claim.value.csrf, canSend: true, canControl: true });
  const auth = { cookie: claim.headers['set-cookie'][0].split(';')[0], csrf: claim.value.csrf };
  assert.notEqual(auth.cookie, browser.cookie);
  assert.equal((await f.request('/api/catalog', browser)).status, 401);
  assert.equal(f.manager.snapshot().devices.find(device => device.id === candidate.id)?.workspaceAccess, true);

  const first = (await f.request('/api/catalog', auth)).value;
  assert.deepEqual(first.projects, [
    { id: first.projects[0].id, name: '', independent: true },
    { id: first.projects[1].id, name: 'Registered project', canCreate: true },
  ]);
  assert.deepEqual(first.sessions.map((item: any) => [item.name, item.projectId]),
    [['Project chat', first.projects[1].id], ['Independent chat', first.projects[0].id]]);
  registered.push({ workspace: later, name: 'Later project', canCreate: true });
  const second = (await f.request('/api/catalog', auth)).value;
  assert.deepEqual(second.projects.slice(0, 2), first.projects);
  assert.equal(second.projects[2].name, 'Later project');
  assert.equal(second.projects[2].canCreate, true);
  const project = `/api/project/${second.projects[2].id}`, independent = `/api/transcript/${first.sessions[1].id}`;
  assert.equal((await f.request(independent, auth)).status, 200);
  assert.equal((await f.request(independent, legacy)).status, 404);
  assert.deepEqual((await f.request('/api/catalog', legacy)).value.projects.map((item: any) => item.name), ['Allowed project']);

  assert.equal((await f.request(`${project}/models`, auth)).status, 403);
  assert.equal((await f.request(`${project}/usage`, auth)).status, 403);
  assert.equal((await f.request(`${independent}/permission`, { ...auth, body: {} })).status, 403);
  const message = { id: randomUUID(), message: 'Browser text' };
  assert.equal((await f.request(`${independent}/send`, { ...auth, body: { ...message, options: { permission: 'full-access' } } })).status, 400);
  assert.deepEqual((await f.request(`${independent}/send`, { ...auth, body: message })).value, { status: 'accepted' });
  assert.deepEqual(f.state.sends, [{ id: 'independent', message: message.message }]);
  const created = (await f.request(`${project}/send`, { ...auth, body: { id: randomUUID(), message: 'First message' } })).value;
  assert.equal(created.status, 'accepted');
  assert.equal(created.session.projectId, second.projects[2].id);
  const controls = (await f.request(`${independent}/controls`, auth)).value;
  const decision = { id: controls.decisions[0].id, option: 0 };
  assert.deepEqual((await f.request(`${independent}/decision`, { ...auth, body: decision })).value, { status: 'submitted' });
  assert.equal(decisions, 1);
  f.manager.revoke(candidate.id);
  assert.equal((await f.request('/api/catalog', auth)).status, 401);
  assert.equal((await f.request(`${independent}/send`, { ...auth, body: message })).status, 401);
  assert.equal((await f.request(`${independent}/decision`, { ...auth, body: decision })).status, 401);
  assert.equal((await f.request('/api/catalog', legacy)).status, 200);
});

test('new Android workspace pairing follows Desktop projects without upgrading an existing scoped device', async t => {
  const f = await fixture(t);
  const legacy = await f.authorize([f.workspace], false, false, 'android');
  let registered: WebRemoteProject[] = [];
  f.host.registeredProjects = () => registered;
  f.host.sendMobile = async (id, _cwd, message, _options, recheck, valid) => {
    try { await recheck(); valid(); } catch { return { status: 'not-ready' }; }
    f.state.sends.push({ id: id!, message });
    return { status: 'accepted' };
  };
  f.host.controls = () => [];
  let duringUsage: (() => void) | undefined;
  f.host.projectUsage = async () => { duringUsage?.(); return emptyUsageOverview(); };
  f.host.schedules = async () => ({ tasks: [], hosts: [], issues: [], entries: [] });
  f.host.writeSchedule = async () => {};
  f.host.mobileState = () => ({ ready: true, running: false, plan: false, permission: 'ask' });
  f.state.sessions = [];
  const { browser, candidate } = await f.pair('android', true);
  assert.equal(candidate.workspaceAccess, true);
  await assert.rejects(f.manager.approveBrowserWorkspace(candidate.id), /invalid-scope/);
  assert.equal((await f.request('/api/catalog', browser)).status, 401);
  assert.deepEqual((await f.request('/api/claim', { ...browser, body: {} })).value, { phase: 'pending' });
  await assert.rejects(f.manager.approve(candidate.id, [f.workspace]), /invalid-scope/);
  await f.manager.approveAndroidWorkspace(candidate.id);
  await assert.rejects(f.manager.approveAndroidWorkspace(candidate.id), /expired/);
  const claim = await f.request('/api/claim', { ...browser, body: {} });
  assert.equal(claim.value.phase, 'ready');
  for (const grant of ['canSend', 'canControl', 'canAutoApprove', 'canSchedule']) assert.equal(claim.value[grant], true, grant);
  const auth = { cookie: claim.headers['set-cookie'][0].split(';')[0], csrf: claim.value.csrf };
  const empty = (await f.request('/api/catalog', auth)).value;
  assert.deepEqual(empty, { projects: [{ id: empty.projects[0].id, name: '', independent: true, canCreate: true }],
    sessions: [], truncated: false });
  assert.equal(f.manager.snapshot().devices.find(device => device.id === candidate.id)?.workspaceAccess, true);
  assert.equal((await f.request('/api/bootstrap', legacy)).value.canSend, undefined);

  const independent = join(root, 'independent');
  f.state.sessions = [{ id: 'allowed', cwd: f.workspace, name: 'Existing Ask chat' },
    { id: 'own', cwd: f.other, name: 'Independent chat' }, { id: 'own2', cwd: independent, name: 'Second independent chat' },
    { id: 'unavailable', cwd: f.other, name: 'Archive must stay excluded' }];
  f.state.blocked.add('unavailable');
  registered = [{ workspace: f.workspace, name: 'Registered project', canCreate: true },
    ...Array.from({ length: 24 }, (_, index) => ({ workspace: join(root, `registered-${index}`), name: `Project ${index}` }))];
  const catalog = await f.request('/api/catalog', auth);
  assert.equal(catalog.status, 200);
  assert.equal(catalog.value.projects.length, 26, 'A device does not need to pick 20 or fewer projects');
  assert.equal(catalog.value.truncated, false);
  assert.doesNotMatch(catalog.text, /Archive must stay excluded/);
  assert.ok(!catalog.text.includes(f.workspace) && !catalog.text.includes(independent));
  const [group, project] = catalog.value.projects;
  assert.deepEqual(group, empty.projects[0]);
  assert.equal(project.canCreate, true);
  assert.deepEqual(catalog.value.sessions.map((item: any) => item.projectId), [project.id, group.id, group.id]);
  const otherCatalog = (await f.request('/api/catalog', legacy)).value;
  assert.deepEqual(otherCatalog.projects.map((item: any) => item.name), ['Allowed project']);
  assert.deepEqual(otherCatalog.sessions.map((item: any) => item.name), ['Existing Ask chat']);
  const existing = `/api/transcript/${catalog.value.sessions[0].id}`;
  assert.equal((await f.request(`${existing}/live`, auth)).value.permission, 'ask');
  assert.equal((await f.request(`${existing}/send`, { ...auth, body: { id: randomUUID(), message: 'No policy override',
    options: { permission: 'full-access', expectedPlan: false } } })).status, 403);
  assert.equal(f.state.sends.length, 0, 'Pairing must not dispatch or change an existing chat');
  const target = `/api/transcript/${catalog.value.sessions[1].id}`;
  assert.equal((await f.request(target, auth)).status, 200);
  assert.equal((await f.request(target, legacy)).status, 404);
  const sent = { ...auth, body: { id: randomUUID(), message: 'Continue the independent chat', options: { permission: 'ask', expectedPlan: false } } };
  const sends = await Promise.all([f.request(`${target}/send`, sent), f.request(`${target}/send`, sent)]);
  assert.ok(sends.every(result => result.status === 200 && ['pending', 'accepted'].includes(result.value.status)));
  assert.ok(sends.some(result => result.value.status === 'accepted'));
  assert.deepEqual(f.state.sends, [{ id: 'own', message: sent.body.message }]);
  assert.equal((await f.request(`/api/project/${group.id}/usage`, auth)).status, 404, 'Independent grouping is not a project tool handle');
  assert.equal((await f.request(`/api/project/${otherCatalog.projects[0].id}/usage`, auth)).status, 404);
  const usage = `/api/project/${project.id}/usage`;
  assert.equal((await f.request(usage, auth)).status, 200);
  duringUsage = () => { registered = registered.filter(item => item.workspace !== f.workspace); };
  assert.equal((await f.request(usage, auth)).status, 503, 'A removed project cannot finish an in-flight project read');
  assert.equal((await f.request(usage, auth)).status, 404);
  assert.equal((await f.request('/api/catalog', auth)).status, 200, 'Removing one project does not revoke the device');
  f.manager.revoke(candidate.id);
  assert.equal((await f.request(target, auth)).status, 401);
  assert.equal((await f.request('/api/catalog', legacy)).status, 200);
});

test('Android can create an independent chat only through its own writable workspace handle', async t => {
  const f = await fixture(t);
  f.state.sessions = [];
  const model = { provider: 'fixture', id: 'independent-model', thinkingLevel: 'low' };
  let reads = 0, creates = 0;
  f.host.mobileModels = async (id, cwd) => {
    assert.equal(id, undefined);
    assert.equal(cwd, undefined);
    reads++;
    return { models: [{ ...model, name: 'Fixture', thinkingLevels: ['low'] }], current: model };
  };
  f.host.sendMobile = async (id, cwd, message, options, recheck, valid) => {
    assert.equal(id, undefined);
    assert.equal(cwd, undefined, 'No project path is chosen by the client or listener');
    assert.deepEqual(options.model, model);
    await recheck(); valid();
    assert.equal(f.state.sendRecords.at(-1)?.status, 'pending');
    const session = { id: `independent-${++creates}`, cwd: join(root, randomUUID()), name: message };
    f.state.sessions.unshift(session);
    return { status: 'accepted', session };
  };
  const readOnly = await f.authorize([f.workspace], false, false, 'android');
  const scoped = await f.authorize([f.workspace], true, false, 'android');
  const workspacePhone = async () => {
    const { candidate, browser } = await f.pair('android', true);
    await f.manager.approveAndroidWorkspace(candidate.id);
    const claim = await f.request('/api/claim', { ...browser, body: {} });
    assert.equal(claim.status, 200);
    return { id: candidate.id, cookie: claim.headers['set-cookie'][0].split(';')[0], csrf: claim.value.csrf };
  };
  const auth = await workspacePhone(), other = await workspacePhone();
  const catalog = (await f.request('/api/catalog', auth)).value;
  const group = catalog.projects[0], path = `/api/project/${group.id}`;
  assert.equal(group.independent, true);
  assert.equal(group.canCreate, true);
  assert.equal(catalog.sessions.length, 0);
  const body = { id: randomUUID(), message: 'Independent first message', options: { permission: 'ask', expectedPlan: false } };
  for (const [device, status] of [[readOnly, 403], [scoped, 404], [other, 404]] as const)
    assert.equal((await f.request(`${path}/send`, { ...device, body })).status, status);
  assert.equal((await f.request(`${path}/models`, readOnly)).status, 403);
  assert.equal((await f.request(`${path}/models`, scoped)).status, 403);
  assert.equal((await f.request(`${path}/models`, other)).status, 404);
  const models = await f.request(`${path}/models`, auth);
  assert.equal(models.status, 200);
  assert.deepEqual(models.value.current, model);
  assert.equal(reads, 1);
  assert.equal((await f.request(`${path}/send`, { ...auth, body: { ...body, message: ' ' } })).status, 400);
  assert.equal(creates, 0);
  assert.deepEqual(f.state.sendRecords, []);

  const send = { ...auth, body: { ...body, options: { ...body.options, model } } };
  const [first, duplicate] = await Promise.all([f.request(`${path}/send`, send), f.request(`${path}/send`, send)]);
  assert.ok([first, duplicate].every(reply => reply.status === 200 && ['pending', 'accepted'].includes(reply.value.status)));
  const receipt = (await f.request(`${path}/send-status`, { ...auth, body: { id: body.id } })).value;
  assert.equal(receipt.status, 'accepted');
  assert.equal(receipt.session.projectId, group.id);
  assert.doesNotMatch(JSON.stringify(receipt), /independent-1/);
  assert.deepEqual((await f.request(`${path}/send`, send)).value, receipt);
  assert.equal((await f.request(`${path}/send`, { ...send, body: { ...send.body, message: 'Different message' } })).status, 409);
  assert.equal(creates, 1);
  assert.deepEqual((await f.request('/api/catalog', auth)).value, { ...catalog, sessions: [receipt.session] });
  assert.equal((await f.request(`/api/transcript/${receipt.session.id}`, auth)).status, 200);
  assert.equal((await f.request(`/api/transcript/${receipt.session.id}`, scoped)).status, 404);
  f.manager.revoke(auth.id);
  assert.equal((await f.request(`${path}/send-status`, { ...auth, body: { id: body.id } })).status, 401);
});

test('Host, Origin, CSRF, Fetch Metadata and fixed asset routes are all enforced', async t => {
  const f = await fixture(t), browser = await f.bootstrap();
  const code = f.manager.armPairing().pairing!.code, body = { code, name: 'Phone' };
  assert.equal((await f.request('/api/bootstrap', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await f.request('/api/bootstrap', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await f.request('/api/bootstrap', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await f.request('/api/pair', { ...browser, csrf: 'wrong', body })).status, 403);
  assert.equal((await f.request('/api/pair', { ...browser, body, headers: { Origin: '' } })).status, 403);
  assert.equal((await f.request('/api/pair', { ...browser, body, headers: { 'Content-Type': 'text/plain' } })).status, 400);
  assert.equal((await f.request('/api/pair', { ...browser, body: { ...body, execute: 'bad' } })).status, 400);
  assert.equal((await f.request('/api/pair', { ...browser, body: { ...body, androidWorkspace: 1 } })).status, 400);
  assert.equal((await f.request('/api/pair', { ...browser, body: { ...body, browserWorkspace: true } })).status, 400);
  assert.equal((await f.request('/api/pair', { ...browser, body: { ...body, client: 'android', browserWorkspace: 1 } })).status, 400);
  assert.equal((await f.request('/api/pair', { ...browser,
    body: { ...body, client: 'android', workbench: 1, androidWorkspace: 1 } })).status, 403, 'A browser code cannot request the Android grant');
  const index = await f.request('/');
  assert.equal(index.status, 200, 'ordinary GET need not include Origin');
  const clientStyle = numberFlowStyles.at(-1);
  assert.ok(clientStyle);
  const clientStyleHash = createHash('sha256').update(clientStyle).digest('base64');
  const policy = String(index.headers['content-security-policy']).split(';').map(value => value.trim());
  assert.equal(policy.find(value => value.startsWith('style-src ')), `style-src 'self' 'sha256-${clientStyleHash}'`);
  for (const path of ['/api/command', '/api/send', '/main.cjs', '/assets/../main.cjs', '/?token=x'])
    assert.equal((await f.request(path)).status, 404);
});

test('single-use code, bounded guesses and rejection cannot become authorization', async t => {
  const f = await fixture(t), browser = await f.bootstrap();
  f.manager.armPairing();
  for (let i = 0; i < 8; i++) assert.equal((await f.request('/api/pair', { ...browser, body: { code: '000000', name: 'Phone' } })).status, 403);
  assert.equal(f.manager.snapshot().pairing, undefined);
  const code = f.manager.armPairing().pairing!.code;
  const fresh = await f.bootstrap();
  assert.equal((await f.request('/api/pair', { ...fresh, body: { code, name: 'Phone' } })).status, 200);
  const candidate = f.manager.snapshot().candidates[0];
  f.manager.reject(candidate.id);
  await assert.rejects(f.manager.approve(candidate.id, [f.workspace]), /invalid-scope/);
  assert.equal((await f.request('/api/claim', { ...fresh, body: {} })).status, 403);
});

test('Android pairing is distinct, needs local approval and stays scoped and read-only', async t => {
  const f = await fixture(t), phone = await f.bootstrap();
  const base = { name: 'DFSC Android' };
  const browserCode = f.manager.armPairing().pairing!.code;
  assert.equal((await f.request('/api/pair', { ...phone, body: { ...base, code: browserCode, client: 'android' } })).status, 403);
  const androidCode = f.manager.armPairing('android').pairing!.code;
  const body = { ...base, code: androidCode };
  assert.equal((await f.request('/api/pair', { ...phone, body: { ...body, browserWorkspace: 1 } })).status, 403);
  assert.equal((await f.request('/api/pair', { ...phone, body: { ...body, client: 'android' } })).value.phase, 'pending');
  assert.equal((await f.request('/api/catalog', phone)).status, 401);
  assert.equal((await f.request('/api/claim', { ...phone, body: {} })).value.phase, 'pending');
  const candidate = f.manager.snapshot().candidates[0];
  assert.equal(candidate.client, 'android');
  await assert.rejects(f.manager.approveAndroidWorkspace(candidate.id), /invalid-scope/);
  await assert.rejects(f.manager.approve(candidate.id, [f.workspace], true), /invalid-scope/);
  await assert.rejects(f.manager.approve(candidate.id, [f.workspace], false, true), /invalid-scope/);
  await f.manager.approve(candidate.id, [f.workspace]);
  const claimed = await f.request('/api/claim', { ...phone, body: {} });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.value.phase, 'ready');
  assert.equal('canSend' in claimed.value || 'canControl' in claimed.value, false);
  const auth = { cookie: claimed.headers['set-cookie'][0].split(';')[0], csrf: claimed.value.csrf };
  assert.notEqual(auth.cookie, phone.cookie);
  const catalog = await f.request('/api/catalog', auth);
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.value.projects.map((item: any) => item.name), ['Allowed project']);
  assert.deepEqual(catalog.value.sessions.map((item: any) => item.name), ['Allowed session', 'Step Code']);
  const target = `/api/transcript/${catalog.value.sessions[0].id}`;
  assert.equal((await f.request(target, auth)).status, 200);
  for (const operation of ['/live', '/tasks', '/changes', '/controls'])
    assert.equal((await f.request(target + operation, auth)).status, 403, operation);
  assert.equal((await f.request(target + '/send', { ...auth, body: {} })).status, 403);
  assert.equal((await f.request('/api/activity', auth)).status, 200);
  f.manager.revoke(candidate.id);
  assert.equal((await f.request('/api/activity', auth)).status, 401);
  assert.equal((await f.request(target, auth)).status, 401);
});

test('Android agent activity counts current work and registered background work without exporting child records', () => {
  const messages: Message[] = [
    { role: 'user', content: 'Earlier turn' },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'old-call', name: 'subagent', arguments: {} }] },
    { role: 'toolResult', toolCallId: 'old-call', toolName: 'subagent', content: 'PRIVATE OUTPUT', details: {
      agentId: 'background-private', status: 'running', results: [{ agent: 'Private label', task: 'Private task', status: 'running' }],
    } },
    { role: 'user', content: 'Current turn' },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'workflow-call', name: 'workflow', arguments: {} }] },
    { role: 'toolResult', toolCallId: 'workflow-call', toolName: 'workflow', content: '', details: {
      schemaVersion: 1, runId: 'wf_private', status: 'partial_failed',
      agents: [{ id: 'a', label: 'Private', task: 'Private', status: 'cached' },
        { id: 'b', label: 'Private', task: 'Private', status: 'failed' }],
    } },
  ];
  assert.deepEqual(webTaskAgentActivity(messages, false, { status: 'known', lanes: [{ id: 'background-private', status: 'running' }] }), [
    { kind: 'subagent', counts: { running: 1 } }, { kind: 'workflow', counts: { cached: 1, failed: 1 } },
  ]);
  assert.deepEqual(webTaskAgentActivity(messages, false, { status: 'known', lanes: [] }), [
    { kind: 'workflow', counts: { cached: 1, failed: 1 } },
  ]);
});

test('agent counts are returned only for a scoped Android workbench request', async t => {
  const f = await fixture(t);
  let reads = 0;
  f.host.tasks = async (id, cwd, _signal, includeAgentActivity) => {
    assert.equal(id, 'allowed');
    assert.equal(cwd, f.workspace);
    reads++;
    return { tasks: [], history: [], truncated: false, outcome: 'running',
      ...(includeAgentActivity ? { agents: [{ kind: 'subagent', counts: { running: 1 } }] } : {}) };
  };
  const web = await f.authorize();
  const android = await f.authorize([f.workspace], false, false, 'android');
  const outside = await f.authorize([f.other]);
  const catalog = await f.request('/api/catalog', android);
  const target = `/api/transcript/${catalog.value.sessions.find((item: { name: string }) => item.name === 'Allowed session').id}/tasks`;
  assert.equal((await f.request(target, outside)).status, 404);
  assert.equal((await f.request(target, web)).value.agents, undefined);
  assert.deepEqual((await f.request(target, android)).value.agents, [{ kind: 'subagent', counts: { running: 1 } }]);
  f.manager.revoke(android.id);
  assert.equal((await f.request(target, android)).status, 401);
  assert.equal(reads, 2);
});

test('Android workbench isolates grants, binds receipts to compose options and revokes read and write together', async t => {
  const f = await fixture(t);
  let dispatches = 0, stopped = 0;
  let permission: 'ask' | 'approve-for-me' = 'ask';
  f.host.mobileState = () => ({ ready: true, running: false, plan: false, permission });
  f.host.sendMobile = async (id, cwd, message, options, recheck, valid) => {
    assert.equal(id, 'allowed');
    assert.equal(cwd, f.workspace);
    assert.equal(options.permission, permission);
    await f.state.beforeDispatch?.();
    await recheck(); valid();
    assert.equal(f.state.sendRecords.at(-1)?.status, 'pending');
    f.state.sends.push({ id, message });
    dispatches++;
    return { status: 'accepted' };
  };
  f.host.controls = function* (matching) {
    if (matching('allowed', f.workspace)) yield { id: 'allowed', cwd: f.workspace, stop: 'turn',
      localOnly: false, decisions: [], decide: () => false, interrupt: async () => { stopped++; return true; } };
  };
  const { candidate, browser } = await f.pair('android');
  await assert.rejects(f.manager.approve(candidate.id, [f.workspace], false, true, true), /invalid-scope/);
  await f.manager.approve(candidate.id, [f.workspace], false, true);
  const claim = await f.request('/api/claim', { ...browser, body: {} });
  assert.equal(claim.value.workbench, 1);
  assert.equal(claim.value.canSend, undefined);
  assert.equal(claim.value.canControl, true);
  const control = { cookie: claim.headers['set-cookie'][0].split(';')[0], csrf: claim.value.csrf };
  const entries = (await f.request('/api/catalog', control)).value.sessions;
  const target = `/api/transcript/${entries.find((item: { name: string }) => item.name === 'Allowed session').id}`;
  const state = (await f.request(target + '/live', control)).value;
  assert.equal(state.ready, false);
  assert.equal((await f.request(target + '/send', { ...control, body: {} })).status, 403);
  assert.equal((await f.request(target + '/interrupt', { ...control, body: { id: state.controls.stop } })).status, 200);
  assert.equal(stopped, 1);
  f.manager.revoke(candidate.id);

  const ask = await f.authorize([f.workspace], true, false, 'android');
  const auto = await f.authorize([f.workspace], true, false, 'android', true);
  assert.equal(ask.claim.canControl, undefined);
  assert.equal(auto.claim.canAutoApprove, true);
  const inspector = await f.authorize([f.other]);
  const hidden = (await f.request('/api/catalog', inspector)).value.sessions[0];
  assert.equal((await f.request(`/api/transcript/${hidden.id}/live`, auto)).status, 404);
  const id = '430270f0-30a7-4669-af25-6cd276ef9f27';
  const options = { permission: 'approve-for-me', expectedPlan: false, quotes: [{ role: 'assistant', text: 'Referenced' }] };
  const body = { id, message: 'A remote followup', options };
  assert.equal((await f.request(`/api/transcript/${hidden.id}/send`, { ...auto, body })).status, 404);
  permission = 'approve-for-me';
  assert.equal((await f.request(target + '/live', ask)).value.ready, false);
  assert.equal((await f.request(target + '/live', auto)).value.ready, true);
  assert.equal((await f.request(target + '/send', { ...ask, body })).status, 403);
  assert.equal(f.state.sendRecords.length, 0);
  let reached!: () => void, release!: () => void;
  const reachedRuntime = new Promise<void>(resolve => { reached = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  f.state.beforeDispatch = async () => { reached(); await hold; };
  const send = f.request(target + '/send', { ...auto, body });
  try {
    await Promise.race([reachedRuntime, send.then(result => assert.fail(`Expected held dispatch, got ${result.status}`))]);
    assert.deepEqual((await f.request(target + '/send-status', { ...auto, body: { id } })).value, { status: 'pending' });
    const changed = { ...body, options: { ...options, mode: 'plan' } };
    assert.equal((await f.request(target + '/send', { ...auto, body: changed })).status, 409);
  } finally {
    release();
  }
  assert.deepEqual((await send).value, { status: 'accepted' });
  assert.deepEqual((await f.request(target + '/send-status', { ...auto, body: { id } })).value, { status: 'accepted' });
  const reordered = { quotes: [{ text: 'Referenced', role: 'assistant' }], expectedPlan: false, permission: 'approve-for-me' };
  assert.deepEqual((await f.request(target + '/send', { ...auto, body: { ...body, options: reordered } })).value, { status: 'accepted' });
  assert.equal(dispatches, 1);
  f.manager.revoke(auto.id);
  assert.equal((await f.request(target + '/live', auto)).status, 401);
  assert.equal((await f.request(target + '/send-status', { ...auto, body: { id } })).status, 401);
  assert.equal((await f.request(target + '/send', { ...auto, body })).status, 401);
});

test('Android workspace permission edits are explicit, scoped and independent of sending', async t => {
  const f = await fixture(t);
  let preset: PermissionPreset = 'ask';
  let permissionCalls = 0, dispatches = 0;
  let confirmLease: AbortSignal | undefined;
  f.host.mobileState = () => ({ permission: preset, permissionReady: true, ready: true, running: false, plan: false });
  f.host.mobilePermission = async (_id, _cwd, expected, next, recheck, valid, consent) => {
    if (expected !== preset) return 'not-ready';
    permissionCalls++;
    if (next === 'full-access') {
      confirmLease = consent.signal;
      if (await consent.prompt(120000, consent.signal) === 'cancel') return 'cancelled';
    }
    await recheck(); valid();
    preset = next;
    return 'applied';
  };
  f.host.sendMobile = async (_id, _cwd, _message, options, recheck, valid) => {
    if (options.permission !== preset) return { status: 'not-ready' };
    await recheck(); valid(); dispatches++;
    return { status: 'accepted' };
  };
  const phone = async () => {
    const { candidate, browser } = await f.pair('android', true);
    await f.manager.approveAndroidWorkspace(candidate.id);
    const claim = await f.request('/api/claim', { ...browser, body: {} });
    assert.equal(claim.value.permissionPicker, 1);
    return { cookie: claim.headers['set-cookie'][0].split(';')[0], csrf: claim.value.csrf, device: candidate.id };
  };
  const android = await phone(), otherPhone = await phone();
  const scoped = await f.authorize([f.workspace], true, false, 'android', true);
  const browser = await f.authorize();
  const catalog = (await f.request('/api/catalog', android)).value;
  const path = `/api/transcript/${catalog.sessions[0].id}`;
  const other = `/api/transcript/${catalog.sessions[1].id}`;
  const edit = (expected: PermissionPreset, preset: PermissionPreset, auth: Pick<typeof android, 'cookie' | 'csrf'> = android, id = randomUUID()) =>
    f.request(`${path}/permission`, { ...auth, body: { id, expected, preset } });
  const answer = (body: object, auth = android, target = path) => f.request(`${target}/permission-answer`, { ...auth, body });
  const awaitResult = async (id: string, status: string) => {
    for (let attempt = 0; attempt < 30; attempt++) {
      const result = await f.request(`${path}/permission-status`, { ...android, body: { id } });
      if (result.value?.status === status) return result.value;
      await pause(25);
    }
    assert.fail(`Permission edit did not reach ${status}`);
  };
  assert.equal(scoped.claim.permissionPicker, undefined);
  assert.equal((await edit('ask', 'full-access', scoped)).status, 403);
  assert.equal((await edit('ask', 'full-access', browser)).status, 403);
  assert.equal((await edit('ask', 'full-access', { ...android, csrf: 'invalid' })).status, 403);
  assert.equal(permissionCalls, 0);
  assert.deepEqual((await edit('ask', 'approve-for-me')).value, { status: 'applied' });
  assert.deepEqual((await edit('ask', 'full-access')).value, { status: 'not-ready' }, 'stale permission does not start a switch');
  const id = randomUUID(), full = await edit('approve-for-me', 'full-access', android, id);
  assert.equal(full.value.status, 'pending');
  const { token } = full.value.confirmation;
  assert.match(token, /^[\w-]{43}$/u);
  assert.equal((await edit('approve-for-me', 'full-access', android, id)).value.confirmation.token, token);
  assert.equal((await edit('approve-for-me', 'ask', android, id)).status, 409);
  assert.equal((await answer({ id, token, choice: 'remember' }, otherPhone)).status, 409);
  assert.equal((await answer({ id, token, choice: 'remember' }, android, other)).status, 409);
  assert.equal((await answer({ id, choice: 'session' })).status, 400);
  assert.equal((await answer({ id, token, choice: 'cancel' })).status, 200);
  await awaitResult(id, 'cancelled');
  assert.equal(preset, 'approve-for-me');
  assert.equal((await answer({ id, token, choice: 'session' })).status, 409);

  const confirmedId = randomUUID();
  const confirmed = (await edit('approve-for-me', 'full-access', android, confirmedId)).value.confirmation.token;
  assert.equal((await answer({ id: confirmedId, token: confirmed, choice: 'session' })).status, 200);
  await awaitResult(confirmedId, 'applied');
  assert.equal((await f.request(`${path}/live`, android)).value.ready, true);
  assert.equal((await f.request(`${path}/live`, scoped)).value.ready, false);
  const send = (permission: PermissionPreset) => f.request(`${path}/send`, { ...android,
    body: { id: randomUUID(), message: 'Existing session message', options: { permission, expectedPlan: false } } });
  assert.equal((await send('ask')).value.status, 'not-ready');
  assert.equal((await send('full-access')).value.status, 'accepted');
  assert.equal(dispatches, 1);
  assert.equal((await edit('full-access', 'ask')).value.status, 'applied');
  const revokeId = randomUUID(), revokePrompt = (await edit('ask', 'full-access', android, revokeId)).value.confirmation;
  f.manager.revoke(android.device);
  assert.ok(confirmLease?.aborted);
  assert.equal((await answer({ id: revokeId, token: revokePrompt.token, choice: 'session' })).status, 401);
  assert.equal(preset, 'ask');
});

test('Android Full Access first-send consent is bound to an idempotent receipt and cancels on revocation', async t => {
  const f = await fixture(t);
  f.state.projects.forEach(project => { project.canCreate = true; });
  f.host.mobilePermission = async () => 'not-ready';
  let sends = 0, prepares = 0;
  let finished: Promise<void> | undefined;
  f.host.sendMobile = async (session, _cwd, _message, options, recheck, valid, consent) => {
    assert.equal(session, undefined);
    assert.equal(options.permission, 'full-access');
    assert.ok(consent);
    prepares++;
    let done!: () => void;
    finished = new Promise(resolve => { done = resolve; });
    try {
      if (await consent.prompt(120000, consent.signal) === 'cancel') return { status: 'cancelled' };
      await recheck(); valid(); sends++;
      return { status: 'accepted' };
    } finally { done(); }
  };
  const { candidate, browser } = await f.pair('android', true);
  await f.manager.approveAndroidWorkspace(candidate.id);
  const claim = await f.request('/api/claim', { ...browser, body: {} });
  const android = { cookie: claim.headers['set-cookie'][0].split(';')[0], csrf: claim.value.csrf };
  const [, project, other] = (await f.request('/api/catalog', android)).value.projects as { id: string }[];
  const path = `/api/project/${project.id}`;
  const body = { id: randomUUID(), message: 'First message', options: { permission: 'full-access', expectedPlan: false } };
  const send = (input = body) => f.request(`${path}/send`, { ...android, body: input });
  const receipt = () => f.request(`${path}/send-status`, { ...android, body: { id: body.id } });
  const answer = (id: string, token: string, choice: string, pathOverride = path) =>
    f.request(`${pathOverride}/send-permission`, { ...android, body: { id, token, choice } });
  const pending = (await send()).value;
  assert.equal(pending.status, 'pending');
  const { token } = pending.confirmation;
  assert.equal((await receipt()).value.confirmation.token, token);
  assert.equal((await send()).value.confirmation.token, token);
  assert.equal((await send({ ...body, message: 'Changed' })).status, 409);
  assert.equal((await answer(body.id, token, 'session', `/api/project/${other.id}`)).status, 409);
  assert.equal(sends, 0);
  assert.equal((await answer(body.id, token, 'session')).status, 200);
  await finished;
  let latest;
  for (let attempt = 0; attempt < 30; attempt++) {
    latest = (await receipt()).value;
    if (latest.status !== 'pending') break;
    await pause(25);
  }
  assert.deepEqual(latest, { status: 'accepted' });
  assert.deepEqual((await send()).value, { status: 'accepted' });
  assert.equal((await answer(body.id, token, 'session')).status, 409);
  assert.equal(sends, 1); assert.equal(prepares, 1);
  const nextId = randomUUID();
  const next = (await send({ ...body, id: nextId })).value;
  f.manager.revoke(candidate.id);
  await finished;
  assert.equal((await answer(nextId, next.confirmation.token, 'remember')).status, 401);
  assert.equal(sends, 1); assert.equal(prepares, 2);
});

test('only writable Android workspaces can transcribe audio, without dispatching a prompt', async t => {
  const f = await fixture(t);
  const { pcmWav } = await import('../src/speech-audio');
  const audio = Buffer.from(pcmWav(new Float32Array(60 * 16000))).toString('base64');
  let calls = 0;
  f.host.sendMobile = async () => assert.fail('unexpected dispatch');
  f.host.mobileSpeech = async (bytes, signal, current) => {
    assert.ok(current() && !signal.aborted);
    assert.equal(Buffer.from(bytes).toString('base64'), audio);
    calls++;
    return 'insert at caret';
  };
  const endpoint = '/api/speech/transcribe';
  const probe = { audio: 'AA==' };
  assert.equal((await f.request(endpoint, { body: probe })).status, 401);
  for (const device of [await f.authorize([f.workspace], false, false, 'android'),
    await f.authorize([f.workspace], true, false, 'android'), await f.authorize([f.workspace], true)]) {
    assert.equal(device.claim.dictation, undefined);
    assert.equal((await f.request(endpoint, { ...device, body: probe })).status, 403);
  }
  const { candidate, browser } = await f.pair('android', true);
  await f.manager.approveAndroidWorkspace(candidate.id);
  const claim = await f.request('/api/claim', { ...browser, body: {} });
  assert.equal(claim.value.dictation, 1);
  const auth = { cookie: claim.headers['set-cookie'][0].split(';')[0], csrf: claim.value.csrf };
  assert.equal((await f.request('/api/bootstrap', auth)).value.dictation, 1);
  assert.equal((await f.request(endpoint, { ...auth, csrf: 'bad', body: probe })).status, 403);
  assert.equal((await f.request(endpoint, { ...auth, body: { audio: '%' } })).status, 400);
  assert.equal((await f.request(endpoint, { ...auth, body: { audio: audio + 'AAAA' } })).status, 400);
  assert.deepEqual((await f.request(endpoint, { ...auth, body: { audio } })).value, { text: 'insert at caret' });
  assert.equal(calls, 1);
  assert.deepEqual(f.state.sendRecords, []);
});

test('Android model reads and per-turn choices require workspace authority and keep catalog data private', async t => {
  const f = await fixture(t);
  f.state.projects[0].canCreate = true;
  f.host.createText = async () => assert.fail('Desktop browser must not dispatch model options');
  const model = { provider: 'fixture', id: 'model-b', name: 'Model B', thinkingLevels: ['low', 'high'],
    baseUrl: 'https://private-endpoint.invalid', apiKey: 'private-key' };
  const service = { ...model, id: 'service-default', thinkingServiceDefault: true, thinkingLevels: [] };
  const choice = { provider: model.provider, id: model.id, thinkingLevel: 'high' };
  const reads: (string | undefined)[] = [];
  f.host.mobileModels = async (id, cwd) => {
    assert.equal(cwd, f.workspace);
    reads.push(id);
    return { models: [model, model, service], current: { ...model, ...choice } };
  };
  f.host.mobileState = () => ({ ready: true, running: false, plan: false, permission: 'ask', model: { ...model, ...choice } });
  f.host.sendMobile = async (id, cwd, message, options, recheck, valid) => {
    await recheck(); valid();
    assert.equal(cwd, f.workspace);
    if (!options.model || !mobileModelSelection([model, service], options.model)) return { status: 'model-unavailable' };
    f.state.sends.push({ id: id ?? 'new', message });
    return { status: 'accepted' };
  };
  const write = (model: object = choice, id = randomUUID()) => ({
    id, message: 'Model test', options: { permission: 'ask', expectedPlan: false, model },
  });
  const paths = async (auth: { cookie: string; csrf: string }) => {
    const { projects, sessions } = (await f.request('/api/catalog', auth)).value;
    return { project: `/api/project/${projects.find((item: any) => item.name === 'Allowed project').id}`,
      session: `/api/transcript/${sessions.find((item: any) => item.name === 'Allowed session').id}` };
  };
  const readonly = await f.authorize([f.workspace], false, false, 'android');
  const legacy = await f.authorize([f.workspace], true, false, 'android');
  const browser = await f.authorize([f.workspace], true);
  for (const device of [readonly, legacy, browser]) {
    const own = await paths(device);
    assert.equal(device.claim.modelPicker, undefined);
    for (const path of [own.project, own.session]) {
      assert.equal((await f.request(`${path}/models`, device)).status, 403);
      assert.equal((await f.request(`${path}/send`, { ...device, body: write() })).status, device === browser ? 400 : 403);
    }
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(f.state.sendRecords, []);

  const { candidate, browser: pairing } = await f.pair('android', true);
  const preClaim = await f.request('/api/claim', { ...pairing, body: {} });
  assert.equal(preClaim.value.phase, 'pending');
  assert.equal(preClaim.value.modelPicker, undefined);
  await f.manager.approveAndroidWorkspace(candidate.id);
  const claim = await f.request('/api/claim', { ...pairing, body: {} });
  assert.equal(claim.value.modelPicker, 1);
  const auth = { cookie: claim.headers['set-cookie'][0].split(';')[0], csrf: claim.value.csrf };
  const own = await paths(auth);
  assert.equal((await f.request(`${own.project}/models`)).status, 401);
  assert.equal((await f.request(`${(await paths(browser)).project}/models`, auth)).status, 404);
  for (const path of [own.project, own.session]) {
    const catalog = await f.request(`${path}/models`, auth);
    assert.equal(catalog.status, 200);
    assert.doesNotMatch(catalog.text, /baseUrl|apiKey|private-endpoint|private-key/);
    assert.deepEqual(catalog.value.current, choice);
    assert.deepEqual(catalog.value.models.map(({ id, thinkingLevels }: any) => [id, thinkingLevels]),
      [['model-b', ['low', 'high']], ['service-default', []]]);
  }
  assert.deepEqual(reads, [undefined, 'allowed']);
  assert.deepEqual((await f.request(`${own.session}/live`, auth)).value.model, choice);
  for (const unavailable of [{ ...choice, id: 'missing' }, { ...choice, thinkingLevel: 'xhigh' }, { ...choice, id: service.id }]) {
    const body = write(unavailable);
    const send = await f.request(`${own.session}/send`, { ...auth, body });
    assert.deepEqual(send.value, { status: 'model-unavailable' });
    assert.deepEqual((await f.request(`${own.session}/send-status`, { ...auth, body: { id: body.id } })).value, send.value);
  }
  assert.deepEqual(f.state.sends, []);
  const body = write();
  const send = { ...auth, body };
  assert.deepEqual((await f.request(`${own.session}/send`, send)).value, { status: 'accepted' });
  assert.deepEqual((await f.request(`${own.session}/send`, send)).value, { status: 'accepted' });
  assert.equal((await f.request(`${own.session}/send`, { ...auth, body: write({ ...choice, thinkingLevel: 'low' }, body.id) })).status, 409);
  assert.equal((await f.request(`${own.session}/send`, { ...auth, body: write({ ...choice, id: 'other' }, body.id) })).status, 409);
  assert.equal(f.state.sends.length, 1);
  f.manager.revoke(candidate.id);
  assert.equal((await f.request(`${own.project}/models`, auth)).status, 401);
  assert.equal((await f.request(`${own.session}/send`, send)).status, 401);
});

test('authorization and external ownership are rechecked after an asynchronous catalog read', async t => {
  const f = await fixture(t), auth = await f.authorize();
  let release!: () => void;
  f.state.pause = new Promise<void>(resolve => { release = resolve; });
  const pending = f.request('/api/catalog', auth);
  while (f.state.reads === 0) await new Promise(resolve => setImmediate(resolve));
  f.state.blocked.add('allowed'); release();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.value.sessions.map((s: any) => s.name), ['Step Code']);
  let again!: () => void;
  f.state.clock += 3001;
  f.state.pause = new Promise<void>(resolve => { again = resolve; });
  const revoked = f.request('/api/catalog', auth);
  while (f.state.reads < 2) await new Promise(resolve => setImmediate(resolve));
  const result = revoked.then(value => value, () => undefined);
  f.manager.revoke(auth.id); again();
  assert.equal(await result, undefined, 'revocation closes an in-flight response socket');
});

test('rejecting an approved request also revokes an identity already claimed in the race', async t => {
  const f = await fixture(t), auth = await f.authorize();
  f.manager.reject(auth.id); f.manager.reject(auth.id);
  assert.equal(f.manager.snapshot().devices.length, 0);
  assert.equal((await f.request('/api/catalog', auth)).status, 401);
});

test('a transient metadata failure is not a device revocation', async t => {
  const f = await fixture(t), auth = await f.authorize();
  f.state.failure = new Error('private backend diagnostic');
  const failed = await f.request('/api/catalog', auth);
  assert.equal(failed.status, 503);
  assert.equal(failed.text.includes('private backend'), false);
  assert.equal(f.manager.snapshot().devices.length, 1);
  f.state.failure = undefined; f.state.clock += 3001;
  assert.equal((await f.request('/api/catalog', auth)).status, 200);
});

test('catalog lookups are shared and deadline failures cannot spawn concurrent physical reads', async t => {
  const f = await fixture(t), auth = await f.authorize();
  let release!: () => void;
  f.state.pause = new Promise<void>(resolve => { release = resolve; });
  const requests = [f.request('/api/catalog', auth), f.request('/api/catalog', auth)];
  const responses = await Promise.all(requests);
  assert.deepEqual(responses.map(response => response.status), [503, 503]);
  assert.equal(f.state.reads, 1);
  assert.equal(f.state.signals[0].aborted, true);
  f.state.clock += 3001;
  assert.equal((await f.request('/api/catalog', auth)).status, 503);
  assert.equal(f.state.reads, 1, 'a Host ignoring cancellation still owns the only lookup slot');
  release(); await new Promise(resolve => setImmediate(resolve));
  f.state.pause = undefined;
  assert.equal((await f.request('/api/catalog', auth)).status, 200);
  assert.equal(f.state.reads, 2);
});

test('one unpaired source cannot exhaust the global preauthorization slots', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 4; i++) assert.equal((await f.request('/api/bootstrap')).status, 200);
  assert.equal((await f.request('/api/bootstrap')).status, 429);
  f.state.source = '10.64.0.4';
  assert.equal((await f.request('/api/bootstrap')).status, 200);
});

test('startup rechecks the interface after asynchronous asset loading', async t => {
  const f = await fixture(t, false);
  let release!: () => void;
  f.state.assetPause = new Promise<void>(resolve => { release = resolve; });
  const starting = f.manager.start(f.state.networks[0].id, f.state.networks[0].signature);
  while (!f.state.assetReads) await new Promise(resolve => setImmediate(resolve));
  f.state.networks = [{ ...f.state.networks[0], signature: 'public-b' }];
  release();
  await assert.rejects(starting, /network-changed/);
  assert.equal(f.manager.snapshot().status, 'off');
  assert.equal(f.manager.snapshot().url, undefined);
});

test('stop during native listen initialization rejects the old start instead of leaving it pending', { timeout: 2000 }, async t => {
  const f = await fixture(t, false);
  const original = Server.prototype.listen;
  let stopped: ReturnType<WebRemoteServer['stop']> | undefined;
  t.mock.method(Server.prototype, 'listen', function(this: Server, options: any, ready: () => void) {
    const result = original.call(this, options, ready);
    stopped = f.manager.stop();
    return result;
  });
  await assert.rejects(f.manager.start(f.state.networks[0].id, f.state.networks[0].signature), /web-remote:unavailable/);
  await stopped;
  assert.equal(f.manager.snapshot().status, 'off');
  assert.equal(f.manager.snapshot().url, undefined);
});

test('stop closes raw connections that have not completed a TLS handshake', { timeout: 2000 }, async t => {
  const f = await fixture(t);
  assert.ok(f.server);
  const accepted = once(f.server, 'connection');
  const socket = connect(f.port, '127.0.0.1');
  t.after(() => socket.destroy());
  const errors: (string | undefined)[] = [];
  socket.on('error', (error: NodeJS.ErrnoException) => errors.push(error.code));
  // events.once would reject on the reset before observing the required close.
  const closed = new Promise<boolean>(resolve => socket.once('close', resolve));
  await Promise.all([accepted, once(socket, 'connect')]);
  assert.deepEqual(errors, []);
  assert.equal(socket.destroyed, false);
  await f.manager.stop();
  assert.deepEqual(errors, await closed ? ['ECONNRESET'] : []);
  assert.equal(socket.destroyed, true);
});

test('removing or replacing a granted project invalidates its directory identity', async t => {
  const f = await fixture(t), auth = await f.authorize();
  await rename(f.workspace, join(f.other, 'old'));
  await mkdir(f.workspace);
  const response = await f.request('/api/catalog', auth).catch(() => undefined);
  assert.ok(!response || response.status === 401);
  assert.equal(f.manager.snapshot().devices.length, 0);
});

test('network profile change and stop invalidate every credential without reconnect replay', async t => {
  const f = await fixture(t), auth = await f.authorize();
  f.state.networks = [{ ...f.state.networks[0], signature: 'public-b' }];
  const response = await f.request('/api/catalog', auth).catch(() => undefined);
  assert.ok(!response || response.status !== 200);
  assert.equal(f.manager.snapshot().status, 'off');
  assert.equal(f.manager.snapshot().devices.length, 0);
  f.state.networks[0].signature = 'private-a';
  await f.manager.start(f.state.networks[0].id, f.state.networks[0].signature);
  assert.equal(f.manager.snapshot().devices.length, 0);
  await f.manager.stop(); await f.manager.stop();
  assert.equal(f.manager.snapshot().status, 'off');
});
