import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { defaultRuntimeBaseline, readRuntimeBaseline, residentRuntimeBaseline } from './runtime-baseline.mjs';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';
import { latestPhoneInput, phoneModel, phoneNote, phoneReasoningModels, replyPhoneScenario } from './web-remote-phone-scenarios.mjs';

const [requestedHost, ip, certificateHost, certPath, keyPath] = process.argv.slice(2);
// Use "-" instead of a DNS name to reuse a certificate for the selected WLAN IP.
const reuseIpCertificate = certificateHost === '-';
const hostname = reuseIpCertificate ? undefined : certificateHost;
const shutdownAfterMinutes = Number(process.env.DESKTOP_WEB_REMOTE_PHONE_MINUTES ?? 45);
const android = process.env.DESKTOP_WEB_REMOTE_PHONE_ANDROID === '1';
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.ok(Number.isInteger(shutdownAfterMinutes) && shutdownAfterMinutes >= 1 && shutdownAfterMinutes <= 240,
  'DESKTOP_WEB_REMOTE_PHONE_MINUTES must be a whole number from 1 to 240');
assert.ok(requestedHost && isAbsolute(requestedHost) && isIPv4(ip), 'Pass the isolated host and verified WLAN IPv4');
assert.ok(!android || !certificateHost && !certPath && !keyPath, 'The Android fixture uses automatic Desktop certificate provisioning');
if (certificateHost) assert.ok(certPath && keyPath && isAbsolute(certPath) && isAbsolute(keyPath));
const host = await realpath(requestedHost);
assert.notEqual(host, await realpath('.'), 'Refusing the shared Desktop runtime');
const runtime = join(host, 'runtime');
assert.equal(await realpath(runtime), runtime, 'The host needs its own staged runtime, not a runtime junction');
const requestedElectron = process.env.DESKTOP_TEST_ELECTRON;
assert.ok(!requestedElectron || isAbsolute(requestedElectron), 'DESKTOP_TEST_ELECTRON must be an absolute path');
const executablePath = requestedElectron ? await realpath(requestedElectron) : undefined;
assert.ok(!executablePath || basename(executablePath).toLowerCase() === 'electron.exe',
  'The fixture needs the source Electron binary, not an installed app');
const { name: baseline, manifest: pin } = await readRuntimeBaseline();
const useResident = baseline === residentRuntimeBaseline;
assert.ok(useResident || baseline === defaultRuntimeBaseline, `Choose ${defaultRuntimeBaseline} or ${residentRuntimeBaseline} for LAN acceptance`);
const platformPin = pin.platforms?.win32;
const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
const sha256 = async file => createHash('sha256').update(await readFile(file)).digest('hex');
assert.equal(manifest.commit, pin.commit);
assert.equal(manifest.platform, 'win32');
assert.equal(manifest.arch, 'x64');
assert.deepEqual(manifest.patches, [...pin.patchIds, ...(platformPin?.patchIds ?? [])]);
assert.deepEqual(manifest.patchedSourceHashes, { ...pin.patchedSources, ...platformPin?.patchedSources });
assert.equal(await sha256(join(runtime, 'node/node.exe')), manifest.nodeSha256);
if (useResident) assert.equal(await sha256(join(runtime, 'windows-resident-job.exe')), manifest.windowsResidentJobSha256);
for (const name of ['admin.mjs', 'usage-overview.mjs', 'usage-ledger.cjs', 'usage-ledger-overview.mjs'])
  assert.equal(await sha256(join(runtime, name)), await sha256(join('electron', name)), `Restage the current ${name}`);
const profile = await realpath(await mkdtemp(join(host, 'lan-phone-test-')));
const workspaces = (android ? ['Phone test - first project', 'Phone test - second project']
  : ['Phone test - allowed', 'Phone test - second project']).map(name => join(profile, name));
