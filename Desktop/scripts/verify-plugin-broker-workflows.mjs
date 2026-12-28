import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { packageFingerprint } from '../electron/plugin-files.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { launchDesktopAcceptance, requireVisibleDesktop } from './desktop-acceptance.mjs';
import { fixtureModel, seedFixtureSession, wait } from './resident-executor-fixture.mjs';
import { restartIdleSessionFixture, submitSessionFixture, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';

const visibleReason = 'Cross-repository plugin workbench acceptance with native menu and WebUI interactions';
requireVisibleDesktop(visibleReason);
const audioId = 'dfsc-stepaudio', catalystId = 'catalyst';
const candidate = await realpath(process.env.DESKTOP_VERIFY_MAIN);
const output = resolve(process.env.DESKTOP_VERIFY_OUTPUT);
const sources = {
  [audioId]: await realpath(process.env.DESKTOP_STEPAUDIO_PACKAGE),
  [catalystId]: await realpath(process.env.DESKTOP_CATALYST_PACKAGE),
};
await mkdir(output);
const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-broker-workflows-')));
const storage = join(profile, 'step-runtime'), market = join(profile, 'market'), workspace = join(profile, 'workspace');
const json = (path, value) => writeFile(path, JSON.stringify(value));
let desktop, model;
const result = { candidate, checks: [], sources, fingerprints: {}, status: 'failed',
  errors: [], boundary: 'Unmodified local candidate package bytes; native Windows host, synthetic account and provider only.' };
const pass = name => { result.checks.push(name); console.log(name); };
try {
  await mkdir(join(market, '.step-plugin'), { recursive: true });
  await mkdir(join(storage, 'plugins'), { recursive: true });
  await mkdir(join(storage, 'sessions'));
  await mkdir(workspace);
  const ffmpeg = process.env.DESKTOP_VERIFY_FFMPEG && await realpath(process.env.DESKTOP_VERIFY_FFMPEG);
  const clip = join(workspace, 'offline-fixture.mp4');
  if (ffmpeg) execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=64x64:r=12:d=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip], { windowsHide: true, timeout: 15000 });
  await json(join(market, '.step-plugin', 'marketplace.json'), {
    name: 'broker-workflows-isolated', plugins: Object.keys(sources).map(name => ({ name, source: `./${name}` })),
  });
  for (const [name, source] of Object.entries(sources)) {
    const copy = join(market, name);
    await cp(source, copy, { recursive: true });
    result.fingerprints[name] = await packageFingerprint(copy);
    assert.equal(result.fingerprints[name], await packageFingerprint(source));
  }
  await writeFile(join(storage, 'plugins/.stepcode-preinstalled'), '["steppage"]');
  await writeFile(join(storage, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
  model = await fixtureModel(storage);
  const lane = await seedFixtureSession(join(storage, 'sessions'), workspace, 'Plugin Broker Workflows');
  await json(join(profile, 'preferences.json'), { language: 'en', theme: 'light', workspace,
    workspaces: [workspace], autoCheckUpdates: false, autoGenerateSessionTitles: false });
  await json(join(storage, 'auth.json'), { step: {
    type: 'oauth', uid: 'fixture-account', access: 'broker-workflow-fixture', refresh: 'fixture-only',
    expires: Number.MAX_SAFE_INTEGER, profile: 'step_plan',
  } });
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
  for (const key of Object.keys(env)) if (/^ELECTRON_RUN_AS_NODE$|^DESKTOP_DEV_URL$|^(?:DFSC_)?STEP.*(?:KEY|TOKEN)$/iu.test(key)) delete env[key];
  desktop = await launchDesktopAcceptance(electron, { args: [candidate], cwd: candidate, env, timeout: 60000 },
    { visibleReason });
  const main = await desktop.firstWindow();
  main.setDefaultTimeout(20000);
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')).then(realpath), profile);
  await desktop.evaluate(({ BrowserWindow, dialog, Menu, net }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setSkipTaskbar(true);
    win.setIgnoreMouseEvents(true);
    win.showInactive();
    const records = globalThis.brokerWorkflow = { reads: 0, prompts: [], speech: [], catalystCalls: [],
      denied: false, pending: false, hold: false, unexpected: [] };
    const show = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = async (window, options) => {
      if (options.title !== 'Plugin frontend permission') return show(window, options);
      const permission = options.message.split(' · ').at(-1);
      records.prompts.push({ permission, detail: options.detail, hold: records.hold, denied: records.denied });
      if (permission === 'model.tts' && records.hold) {
        records.pending = true;
        return new Promise(resolve => {
          const settle = () => { records.pending = false; resolve({ response: 0 }); };
          if (options.signal.aborted) settle();
          else options.signal.addEventListener('abort', settle, { once: true });
        });
      }
      return { response: permission === 'model.tts' && records.denied ? 0 : 1 };
    };
    const menu = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = items => {
      const native = menu(items);
      const revoke = items.find(item => item.label?.startsWith('account.voices · '));
      if (revoke) native.popup = () => revoke.click();
      return native;
    };
    const transport = net.fetch.bind(net);
    net.fetch = async (address, init) => {
      const url = new URL(String(address));
      if (url.hostname === '127.0.0.1') return transport(address, init);
      if (url.href === 'https://api.github.com/repos/7omb2006/catalyst') return Response.json({ stargazers_count: 0 });
      if (url.origin !== 'https://api.stepfun.com' || new Headers(init?.headers).get('authorization') !== 'Bearer broker-workflow-fixture') {
        records.unexpected.push(url.origin + url.pathname);
        return new Response(null, { status: 403 });
      }
      if (url.pathname === '/step_plan/v1/audio/voices' && init.method === 'GET') {
        records.reads++;
        return Response.json({ data: [{ id: 'stable-fixture-voice', name: 'Fixture account voice' }] });
      }
      if (url.pathname === '/step_plan/v1/models' && init.method === 'GET')
        return Response.json({ data: ['step-3.7-flash', 'stepaudio-2.5-asr'].map(id => ({ id })) });
      if (url.pathname === '/step_plan/v1/chat/completions' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        const video = body.messages.findLast(item => item.role === 'user').content.find(item => item.type === 'video_url');
        records.catalystCalls.push({ model: body.model, validClip: video?.video_url?.url.startsWith('data:video/mp4;base64,') });
        return Response.json({ choices: [{ message: { content: 'Synthetic Catalyst Broker result for the blue fixture.' } }] });
      }
      if (url.pathname === '/step_plan/v1/audio/speech' && init.method === 'POST') {
        records.speech.push(JSON.parse(init.body));
        const wav = Buffer.alloc(16044);
        wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
        wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
        wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
        return new Response(wav, { headers: { 'content-type': 'audio/wav' } });
      }
      records.unexpected.push(url.pathname);
      return new Response(null, { status: 404 });
    };
  });
  const ipc = (method, ...values) => main.evaluate(({ method, values }) => window.desktop[method](...values), { method, values });
  const stats = () => desktop.evaluate(() => globalThis.brokerWorkflow);
  const setFixture = (key, value) => desktop.evaluate((_, [key, value]) => { globalThis.brokerWorkflow[key] = value; }, [key, value]);
  const marketplace = main.getByRole('button', { name: 'Plugin marketplace', exact: true });
  await marketplace.waitFor();
  const sidebarToggle = main.locator('.window-sidebar-toggle');
  if (await sidebarToggle.getAttribute('aria-expanded') === 'false') await sidebarToggle.click();
  await main.locator(`.session-row[data-reorder-id="${lane.sessionId}"] > button`).first().click();
  await waitForSessionFixtureSnapshot(main, value => value.status === 'connected' && value.state?.sessionId === lane.sessionId,
    'fixture session bound to managed WebUI');
  await ipc('capabilityMutate', { action: 'marketplace-add', source: market });
  const install = async id => {
    await ipc('capabilityMutate', { action: 'plugin-install', name: id, marketplace: 'broker-workflows-isolated' });
    const pkg = (await ipc('capabilityCatalog')).plugins.find(plugin => plugin.id === id)?.package;
    assert.equal(pkg.provenance, 'recorded');
    assert.equal(await packageFingerprint(join(storage, 'plugins', id)), result.fingerprints[id]);
    return pkg;
  };
  const open = async id => {
    const manifest = JSON.parse(await readFile(join(sources[id], 'step.plugin.json'), 'utf8'));
    const prior = new Set(desktop.windows());
    const all = main.getByRole('button', { name: 'All plugins', exact: true });
    if (!await all.isVisible() && !await main.getByRole('tab', { name: /^Installed/u }).isVisible()) await marketplace.click();
    if (await all.isVisible()) await all.click();
    await main.getByRole('tab', { name: /^Installed/u }).click();
    await main.getByRole('searchbox', { name: 'Search plugins', exact: true }).fill(id);
    await main.getByRole('button', { name: `Read ${manifest.name} guide`, exact: true }).click();
    await main.getByRole('tab', { name: 'Frontends', exact: true }).click();
    await main.getByRole('region', { name: `${manifest.name} workbench`, exact: true })
      .getByRole('button', { name: 'Open in right panel', exact: true }).click();
    const guest = await wait(() => desktop.windows().find(page => !prior.has(page) && !page.isClosed()
      && /^http:\/\/127\.0\.0\.1:\d+\//u.test(page.url())), `${id} managed page`);
    guest.setDefaultTimeout(15000);
    guest.on('pageerror', error => result.errors.push(error.message));
    return guest;
  };
  const close = async guest => {
    await main.locator('#plugin-sidebar-panel').getByRole('button', { name: 'Close right panel', exact: true }).click();
    await wait(() => guest.isClosed(), 'managed page retired');
  };
  const installedAudio = await install(audioId);
  let guest = await open(audioId);
  const voiceCard = () => guest.locator('.voice-card').filter({ hasText: 'stable-fixture-voice' });
  await voiceCard().getByText('Fixture account voice', { exact: true }).waitFor();
  await wait(async () => (await guest.locator('.voice-card').count()) > 1, 'official voice library');
  assert.equal((await stats()).speech.length, 0);
  await voiceCard().getByRole('button', { name: '编辑', exact: true }).click();
  await guest.locator('#alias-name').fill('Locally renamed fixture');
  await guest.locator('#alias-form button[type=submit]').click();
  await guest.getByText('Locally renamed fixture', { exact: true }).waitFor();
  const selectionSaved = guest.waitForResponse(response => response.url().endsWith('/api/host-voice-settings')
    && response.request().postDataJSON()?.action === 'select' && response.ok());
  await voiceCard().getByRole('button', { name: '用于合成', exact: true }).click();
  await selectionSaved;
  await close(guest);
  guest = await open(audioId);
  await voiceCard().getByText('Locally renamed fixture', { exact: true }).waitFor();
  await guest.locator('#nav-synth').click();
  assert.equal(await guest.locator('#synth-voice').inputValue(), 'host:stable-fixture-voice');
  await guest.locator('#nav-voices').click();
  pass('StepAudio account and official cards coexist; local alias and stable voice selection reopen.');

  const preview = () => voiceCard().getByRole('button', { name: '生成试听', exact: true });
  await setFixture('denied', true);
  await preview().click();
  await guest.locator('#voices-status').getByText(/未授权/u).waitFor();
  await setFixture('denied', false);
  await close(guest);
  guest = await open(audioId);
  await voiceCard().getByText('Locally renamed fixture', { exact: true }).waitFor();
  await setFixture('hold', true);
  await preview().click();
  await wait(async () => (await stats()).pending, 'native approval pending', 5000).catch(async error => {
    result.audioStatus = await guest.locator('#voices-status').textContent();
    throw error;
  });
  await guest.locator('#cancel-broker').click();
  await guest.locator('#voices-status').getByText(/已取消/u).waitFor();
  await setFixture('hold', false);
  assert.equal((await stats()).speech.length, 0);
  await preview().click();
  const play = voiceCard().getByRole('button', { name: '播放样音', exact: true });
  await play.click();
  assert.equal((await stats()).speech.length, 1);
  await voiceCard().getByRole('button', { name: '用于合成', exact: true }).click();
  await guest.locator('#synth-text').fill('Native acceptance speech');
  await guest.locator('#synth-format').selectOption('wav');
  await guest.getByRole('button', { name: '生成语音', exact: true }).click();
  await guest.locator('#synth-result').waitFor();
  await guest.waitForFunction(() => Number.isFinite(document.querySelector('#audio-player').duration));
  const sent = (await stats()).speech;
  assert.equal(sent.length, 2);
  assert.ok(sent.every(call => call.voice === 'stable-fixture-voice' && call.model === 'stepaudio-2.5-tts'));
  assert.equal(sent[1].input, 'Native acceptance speech');
  assert.ok((await stats()).prompts.filter(({ permission }) => permission === 'model.tts').every(({ detail }) => detail.includes('Step Plan · cn')));
  await guest.locator('#synth-model').selectOption('stepaudio-3-tts');
  await guest.getByRole('button', { name: '生成语音', exact: true }).click();
  await wait(async () => (await stats()).speech.length === 3, 'StepAudio 3 synthesis via Plan');
  assert.equal((await stats()).speech[2].model, 'stepaudio-3-tts');
  const reads = (await stats()).reads;
  await guest.locator('body').click({ button: 'right', position: { x: 20, y: 20 } });
  await wait(() => guest.isClosed(), 'revoked voice grant closes the data page');
  guest = await open(audioId);
  await voiceCard().getByText('Locally renamed fixture', { exact: true }).waitFor();
  assert.equal((await stats()).reads, reads + 1);
  assert.equal((await stats()).prompts.filter(({ permission }) => permission === 'account.voices').length, 2);
  await close(guest);
  await ipc('pluginWebuiService', { ref: installedAudio.ref, action: 'stop' });
  pass('StepAudio deny/cancel/unavailable send no POST; preview, free replay and synthesis use exact stable ID; revocation prompts again.');

  await install(catalystId);
  guest = await open(catalystId);
  await guest.locator('#routing-settings:not([hidden])').waitFor();
  await guest.getByText('step-3.7-flash, stepaudio-2.5-asr', { exact: true }).waitFor();
  const path = ffmpeg ?? join(profile, 'fixture-ffmpeg.exe');
  const cookies = join(profile, 'fixture-cookies.txt');
  await writeFile(cookies, '# Netscape HTTP Cookie File\n');
  await guest.locator('#tool-paths summary').click();
  await guest.locator('[name="FFMPEG_PATH"]').fill(path);
  await guest.locator('[name="YOUTUBE_COOKIES_FILE"]').fill(cookies);
  await guest.locator('[name="STEPFUN_API_KEY"]').fill('synthetic-independent-secret');
  await guest.locator('#settings button[type=submit]').click();
  await guest.locator('#settings-status').getByText(/已保存/u).waitFor();
  assert.equal(await guest.locator('[name="STEPFUN_API_KEY"]').inputValue(), '');
  const current = async page => page.evaluate(() => fetch('/api/config', {
    headers: { 'x-catalyst-setup': sessionStorage.getItem('catalyst-dfsc-session') },
  }).then(response => response.json()));
  assert.doesNotMatch(JSON.stringify(await current(guest)), /synthetic-independent-secret/u);
  await guest.locator('#routing-fields [name="model.text"]').selectOption('dfsc:step-3.7-flash');
  await guest.locator('#routing-fields [name="model.asr"]').selectOption('dfsc:stepaudio-2.5-asr');
  if (ffmpeg) await guest.locator('#routing-fields [name="model.video"]').selectOption('dfsc:step-3.7-flash');
  await guest.locator('#routing-settings button[type=submit]').click();
  await guest.locator('#routing-status').getByText(/已保存/u).waitFor();
  const retiredToken = await guest.evaluate(() => sessionStorage.getItem('catalyst-dfsc-session'));
  const pageUrl = new URL(guest.url()).origin;
  await close(guest);
  guest = await open(catalystId);
  await guest.locator('#routing-settings:not([hidden])').waitFor();
  const data = await current(guest);
  assert.equal(data.values.FFMPEG_PATH, path);
  assert.equal(data.values.YOUTUBE_COOKIES_FILE, cookies);
  assert.equal(data.configured.STEPFUN_API_KEY, true);
  assert.deepEqual(data.routing.models, { 'model.text': 'step-3.7-flash', 'model.asr': 'stepaudio-2.5-asr',
    ...(ffmpeg && { 'model.video': 'step-3.7-flash' }) });
  assert.equal(data.routing.accountMatches, true);
  const catalyst = (await ipc('capabilityCatalog')).plugins.find(plugin => plugin.id === catalystId).package;
  await close(guest);
  await ipc('pluginWebuiService', { ref: catalyst.ref, action: 'stop' });
  await assert.rejects(fetch(`${pageUrl}/api/config`, { headers: { 'x-catalyst-setup': retiredToken } }));
  guest = await open(catalystId);
  await guest.locator('#routing-settings:not([hidden])').waitFor();
  const expired = await guest.evaluate(token => fetch('/api/config', { headers: { 'x-catalyst-setup': token } }).then(r => r.status), retiredToken);
  assert.equal(expired, 403);
  assert.equal((await current(guest)).values.FFMPEG_PATH, path);
  pass('Catalyst real settings and Broker selection persist on reopen; secret redacted, old service ticket rejected.');
  if (ffmpeg) {
    await close(guest);
    // StepAudio's standalone MCP is deliberately unconfigured in this WebUI fixture.
    await ipc('capabilityMutate', { action: 'plugin-toggle', id: audioId, enabled: false });
    const previous = await ipc('snapshot');
    await restartIdleSessionFixture(main, previous.runtimeId);
    // Restart is invoked through the bridge. Reload the renderer's composer target before submitting.
    await main.reload();
    await marketplace.waitFor();
    const row = main.locator(`.session-row[data-reorder-id="${lane.sessionId}"] > button`).first();
    if (await sidebarToggle.getAttribute('aria-expanded') === 'false') await sidebarToggle.click();
    await row.click();
    await row.and(main.locator('[aria-current="page"]')).waitFor();
    await waitForSessionFixtureSnapshot(main, value => value.status === 'connected' && value.state?.sessionId === lane.sessionId
      && value.runtimeId !== previous.runtimeId
      && value.state?.desktopStartup?.tools.some(tool => tool.name === 'catalyst__research' && tool.status === 'connected' && tool.hosted),
    'native Catalyst hosted MCP connected with saved routes', 60000);
    let observed = false;
    const plan = model.plan(lane, { seed: 'no-peer-for-broker-workflow-fixture' }, 'Catalyst video with saved route', {
      tool: 'catalyst__research__analyze_video', args: { video_path: clip, question: 'What color is visible?' },
      checkResult: content => { assert.match(content, /Synthetic Catalyst Broker result/u); observed = true; },
    });
    await main.locator('.composer > .composer-input').fill(plan.prompt);
    const approval = main.getByRole('dialog', { name: 'Allow the plugin to use its selected billing account?', exact: true });
    try {
      await submitSessionFixture(main, () => main.locator('.composer-action-button[data-action="send"]:enabled').click());
      await approval.waitFor();
    } catch (error) {
      const snapshot = await ipc('snapshot');
      result.catalystExecution = { requests: plan.requests, fixtureErrors: model.errors,
        status: snapshot.status, language: snapshot.preferences.language,
        tools: snapshot.state?.desktopStartup?.tools,
        messages: snapshot.messages.slice(-4), body: (await main.locator('body').innerText()).slice(-2400) };
      throw error;
    }
    assert.match(await approval.textContent(), /Step Plan/u);
    assert.deepEqual((await stats()).catalystCalls, []);
    await approval.getByRole('button', { name: 'Confirm', exact: true }).click();
    await wait(() => observed && plan.requests === 2, 'actual Catalyst tool receives the synthetic Broker response');
    assert.deepEqual((await stats()).catalystCalls, [{ model: 'step-3.7-flash', validClip: true }]);
    pass('The Catalyst native local-video tool used the saved route after restart and executed exactly once, after Broker approval.');
  }
  result.provider = await stats();
  assert.deepEqual(model.errors, []);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.provider.unexpected, []);
  result.status = 'passed';
} catch (error) {
  result.error = error.stack;
  result.provider = await desktop?.evaluate(() => globalThis.brokerWorkflow).catch(() => undefined);
  throw error;
} finally {
  await json(join(output, 'result.json'), result);
  try {
    if (desktop) await closeDesktopFixtureAndWait(desktop);
    await removeTestProfile(profile);
  } catch (error) {
    retainTestProfile(profile);
    throw error;
  } finally { await model?.close(); }
}
