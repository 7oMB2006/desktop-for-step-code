import assert from 'node:assert/strict';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { closeDesktopFixture } from './close-desktop-fixture.mjs';
import { queueFixture } from './queue-demo-fixture.mjs';
import { defaultMigrationFixtures, migrationFixtures, linuxProject, nativeFixture } from './migration-fixtures.mjs';
import { mkdtemp } from './test-profile.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-migration-center-')));
const foreignPath = join(profile, 'foreign');
await mkdir(foreignPath);
// The optional share is pre-opened by the test operator; the app does not launch WSL.
const wslShare = process.platform === 'win32' ? process.env.DFSC_MIGRATION_WSL_SHARE : undefined;
if (wslShare && !/^\\\\(?:wsl\$|wsl\.localhost)\\/iu.test(wslShare)) throw new Error('Expected an operator-supplied WSL share');
const sourceRoot = wslShare ? join(await realpath(await mkdtemp(join(wslShare, 'dfsc-migration-center-'))), 'sources') : foreignPath;
const local = await migrationFixtures(foreignPath);
if (wslShare) await cp(foreignPath, sourceRoot, { recursive: true, errorOnExist: true, force: false });
const dfscRoot = join(sourceRoot, relative(foreignPath, local.dfscRoot));
const paths = Object.fromEntries(Object.entries(local.paths).map(([source, path]) => [source, join(sourceRoot, relative(foreignPath, path))]));
const beforeSource = await Promise.all(Object.values(paths).map(path => readFile(path)));
const nativeHome = join(profile, 'native-home');
const native = await defaultMigrationFixtures(nativeHome, local.paths);
const skillsPath = join(foreignPath, 'skills');
const installed = join(profile, 'step-runtime', 'agent', 'skills');
const skillDocument = (name, prose) => `---\nname: ${name}\ndescription: Test ${name}\n---\n${prose}\n`;
await mkdir(join(installed, 'already-here'), { recursive: true });
const existing = skillDocument('already-here', 'Original skill document');
await writeFile(join(installed, 'already-here', 'SKILL.md'), existing);
for (const name of ['already-here', 'batch-sample', 'changed-sample']) {
  await mkdir(join(skillsPath, name, 'references'), { recursive: true });
  await writeFile(join(skillsPath, name, 'SKILL.md'), skillDocument(name, `Imported ${name}`));
  await writeFile(join(skillsPath, name, 'references', 'guide.md'), `Supporting document for ${name}`);
  await writeFile(join(skillsPath, name, 'credentials.txt'), 'Never copy me');
}
const fixture = await queueFixture(profile, { duration: 100, textOnly: true });
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  theme: 'dark', language: 'zh', workspaces: [fixture.workspace], workspace: fixture.workspace,
}));
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
  // Keep the native login home for Electron (macOS safeStorage and Windows known folders).
  ...(['darwin', 'win32'].includes(process.platform) ? {} : { HOME: nativeHome, USERPROFILE: nativeHome }),
  DSH_HOME: join(nativeHome, '.dsh'),
  STEP_CODING_AGENT_DIR: join(nativeHome, '.stepcode', 'agent'),
  XDG_DATA_HOME: join(nativeHome, '.local', 'share'), STEP_CODING_AGENT_SESSION_DIR: native['step-cli'] };
