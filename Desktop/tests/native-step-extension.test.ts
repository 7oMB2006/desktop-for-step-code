import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';
import { launchNativeStepElectronDirect } from '../scripts/launch-native-step-electron';
import { createNativeStepProfile, fingerprintNativeStepSource, NativeStepProfile } from '../electron/native-step-extension';
import { isolatedEnvironment, RpcProcess } from '../electron/runtime';
import { SessionRuntimes } from '../electron/session-runtimes';
import type { RuntimeEvent } from '../src/contracts';

const source = fileURLToPath(new URL('./fixtures/native-step-extension.mjs', import.meta.url));
const packageSource = fileURLToPath(new URL('../scripts/fixtures/native-step-package/', import.meta.url));
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const prose = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => part.text).join('\n') : '';

test('Windows Playwright shell launch is replaced with one direct child of the profile lock owner', async context => {
  const executablePath = resolve('测试 package', 'Desktop for Step Code.exe');
  const flag = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1';
  const originalSpawn = childProcess.spawn;
  const child = {} as ReturnType<typeof originalSpawn>;
  const spy = context.mock.method(childProcess, 'spawn', () => child);
  const shellOptions = { shell: true, cwd: resolve('测试 workspace') };
  const command = `"${executablePath}" "--inspect=0" "--remote-debugging-port=0" "${flag}"`;
  const error = new Error('simulated debugger connection failure');
  await assert.rejects(launchNativeStepElectronDirect({
    async launch() {
      assert.equal(childProcess.spawn('unrelated', [], shellOptions), child);
      assert.equal(childProcess.spawn(command, [], shellOptions), child);
      throw error;
    },
  }, { executablePath, args: [flag] }), error);
  assert.deepEqual(spy.mock.calls.map(call => call.arguments), [
    ['unrelated', [], shellOptions],
    [executablePath, ['--inspect=0', '--remote-debugging-port=0', flag], { ...shellOptions, shell: false }],
  ]);
  assert.equal(childProcess.spawn, spy);
});

test('native dependency admission pins the physical npm tree and rejects incomplete or redirected packages', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-native-dependency ')));
  try {
    const manifest = { name: 'extension-fixture', version: '1.0.0', dependencies: { fixture: '^1.0.0' },
      pi: { extensions: ['./index.ts'] } };
    const lockPath = join(root, 'package-lock.json');
    const tree = join(root, 'node_modules', 'fixture');
    const packagePath = join(tree, 'package.json');
    const entry = join(tree, 'index.js');
    const pin = { version: '1.0.0', resolved: 'https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz',
      integrity: `sha512-${createHash('sha512').update('fixture').digest('base64')}` };
    const lock = (dependency = pin, required = manifest.dependencies) => JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name: manifest.name, version: manifest.version, dependencies: required }, 'node_modules/fixture': dependency,
    } });
    await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
    await writeFile(join(root, 'index.ts'), 'export default function fixture() {}');
    await writeFile(lockPath, lock());
    assert.throws(() => fingerprintNativeStepSource(root), /node_modules/);
    await mkdir(tree, { recursive: true });
    await writeFile(packagePath, JSON.stringify({ name: 'fixture', version: '1.0.0' }));
    await writeFile(entry, 'module.exports = 1;');
    const accepted = fingerprintNativeStepSource(root).sha256;
    await writeFile(entry, 'module.exports = 2;');
    assert.notEqual(fingerprintNativeStepSource(root).sha256, accepted);
    await writeFile(lockPath, lock(pin, { fixture: '^2.0.0' }));
    assert.throws(() => fingerprintNativeStepSource(root), /does not satisfy its locked requirement/);
    await writeFile(lockPath, lock({ ...pin, resolved: 'file:../fixture' }));
    assert.throws(() => fingerprintNativeStepSource(root), /local npm v3 lock/);
    await writeFile(lockPath, lock({ ...pin, integrity: 'sha512-invalid' }));
    assert.throws(() => fingerprintNativeStepSource(root), /local npm v3 lock/);
    await writeFile(lockPath, lock(Object.assign({}, pin, { hasInstallScript: true })));
    assert.throws(() => fingerprintNativeStepSource(root), /requires an installation script/);
    await writeFile(lockPath, lock());
    await writeFile(packagePath, JSON.stringify({ name: 'fixture', version: '1.0.1' }));
    assert.throws(() => fingerprintNativeStepSource(root), /differs from its lock/);
    await writeFile(packagePath, JSON.stringify({ name: 'fixture', version: '1.0.0' }));
    const realTree = join(root, 'redirect target');
    await rename(tree, realTree);
    await symlink(realTree, tree, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => fingerprintNativeStepSource(root), /without links|without redirects/);
  } finally { await removeTestProfile(root); }
});

