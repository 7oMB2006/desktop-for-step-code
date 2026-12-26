import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bvrFollowsSessionAccount, bvrRequiresDedicatedRuntime } from '../electron/bvr-settings';
import { installationReceipt, packageFingerprint, writePrivateJson, writeReceipts } from '../electron/plugin-files.mjs';
import { ResidentRuntime } from '../electron/resident-runtime';
import { isolatedEnvironment } from '../electron/runtime';
import { mkdtemp, removeTestProfile, retainTestProfile } from '../scripts/test-profile.mjs';

const legacyFollow = JSON.stringify({ schemaVersion: 2, mode: 'dfsc', hostAccess: 'confirm' });
const bvrId = 'bilibili-video-research';

async function fixture(t: test.TestContext, requireResident = false) {
  const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-resident-bvr-')));
  const config = join(profile, 'bvr', 'config.json');
  const entry = join(profile, 'step', 'dist', 'bundle', 'fixture.cjs');
  const runtime = new ResidentRuntime(profile, 'unused-helper', 'unused-verifier', undefined, undefined, requireResident);
  const transports: ReturnType<ResidentRuntime['create']>[] = [];
  t.after(async () => {
    try {
      await Promise.all(transports.map(rpc => rpc.stop()));
      await runtime.stopEmpty();
    } catch (error) {
      retainTestProfile(profile);
      throw error;
    }
    await removeTestProfile(profile);
  });
  await mkdir(join(profile, 'bvr'));
  await mkdir(join(profile, 'step', 'dist', 'bundle'), { recursive: true });
  if (process.platform === 'win32') {
    await copyFile(new URL('../electron/windows-runtime-job.ps1', import.meta.url), join(profile, 'windows-runtime-job.ps1'));
  }
  await writeFile(entry, `
    if (!process.argv.includes('--desktop-resident-stdio')) process.exit(0);
    const { createInterface } = require('node:readline');
    createInterface({ input: process.stdin }).on('line', line => {
      const { op, id, job, key, generation, command } = JSON.parse(line);
      if (op === 'open' && key.startsWith('refuse')) {
        process.stdout.write(JSON.stringify({ op: 'result', id, ok: false, code: 'legacy_required',
          message: key === 'refuse-plugin' ? 'Desktop plugin hosting requires a dedicated CLI' : 'private-fixture',
          data: { job: key === 'refuse-stale' ? 'other' : job, closed: true } }) + '\\n');
        return;
      }
      if (op === 'rpc' && command.type === 'hold') return;
      if (op === 'rpc' && command.type === 'stale') {
        process.stdout.write(JSON.stringify({ op: 'rpc', key, generation: generation - 1,
          message: { type: 'response', success: true, id: command.id, data: 'stale' } }) + '\\n');
      }
      const reply = op === 'rpc'
        ? { op: 'rpc', key, generation, message: { type: 'response', success: true, id: command.id, data: process.pid } }
        : { op: 'result', id, ok: true, data: op === 'open' ? { pid: process.pid, job, sessionId: key } : { active: 0, job } };
      process.stdout.write(JSON.stringify(reply) + '\\n');
    });
  `);
  const prepare = (runtimeId: string) => {
    const rpc = runtime.create(() => {});
    transports.push(rpc);
    const env = { ...isolatedEnvironment(profile), DESKTOP_SESSION_URL: 'fixture', DESKTOP_SESSION_TOKEN: 'fixture' };
    const input = { node: process.execPath, entry, cwd: profile, env, runtimeId, systemPolicy: '', remote: false };
    const bind = (overrides: NodeJS.ProcessEnv = {}) => rpc.openBound!({ ...input, env: { ...env, ...overrides } });
    const start = () => rpc.start(input.node, input.entry, input.cwd, input.env);
    return { rpc, bind, start };
  };
  const attempt = (runtimeId: string) => {
    const result = prepare(runtimeId);
    return { ...result, bound: result.bind() };
  };
  return { profile, config, attempt, prepare };
}

test('shipping admission exposes only safe categories and never replays a refusal', async t => {
  const { prepare } = await fixture(t, true);
  for (const [key, reason] of [['plugin', 'plugin'], ['unknown', 'unknown'], ['stale', 'unconfirmed']]) {
    const transport = prepare(`refuse-${key}`);
    await assert.rejects(transport.bind(), error =>
      String(error).includes(`RESIDENT_ADMISSION:${reason}`) && !String(error).includes('private-fixture'));
    assert.throws(transport.start, /Resident execution host disconnected/);
  }
});

test('a transport reserves its execution route before checking async resident eligibility', async t => {
  const { prepare } = await fixture(t);
  const { rpc, bind, start } = prepare('exclusive');
  const first = bind();
  // Capture the current behavior without leaving a second promise unobserved on failure.
  const second = bind().then(() => null, error => error);
  let startError: unknown;
  try { start(); } catch (error) { startError = error; }
  assert.equal(await first, true);
  assert.match(String(await second), /Resident execution host disconnected/);
  assert.match(String(startError), /Resident execution host disconnected/);
  assert.equal(rpc.isResident, true);
  assert.equal(rpc.pid, undefined);
});

