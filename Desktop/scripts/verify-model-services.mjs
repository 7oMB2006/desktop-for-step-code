import assert from 'node:assert/strict';
import { cp, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';
import { fixtureModel, seedFixtureSession, wait, within, writeJson } from './resident-executor-fixture.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { packageFingerprint } from '../electron/plugin-files.mjs';

const [app, audio, catalyst, output] = await Promise.all(process.argv.slice(2).map(path => realpath(path)));
const packaged = (await stat(app)).isFile();
const root = await mkdtemp(join(output, 'dfsc-model-services-'));
const profile = join(root, 'profile'), storage = join(profile, 'step-runtime');
const workspace = join(root, 'workspace'), market = join(root, 'market');
const report = { app, packaged, status: 'failed', checks: [], fingerprints: {}, synthetic: true };
const check = name => { report.checks.push(name); console.log(name); };
let desktop, main, lane, other, model;
const ipc = (method, ...values) => main.evaluate(({ method, values }) => window.desktop[method](...values), { method, values });
const stats = () => desktop.evaluate(() => globalThis.fixtureStats);
async function capture(page, name) {
  if (page === main) {
    const win = await desktop.browserWindow(page);
    const frame = await within(win.evaluate(async w => {
      const image = await w.webContents.capturePage(undefined, { stayHidden: true });
      const pixel = image.resize({ width: 1, height: 1, quality: 'good' }).toBitmap();
      return { png: image.toPNG().toString('base64'), brightness: (pixel[0] + pixel[1] + pixel[2]) / 3 };
    }), 'capture main', 7000);
    assert.ok(frame.png.length > 1000);
    await writeFile(join(root, `${name}.png`), Buffer.from(frame.png, 'base64'));
    return frame.brightness;
  }
  const origin = new URL(page.url()).origin;
  const png = await within(desktop.evaluate(async ({ webContents }, origin) => {
    const guest = webContents.getAllWebContents().find(w => w.getURL().startsWith(`${origin}/`));
    if (!guest) throw new Error('Missing managed page');
    return (await guest.capturePage(undefined, { stayHidden: true })).toPNG().toString('base64');
  }, origin), 'capture guest', 10000);
  assert.ok(png.length > 1000);
  await writeFile(join(root, `${name}.png`), Buffer.from(png, 'base64'));
}
const pkg = async id => (await ipc('capabilityCatalog')).plugins.find(p => p.id === id)?.package;
const install = async id => {
  const item = (await ipc('capabilityCatalog')).available.find(p => p.name === id);
  assert.ok(item?.package?.ref, `Missing package ${id}`);
  await ipc('capabilityMutate', { action: 'plugin-install', name: id, marketplace: item.marketplace, ref: item.package.ref });
  assert.equal((await pkg(id))?.provenance, 'recorded');
  check(`installed ${id}`);
};
const open = async (id, managed = false) => {
  const ref = (await pkg(id)).ref, { context } = await ipc('pluginSidebarList');
  const prior = new Set(desktop.windows());
  if (managed) await ipc('pluginWebuiOpen', { ref, context });
  else await ipc('pluginFrontend', { action: 'open', ref, context, entry: 'workbench', surface: 'sidebar' });
  const page = await wait(() => desktop.windows().find(p => !prior.has(p) && !p.isClosed()
    && (managed ? /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()) : p.url().startsWith('dfsc-frontend:'))), `open ${id}`);
  page.setDefaultTimeout(12000);
  await ipc('pluginSidebarLayout', { x: 30, y: 50, width: 540, height: 580 }, (await ipc('pluginSidebarList')).context);
  await page.waitForFunction(guest => guest ? !!window.sdk : !!window.dfscHost, !managed);
  return page;
};
async function independent(id) {
  const dir = join(market, id), entry = join(dir, 'frontend');
  await mkdir(entry, { recursive: true });
  await writeJson(join(dir, 'step.plugin.json'), { id, name: id, description: 'Independent host contract test',
    version: '1.0.0', skills: [], commands: [] });
  await writeJson(join(dir, 'dfsc.plugin.json'), { schemaVersion: 1, frontends: [
    { id: 'workbench', title: id, entry: 'frontend/workbench.html', surfaces: ['sidebar'],
      host: { version: 1, permissions: ['account.voices', 'model.tts', 'model.text'], storage: ['plugin', 'account', 'workspace'] } },
  ] });
  await cp('../examples/plugins/frontend-sdk/dfsc-frontend.mjs', join(entry, 'sdk.js'));
  await writeFile(join(entry, 'workbench.html'), '<title>Independent test</title><script type="module" src="./entry.js"></script>');
  await writeFile(join(entry, 'entry.js'), `import {connectFrontendHost} from './sdk.js';
    window.sdk = await connectFrontendHost(); window.events = []; window.sdk.subscribe(e => window.events.push(e.status));`);
}
async function replaceIndependent() {
  const id = 'demo-one';
  const path = join(storage, 'marketplaces', 'market', id, 'step.plugin.json');
  assert.equal(await realpath(path), path);
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(manifest.id, id);
  await writeJson(path, { ...manifest, version: '1.1.0' });
  const updated = (await ipc('capabilityCatalog')).plugins.find(p => p.id === id);
  assert.equal(updated.update?.status, 'available');
  const upgrade = await ipc('pluginUpdatePreflight', { id, ref: updated.package.ref, candidate: updated.update.ref });
  assert.ok(['ready', 'needs-release'].includes(upgrade.readiness), upgrade.readiness);
  await ipc('pluginUpdateApply', { token: upgrade.token, release: upgrade.readiness === 'needs-release' });
  const upgraded = await open(id);
  assert.deepEqual(await upgraded.evaluate(async () => [(await window.sdk.storage.read('plugin')).data.locale,
    (await window.sdk.context()).permissions[0].state]), ['zh', 'ungranted']);
  await upgraded.evaluate(() => window.sdk.requestPermission('account.voices'));
  check('independent upgrade retained data but invalidated consent');
  const removal = await ipc('pluginRemovalPreflight', { id, ref: (await pkg(id)).ref });
  assert.ok(['ready', 'needs-release'].includes(removal.readiness), removal.readiness);
  await ipc('pluginRemovalApply', { token: removal.token, release: removal.readiness === 'needs-release' });
  await wait(() => upgraded.isClosed(), 'uninstalled frontend closed');
  await install(id);
  const fresh = await open(id);
  assert.deepEqual(await fresh.evaluate(async () => [(await window.sdk.storage.read('plugin')).revision,
    (await window.sdk.context()).permissions[0].state]), ['empty', 'ungranted']);
  check('reinstall has no prior preferences or grants');
}
async function inspectPanel(requests) {
  const win = await desktop.browserWindow(main);
  await win.evaluate(w => w.webContents.setBackgroundThrottling(false));
  const settled = async name => {
    await main.evaluate(async () => {
      await document.fonts.ready;
      for (const animation of document.getAnimations()) {
        if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
      }
      await new Promise(resolve => {
        setTimeout(resolve, 1500);
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });
    });
    await main.waitForTimeout(500);
    await capture(main, name);
  };
  const { activeId, context } = await ipc('pluginSidebarList');
  if (activeId) await ipc('pluginSidebarDismissHost', activeId, context);
  await main.locator('.sidebar-settings').click();
  await main.getByRole('button', { name: 'Model routing', exact: true }).click();
  await main.locator('.model-routing button.primary').waitFor();
  await settled('routing');
  await main.locator('.routing-pool[data-pool="decisionPool"] summary').click();
  const addDecision = main.getByRole('button', { name: 'Add decision model', exact: true });
  await addDecision.evaluate(async button => {
    await Promise.all(button.closest('details').getAnimations({ subtree: true })
      .filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished.catch(() => {})));
    button.scrollIntoView({ block: 'center', behavior: 'instant' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await addDecision.click();
  await main.getByRole('button', { name: 'Jev · TypeSafe', exact: true }).click();
  const key = main.locator('.routing-key input[type=password]');
  await key.focus();
  await key.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await main.waitForTimeout(800);
  assert.ok(await key.evaluate(el => document.activeElement === el && el.value === ''));
  assert.ok(await main.locator('.model-routing button.primary').isDisabled());
  await settled('routing-jev');
  await win.evaluate(w => w.setSize(840, 760));
  await ipc('preferences', { theme: 'dark' });
  await key.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await settled('routing-narrow');
  assert.ok(await key.evaluate(el => {
    const r = el.getBoundingClientRect(), p = el.closest('.settings-content');
    const b = p.getBoundingClientRect();
    return r.left >= b.left + 4 && r.right <= b.right - 4 && r.top >= b.top + 4
      && r.bottom + 4 <= document.querySelector('.model-routing .button-row').getBoundingClientRect().top
      && p.scrollWidth <= p.clientWidth;
  }));
  await win.evaluate(w => w.setSize(1200, 760));
  await ipc('preferences', { theme: 'light' });
  check('optional Jev selection requires a key, no key entered or saved');
  await main.locator('.settings-dialog > header > button').click();
  await main.locator('.settings-dialog').waitFor({ state: 'hidden' });
  await main.getByRole('button', { name: 'Plugin marketplace', exact: true }).click();
  await main.getByRole('tab', { name: 'Permissions & usage', exact: true }).click();
  const audioRow = main.locator('button.pc-usage-grid').filter({ hasText: 'StepAudio' });
  await audioRow.filter({ hasText: `${requests} requests` }).waitFor();
  await capture(main, 'plugin-access');
  await audioRow.click();
  await main.getByRole('tab', { name: 'Permissions', exact: true, selected: true }).waitFor();
  check('plugin access overview shows UTC usage and opens the same permission panel');
  const field = main.locator('.pc-host-form input[type=number]:visible').first();
  await field.waitFor();
  for (const theme of ['light', 'dark']) {
    await win.evaluate((w, width) => w.setSize(width, 760), theme === 'dark' ? 840 : 1200);
    await ipc('preferences', { theme });
    await field.focus();
    await field.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await main.waitForTimeout(400);
    const geometry = await field.evaluate(el => {
      const box = el.getBoundingClientRect();
      let gap = Math.min(box.left, box.top, innerWidth - box.right, innerHeight - box.bottom);
      for (let p = el.parentElement; p; p = p.parentElement) {
        const style = getComputedStyle(p), bounds = p.getBoundingClientRect();
        if (style.overflowX !== 'visible') gap = Math.min(gap, box.left - bounds.left, bounds.right - box.right);
        if (style.overflowY !== 'visible') gap = Math.min(gap, box.top - bounds.top, bounds.bottom - box.bottom);
      }
      return { gap, focused: document.activeElement === el, theme: document.documentElement.dataset.theme, width: innerWidth };
    });
    await wait(async () => {
      const brightness = await capture(main, `permissions-${theme}`);
      return theme === 'dark' ? brightness < 110 : brightness > 160;
    }, `rendered ${theme} palette`, 8000);
    await settled(`permissions-${theme}`);
    console.log('permission field', geometry);
    assert.ok(geometry.gap >= 3 && geometry.focused);
    assert.equal(geometry.theme, theme);
  }
  check('model routing and focused budget controls in light and narrow dark');
}
async function composer() {
  const input = main.locator('.composer-input[contenteditable="true"]').first();
  const ghost = input.locator('.composer-suggestion');
  const initial = await ipc('modelServicesSettings');
  const ref = initial.resources.find(r => r.provider === 'step' && r.model === 'step-3.5-flash-2603').ref;
  const extra = initial.resources.find(r => r.provider === 'step' && r.model === 'step-routing-fixture');
  assert.ok(extra, 'routing must include the official chat catalog');
  check('official routing includes a non-default model from the chat catalog');
  const local = await ipc('saveModelServices', { revision: initial.revision, policy: { ...initial.policy, history: true } });
  assert.equal(await ipc('promptSuggestion', lane.sessionId, 'SAVED_HISTORY', 'local-probe'), lane.seed.slice(13));
  const session = await main.context().newCDPSession(main);
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await input.click();
  await main.keyboard.insertText('SAVED_HISTORY');
  await main.waitForTimeout(700);
  console.log('local editor', await input.evaluate(el => [el.value, el.selectionStart, el.selectionEnd,
    !!el.closest('.has-composer-menu'), !!el.querySelector('.composer-suggestion')]));
  await ghost.waitFor();
  assert.equal(await ghost.evaluate(el => getComputedStyle(el, '::after').content), '"Tab"');
  await input.press('Escape');
  await ghost.waitFor({ state: 'detached' });
  await main.keyboard.insertText('_');
  await ghost.waitFor();
  await input.press('Tab');
  assert.equal(await input.evaluate(el => el.value), lane.seed);
  assert.equal((await ipc('snapshot')).messages.filter(m => m.role === 'user').length, 1);
  assert.equal((await stats()).text, 0);
  await input.press('Control+a'); await input.press('Backspace');
  check('local history, Escape, Tab without submit or network');
  const policy = { ...local.policy, auxiliaryPool: { members: [ref], default: ref }, completion: 'inherit' };
  await assert.rejects(ipc('saveModelServices', { revision: local.revision, policy }), /draft-consent/);
  const cloud = await ipc('saveModelServices', { revision: local.revision,
    policy: { ...policy, auxiliaryPool: { members: [extra.ref], default: extra.ref } }, confirmDraftTarget: extra.ref });
  await main.keyboard.insertText('/not-a-command');
  await main.locator('.composer-discovery').waitFor();
  await input.press('Tab');
  assert.equal(await input.evaluate(el => el.value), '/not-a-command');
  await input.press('Escape');
  await input.press('Control+a'); await input.press('Backspace');
  await main.keyboard.insertText('Please run');
  await input.dispatchEvent('compositionstart');
  await main.waitForTimeout(500);
  assert.equal((await stats()).text, 0);
  await input.dispatchEvent('compositionend');
  await ghost.waitFor();
  await input.evaluate(el => el.blur());
  await ghost.waitFor({ state: 'detached' });
  await input.focus();
  await ghost.waitFor();
  assert.equal((await stats()).text, 1);
  check('refocusing an edited draft restores the existing suggestion without a second call');
  await capture(main, 'composer');
  await input.press('Tab');
  assert.equal(await input.evaluate(el => el.value), 'Please run the isolated tests');
  assert.equal((await stats()).text, 1);
  assert.equal((await stats()).lastTextModel, extra.model);
  check('draft completion sends the chosen official catalog ID');
  await input.press('Control+a'); await input.press('Backspace');
  const follow = await ipc('saveModelServices', { revision: cloud.revision, confirmDraftTarget: ref,
    policy: { ...policy, next: ref, completion: ref } });
  const turn = model.plan(lane, {}, 'follow-up', { prompt: 'Review the fixture' });
  turn.token += '\nFixed `D:\\private-dir\\fixture.ts` using [notes](../hidden.md).\n```js\nprivateCall()\n```\nSources: https://citation.invalid/private';
  await main.keyboard.insertText(turn.prompt);
  await input.press('Enter');
  await wait(() => turn.requests === 1, 'fixture turn');
  const switchTo = async id => {
    await main.locator(`.session-row[data-reorder-id="${id}"] > button`).first().click();
    await waitForSessionFixtureSnapshot(main, value => value.status === 'connected'
      && value.state?.sessionId === id, 'switched conversation');
  };
  await wait(async () => (await stats()).text === 2, 'pending next message');
  const hiddenWindow = await desktop.browserWindow(main);
  await hiddenWindow.evaluate(w => { w.emit('minimize'); w.emit('hide'); });
  await switchTo(other.sessionId);
  assert.equal(await ghost.count(), 0);
  await switchTo(lane.sessionId);
  await ghost.waitFor();
  assert.equal((await stats()).text, 2);
  check('simulated minimize and hide plus real session switch retain one in-flight next message');
  assert.equal(await ghost.textContent(), 'the isolated tests');
  assert.equal(await ghost.evaluate(el => getComputedStyle(el, '::after').content), '"Tab"');
  assert.equal(await input.getAttribute('data-empty'), 'false');
  assert.equal((await stats()).text, 2);
  assert.equal((await stats()).citationSent, false);
  assert.equal((await stats()).codingContextMasked, true);
  check('coding reply preserves prose without local path, Markdown target or code');
  check('cited answer triggers a prediction without forwarding the citation line');
  const diagnosticFile = join(root, 'prediction-diagnostics.json');
  await desktop.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, diagnosticFile);
  assert.equal(await ipc('diagnostics'), true);
  const { replyPredictions, draftCompletions } = JSON.parse(await readFile(diagnosticFile, 'utf8'));
  assert.equal(draftCompletions.at(-1).outcome, 'generated');
  assert.equal(draftCompletions.at(-1).usage.maxTokens, 512);
  assert.deepEqual(Object.keys(draftCompletions.at(-1)).sort(), ['elapsedMs', 'outcome', 'usage']);
  assert.equal(replyPredictions.length, 1);
  assert.deepEqual(Object.keys(replyPredictions[0]).sort(), ['elapsedMs', 'outcome', 'usage']);
  assert.deepEqual(replyPredictions[0].usage, { maxTokens: 2048, inputTokens: 100, outputTokens: 316,
    reasoningTokens: 310, totalTokens: 416 });
  assert.deepEqual((await stats()).limits, [512, 2048]);
  assert.equal(replyPredictions[0].outcome, 'generated');
  assert.ok(replyPredictions[0].elapsedMs >= 7500);
  check('slow prediction exceeds old budget; diagnostics include only outcome, duration and numeric usage');
  assert.equal(await input.evaluate(el => el.value), '');
  await input.press('Escape');
  await ghost.waitFor({ state: 'detached' });
  await main.keyboard.insertText('x');
  await input.press('Backspace');
  await main.waitForTimeout(500);
  assert.equal(await ghost.count(), 0);
  assert.equal((await stats()).text, 2);
  check('dismissed prediction stays dismissed after clearing a draft');
  const delayed = await ipc('saveModelServices', { revision: follow.revision,
    policy: { ...policy, completionContextTarget: ref }, confirmDraftTarget: ref });
  await desktop.evaluate(() => { globalThis.fixtureStats.delay = true; });
  await main.keyboard.insertText('Deferred draft');
  await wait(async () => (await stats()).text === 3, 'held completion');
  assert.equal((await stats()).contextMasked, true);
  check('draft uses the redacted exchange only for the opted-in completion target');
  await input.press('ArrowLeft');
  await wait(async () => (await stats()).aborted, 'cursor cancelled completion');
  await desktop.evaluate(() => globalThis.releaseCompletion());
  await main.waitForTimeout(450);
  assert.equal(await ghost.count(), 0);
  await input.press('Control+a'); await input.press('Backspace');
  await desktop.evaluate(() => { globalThis.fixtureStats.aborted = false; });
  await main.keyboard.insertText('Switch away');
  await wait(async () => (await stats()).text === 4, 'second held completion');
  await switchTo(other.sessionId);
  await wait(async () => (await stats()).aborted, 'session cancelled completion');
  await desktop.evaluate(() => { globalThis.fixtureStats.delay = false; globalThis.releaseCompletion(); });
  await main.waitForTimeout(600);
  assert.equal(await ghost.count(), 0);
  assert.equal(await input.evaluate(el => el.value), '');
  check('switching sessions aborts a held draft request and ignores its late result');
  await switchTo(lane.sessionId);
  await main.waitForTimeout(650);
  assert.equal(await input.evaluate(el => el.value), 'Switch away');
  assert.equal((await stats()).text, 4);
  check('restoring an existing draft does not send it for completion');
  await input.press('Control+a');
  await main.keyboard.insertText('human loop');
  await ghost.waitFor();
  await input.press('Tab');
  assert.equal(await input.evaluate(el => el.value), 'human loop 是什么意思？');
  assert.equal((await stats()).text, 5);
  check('short English term accepts a mixed-language suffix with one Tab and one request');
  await ipc('saveModelServices', { revision: delayed.revision, policy: { ...initial.policy,
    auxiliaryPool: { members: [ref], default: ref }, decisionPool: { members: [ref], default: ref } } });
  check('menu has Tab priority, cursor cancellation rejects late completion');
  assert.deepEqual(model.errors, []);
  check('complete simulated chat turn, optional classifier off, next message suggestion without submit');
  await session.detach();
  check('draft grant, composition guard and simulated remote Tab');
}
async function verifyReplyRestart() {
  const editor = () => main.locator('.composer-input[contenteditable="true"]').first();
  const ghost = () => editor().locator('.composer-suggestion');
  await editor().press('Control+a');
  await editor().press('Backspace');
  const original = await ipc('modelServicesSettings');
  const enabled = await ipc('saveModelServices', { revision: original.revision,
    policy: { ...original.policy, next: original.policy.auxiliaryPool.default } });
  await stop();
  await start();
  await ghost().waitFor();
  assert.equal(await ghost().textContent(), 'the isolated tests');
  assert.equal((await stats()).text, 1);
  check('cold restart suggests once for an existing reply without a cache');
  await stop();
  await start();
  await ghost().waitFor();
  assert.equal(await ghost().textContent(), 'the isolated tests');
  assert.equal((await stats()).text, 0);
  check('restart restores the encrypted prediction without a model request');
  await editor().press('Escape');
  await ghost().waitFor({ state: 'detached' });
  await stop();
  await start();
  await main.waitForTimeout(600);
  assert.equal(await ghost().count(), 0);
  assert.equal((await stats()).text, 0);
  check('Escape suppresses the same turn after restart without a model request');
  await ipc('saveModelServices', { revision: enabled.revision, policy: original.policy });
}
async function start() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramFiles|ProgramFiles\(x86\)|ProgramData|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i.test(name)));
  desktop = await launchDesktopAcceptance(electron, {
    ...(packaged && { executablePath: app }), cwd: packaged ? dirname(app) : app, timeout: 60000,
    args: [...(packaged ? [] : [app]), '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--proxy-server=http://127.0.0.1:9'],
    env: { ...env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' },
  }, { controller: { DESKTOP_ACCEPTANCE_MODE: 'background' } });
  main = await desktop.firstWindow();
  await (await desktop.browserWindow(main)).evaluate(w => w.webContents.setBackgroundThrottling(false));
  main.setDefaultTimeout(20000);
  report.version = await desktop.evaluate(({ app, net, dialog }) => {
    const data = globalThis.fixtureStats = { reads: 0, tts: 0, prompts: [], text: 0, unexpected: [] };
    dialog.showMessageBox = async (_, options) => {
      if (options.title === 'Plugin frontend permission') {
        data.prompts.push(options.message.split(' · ').at(-1));
        return { response: options.buttons.indexOf('Always allow') };
      }
      if (options.message === 'Allow plugin to change model sources?') return { response: 1 };
      return { response: 0 };
    };
    const local = net.fetch.bind(net);
    net.fetch = async (address, init) => {
      const url = new URL(String(address));
      if (url.hostname === '127.0.0.1') return local(address, init);
      if (url.origin === 'https://api.stepfun.com' && new Headers(init?.headers).get('authorization') === 'Bearer frontend-account-a') {
        if (url.pathname === '/step_plan/v1/audio/voices') {
          data.reads++;
          return Response.json({ data: [{ id: 'fixture-voice', name: 'Isolated voice' }] });
        }
        if (url.pathname === '/step_plan/v1/models') return Response.json({ data: [{ id: 'step-5' }, { id: 'stepaudio-2.5-tts' }] });
        if (url.pathname === '/step_plan/v1/audio/speech') {
          data.tts++;
          const wav = Buffer.alloc(16044);
          wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
          wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
          wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
          wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
          return new Response(wav, { headers: { 'content-type': 'audio/wav' } });
        }
        if (url.pathname === '/step_plan/v1/chat/completions') {
          data.lastTextModel = JSON.parse(init.body).model;
          (data.limits ??= []).push(JSON.parse(init.body).max_tokens);
          data.text++;
          const messages = JSON.parse(init.body).messages;
          if (messages[0]?.role === 'system' && messages[1]?.content.includes('human loop') && !/NONE/i.test(messages[0].content))
            return Response.json({ choices: [{ finish_reason: 'stop', message: { content: ' 是什么意思？' } }] });
          if (data.text === 3 && data.delay) {
            const input = JSON.parse(JSON.parse(init.body).messages[1].content);
            data.contextMasked = input.draft === 'Deferred draft' && input.context.user === 'Review the fixture'
              && input.context.assistant.includes('Fixed [文件]') && !/private-dir|citation\.invalid|privateCall/.test(init.body);
          }
          if (data.text === 2) data.citationSent = /citation\.invalid|Sources:/.test(init.body);
          if (data.text === 2) data.codingContextMasked = init.body.includes('Fixed [文件] using [文件]')
            && init.body.includes('[代码]') && !/private-dir|hidden\.md|privateCall|fixture\.ts/.test(init.body);
          if (data.text === 2 && messages[0]?.role === 'system') await new Promise(resolve => setTimeout(resolve, 7600));
          if (data.delay) {
            init.signal.addEventListener('abort', () => { data.aborted = true; }, { once: true });
            await new Promise(resolve => { globalThis.releaseCompletion = resolve; });
          }
          return Response.json({ choices: [{ finish_reason: 'stop', message: { content: ' the isolated tests' } }],
            usage: { prompt_tokens: 100, completion_tokens: 316, completion_tokens_details: { reasoning_tokens: 310 },
              total_tokens: 416, extra: 'never export' } });
        }
      }
      data.unexpected.push(url.hostname);
      return new Response(null, { status: 403 });
    };
    return app.getVersion();
  });
  await main.getByRole('button', { name: 'Plugin marketplace', exact: true }).waitFor();
  const toggle = main.locator('.window-sidebar-toggle');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await main.locator(`.session-row[data-reorder-id="${lane.sessionId}"] > button`).first().click();
  const snapshot = await waitForSessionFixtureSnapshot(main, value => value.status === 'connected'
    && value.state?.sessionId === lane.sessionId, 'isolated conversation');
  try { await waitForSessionFixtureTools(main, snapshot.runtimeId, 60000); }
  catch (error) {
    report.tools = (await ipc('snapshot')).state.desktopStartup.tools.map(({ name, status }) => ({ name, status }));
    console.log(report.tools);
    throw error;
  }
  check('background isolated session');
}
async function stop() {
  const app = desktop;
  desktop = undefined;
  try {
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible() || w.isFocused())), false);
    report.runs ??= [];
    report.runs.push(await app.evaluate(() => globalThis.fixtureStats));
  } finally { await closeDesktopFixtureAndWait(app); }
}
try {
  for (const path of [join(storage, 'plugins'), join(storage, 'sessions'), workspace, join(market, '.step-plugin')])
    await mkdir(path, { recursive: true });
  const names = ['demo-one', 'demo-two', 'dfsc-stepaudio', 'catalyst'];
  await independent(names[0]); await independent(names[1]);
  for (const [id, source] of [['dfsc-stepaudio', audio], ['catalyst', catalyst]]) {
    await cp(source, join(market, id), { recursive: true });
    report.fingerprints[id] = await packageFingerprint(source);
    assert.equal(await packageFingerprint(join(market, id)), report.fingerprints[id]);
    if (process.env.DFSC_TEST_ALTERNATE_PORTS === '1') {
      const file = join(market, id, 'dfsc.plugin.json');
      const manifest = JSON.parse(await readFile(file, 'utf8'));
      manifest.webui.port = id === 'dfsc-stepaudio' ? 28871 : 28872;
      await writeJson(file, manifest);
      report.testCopies ??= {};
      report.testCopies[id] = { port: manifest.webui.port, fingerprint: await packageFingerprint(join(market, id)) };
    }
  }
  await writeJson(join(market, '.step-plugin/marketplace.json'), { name: 'isolated-services',
    plugins: names.map(name => ({ name, source: `./${name}` })) });
  await writeJson(join(storage, 'plugins/.stepcode-preinstalled'), ['steppage']);
  await writeFile(join(storage, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n');
  model = await fixtureModel(storage);
  const modelsFile = join(storage, 'models.json');
  const catalog = JSON.parse(await readFile(modelsFile, 'utf8'));
  catalog.providers.step = { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1',
    models: [
      { id: 'step-3.5-flash-2603', name: 'Step 3.5 Flash', input: ['text'], contextWindow: 32768, maxTokens: 2048 },
      { id: 'step-routing-fixture', name: 'Routing fixture', input: ['text'], contextWindow: 32768, maxTokens: 2048 },
    ] };
  await writeJson(modelsFile, catalog);
  lane = await seedFixtureSession(join(storage, 'sessions'), workspace, 'Model services');
  other = await seedFixtureSession(join(storage, 'sessions'), workspace, 'Other chat');
  await writeJson(join(profile, 'preferences.json'), { language: 'en', theme: 'light', workspace, workspaces: [workspace],
    autoCheckUpdates: false, autoGenerateSessionTitles: false });
  await writeJson(join(storage, 'auth.json'), { step: { type: 'oauth', access: 'frontend-account-a',
    refresh: 'step-static-credential', expires: Number.MAX_SAFE_INTEGER, uid: '42', profile: 'step_plan' } });
  await start();
  await composer();
  await verifyReplyRestart();
  await ipc('capabilityMutate', { action: 'marketplace-add', source: market });
  for (const id of names) await install(id);
  const first = await open('demo-one');
  assert.deepEqual(await first.evaluate(async () => {
    const { storage, requestPermission } = window.sdk;
    const { revision } = await storage.read('plugin');
    const saved = await storage.write('plugin', revision, { locale: 'zh' });
    const failed = p => p.then(() => 'unexpected', e => e.code);
    return [typeof window.desktop, typeof window.require, await failed(storage.write('plugin', revision, {})),
      await failed(storage.write('plugin', saved.revision, Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, 'a'.repeat(4096)])))),
      await failed(requestPermission('account.usage')), await failed(requestPermission('account.voices')),
      (await storage.read('workspace')).revision];
  }), ['undefined', 'undefined', 'CONFLICT', 'QUOTA', 'UNDECLARED', 'BUSY', 'empty']);
  await first.waitForTimeout(1050);
  assert.deepEqual(await first.evaluate(async () => [(await window.sdk.requestPermission('account.voices')).granted,
    (await window.sdk.begin('account.voices').result).voices[0].id]), [true, 'fixture-voice']);
  check('independent SDK: restricted, stale write, quota, undeclared, authorization and read');
  await first.waitForTimeout(1050);
  assert.equal(await first.evaluate(async () => {
    const choices = (await window.sdk.context()).textChoices;
    const model = choices.find(c => c.selector === 'dfsc-auxiliary')?.selector;
    if (!model || JSON.stringify(choices).includes('frontend-account-a')) return 'invalid choices';
    const response = await window.sdk.begin('model.text', { model,
      parameters: { messages: [{ role: 'user', content: 'Independent request' }], maxTokens: 10 } }).result;
    return response.text.trim();
  }), 'the isolated tests');
  check('independent SDK follows shared auxiliary route after separate text approval');
  for (const selection of ['default', 'member']) {
    await first.waitForTimeout(1050);
    assert.equal(await first.evaluate(async selection => {
      const choices = (await window.sdk.context()).textChoices;
      const item = choices.find(c => c.pool === 'decision' && c.selection === selection);
      if (!item || 'target' in item || 'ref' in item || 'label' in item) return 'invalid projection';
      return (await window.sdk.begin('model.text', { model: item.selector,
        parameters: { messages: [{ role: 'user', content: 'Independent request' }], maxTokens: 10 } }).result).text.trim();
    }, selection), 'the isolated tests');
  }
  check('independent SDK follows decision pool and pins a shared member');
  const second = await open('demo-two');
  assert.deepEqual(await second.evaluate(async () => [(await window.sdk.storage.read('plugin')).revision,
    (await window.sdk.context()).permissions.find(p => p.permission === 'account.voices').state]), ['empty', 'ungranted']);
  check('cross-package isolation');
  await replaceIndependent();
  const audioPage = await open('dfsc-stepaudio', true);
  await audioPage.locator('#refresh-voices').waitFor();
  const routes = await ipc('modelServicesSettings');
  const refText = routes.policy.auxiliaryPool.default;
  const both = await ipc('saveModelServices', { revision: routes.revision, confirmDraftTarget: refText,
    policy: { ...routes.policy, history: true, completion: refText, next: refText } });
  const editor = main.locator('.composer-input[contenteditable="true"]').first();
  await editor.focus();
  await editor.press('Control+a');
  await editor.press('Backspace');
  const followUp = model.plan(lane, {}, 'sidebar', { prompt: '帮我整理一下今天的开发计划' });
  await main.keyboard.insertText(followUp.prompt);
  await editor.press('Enter');
  await wait(() => followUp.requests === 1, 'sidebar turn');
  await editor.locator('.composer-suggestion').waitFor();
  await main.waitForTimeout(1200);
  assert.equal(await editor.locator('.composer-suggestion').textContent(), 'the isolated tests');
  await capture(main, 'sidebar-next');
  await editor.press('Tab');
  assert.equal(await editor.evaluate(el => el.value), 'the isolated tests');
  await ipc('saveModelServices', { revision: both.revision, policy: routes.policy });
  check('automatic next message with StepAudio open and both suggestion modes enabled');
  await audioPage.waitForFunction(() => document.querySelector('#host-voices-status')?.textContent);
  await capture(audioPage, 'stepaudio');
  assert.equal((await stats()).reads, 1);
  await audioPage.locator('#refresh-voices').click();
  await wait(async () => (await stats()).reads === 2, 'explicit voice refresh');
  await audioPage.waitForFunction(() => document.querySelector('#voice-grid')?.textContent.includes('Isolated voice'));
  await audioPage.locator('#synth-format').evaluate(select => {
    select.value = 'wav'; select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await audioPage.waitForFunction(async () => (await window.dfscHost.storage({ scope: 'account' })).value?.data.format === 'wav');
  const synth = page => page.evaluate(async () => {
    const response = await window.dfscHost.invoke(crypto.randomUUID(), 'model.tts', { model: 'stepaudio-2.5-tts',
      parameters: { text: 'fixture', voice: 'fixture-voice', format: 'wav' } });
    return response.ok ? response.value.mimeType : response.error;
  });
  await desktop.evaluate(({ webContents }, origin) => {
    const page = webContents.getAllWebContents().find(w => w.getURL().startsWith(`${origin}/`));
    page.setAudioMuted(true);
    if (!page.isAudioMuted()) throw new Error('Cannot mute test audio');
  }, new URL(audioPage.url()).origin);
  for (let i = 0; i < 20; i++) {
    const button = audioPage.locator('.voice-card').nth(i).getByRole('button', { name: '生成试听', exact: true });
    await button.click();
    await audioPage.locator('.voice-card').nth(i).getByRole('button', { name: '播放样音', exact: true }).waitFor();
  }
  assert.equal((await stats()).tts, 20);
  assert.equal((await stats()).prompts.filter(p => p === 'model.tts').length, 1);
  check('StepAudio explicit voices and twenty muted preview buttons, one TTS grant');
  const audioRef = (await pkg('dfsc-stepaudio')).ref;
  const previewUsage = (await ipc('pluginPermissions', { ref: audioRef, action: 'read' })).usage;
  assert.ok(previewUsage.used.requests >= 20);
  const audioHost = await ipc('pluginHostSettings', { ref: audioRef });
  await ipc('pluginSaveHostSettings', { ref: audioRef, mode: 'account', revision: audioHost.revision,
    accountTicket: audioHost.account.ticket, models: { 'model.tts': 'stepaudio-2.5-tts' } });
  await catalystTest();
  await stop();
  await start();
  for (const id of ['dfsc-stepaudio', 'catalyst']) {
    const host = await ipc('pluginHostSettings', { ref: (await pkg(id)).ref });
    assert.equal(host.runtime.status, 'connected');
    assert.ok(host.runtime.capabilities.every(c => c.available && c.authorization === 'required'));
    check(`${id} MCP connected with separate authorization`);
  }
  const again = await open('dfsc-stepaudio', true);
  await again.locator('#refresh-voices').waitFor();
  await again.waitForFunction(() => document.querySelector('#synth-format')?.value === 'wav');
  assert.equal(await synth(again), 'audio/wav');
  assert.deepEqual((await stats()).prompts, []);
  const ref = (await pkg('dfsc-stepaudio')).ref;
  const state = await ipc('pluginPermissions', { ref, action: 'read' });
  const row = state.rows.find(r => r.capability === 'model.tts' && r.decision === 'allow');
  assert.ok(row);
  const used = state.usage.used.requests;
  assert.equal(used, (state.usage.day === previewUsage.day ? previewUsage.used.requests : 0) + 1);
  const exhausted = await ipc('pluginPermissions', { ref, action: 'budget', revision: state.revision, limits: { requests: 1 } });
  assert.equal(await synth(again), 'DENIED');
  assert.equal((await stats()).tts, 1);
  const limited = await ipc('pluginPermissions', { ref, action: 'budget', revision: exhausted.revision, limits: { requests: used + 1 } });
  assert.equal(await synth(again), 'audio/wav');
  assert.equal(await synth(again), 'DENIED');
  const after = await ipc('pluginPermissions', { ref, action: 'read' });
  assert.equal(after.usage.used.requests, used + 1);
  const restored = await ipc('pluginPermissions', { ref, action: 'budget', revision: limited.revision, limits: {} });
  await ipc('pluginPermissions', { ref, action: 'change', revision: restored.revision, id: row.id, decision: 'deny' });
  assert.equal(await synth(again), 'DENIED');
  assert.equal((await stats()).tts, 2);
  check('restart persistence, budget and live revocation');
  await inspectPanel(after.usage.used.requests);
  await stop();
  report.status = 'passed';
} catch (error) {
  if (main && !main.isClosed()) await capture(main, 'failure').catch(() => {});
  throw error;
} finally {
  try { if (desktop) await stop(); }
  finally {
    retainTestProfile(root);
    await model?.close();
    await writeJson(join(root, 'verification.json'), report);
  }
}
async function catalystTest() {
  const setup = await open('catalyst', true);
  await setup.waitForFunction(() => document.querySelectorAll('#binding-models select').length === 4);
  await capture(setup, 'catalyst');
  await setup.waitForTimeout(200);
  const before = await setup.evaluate(() => window.dfscHost.bindings());
  assert.equal(before.ok, true);
  await setup.waitForTimeout(200);
  // A bindings-changed refresh can replace the save confirmation before the next animation frame.
  const selected = await setup.evaluate(() => {
    const result = document.querySelector('#binding-result');
    const observer = new MutationObserver(() => {
      if (!result.textContent.includes('已保存')) return;
      observer.disconnect();
      result.dataset.observedSave = 'yes';
    });
    observer.observe(result, { childList: true, characterData: true, subtree: true });
    return Object.fromEntries([...document.querySelectorAll('#binding-models select')]
      .map(select => [select.dataset.capability, select.value]));
  });
  await setup.locator('#apply-binding').click();
  await setup.locator('#binding-result[data-observed-save="yes"]').waitFor({ state: 'attached' });
  const catRef = (await pkg('catalyst')).ref;
  const settings = await ipc('pluginHostSettings', { ref: catRef });
  assert.equal(Object.keys(settings.models).length, 4);
  assert.deepEqual(settings.models, selected);
  assert.equal(settings.routing.groups[0].id, 'core');
  await setup.waitForTimeout(200);
  const stale = await setup.evaluate(async revision => {
    const current = await window.dfscHost.bindings();
    if (!current.ok) return current;
    return window.dfscHost.bindings({ mode: 'paused', revision });
  }, before.value.revision);
  assert.equal(stale.error, 'CONFLICT');
  await setup.waitForTimeout(200);
  const paused = await ipc('pluginSaveHostSettings', { ref: catRef, revision: settings.revision, mode: 'paused' });
  await setup.waitForFunction(() => document.querySelector('#binding-state').textContent.includes('已暂停'))
    .catch(async error => {
      console.log(await setup.locator('#binding-state, #binding-result').allTextContents());
      throw error;
    });
  const direct = paused.independent;
  const configuration = { ref: catRef, revision: direct.revision,
    values: { ...direct.values, provider: 'custom', custom_base_url: 'http://127.0.0.1:9/v1',
      custom_video_model: 'fixture-vision', custom_asr_model: 'fixture-asr' },
    secrets: Object.fromEntries(direct.schema.groups.flatMap(g => g.fields).filter(f => f.type === 'secret')
      .map(f => [f.id, { action: 'keep' }])) };
  await setup.waitForTimeout(250);
  const native = await ipc('pluginSaveHostSettings', { ref: catRef, mode: 'routed', revision: paused.revision,
    models: {}, independentCapabilities: settings.capabilities, configuration });
  await setup.waitForFunction(() => document.querySelector('#binding-state').textContent.includes('原生配置'));
  assert.equal(native.independentCapabilities.length, 4);
  await setup.waitForTimeout(250);
  const hosted = await ipc('pluginSaveHostSettings', { ref: catRef, mode: 'routed', revision: native.revision,
    accountTicket: native.account.ticket, models: settings.models, independentCapabilities: [],
    configuration: { ...configuration, revision: native.independent.revision } });
  assert.equal(hosted.runtime.status, 'restart-required');
  assert.equal(hosted.independent.configured, true);
  await setup.waitForFunction(() => document.querySelector('#binding-state').textContent.includes('DFSC Broker'));
  check('Catalyst native group to host group, independent tools retained, restart required');
  check('Catalyst bidirectional binding sync, group save, stale rejection');
}