const root = join(profile, 'step-runtime'), certs = join(profile, 'desktop-only'), transfer = join(profile, 'phone-transfer');
const sessions = join(root, 'sessions');
await Promise.all([mkdir(sessions, { recursive: true }), ...workspaces.map(path => mkdir(path))]);
await writeFile(join(workspaces[0], phoneNote.path), phoneNote.before);
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'zh', workspaces, workspace: workspaces[0] }));
await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\ndefaultThinkingLevel = "low"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
for (const [i, cwd] of workspaces.entries()) {
  const timestamp = new Date().toISOString(), id = `lan-phone-fixture-${i}`;
  const turns = Array.from({ length: i === 0 ? 12 : 1 }, (_, turn) => [
    { role: 'user', text: i === 0 ? `第 ${turn + 1} 轮：这一步要确认什么？` : '第二个项目的测试正文。' },
    { role: 'assistant', text: i === 0
      ? `第 ${turn + 1} 轮：这是保存的测试回复。\n\n- **只读正文**\n- 翻页不会启动新的任务。`
      : '配对完成后，切到这个项目无需再次授权。' },
  ]).flat();
  const messages = [
    { type: 'session', version: 3, id, cwd, timestamp },
    ...turns.map(({ role, text }, index) => ({ type: 'message', id: `m${index}`, parentId: index ? `m${index - 1}` : null,
      timestamp, message: { role, content: [{ type: 'text', text }], timestamp: Date.parse(timestamp),
        // The pinned runtime reads usage from saved assistant turns when continuing the chat.
        ...(role === 'assistant' ? { api: 'openai-completions', provider: 'fixture', model: phoneModel.id, stopReason: 'stop',
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } : {}),
      } })),
    { type: 'session_info', id: 'title', parentId: `m${turns.length - 1}`, timestamp,
      name: i === 0 ? android ? 'First test chat' : 'Via test session' : 'Second test chat' },
  ];
  await writeFile(join(sessions, `${id}.jsonl`), messages.map(value => JSON.stringify(value)).join('\n') + '\n');
}
{
  const id = 'lan-phone-fixture-independent', cwd = join(profile, 'workspaces', 'independent', '264f08f3-1ae2-4bfd-b6b2-f41a9e536493');
  const timestamp = new Date().toISOString();
  await mkdir(cwd, { recursive: true });
  await writeFile(join(sessions, `${id}.jsonl`), [
    { type: 'session', version: 3, id, cwd, timestamp },
    { type: 'message', id: 'm1', parentId: null, timestamp,
      message: { role: 'user', content: [{ type: 'text', text: '这是不属于任何项目的独立会话。' }], timestamp: Date.parse(timestamp) } },
    { type: 'session_info', id: 'title', parentId: 'm1', timestamp, name: 'Independent test chat' },
  ].map(value => JSON.stringify(value)).join('\n') + '\n');
}

const ca = join(certs, 'test-ca.pem'), caKey = join(certs, 'test-ca.key');
const leaf = join(certs, 'server.crt'), key = join(certs, 'server.key'), csr = join(certs, 'server.csr');
const publicCA = join(transfer, 'DFSC-LAN-Test-CA.cer');
const caName = `DFSC LAN Test ${randomBytes(4).toString('hex')}`;
const ssl = args => promisify(execFile)(process.env.DESKTOP_TEST_OPENSSL || 'C:/Program Files/Git/usr/bin/openssl.exe',
  args, { timeout: 15000, windowsHide: true });