test('a legacy route may follow a confirmed decline but cannot then change to resident', async t => {
  const { prepare } = await fixture(t);
  const { rpc, bind, start } = prepare('legacy');
  assert.equal(await bind({ STEP_PERMISSION_PRESET: 'ask' }), false);
  start();
  await assert.rejects(bind(), /Resident execution host disconnected/);
  assert.equal(rpc.isResident, false);
});

test('shipping Resident refuses unbound sessions or identity drift without launching a dedicated worker', async t => {
  const { attempt, prepare } = await fixture(t, true);
  const unbound = prepare('no-binding');
  await assert.rejects(unbound.bind({ DESKTOP_SESSION_TOKEN: undefined }), /missing its Desktop session binding/);
  assert.throws(unbound.start, /Resident execution host disconnected/);

  const live = attempt('bound');
  assert.equal(await live.bound, true);
  const pid = await live.rpc.request('pid');
  const drifted = prepare('drifted');
  await assert.rejects(drifted.bind({ DFSC_FIXTURE_ENVIRONMENT: 'different' }), /different session settings/);
  assert.throws(drifted.start, /Resident execution host disconnected/);
  assert.equal(await live.rpc.request('pid'), pid);
});

test('stopping during resident eligibility cannot open a lane or start the legacy route', async t => {
  const { prepare, profile } = await fixture(t);
  const { rpc, bind, start } = prepare('withdrawn');
  const binding = assert.rejects(bind(), /Resident execution host disconnected/);
  await rpc.stop();
  await binding;
  assert.throws(start, /Resident execution host disconnected/);
  await assert.rejects(stat(join(profile, 'sessions')), { code: 'ENOENT' });
});

test('resident lane close rejects its pending commands and ignores stale responses without disturbing a peer', async t => {
  const { attempt } = await fixture(t);
  const a = attempt('a'), b = attempt('b');
  assert.deepEqual(await Promise.all([a.bound, b.bound]), [true, true]);
  const pid = await b.rpc.request('pid');
  assert.equal(await a.rpc.request('stale'), pid);
  const rejected = assert.rejects(a.rpc.request('hold'), /Resident execution host disconnected/);
  await a.rpc.stop();
  await rejected;
  await assert.rejects(a.rpc.request('pid'), /Resident execution host disconnected/);
  assert.equal(await b.rpc.request('pid'), pid);

  const reopened = attempt('a');
  assert.equal(await reopened.bound, true);
  assert.equal(await reopened.rpc.request('stale'), pid);
  assert.equal(await b.rpc.request('pid'), pid);
});

test('resident transport keeps stale frames fenced across 500 lane lifecycles', { timeout: 60000 }, async t => {
  const { attempt } = await fixture(t);
  const keep = attempt('keep');
  assert.equal(await keep.bound, true);
  const pid = await keep.rpc.request('pid');
  let switches = 0;
  for (const fanout of [1, 5, 10, 20]) {
    for (let completed = 0; completed < 125; completed += fanout) {
      const group = Array.from({ length: Math.min(fanout, 125 - completed) }, (_, i) => attempt(`lane-${i}`));
      assert.ok((await Promise.all(group.map(lane => lane.bound))).every(Boolean));
      assert.deepEqual(await Promise.all(group.map(lane => lane.rpc.request('stale'))), group.map(() => pid));
      for (const lane of group.slice(0, Math.min(200 - switches, group.length))) {
        assert.equal(await lane.rpc.request('stale'), pid);
        assert.equal(await keep.rpc.request('stale'), pid);
        switches++;
      }
      await Promise.all(group.map(lane => lane.rpc.stop()));
      assert.equal(await keep.rpc.request('pid'), pid);
    }
  }
  assert.equal(switches, 200);
});

async function installFixture(profile: string, consumer = 'bvr', disabled = false) {
  const folder = 'bvr-market-install';
  const directory = join(profile, 'plugins', folder);
  await mkdir(join(directory, 'server'), { recursive: true });
  const manifest = { id: bvrId, version: '0.2.0',
    mcpServers: { [consumer]: { command: 'node', args: ['server/start.mjs'], ...(disabled ? { enabled: false } : {}) } } };
  const sidecar = join(directory, 'dfsc.host.json'), launcher = join(directory, 'server', 'start.mjs');
  const payload = 'throw new Error("The routing proof must not execute the plugin");\n';
  await writeFile(join(directory, 'step.plugin.json'), JSON.stringify(manifest));
  await writeFile(sidecar, JSON.stringify({
    schemaVersion: 1, hostApiVersion: 1, consumer: { kind: 'mcp-stdio', server: consumer },
    capabilities: ['model.video'],
  }));
  await writeFile(launcher, payload);
  const record = async () => {
    const receipt = installationReceipt({ name: folder }, { name: 'fixture', kind: 'local', path: profile },
      manifest, await packageFingerprint(directory));
    await writeReceipts(profile, { version: 1, installations: [{ ...receipt, state: 'installed' }] });
  };
  return { directory, manifest, sidecar, launcher, payload, record };
}