test('native extension profile pins bytes, scopes launch, and saves disabled upgrades and rollback', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-native-step-')));
  try {
    const profile = createNativeStepProfile(join(root, 'profile'));
    const cwd = join(root, 'workspace');
    await mkdir(cwd);
    await mkdir(profile.sessions, { recursive: true });
    const sessionPath = join(profile.sessions, 'session.jsonl');
    const sessionId = randomUUID();
    const header = JSON.stringify({ type: 'session', id: sessionId, cwd, version: 3 });
    await writeFile(sessionPath, `${header}\n`);
    const target = { cwd, sessionPath, sessionId, local: true };
    const first = join(root, 'trusted.mjs');
    const firstBytes = await readFile(source);
    await writeFile(first, firstBytes);
    await assert.rejects(profile.install(sessionPath, first, '0'.repeat(64)), /reviewed SHA-256/);
    const wrongType = join(root, 'not-an-extension.json');
    await writeFile(wrongType, '{}');
    await assert.rejects(profile.install(sessionPath, wrongType, digest('{}')), /standalone .mjs/);
    const link = join(root, 'linked.mjs');
    if (process.platform !== 'win32') {
      await symlink(first, link);
      await assert.rejects(profile.install(sessionPath, link, digest(firstBytes)), /without links/);
    }
    const invalid = join(root, 'invalid.mjs');
    const invalidBytes = 'export default function broken(';
    await writeFile(invalid, invalidBytes);
    await assert.rejects(profile.install(sessionPath, invalid, digest(invalidBytes)), /invalid JavaScript syntax/);
    const outside = join(root, 'outside-package');
    await mkdir(outside);
    await writeFile(join(outside, 'package.json'), JSON.stringify({ pi: { extensions: ['../trusted.mjs'] } }));
    assert.throws(() => fingerprintNativeStepSource(outside), /package-relative pi.extensions/);
    assert.equal(profile.status(), undefined);
    await profile.install(sessionPath, first, digest(firstBytes));
    assert.equal(await profile.launch(target), undefined);
    profile.setEnabled(true);
    await writeFile(first, 'source changed; the reviewed copy is used');
    const restarted = new NativeStepProfile(profile.root);
    const launch = await restarted.launch(target, { PATH: 'fixture-path', STEPCODE_DESKTOP_AUTH_DATA: 'synthetic',
      DFSC_RUNTIME_HOST_TOKEN: 'synthetic', UNRECOGNIZED_ACCOUNT_VALUE: 'synthetic' });
    assert.ok(launch);
    assert.deepEqual(launch.args.slice(0, -1), ['--session', sessionPath, '--no-extensions', '--no-approve', '--no-update-check', '--extension']);
    assert.deepEqual(await readFile(launch.args.at(-1)!), firstBytes);
    assert.equal(launch.env.PATH, 'fixture-path');
    assert.ok(!Object.values(launch.env).includes('synthetic'));
    assert.equal(await restarted.launch({ ...target, sessionPath: undefined, sessionId: randomUUID() }), undefined);
    await assert.rejects(restarted.launch({ ...target, local: false }), /exact saved local session/);
    await assert.rejects(restarted.launch({ ...target, cwd: root }), /exact saved local session/);
    await writeFile(sessionPath, `${header.replace(sessionId, randomUUID())}\n`);
    await assert.rejects(restarted.launch(target), /session identity changed/);
    await writeFile(sessionPath, `${header}\n`);

    const second = join(root, 'updated.mjs');
    const secondBytes = firstBytes.toString().replace('RESULT_V1', 'RESULT_V2');
    await writeFile(second, secondBytes);
    await restarted.install(sessionPath, second, digest(secondBytes));
    assert.equal(await profile.launch(target), undefined);
    assert.equal(profile.status()?.previous?.sha256, digest(firstBytes));
    profile.setEnabled(true);
    const entry = (await profile.launch(target))?.args.at(-1);
    assert.ok(entry);
    await writeFile(entry, 'changed installed bytes');
    await assert.rejects(profile.launch(target), /content changed/);
    profile.setEnabled(false);
    assert.equal(await restarted.launch(target), undefined);
    profile.rollback();
    assert.equal(restarted.status()?.enabled, false);
    restarted.setEnabled(true);
    assert.deepEqual(await readFile((await restarted.launch(target))!.args.at(-1)!), firstBytes);

    const packageRevision = fingerprintNativeStepSource(packageSource);
    await profile.install(sessionPath, packageSource, packageRevision.sha256);
    assert.equal(await restarted.launch(target), undefined);
    profile.setEnabled(true);
    const packaged = (await restarted.launch(target))!.args.at(-1)!;
    assert.equal(fingerprintNativeStepSource(packaged).sha256, packageRevision.sha256);
    const excluded = join(packaged, 'extensions', 'excluded.ts');
    assert.deepEqual(await readFile(excluded), await readFile(join(packageSource, 'extensions', 'excluded.ts')));
    await writeFile(excluded, 'changed excluded content');
    await assert.rejects(restarted.launch(target), /content changed/);

    const unlock = profile.lock();
    try {
      restarted.assertLauncher(process.pid);
      assert.throws(() => restarted.lock(), /profile is in use/);
      assert.throws(() => restarted.assertLauncher(process.pid + 1), /launch command/);
    } finally { unlock(); }
  } finally { await removeTestProfile(root); }
});