if (!android && !certificateHost) {
  await Promise.all([mkdir(certs), mkdir(transfer)]);
  await ssl(['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-keyout', caKey, '-out', ca, '-days', '1', '-subj', `/CN=${caName}`,
    '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
  await ssl(['req', '-new', '-newkey', 'rsa:2048', '-noenc', '-keyout', key, '-out', csr, '-subj', '/CN=DFSC LAN phone acceptance',
    '-addext', `subjectAltName=IP:${ip}`, '-addext', 'basicConstraints=critical,CA:FALSE',
    '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment', '-addext', 'extendedKeyUsage=serverAuth']);
  await ssl(['x509', '-req', '-in', csr, '-CA', ca, '-CAkey', caKey, '-copy_extensions', 'copy', '-out', leaf, '-days', '1']);
  await rm(caKey);
  await ssl(['verify', '-CAfile', ca, '-purpose', 'sslserver', '-verify_ip', ip, leaf]);
  await ssl(['x509', '-in', ca, '-outform', 'DER', '-out', publicCA]);
}
let fingerprint;
if (!android) {
  const certificate = new X509Certificate(await readFile(certificateHost ? certPath : publicCA));
  if (hostname) assert.equal(certificate.checkHost(hostname, { subject: 'never', wildcards: false }), hostname);
  if (reuseIpCertificate) assert.equal(certificate.checkIP(ip), ip, 'The existing certificate must match the selected WLAN IP');
  fingerprint = certificate.fingerprint256;
}

const entry = join(profile, 'entry.cjs');
const picker = android ? '' : `
const { dialog } = require('electron');
const original = dialog.showOpenDialog.bind(dialog);
const files = new Map(${JSON.stringify([
  ['选择 HTTPS 证书 (PEM)', certificateHost ? certPath : leaf],
  ['选择对应私钥 (PEM)', certificateHost ? keyPath : key],
])});
dialog.showOpenDialog = (owner, options) => {
  const file = files.get(options?.title);
  if (!file) return original(owner, options);
  files.delete(options.title);
  return Promise.resolve({ canceled: false, filePaths: [file] });
};
`;
await writeFile(entry, `${picker}require(${JSON.stringify(resolve('dist/main.cjs'))});\n`);
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile,
  DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs') };
for (const name of ['ELECTRON_RUN_AS_NODE', 'DESKTOP_DEV_URL', 'DESKTOP_TEST_NO_FOCUS', 'STEP_API_KEY'])
  delete env[name];
if (useResident) env.DFSC_RESIDENT_EXECUTOR = '1';
else delete env.DFSC_RESIDENT_EXECUTOR;
if (hostname) env.DESKTOP_TEST_WEB_REMOTE_HOSTNAME = hostname;
else delete env.DESKTOP_TEST_WEB_REMOTE_HOSTNAME;
let app, child, pid, timer;
const mockModel = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    response.writeHead(404).end();
    return;
  }
  const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
    id: 'phone-fixture', object: 'chat.completion.chunk', model: 'fixture', created: 1,
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`;
  try {
    const body = [];
    let size = 0;
    for await (const data of request) {
      size += data.length;
      assert.ok(size <= 8 * 1024 * 1024, 'Fixture request exceeded its size limit');
      body.push(data);
    }
    const payload = JSON.parse(Buffer.concat(body).toString('utf8'));
    if (android && latestPhoneInput(payload.messages) === 'PHONE-MODEL') {
      const result = { model: payload.model, effort: payload.reasoning_effort ?? null };
      assert.ok(phoneReasoningModels.some(model => model.id === result.model));
      console.log(JSON.stringify({ phoneModelRequest: result }));
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(chunk({ role: 'assistant', content: `Model: ${result.model}\n\nThinking level: ${result.effort ?? 'off'}` }, 'stop')
        + 'data: [DONE]\n\n');
      return;
    }
    if (replyPhoneScenario(payload, response, workspaces[0])) return;
  } catch (error) {
    console.error('Phone scenario failed:', error.message);
    if (!response.headersSent) response.writeHead(500);
    response.end();
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write(chunk({ role: 'assistant', content: 'Starting the local phone status test.\n\n' }));
  let step = 0;
  const stream = setInterval(() => {
    response.write(chunk({ content: `Local test step ${++step} of 4.\n\n` }));
    if (step === 4) {
      clearInterval(stream);
      response.end(chunk({}, 'stop') + 'data: [DONE]\n\n');
    }
  }, 10000);
  response.once('close', () => clearInterval(stream));
});
try {
  mockModel.listen(0, '127.0.0.1');
  await once(mockModel, 'listening');
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${mockModel.address().port}/v1`, api: 'openai-completions', apiKey: 'fixture-only',
    models: android ? phoneReasoningModels : [phoneModel],
  } } }));
  app = await electron.launch({ executablePath, args: [entry], cwd: host, env, timeout: 60000 });
  child = app.process();
  const identity = await app.evaluate(({ app }) => ({ pid: process.pid, profile: app.getPath('userData') }));
  pid = identity.pid;
  assert.equal(await realpath(identity.profile), profile);
  const remoteButton = page => page.getByRole('button', { name: '远程访问', exact: true });
  let page;
  const deadline = Date.now() + 45000;
  while (!page && Date.now() < deadline) {
    for (const candidate of app.windows()) {
      if (await remoteButton(candidate).isVisible().catch(() => false)) { page = candidate; break; }
    }
    if (!page) await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(page, 'Isolated main window did not become ready');
  await remoteButton(page).click();
  await page.getByRole('button', { name: /^局域网访问/ }).click();
  await page.getByRole('region', { name: '局域网访问', exact: true }).waitFor();
  const network = page.getByRole('button', { name: '局域网接口', exact: true });
  await network.click();
  const option = page.getByRole('menuitemradio').filter({ hasText: ip });
  await option.click();
  if (!android) {
    const advanced = page.locator('.web-remote-advanced > summary');
    await advanced.click();
    await advanced.locator('..').evaluate(element => Promise.all(element.querySelector('.cap-disclosure-body').getAnimations().map(animation => animation.finished)));
    await page.getByRole('button', { name: '导入 PEM 证书与私钥', exact: true }).click();
  }
  const enable = page.getByRole('button', { name: android ? '启用 Android 局域网访问' : '启用浏览器访问', exact: true });
  await enable.and(page.locator(':enabled')).waitFor();
  if (android) {
    const mainWindow = await app.browserWindow(page);
    await mainWindow.evaluate(window => window.setTitle('DFSC Android 真机验收'));
    // Leave enable and any Public-network confirmation to the tester.
    await enable.scrollIntoViewIfNeeded();
    console.log(JSON.stringify({ pid, ip, androidHostReady: true, shutdownAfterMinutes }));
  } else if (hostname) {
    console.log(JSON.stringify({ pid, ip, hostname, fingerprint, shutdownAfterMinutes }));
    await enable.click();
  } else {
    const mainWindow = await app.browserWindow(page);
    await mainWindow.evaluate(window => window.setTitle('DFSC 局域网无域名验收'));
    await enable.scrollIntoViewIfNeeded();
    console.log(JSON.stringify({ pid, ip, ...(reuseIpCertificate
      ? { reusedIpCertificate: true, leafFingerprint: fingerprint }
      : { publicCA, caName, fingerprint, leaf, key }), shutdownAfterMinutes }));
  }
  if (child.exitCode === null) await Promise.race([
    once(child, 'exit'), new Promise(resolve => { timer = setTimeout(resolve, shutdownAfterMinutes * 60_000); }),
  ]);
} finally {
  clearTimeout(timer);
  mockModel.close();
  mockModel.closeAllConnections();
  if (app) {
    try {
      if (child?.exitCode === null) await closeDesktopFixtureAndWait(app);
      assert.ok(Number.isSafeInteger(pid) && pid > 0);
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      console.log('Isolated Electron exited; disposing the test profile.');
    } catch (error) {
      retainTestProfile(profile);
      throw error;
    }
  }
}
