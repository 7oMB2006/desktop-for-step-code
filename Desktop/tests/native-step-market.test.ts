import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { NativeStepMarket } from '../electron/native-step-market.ts';

function fixture(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'DFSC market 扩展 ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = join(root, 'sessions');
  const cwd = join(root, 'workspace 项目');
  const first = join(root, 'first package');
  const second = join(root, 'second package');
  for (const path of [cwd, sessions, first, second]) mkdirSync(path);
  const packageAt = (path: string, version: string, name = 'native-fixture', extra = {}) => {
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version, pi: { extensions: ['index.ts'] }, ...extra }));
    writeFileSync(join(path, 'index.ts'), '// harmless synthetic source\nexport default () => {}');
  };
  packageAt(first, '1.0.0');
  packageAt(second, '2.0.0');
  const saved = (location = sessions) => {
    const id = randomUUID();
    const path = join(location, id + '.jsonl');
    writeFileSync(path, JSON.stringify({ type: 'session', id, cwd }) + '\n');
    return { id, path, cwd };
  };
  const conversation = saved();
  const target = { local: true, cwd, sessionPath: conversation.path, sessionId: conversation.id };
  const owned = new Set<string>();
  const store = () => new NativeStepMarket(root, sessions, target => {
    if (owned.has(target.id)) throw new Error('owned by another runtime');
  });
  return { root, cwd, first, second, store, owned, conversation, target, saved, packageAt };
}

test('market installs disabled, binds consent to exact bytes and session, and retains rollback history', t => {
  const f = fixture(t), market = f.store();
  market.install(f.first);
  const [{ name, current: one }] = market.list();
  assert.equal(f.store().list()[0].enabled, false);
  assert.equal(market.launch(f.target), undefined);
  market.prepareEnable(name, one.sha256, f.conversation); // cancelled
  assert.equal(market.launch(f.target), undefined);
  const review = market.prepareEnable(name, one.sha256, f.conversation);
  assert.deepEqual(review.revision, one);
  review.enable();
  const launch = f.store().launch(f.target, { PATH: '/bin', OPENAI_API_KEY: 'test-secret',
    STEPCODE_DESKTOP_AUTH_DATA: 'test-secret', NODE_OPTIONS: '--require=test', DFSC_HOST_TOKEN: 'test-secret' })!;
  assert.deepEqual(launch.extension, { name, sha256: one.sha256, version: '1.0.0', market: true });
  assert.equal(launch.env.PATH, '/bin');
  assert.equal(launch.env.STEP_CODING_AGENT_SESSION_DIR, join(f.root, 'sessions'));
  assert.match(launch.env.STEPCODE_AUTH_PATH!, /native-step-market/);
  assert.ok(!Object.values(launch.env).some(value => value?.includes('test-secret')));
  assert.ok(launch.args.includes('--no-extensions'));
  assert.equal(market.launch({ ...f.target, sessionId: randomUUID(), sessionPath: f.saved().path }), undefined);
  assert.throws(() => market.launch({ ...f.target, sessionId: randomUUID() }), /exact saved local/i);
  assert.throws(() => market.launch({ ...f.target, local: false }), /exact saved local/i);
  f.owned.add(f.conversation.id);
  assert.throws(() => market.change(name, one.sha256, 'disable'), /owned/);
  assert.throws(() => market.change(name, one.sha256, 'uninstall'), /owned/);
  assert.throws(() => market.install(f.second), /owned/);
  f.owned.clear();
  market.install(f.second);
  const [upgraded] = f.store().list();
  assert.equal(upgraded.current.version, '2.0.0');
  assert.equal(upgraded.enabled, false);
  assert.throws(() => review.enable(), /changed/);
  market.change(name, upgraded.current.sha256, 'select', one.sha256);
  assert.equal(f.store().list()[0].current.sha256, one.sha256);
  assert.equal(f.store().launch(f.target), undefined);
  market.prepareEnable(name, one.sha256, f.conversation).enable();
  assert.equal(f.store().launch(f.target)?.extension.sha256, one.sha256);
  market.change(name, one.sha256, 'disable');
  assert.equal(f.store().launch(f.target), undefined);
  market.change(name, one.sha256, 'uninstall');
  assert.deepEqual(f.store().list(), []);
  assert.ok(existsSync(join(f.first, 'index.ts')) && existsSync(f.conversation.path));
  assert.ok(existsSync(launch.env.STEPCODE_STORAGE_ROOT_DIR!), 'Separate runtime settings are preserved for the user');
});