const fixtureEntry = process.env.DFSC_NATIVE_STEP_TEST_ENTRY;

test('the same offline Step package runs through the CLI and the DFSC saved-session RPC entry',
  { skip: !fixtureEntry && 'Set DFSC_NATIVE_STEP_TEST_ENTRY to a built, patched Step CLI entry', timeout: 180000 }, async context => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-native-step-rpc-')));
    const observed = new Map<string, string>();
    const providerErrors: unknown[] = [];
    const server = createServer(async (request, response) => {
      try {
        assert.equal(request.url, '/v1/chat/completions');
        let body = '';
        for await (const part of request) body += part;
        const { messages } = JSON.parse(body);
        const index = messages.findLastIndex((message: any) => message.role === 'user' && /^Read fixture: /.test(prose(message.content)));
        const result = index >= 0 ? messages.slice(index + 1).find((message: any) => message.role === 'tool') : undefined;
        if (result) observed.set(prose(messages[index].content), JSON.stringify(result.content));
        const callTool = index >= 0 && !result;
        const delta = callTool ? { tool_calls: [{ index: 0, id: `fixture-${randomUUID()}`, type: 'function',
          function: { name: 'read_file', arguments: '{"path":"fixture.txt"}' } }] } : { role: 'assistant', content: 'Offline fixture finished.' };
        const chunk = { id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta,
          finish_reason: callTool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 44, completion_tokens: 6, total_tokens: 50 } };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
      } catch (error) {
        providerErrors.push(error);
        response.writeHead(500).end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const profile = createNativeStepProfile(join(root, 'profile'));
    const ordinaryRoot = join(profile.desktop, 'step-runtime');
    const port = (server.address() as { port: number }).port;
    const models = { providers: { fixture: { baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-completions',
      apiKey: 'offline-test-only', models: [{ id: 'fixture' }] } } };
    const config = 'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n';
    for (const storage of [profile.runtime, ordinaryRoot]) {
      await mkdir(storage, { recursive: true });
      await writeFile(join(storage, 'config.toml'), config);
      await writeFile(join(storage, 'models.json'), JSON.stringify(models));
    }
    const cwd = join(root, 'workspace');
    const otherCwd = join(root, 'other-workspace');
    for (const workspace of [cwd, otherCwd]) {
      await mkdir(workspace);
      await writeFile(join(workspace, 'fixture.txt'), 'ordinary local file');
    }
    const entry = resolve(fixtureEntry!);
    const env = isolatedEnvironment(ordinaryRoot, { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot });
    const events: RuntimeEvent[] = [];
    const cliEvents: RuntimeEvent[] = [];
    let ordinaryTransports = 0;
    const pools: SessionRuntimes[] = [];
    const openPool = (selection: NativeStepProfile) => {
      const pool = new SessionRuntimes(event => events.push(event), receive => {
        ordinaryTransports++;
        return new RpcProcess(receive);
      }, { nativeStepExtension: target => selection.launch(target), launch: () => ({ env: {},
        args: ['--no-extensions', '--no-approve', '--no-update-check'] }) });
      pools.push(pool);
      return pool;
    };
    const cli = new RpcProcess(event => cliEvents.push(event));
    const run = async (rpc: Pick<RpcProcess, 'request'>, record: RuntimeEvent[], message: string, runtimeId?: string) => {
      const from = record.length;
      await rpc.request('prompt', { message });
      const deadline = Date.now() + 18000;
      while (Date.now() < deadline) {
        const settled = record.slice(from).find(event => event.type === 'agent_settled' && event.runtimeId === runtimeId);
        if (settled) { assert.deepEqual(providerErrors, []); assert.equal(settled.failure, undefined); return; }
        await delay(20);
      }
      assert.fail(`No complete native turn for ${message}. Events: ${record.slice(from).map(event => event.type).join(', ')}`);
    };
    const assertRead = (label: string, marker?: string) => {
      const value = observed.get(`Read fixture: ${label}`);
      assert.ok(value && value.includes('ordinary local file'), `Expected native read result at the provider for ${label}, got ${value}`);
      if (marker) assert.match(value, new RegExp(marker));
      else assert.doesNotMatch(value, /NATIVE_STEP_(?:PACKAGE_)?TOOL_RESULT/);
    };
    try {
      const initial = openPool(profile);
      const seed = async (workspace: string) => {
        const worker = await initial.prepare(process.execPath, entry, workspace, env);
        await run(worker.rpc, events, 'Seed saved fixture', worker.id);
        const saved = await worker.rpc.request('get_state');
        assert.ok(saved.sessionFile);
        await initial.remove(worker);
        return { id: saved.sessionId, path: saved.sessionFile };
      };
      const target = await seed(cwd);
      const peer = await seed(cwd);
      const other = await seed(otherCwd);
      const discovered = join(cwd, '.stepcode', 'extensions');
      await mkdir(discovered, { recursive: true });
      await writeFile(join(discovered, 'unreviewed.ts'), 'throw new Error("Unreviewed extension was loaded");');
      const packageRevision = fingerprintNativeStepSource(packageSource);
      await profile.install(target.path, packageSource, packageRevision.sha256);
      const disabled = await initial.prepareSaved(process.execPath, entry, cwd, env, target);
      await run(disabled.rpc, events, 'Read fixture: disabled by default', disabled.id);
      assertRead('disabled by default');
      await initial.stopAll();
      context.diagnostic('The installed package is disabled by default');

      cli.start(process.execPath, entry, cwd, env, ['--no-extensions', '--no-approve', '--no-update-check', '--extension', resolve(packageSource)]);
      await cli.request('get_state');
      await run(cli, cliEvents, 'Read fixture: direct CLI');
      assertRead('direct CLI', 'NATIVE_STEP_PACKAGE_TOOL_RESULT');
      await cli.stop();
      context.diagnostic('Step CLI loaded the original package and honored its exclusion');

      profile.setEnabled(true);
      const enabled = openPool(new NativeStepProfile(profile.root));
      const count = ordinaryTransports;
      const worker = await enabled.prepareSaved(process.execPath, entry, cwd,
        { ...env, STEPCODE_DESKTOP_AUTH_DATA: 'invalid-synthetic-account-payload' }, target);
      assert.equal(ordinaryTransports, count, 'The advanced file cannot reach the ordinary/Resident transport factory');
      assert.equal(worker.rpc.isResident, undefined);
      const { commands } = await worker.rpc.request('get_commands');
      assert.ok(commands.some((command: { name: string }) => command.name === 'native-step-fixture-confirm'));
      await assert.rejects(worker.rpc.request('new_session', {}), /Desktop navigation/);
      await assert.rejects(worker.rpc.request('switch_session', { sessionPath: peer.path, cwdOverride: cwd }), /Desktop navigation/);
      await assert.rejects(worker.rpc.request('prompt', { message: '/reload' }), /Desktop navigation/);
      await run(worker.rpc, events, 'Read fixture: enabled', worker.id);
      assertRead('enabled', 'NATIVE_STEP_PACKAGE_TOOL_RESULT');
      context.diagnostic('DFSC loaded the same package, honored its exclusion and retained the saved-session binding');
      for (const [label, workspace, saved] of [['same-project peer', cwd, peer], ['different project', otherCwd, other]] as const) {
        const plain = await enabled.prepareSaved(process.execPath, entry, workspace, env, saved);
        assert.notEqual(plain.rpc.pid, worker.rpc.pid);
        await run(plain.rpc, events, `Read fixture: ${label}`, plain.id);
        assertRead(label);
      }
      for (const confirmed of [true, false]) {
        const from = events.length;
        const request = worker.rpc.request('prompt', { message: '/native-step-fixture-confirm' }, 15000);
        request.catch(() => {});
        const deadline = Date.now() + 8000;
        while (!worker.pendingUI.size && Date.now() < deadline) await delay(20);
        const [approval] = worker.pendingUI.values();
        assert.equal(approval?.method, 'confirm');
        assert.equal(approval.title, 'Native fixture confirmation');
        const otherWorker = [...enabled.workers.values()].find(peer => peer !== worker);
        assert.ok(otherWorker);
        assert.throws(() => enabled.respondToRequest(otherWorker, { id: approval.id, confirmed: true }), /expired/);
        enabled.respondToRequest(worker, { id: approval.id, ...(confirmed ? { confirmed } : { cancelled: true }) });
        await request;
        const notification = confirmed ? 'NATIVE_STEP_CONFIRM_ACCEPTED' : 'NATIVE_STEP_CONFIRM_DECLINED';
        while (!events.slice(from).some(event => event.runtimeId === worker.id && event.message === notification)
          && Date.now() < deadline) await delay(20);
        assert.ok(events.slice(from).some(event => event.runtimeId === worker.id && event.message === notification));
        assert.equal(worker.pendingUI.size, 0);
      }
      await run(worker.rpc, events, 'Read fixture: after confirmations', worker.id);
      assertRead('after confirmations', 'NATIVE_STEP_PACKAGE_TOOL_RESULT');
      context.diagnostic('Confirm accepts and cancels on its owning worker, and the next turn completes');
      await enabled.stopAll();

      const upgrade = join(root, 'upgraded-package');
      await cp(packageSource, upgrade, { recursive: true });
      const upgradedManifest = join(upgrade, 'package.json');
      const upgradedHook = join(upgrade, 'extensions', 'result.ts');
      await writeFile(upgradedManifest, (await readFile(upgradedManifest, 'utf8')).replace('1.0.0', '1.0.1'));
      await writeFile(upgradedHook, (await readFile(upgradedHook, 'utf8')).replace('PACKAGE_TOOL_RESULT', 'PACKAGE_TOOL_RESULT_V2'));
      await profile.install(target.path, upgrade, fingerprintNativeStepSource(upgrade).sha256);
      assert.equal(profile.status()?.enabled, false);
      profile.setEnabled(true);
      const upgraded = openPool(new NativeStepProfile(profile.root));
      const updatedWorker = await upgraded.prepareSaved(process.execPath, entry, cwd, env, target);
      await run(updatedWorker.rpc, events, 'Read fixture: upgraded', updatedWorker.id);
      assertRead('upgraded', 'NATIVE_STEP_PACKAGE_TOOL_RESULT_V2');
      await upgraded.stopAll();

      const invalid = join(root, 'invalid-factory.mjs');
      const invalidSource = 'export default 42;';
      await writeFile(invalid, invalidSource);
      await profile.install(target.path, invalid, digest(invalidSource));
      profile.setEnabled(true);
      const invalidPool = openPool(new NativeStepProfile(profile.root));
      const beforeInvalid = ordinaryTransports;
      await assert.rejects(invalidPool.prepareSaved(process.execPath, entry, cwd, env, target));
      assert.equal(ordinaryTransports, beforeInvalid, 'A failed native startup cannot fall back');
      await invalidPool.stopAll();

      profile.rollback();
      profile.setEnabled(true);
      const rolledBack = openPool(new NativeStepProfile(profile.root));
      const previous = await rolledBack.prepareSaved(process.execPath, entry, cwd, env, target);
      await run(previous.rpc, events, 'Read fixture: rolled back', previous.id);
      assertRead('rolled back', 'NATIVE_STEP_PACKAGE_TOOL_RESULT_V2');
      await rolledBack.stopAll();

      profile.setEnabled(false);
      const reopened = openPool(new NativeStepProfile(profile.root));
      const ordinary = await reopened.prepareSaved(process.execPath, entry, cwd, env, target);
      await run(ordinary.rpc, events, 'Read fixture: revoked', ordinary.id);
      assertRead('revoked');
    } finally {
      await cli.stop();
      await Promise.all(pools.map(pool => pool.stopAll()));
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await removeTestProfile(root);
    }
  });
