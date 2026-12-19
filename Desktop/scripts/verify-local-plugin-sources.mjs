import assert from 'node:assert/strict';
import { cp, mkdir, readFile, readdir, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { mkdtemp } from './test-profile.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';

// Optional inputs are two read-only single-plugin marketplace trees, never an app profile.
const [before, after] = process.argv.slice(2);
assert.equal(Boolean(before), Boolean(after));
const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-local-source-')));
const root = join(profile, 'step-runtime');
const old = join(profile, 'old-market'), next = join(profile, 'next-market');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const save = (path, value) => writeFile(path, JSON.stringify(value));
for (const [folder, input, version] of [[old, before, '0.2.0'], [next, after, '0.2.2']]) {
  if (input) await cp(resolve(input), folder, { recursive: true });
  else {
    await mkdir(join(folder, '.step-plugin'), { recursive: true });
    await mkdir(join(folder, 'example'));
    await save(join(folder, '.step-plugin/marketplace.json'), { name: 'local-example', plugins: [{ name: 'example', source: './example' }] });
    await save(join(folder, 'example/step.plugin.json'), { id: 'example', name: 'Local example', version, mcpServers: {} });
    await writeFile(join(folder, 'example/README.md'), version);
  }
}
const { plugins: [entry] } = await json(join(old, '.step-plugin/marketplace.json'));
assert.match(entry.name, /^[a-z0-9][a-z0-9-]+$/u);
assert.equal(basename(entry.source), entry.name);
await mkdir(join(root, 'marketplaces'), { recursive: true });
await cp(old, join(root, 'marketplaces', 'legacy'), { recursive: true });
await save(join(profile, 'preferences.json'), { language: 'zh', theme: 'dark' });
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
for (const key of Object.keys(env)) if (/api.?key|token|secret|password|authorization/iu.test(key)) delete env[key];
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const app = await launchDesktopAcceptance(electron, {
  ...(executablePath ? { executablePath } : { args: [resolve(process.env.DESKTOP_VERIFY_MAIN ?? '.')] }),
  ...(process.env.DESKTOP_VERIFY_CWD ? { cwd: process.env.DESKTOP_VERIFY_CWD } : {}), env, timeout: 60000,
});
try {
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.desktop?.capabilityCatalog));
  if (process.env.DESKTOP_VERIFY_RESIDENT_DAILY === '1') {
    assert.ok(executablePath, 'A Windows daily package is required');
    // A preview-only build can start under DESKTOP_TEST_USER_DATA but rejects normal shortcut launches.
    const execution = await page.evaluate(async () => (await window.desktop.snapshot()).runtimeExecution);
    assert.equal(execution?.available, true, 'Expected a verified daily runtime, not an isolated preview');
    console.log('Verified daily runtime selection:', execution.active);
  }
  const mutate = input => page.evaluate(value => window.desktop.capabilityMutate(value), input);
  const catalog = () => page.evaluate(() => window.desktop.capabilityCatalog());
  const installed = async () => (await catalog()).plugins.find(item => item.id === entry.name);
  const receipt = async () => (await json(join(root, 'desktop-plugins/installations.json'))).installations.find(item => item.id === entry.name);
  const generation = async name => (await json(join(root, 'desktop-plugins/sources.json'))).sources.find(item => item.name === name)?.generation;
  const install = async name => {
    const item = (await catalog()).available.find(value => value.name === name);
    assert.ok(item?.package && !item.blocked);
    await mutate({ action: 'plugin-install', name, marketplace: item.marketplace, ref: item.package.ref });
  };
  const pick = path => app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: !folder, filePaths: folder ? [folder] : [] });
  }, path);
  const apply = async () => {
    const plugin = await installed();
    assert.equal(plugin.update.status, 'available');
    const input = { id: plugin.id, ref: plugin.package.ref, candidate: plugin.update.ref };
    const check = await page.evaluate(value => window.desktop.pluginUpdatePreflight(value), input);
    assert.equal(check.readiness, 'ready', JSON.stringify(check.blockers));
    const result = await page.evaluate(token => window.desktop.pluginUpdateApply({ token, release: false }), check.token);
    assert.equal(result.installation, 'committed', result.error);
  };
  await install(entry.name);
  const original = await receipt();
  assert.equal((await installed()).version, '0.2.0');
  await assert.rejects(mutate({ action: 'marketplace-update', name: 'legacy' }), /local-unbound/);
  const wrong = join(profile, 'not-a-market');
  await mkdir(wrong);
  await pick(wrong);
  await assert.rejects(mutate({ action: 'marketplace-local', mode: 'bind', name: 'legacy' }), /local-invalid/);
  assert.deepEqual(await receipt(), original);
  assert.equal((await json(join(root, 'marketplaces/legacy', entry.name, 'step.plugin.json'))).version, '0.2.0');
  assert.equal((await installed()).version, '0.2.0');
  await pick(next);
  await mutate({ action: 'marketplace-local', mode: 'bind', name: 'legacy' });
  const legacyGeneration = await generation('legacy');
  assert.match(legacyGeneration, /^[a-f0-9]{64}$/u);
  await mutate({ action: 'marketplace-update', name: 'legacy' });
  assert.equal((await installed()).version, '0.2.0');
  assert.equal((await installed()).update.version, '0.2.2');
  await apply();
  assert.equal((await installed()).version, '0.2.2');
  assert.equal((await receipt()).instance, original.instance);
  assert.equal((await receipt()).source, original.source);
  const source = join(next, entry.name);
  const files = (await readdir(source, { recursive: true, withFileTypes: true })).filter(file => file.isFile());
  for (const file of files) {
    const path = join(file.parentPath, file.name);
    const target = join(root, 'plugins', entry.name, path.slice(source.length + 1));
    assert.ok((await readFile(target)).equals(await readFile(path)), `Installed file differs: ${file.name}`);
  }
  console.log(`Invalid link kept 0.2.0; retry and explicit refresh passed; verified ${files.length} installed files`);
  console.log(`${entry.name}: legacy source rebound, 0.2.0 -> 0.2.2 committed with original receipt identity`);
  await mutate({ action: 'marketplace-local', mode: 'watch', name: 'legacy', enabled: true });
  assert.equal((await catalog()).marketplaces.find(item => item.name === 'legacy').watching, true);
  const updated = await receipt();
  await page.evaluate(() => {
    window.localChanges = [];
    window.desktop.onEvent(event => {
      if (event.type === 'desktop_local_source_changed') window.localChanges.push(event);
    });
  });
  await writeFile(join(next, entry.name, 'README.md'), '\nSame-version edit\n', { flag: 'a' });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && !(await page.evaluate(() => window.localChanges.length))) await delay(150);
  assert.equal(await page.evaluate(() => window.localChanges.at(-1)?.failed), false, 'watch refresh did not succeed');
  assert.match(await readFile(join(root, 'marketplaces/legacy', entry.name, 'README.md'), 'utf8'), /Same-version edit/);
  assert.equal((await receipt()).fingerprint, updated.fingerprint);
  const pending = await installed();
  await assert.rejects(mutate({ action: 'plugin-update', id: pending.id, ref: pending.package.ref,
    candidate: pending.update.ref }), /operation-denied/);
  await apply();
  assert.notEqual((await receipt()).fingerprint, updated.fingerprint);
  await mutate({ action: 'marketplace-local', mode: 'watch', name: 'legacy', enabled: false });
  assert.equal(Boolean((await catalog()).marketplaces.find(item => item.name === 'legacy').watching), false);
  const events = await page.evaluate(() => window.localChanges.length);
  await writeFile(join(next, entry.name, 'README.md'), '\nIgnored after disabling watch\n', { flag: 'a' });
  await delay(1200);
  assert.equal(await page.evaluate(() => window.localChanges.length), events);
  assert.doesNotMatch(await readFile(join(root, 'marketplaces/legacy', entry.name, 'README.md'), 'utf8'), /Ignored after disabling/);
  console.log('Watched same-version edit stayed pending until checked apply');
  const folder = join(profile, 'local-plugins/drop');
  await mkdir(folder, { recursive: true });
  const file = join(folder, 'step.plugin.json');
  await save(file, { id: 'sample-drop', name: 'Drop', version: '1.0.0' });
  await mutate({ action: 'marketplace-local', mode: 'scan' });
  assert.match(await generation('local-plugins'), /^[a-f0-9-]{36}$/u);
  assert.equal(await generation('legacy'), legacyGeneration);
  await install('sample-drop');
  await writeFile(file, '{');
  await assert.rejects(mutate({ action: 'marketplace-local', mode: 'scan' }));
  assert.ok((await catalog()).available.some(item => item.name === 'sample-drop' && item.installed));
  const external = join(profile, 'external');
  await mkdir(external);
  await save(join(external, 'step.plugin.json'), { id: 'sample-folder', name: 'Folder', version: '1.0.0' });
  await pick(external);
  await mutate({ action: 'marketplace-local', mode: 'folder' });
  await install('sample-folder');
  const item = (await catalog()).plugins.find(plugin => plugin.id === 'sample-folder');
  const removal = await page.evaluate(value => window.desktop.pluginRemovalPreflight(value), { id: item.id, ref: item.package.ref });
  assert.equal(removal.readiness, 'ready');
  await page.evaluate(token => window.desktop.pluginRemovalApply({ token, release: false }), removal.token);
  assert.ok(!(await catalog()).plugins.some(plugin => plugin.id === item.id));
  assert.equal((await json(join(external, 'step.plugin.json'))).id, item.id);
  const location = () => page.evaluate(async () => (await window.desktop.deviceStorageLocations())['local-plugins']);
  const choose = () => mutate({ action: 'marketplace-local', mode: 'choose-directory' });
  const originalPath = join(profile, 'local-plugins');
  await pick(undefined);
  await choose();
  assert.equal((await location()).path, originalPath);
  const custom = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-custom-plugins-')));
  await mkdir(join(custom, 'demo'));
  await pick(custom);
  await assert.rejects(choose());
  assert.equal((await location()).path, originalPath);
  const customManifest = join(custom, 'demo/step.plugin.json');
  await save(customManifest, { id: 'sample-drop', name: 'Drop', version: '1.1.0' });
  await choose();
  assert.deepEqual(await location(), { path: custom, available: true, custom: true });
  await mutate({ action: 'marketplace-local', mode: 'scan' });
  const pendingDrop = (await catalog()).plugins.find(item => item.id === 'sample-drop');
  assert.equal(pendingDrop.version, '1.0.0');
  assert.equal(pendingDrop.update.version, '1.1.0');
  await assert.rejects(mutate({ action: 'marketplace-local', mode: 'reset-directory' }));
  assert.equal((await location()).path, custom);
  await save(file, { id: 'sample-drop', name: 'Drop', version: '1.0.0' });
  await mutate({ action: 'marketplace-local', mode: 'reset-directory' });
  assert.equal((await location()).path, originalPath);
  assert.equal((await json(customManifest)).version, '1.1.0');
  console.log('Custom source selection, cancellation, invalid reset, rescan and non-destructive restore passed');
  console.log('Default scan, invalid snapshot retention, selected folder install and removal passed; native chooser mocked');
} finally { await closeDesktopFixtureAndWait(app); }