test('expired reviews, contested sessions and tampered revisions fail closed', t => {
  const f = fixture(t), market = f.store();
  market.install(f.first);
  const [{ name, current }] = market.list();
  assert.throws(() => market.prepareEnable(name, current.sha256, f.saved(f.root)), /outside|profile/);
  const review = market.prepareEnable(name, current.sha256, f.conversation);
  f.owned.add(f.conversation.id);
  assert.throws(() => review.enable(), /owned/);
  f.owned.clear();
  review.enable();
  f.packageAt(f.second, '1.0.0', 'another-fixture');
  market.install(f.second);
  const another = market.list().find(pkg => pkg.name === 'another-fixture')!;
  assert.throws(() => market.prepareEnable(another.name, another.current.sha256, f.conversation), /already assigned/);
  const launch = market.launch(f.target)!;
  const path = launch.args.at(-1)!;
  writeFileSync(join(path, 'index.ts'), '// changed');
  assert.throws(() => f.store().launch(f.target), /SHA-256/);
  assert.throws(() => market.prepareEnable(name, current.sha256, f.conversation), /SHA-256/);
  assert.equal(f.store().launch({ local: true, cwd: f.cwd }), undefined);
  market.change(name, current.sha256, 'disable');
  assert.equal(f.store().launch(f.target), undefined);
});

test('market refuses unprepared dependencies, scripts, native addons and redirects', t => {
  const f = fixture(t), market = f.store();
  f.packageAt(f.first, '1.0.0', 'native-fixture', { dependencies: { ms: '2.1.3' } });
  assert.throws(() => market.install(f.first), /lock|node_modules/);
  f.packageAt(f.first, '1.0.0', 'native-fixture', { scripts: { prepare: 'never execute' } });
  assert.throws(() => market.install(f.first), /lifecycle/);
  f.packageAt(f.first, '1.0.0');
  writeFileSync(join(f.first, 'fixture.node'), 'synthetic');
  assert.throws(() => market.install(f.first), /JavaScript-only/);
  rmSync(join(f.first, 'fixture.node'));
  if (process.platform !== 'win32') {
    symlinkSync(f.second, join(f.first, 'redirect'));
    assert.throws(() => market.install(f.first), /without links/);
    rmSync(join(f.first, 'redirect'));
  }
  const caseVariant = join(f.first, 'INDEX.TS');
  const originalSource = readFileSync(join(f.first, 'index.ts'));
  let createdCaseVariant = false;
  try {
    writeFileSync(caseVariant, '// collision', { flag: 'wx' });
    createdCaseVariant = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (createdCaseVariant) {
    assert.throws(() => market.install(f.first), /colliding paths/);
    rmSync(caseVariant);
  } else {
    assert.deepEqual(readFileSync(caseVariant), originalSource);
    assert.deepEqual(readdirSync(f.first).filter(name => name.toLowerCase() === 'index.ts'), ['index.ts']);
    t.diagnostic('The volume refused to create a second case variant');
  }
  assert.deepEqual(market.list(), []);
  market.install(f.first);
  const owned = join(f.root, 'native-step-market');
  const id = readdirSync(owned).find(name => /^[\da-f-]{36}$/i.test(name))!;
  const external = join(f.root, 'elsewhere');
  cpSync(join(owned, id), external, { recursive: true });
  rmSync(join(owned, id), { recursive: true });
  symlinkSync(external, join(owned, id), process.platform === 'win32' ? 'junction' : 'dir');
  const [{ name, current }] = market.list();
  assert.throws(() => market.change(name, current.sha256, 'uninstall'), /without redirects/);
  assert.equal(readFileSync(join(external, current.sha256, 'index.ts'), 'utf8'), '// harmless synthetic source\nexport default () => {}');
});