delete env.ELECTRON_RUN_AS_NODE;
const evidence = resolve(process.env.DFSC_MIGRATION_EVIDENCE ?? join('test-results', 'migration-center'));
await mkdir(evidence, { recursive: true });
const errors = [];
async function launch() {
  const app = await electron.launch({ ...(process.env.DESKTOP_VERIFY_EXE ? { executablePath: process.env.DESKTOP_VERIFY_EXE }
    : { args: [resolve('.')] }), env, timeout: 60000 });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0);
    window.setIgnoreMouseEvents(true);
    window.showInactive();
  });
  page.on('pageerror', error => errors.push(error.message));
  return { app, page };
}
let app, page;
const sessionScope = () => page.getByRole('checkbox', { name: '会话', exact: true });
const skillScope = () => page.getByRole('checkbox', { name: 'Skills', exact: true });
const options = () => page.getByRole('button', { name: '来源选项', exact: true });
const scanButton = () => page.getByRole('button', { name: '扫描所选', exact: true });
async function scanDefaultSession(source, answer) {
  await page.locator(`[data-import-source="${source}"]`).click();
  assert.equal(await sessionScope().isChecked(), false);
  assert.equal(await skillScope().isChecked(), false);
  assert.equal(await scanButton().isEnabled(), false);
  await sessionScope().check();
  // Only ZCode's default path needs homedir(); other fixtures use source-specific env.
  const redirectHome = ['darwin', 'win32'].includes(process.platform) && source === 'zcode';
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const oldHome = redirectHome ? await app.evaluate((_, { homeKey, home }) => {
    const previous = process.env[homeKey];
    process.env[homeKey] = home;
    return previous;
  }, { homeKey, home: nativeHome }) : undefined;
  try {
    await scanButton().click();
    await page.getByRole('button', { name: /^预览 / }).click();
    await page.locator('.import-preview pre').filter({ hasText: answer }).waitFor();
    assert.equal(await page.locator('.import-candidate').count(), 1);
  } finally {
    if (redirectHome) await app.evaluate((_, { homeKey, home }) => {
      if (home === undefined) delete process.env[homeKey];
      else process.env[homeKey] = home;
    }, { homeKey, home: oldHome });
  }
}
async function importSelection() {
  const previous = (await page.evaluate(() => window.desktop.importJobs())).map(job => job.id);
  await page.getByRole('button', { name: '导入所选会话', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: '确认导入会话' });
  await confirmation.getByRole('button', { name: '确认导入', exact: true }).click();
  for (let attempt = 0; attempt < 100; attempt++) {
    const jobs = await page.evaluate(() => window.desktop.importJobs());
    const job = jobs.find(value => !previous.includes(value.id) && value.status !== 'running');
    if (job) {
      // Main can report completion before the renderer clears the previous selection.
      await Promise.all([
        confirmation.waitFor({ state: 'hidden' }),
        page.locator('.import-selection').getByText('已选 0 / 100', { exact: true }).waitFor(),
      ]);
      return job.results[0];
    }
    await delay(100);
  }
  throw new Error('Import selection did not finish');
}
try {
  ({ app, page } = await launch());
  await page.waitForFunction(() => window.desktop && document.querySelector('.new-chat')?.disabled === false);
  await page.locator('.sidebar-settings').click();
  await page.getByRole('button', { name: '迁移中心', exact: true }).click();
  await page.locator('.migration-catalog').waitFor();
  const tiles = page.locator('.migration-catalog .provider-preset-tile');
  assert.deepEqual(await tiles.evaluateAll(items => items.map(item => item.dataset.importSource)),
    ['step-cli', 'codex', 'claude-code', 'opencode', 'dsh', 'zcode']);
  await tiles.first().getByText('Step Code', { exact: true }).waitFor();
  const legacy = page.locator('.migration-legacy-source [data-import-source="dfsc"]');
  await legacy.waitFor();
  await page.waitForFunction(() => {
    const visibleMarks = [...document.querySelectorAll('.migration-catalog .provider-preset-tile img')]
      .filter(mark => mark.getClientRects().length > 0);
    return visibleMarks.length === 6 && visibleMarks.every(mark => mark.complete && mark.naturalWidth > 0);
  });
  await legacy.click();
  await page.getByRole('button', { name: '返回来源目录', exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-import-source') === 'dfsc');
  await page.screenshot({ path: join(evidence, 'catalog-dark.png'), animations: 'disabled' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(600, 840));
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.provider-preset-grid')).gridTemplateColumns.trim().split(/\s+/).length === 1);
  assert.equal(await page.locator('.migration-catalog').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
  await page.screenshot({ path: join(evidence, 'catalog-narrow.png'), animations: 'disabled' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 900));
  for (const [source, answer] of Object.entries({
    'step-cli': 'Native v3 answer', opencode: 'OpenCode fixture answer', dsh: 'DSH fixture answer', zcode: 'ZCode fixture answer',
  })) {
    await scanDefaultSession(source, answer);
    if (source === 'opencode') await page.screenshot({ path: join(evidence, 'opencode-local.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '返回来源目录', exact: true }).click();
  }
  assert.deepEqual(await page.evaluate(() => window.desktop.importJobs()), []);
  const completed = [];
  for (const [source, path] of Object.entries(paths)) {
    const directory = source === 'dfsc';
    await app.evaluate(({ dialog }, { path, directory }) => {
      dialog.showOpenDialog = async (_window, options) => {
        if (!options.properties.includes(directory ? 'openDirectory' : 'openFile')) throw new Error('Wrong source picker mode');
        return { canceled: false, filePaths: [path] };
      };
    }, { path: directory ? dfscRoot : path, directory });
    await page.locator(`[data-import-source="${source}"]`).click();
    await sessionScope().check();
    if (!directory) await options().click();
    await page.getByRole('button', { name: directory ? '选择目录' : '选择来源文件', exact: true }).click();
    await scanButton().click();
    await page.getByRole('button', { name: /^预览 / }).click();
    await page.getByRole('region', { name: '兼容性预览' }).waitFor();
    const destination = page.getByRole('textbox', { name: '目标项目目录', exact: true });
    assert.equal(await destination.inputValue(), '', `${source} must not infer a destination from Linux cwd`);
    assert.match(await page.locator('.import-preview').innerText(), new RegExp(linuxProject));
    if (source === 'dsh') {
      assert.match(await page.locator('.import-warnings').innerText(), /部分附件/);
      assert.match(await page.locator('.import-warnings').innerText(), /子代理记录/);
    }
    await page.locator('.import-candidate input[type=checkbox]').check();
    await page.getByRole('button', { name: '导入所选会话', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '选择目标项目目录' }).waitFor();
    await destination.fill(fixture.workspace);
    const item = await importSelection();
    assert.equal(item?.status, 'imported', source);
    completed.push(item.sessionId);
    const copyPath = join(profile, 'step-runtime', 'sessions', 'imported', `${item.sessionId}.jsonl`);
    const copy = await readFile(copyPath, 'utf8');
    const records = copy.trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(records[0].cwd, fixture.workspace);
    assert.equal(records.find(entry => entry.customType === 'stepcode.session-import').data.source, source);
    const messages = records.filter(entry => entry.type === 'message');
    assert.ok(messages.some(entry => entry.message.role === 'user'), source);
    assert.ok(messages.some(entry => entry.message.role === 'assistant'), source);
    assert.ok(messages.every(entry => entry.imported.source === source), source);
    assert.doesNotMatch(copy, /must-not-load|Inactive branch|Must not import instructions/);
    await page.locator('.import-candidate input[type=checkbox]').check();
    const duplicate = await importSelection();
    assert.equal(duplicate?.status, 'skipped', source);
    assert.equal(duplicate.sessionId, item.sessionId, source);
    assert.equal(await readFile(copyPath, 'utf8'), copy, source);
    await page.getByRole('button', { name: '返回来源目录', exact: true }).click();
  }
  assert.deepEqual(await Promise.all(Object.values(paths).map(path => readFile(path))), beforeSource);
  assert.equal(new Set(completed).size, 5);
  await page.locator('[data-import-source="opencode"]').click();
  await sessionScope().check();
  await options().click();
  await page.getByRole('textbox', { name: '来源位置' }).fill('');
  await scanButton().click();
  await page.getByRole('button', { name: /^预览 / }).click();
  await page.getByRole('textbox', { name: '目标项目目录', exact: true }).fill(fixture.workspace);
  await page.locator('.import-candidate input[type=checkbox]').check();
  const fromDb = await importSelection();
  assert.equal(fromDb?.status, 'imported', 'OpenCode native history imports without a JSON export');
  await page.locator('.import-candidate input[type=checkbox]').check();
  const duplicateDb = await importSelection();
  assert.equal(duplicateDb?.status, 'skipped', 'Repeated native database snapshot is skipped');
  assert.equal(duplicateDb.sessionId, fromDb.sessionId);
  await page.getByRole('button', { name: '返回来源目录', exact: true }).click();
  const defaultSkills = join(env.STEP_CODING_AGENT_DIR, 'skills');
  await cp(skillsPath, defaultSkills, { recursive: true, errorOnExist: true, force: false });
  await writeFile(join(native['step-cli'], 'session.jsonl'), nativeFixture('combined-step'));
  await page.locator('[data-import-source="step-cli"]').click();
  const sessionsPane = page.locator('section[id$="-sessions-result"]');
  const skillPane = page.locator('section[id$="-skills-result"]');
  const sessionsTab = page.getByRole('tab', { name: /^会话 / });
  const skillsTab = page.getByRole('tab', { name: /^Skills / });
  await sessionScope().check();
  await scanButton().click();
  await sessionsPane.getByText('发现 1 个会话', { exact: true }).waitFor();
  await skillScope().check();
  assert.equal(await skillsTab.count(), 0, 'unselected skills were not discovered during the session scan');
  await sessionScope().uncheck();
  await scanButton().click();
  await skillPane.getByText('发现 3 个 Skill', { exact: true }).waitFor();
  await sessionScope().check();
  await scanButton().click();
  await sessionsPane.getByText('发现 1 个会话', { exact: true }).waitFor();
  await scanButton().waitFor();
  await page.screenshot({ path: join(evidence, 'combined-scan.png'), animations: 'disabled' });
  await sessionsPane.getByRole('button', { name: /^预览 / }).click();
  await sessionsPane.getByRole('checkbox', { name: /^选择 Native/ }).check();
  await sessionsPane.getByRole('textbox', { name: '目标项目目录' }).fill(fixture.workspace);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, skillsPath);
  // A chosen Skills folder replaces only its group, retaining the session selection.
  await sessionScope().uncheck();
  await options().click();
  await page.getByRole('checkbox', { name: '扫描时选择 Skills 目录' }).check();
  await scanButton().click();
  await page.waitForFunction(() => document.querySelector('.migration-scan-actions button[aria-expanded]')?.getAttribute('aria-expanded') === 'false');
  await sessionScope().check();
  await sessionsTab.press('ArrowRight');
  assert.equal(await skillsTab.getAttribute('aria-selected'), 'true');
  const reviewNext = skillPane.getByRole('button', { name: '预览下一项', exact: true });
  assert.equal(await reviewNext.count(), 0, 'no next review without a selection');
  const skillNames = ['already-here', 'batch-sample', 'changed-sample'];
  for (const name of skillNames) {
    await skillPane.getByRole('checkbox', { name: new RegExp(`^选择 ${name} `) }).check();
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForFunction(() => document.querySelector('.skill-migration .attention-highlight')?.getAnimations()
    .some(animation => animation.animationName === 'permission-review-flow' && animation.playState === 'running'));
  const flowing = await reviewNext.evaluate(button => {
    const background = getComputedStyle(button);
    const animation = button.getAnimations().find(effect => effect.animationName === 'permission-review-flow');
    return { image: background.backgroundImage, duration: animation.effect.getTiming().duration,
      iterations: animation.effect.getTiming().iterations, contentAnimations: button.querySelector('span').getAnimations().length };
  });
  assert.match(flowing.image, /linear-gradient/);
  assert.equal(flowing.duration, 4800);
  assert.equal(flowing.iterations, Infinity);
  assert.equal(flowing.contentAnimations, 0, 'the button label does not pulse');
  for (const [index, name] of skillNames.entries()) {
    if (index === 1) {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.deepEqual(await reviewNext.evaluate(button => {
        const css = getComputedStyle(button);
        return { image: css.backgroundImage, animation: css.animationName, emphasized: css.boxShadow !== 'none' };
      }), { image: 'none', animation: 'none', emphasized: true });
    }
    await reviewNext.click();
    await skillPane.getByRole('heading', { name, exact: true }).waitFor();
  }
  await reviewNext.waitFor({ state: 'detached' });
  await page.emulateMedia({ reducedMotion: null });
  await skillPane.getByRole('button', { name: /references\/guide\.md/ }).click();
  await skillPane.locator('pre').filter({ hasText: 'Supporting document for changed-sample' }).waitFor();
  await skillPane.getByRole('button', { name: /^预览 already-here / }).click();
  await skillPane.getByRole('textbox', { name: '导入名称' }).fill('renamed-copy');
  await page.screenshot({ path: join(evidence, 'skills-preview.png'), animations: 'disabled' });
  await sessionScope().uncheck();
  await page.getByRole('button', { name: '导入所选 Skills', exact: true }).waitFor();
  await sessionScope().check();
  await skillsTab.click();
  await writeFile(join(skillsPath, 'changed-sample', 'references', 'guide.md'), 'changed after preview');
  await page.getByRole('button', { name: '导入所选内容' }).click();
  const combined = page.getByRole('dialog', { name: '确认迁移', exact: true });
  await combined.getByText(fixture.workspace, { exact: true }).waitFor();
  await combined.getByText('renamed-copy', { exact: true }).waitFor();
  await combined.getByRole('button', { name: '确认导入', exact: true }).click();
  const outcome = skillPane.getByRole('region', { name: '导入结果' });
  await outcome.getByText('renamed-copy: 已导入，停用').waitFor();
  await outcome.getByText('batch-sample: 已导入，停用').waitFor();
  await outcome.getByText('changed-sample: 源文件已变动，请重新扫描').waitFor();
  await page.waitForFunction(async expected => (await window.desktop.importJobs()).some(job => job.status === 'completed'
    && job.results.some(result => result.status === 'imported' && result.sessionId && !expected.includes(result.sessionId))),
  [...completed, fromDb.sessionId]);
  assert.equal(await readFile(join(installed, 'already-here', 'SKILL.md'), 'utf8'), existing);
  assert.match(await readFile(join(installed, 'renamed-copy', 'SKILL.md'), 'utf8'), /name: "renamed-copy"/);
  assert.equal(await readFile(join(installed, 'batch-sample', 'references', 'guide.md'), 'utf8'), 'Supporting document for batch-sample');
  await assert.rejects(readFile(join(installed, 'batch-sample', 'credentials.txt')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(installed, 'changed-sample', 'SKILL.md')), { code: 'ENOENT' });
  await closeDesktopFixture(app);
  ({ app, page } = await launch());
  await page.waitForFunction(() => window.desktop && document.querySelector('.new-chat')?.disabled === false);
  const catalog = await page.evaluate(() => window.desktop.capabilityCatalog());
  for (const name of ['renamed-copy', 'batch-sample']) {
    const skill = catalog.skills.find(item => item.name === name);
    assert.equal(skill?.enabled, false, `${name} is disabled after restart`);
  }
  assert.equal((await page.evaluate(() => window.desktop.importJobs())).length, Object.keys(paths).length * 2 + 3);
  assert.deepEqual(errors, []);
  console.log(`Migration center passed: four local sources, five selected-source fixtures, opt-in scans and result tabs, explicit mapping, immutable copies, OpenCode native import and repeat protection, source pickers, narrow catalog, Skill previews/conflicts/default off, relaunch.${wslShare ? ' Verified directory and file pickers against a real WSL share.' : ''}`);
} catch (error) {
  if (page) await page.screenshot({ path: join(evidence, 'failure.png'), timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  try { if (app) await closeDesktopFixture(app); }
  finally { await fixture.close(); }
}