test('legacy BVR Follow DFSC declines resident open; independent mode can share a host without a session PID', async t => {
  const { profile, config, attempt } = await fixture(t);
  await writeFile(config, legacyFollow);
  const follow = attempt('follow');
  assert.equal(await follow.bound, false, 'openBound returns false so SessionRuntimes starts the dedicated CLI');
  assert.equal(follow.rpc.isResident, false);
  await assert.rejects(stat(join(profile, 'sessions')), { code: 'ENOENT' }, 'no resident host was started');

  await writeFile(config, JSON.stringify({ schemaVersion: 2, mode: 'independent' }));
  const a = attempt('a'), b = attempt('b');
  assert.deepEqual(await Promise.all([a.bound, b.bound]), [true, true]);
  const [hostA, hostB] = await Promise.all([a.rpc.request('pid', {}, 5000), b.rpc.request('pid', {}, 5000)]);
  assert.ok(Number.isSafeInteger(hostA) && hostA > 0);
  assert.equal(hostA, hostB);
  assert.equal(a.rpc.pid, undefined);
  assert.equal(b.rpc.pid, undefined);
});

test('the recorded generic BVR consumer permits resident open without changing the legacy opt-in', async t => {
  const { profile, config, attempt } = await fixture(t);
  await writeFile(config, legacyFollow);
  const installed = await installFixture(profile);
  const receiptless = attempt('receiptless');
  assert.equal(await receiptless.bound, false, 'the sidecar and claimed 0.2.0 version are not proof');

  await installed.record();
  const a = attempt('a'), b = attempt('b');
  assert.deepEqual(await Promise.all([a.bound, b.bound]), [true, true]);
  assert.equal(await a.rpc.request('pid'), await b.rpc.request('pid'));
  assert.equal(await bvrFollowsSessionAccount(profile), true, 'actual bridge consent was not changed');
  assert.equal(await readFile(config, 'utf8'), legacyFollow);
  assert.equal(await bvrRequiresDedicatedRuntime(profile, installed.directory), false);
  assert.equal(await bvrRequiresDedicatedRuntime(profile, join(profile, 'other-root')), true);

  await writeFile(installed.launcher, `${installed.payload}// modified\n`);
  assert.equal(await attempt('stale').bound, false, 'the next open revalidates the entire BVR payload');
  await writeFile(installed.launcher, installed.payload);
  assert.equal(await bvrRequiresDedicatedRuntime(profile), false);

  await unlink(installed.sidecar);
  await installed.record();
  assert.equal(await attempt('downgraded').bound, false, 'a valid receipt with no hosted consumer is legacy');
});

test('ambiguous, differently bound and in-transaction BVR installations do not bypass the legacy route', async t => {
  const { profile, config } = await fixture(t);
  await writeFile(config, legacyFollow);
  const anotherConsumer = await installFixture(profile, 'other');
  await anotherConsumer.record();
  assert.equal(await bvrRequiresDedicatedRuntime(profile), true, 'the sidecar must bind the BVR consumer');
  const installed = await installFixture(profile);
  await installed.record();
  assert.equal(await bvrRequiresDedicatedRuntime(profile), false);
  await writePrivateJson(profile, 'update-transaction.json', {});
  assert.equal(await bvrRequiresDedicatedRuntime(profile), true);
  await unlink(join(profile, 'desktop-plugins', 'update-transaction.json'));

  const duplicate = join(profile, 'plugins', 'receiptless-copy');
  await mkdir(duplicate);
  await writeFile(join(duplicate, 'step.plugin.json'), JSON.stringify(installed.manifest));
  assert.equal(await bvrRequiresDedicatedRuntime(profile), true, 'even an unrecorded second native installation is ambiguous');
});

test('a verified generic BVR with its only service disabled does not activate the legacy PID route', async t => {
  const { profile, config, attempt } = await fixture(t);
  await writeFile(config, legacyFollow);
  await (await installFixture(profile, 'bvr', true)).record();
  assert.equal(await attempt('disabled').bound, true);
  assert.equal(await bvrFollowsSessionAccount(profile), true);
});

test('Cron recovery cannot borrow an open BVR-compatible resident lane or change its permission', async t => {
  const { profile, config, attempt, prepare } = await fixture(t);
  await writeFile(config, legacyFollow);
  await (await installFixture(profile)).record();
  const peer = attempt('bvr-peer');
  assert.equal(await peer.bound, true);
  const host = await peer.rpc.request('pid');
  for (const [key, value] of [
    ['DESKTOP_CRON_RECOVERY', '1'], ['DESKTOP_CRON_SCOPE_DIR', join(profile, 'cron-bindings')], ['STEP_PERMISSION_PRESET', 'ask'],
  ]) {
    const cron = prepare(`cron-${key}`);
    assert.equal(await cron.bind({ [key]: value }), false);
    assert.equal(cron.rpc.isResident, false);
    assert.equal(await peer.rpc.request('pid'), host, 'the gated launch must not replace the live peer');
  }
  assert.equal(await readFile(config, 'utf8'), legacyFollow);
});
