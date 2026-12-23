import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RpcProcess, isolatedEnvironment } from '../../Desktop/electron/runtime.ts';
import { candidateRuntimeBaseline, readRuntimeBaseline } from '../../Desktop/scripts/runtime-baseline.mjs';
import { retainTestProfile } from '../../Desktop/scripts/test-profile.mjs';
import { sha256Tree } from '../../Desktop/scripts/verification-artifacts.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = async file => sha(await readFile(file));
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const entry = 'step/dist/bundle/step.js';
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/tUAAAAASUVORK5CYII=';
const image = { type: 'image', data: pixel, mimeType: 'image/png' };

async function snapshot(root) {
  const files = {};
  for (const item of await readdir(root, { recursive: true, withFileTypes: true })) {
    const file = join(item.parentPath, item.name);
    assert.ok(!item.isSymbolicLink() && (item.isDirectory() || item.isFile()), 'Unexpected fixture link or special file');
    files[file.slice(root.length)] = item.isFile() ? await digest(file) : 'directory';
  }
  return files;
}

export async function verifyInputs(runtime, candidate, dedicated = false) {
  const supplied = process.env.DFSC_VERIFY_V018_RUNTIME;
  assert.ok(supplied && isAbsolute(supplied), 'Set DFSC_VERIFY_V018_RUNTIME to a trusted, staged v018 runtime');
  const previous = await realpath(supplied);
  const expected = process.env.DFSC_VERIFY_V018_SHA256;
  if (expected !== undefined) assert.equal(await sha256Tree(previous), expected, 'Unexpected v018 control tree');
  const old = await json(join(previous, 'manifest.json'));
  for (const field of ['evaluationOnly', 'dailyCandidate', 'runtimeCandidate', 'windowsResidentJobSha256', 'taskResourceHelperSha256'])
    assert.equal(old[field], undefined, `Unexpected v018 control field: ${field}`);
  const { manifest } = await readRuntimeBaseline('v018');
  assert.equal(process.platform, 'win32');
  assert.equal(old.commit, manifest.commit);
  assert.equal(old.platform, process.platform);
  assert.equal(old.arch, process.arch);
  assert.equal(old.node, process.version);
  assert.equal(old.entry, entry);
  assert.deepEqual(old.patches, manifest.patchIds);
  assert.deepEqual(old.patchedSourceHashes, manifest.patchedSources);
  assert.deepEqual(old.upstreamCommits, manifest.upstream.commits.map(c => c.sha));
  const current = await json(join(runtime, 'manifest.json'));
  assert.equal(current.commit, candidate.upstreamCommit);
  assert.equal(current.tree, candidate.pluginBridge.patchedTree);
  assert.equal(current.evaluationOnly, dedicated ? undefined : true);
  assert.equal(current.runtimeCandidate, dedicated ? candidateRuntimeBaseline : undefined);
  if (dedicated) {
    const { manifest: pin } = await readRuntimeBaseline(candidateRuntimeBaseline, { allowCandidate: true });
    assert.equal(current.commit, pin.commit);
    assert.equal(current.tree, pin.tree);
    assert.deepEqual(current.patches, pin.patchIds);
    assert.deepEqual(current.patchSha256, pin.patches);
    assert.deepEqual(current.patchedSourceHashes, pin.patchedSources);
  }
  for (const dir of [previous, runtime]) {
    assert.equal(await digest(join(dir, 'node/node.exe')), old.nodeSha256);
    console.log(dir === previous ? 'v018' : 'candidate', 'CLI / SDK SHA256:',
      await digest(join(dir, entry)), await digest(join(dir, 'step/dist/bundle/index.js')));
  }
  return previous;
}

export async function verifyUpgrade({ runtime, profile, parent, prelude, candidate, dedicated = false }) {
  const previous = await verifyInputs(runtime, candidate, dedicated);
  // Cron ownership binds absolute paths. Switch the complete fixture only with all clients closed.
  const base = await realpath(profile);
  const live = join(base, 'active');
  const backup = join(base, 'frozen-v018');
  const upgraded = join(base, 'upgraded');
  const restored = join(base, 'restored-v018');
  const user = join(live, 'userData');
  const root = join(user, 'step-runtime');
  const project = join(live, 'project with spaces');
  const cron = join(project, '.stepcode/cron/tasks.json');
  const prefs = join(user, 'preferences.json');
  const builtins = new Map([
    ['stepcode-plugin-creator', 'extension-creators'],
    ['stepcode-skill-creator', 'extension-creators'],
    ['steppage-site', 'steppage'],
  ].map(([skill, plugin]) => [`$${skill}`, join(root, 'plugins', plugin, 'skills', skill, 'SKILL.md')]));
  const sessionId = randomUUID();
  const file = join(root, 'sessions', `${sessionId}.jsonl`);
  const marker = 'upgradecanary';
  const original = 'legacycanary';
  let turn, unexpected;
  const requests = [];
  const model = createServer(async (req, res) => {
    try {
      assert.ok(turn, 'Unexpected model request during cold open or rollback');
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer local-only');
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const { messages } = JSON.parse(raw);
      const submitted = messages.filter(m => m.role === 'user' && JSON.stringify(m.content).includes(turn));
      assert.equal(submitted.length, 1);
      if (turn === marker) assert.ok(JSON.stringify(submitted[0]).includes(pixel));
      assert.ok(!raw.includes('inactiveleaf'));
      assert.ok(raw.includes(original) && raw.includes(pixel));
      requests.push(turn);
      const delta = { role: 'assistant', content: `reply-${turn}` };
      turn = undefined;
      const data = { id: randomUUID(), object: 'chat.completion.chunk', model: 'fixture',
        choices: [{ index: 0, delta, finish_reason: 'stop' }] };
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`);
    } catch (error) { unexpected ??= error; res.writeHead(400).end(); }
  });
  await new Promise(done => model.listen(0, '127.0.0.1', done));
  const port = model.address().port;
  const env = {
    ...isolatedEnvironment(root, parent), STEPCODE_DISABLE_TELEMETRY: '1', STEPCODE_CONFIG_PATH: join(root, 'models.json'),
    STEPCODE_DESKTOP_AUTH_PATH: join(root, 'auth.json'), STEPCODE_DESKTOP_AUTH_DATA: '{}', DESKTOP_CRON_STATE: '1',
    NODE_OPTIONS: prelude(`import { Socket } from 'node:net';
      const connect = Socket.prototype.connect;
      Socket.prototype.connect = function (...args) {
        const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
        if (opts?.host !== '127.0.0.1' || Number(opts.port) !== ${port}) throw new Error('Only the fixture model is available');
        return connect.apply(this, args);
      };`),
  };
  const wait = async (probe, label) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (unexpected) throw unexpected;
      if (await probe()) return;
      await delay(60);
    }
    assert.fail(`Timed out: ${label}`);
  };
  let job;
  const visit = async (dir, stage) => {
    const isNew = dir === runtime;
    const after = stage === 'reopen';
    const events = [];
    const rpc = new RpcProcess(event => events.push(event));
    const admin = new RpcProcess(() => {});
    const node = join(dir, 'node/node.exe');
    const before = await readFile(file, 'utf8');
    const manage = (action, data) => rpc.request('desktop_cron', { action, sessionId, ...data });
    try {
      console.log(`Profile ${stage}: opening ${isNew ? 'candidate' : 'v018'}`);
      rpc.start(node, join(dir, entry), project, env, ['--no-skills', '--no-context-files',
        '--include-live-events', '--provider', 'fixture', '--model', 'fixture']);
      await rpc.request('get_state');
      assert.equal((await rpc.request('switch_session', { sessionPath: file, cwdOverride: project })).cancelled, false);
      const state = await rpc.request('get_state');
      assert.equal(state.sessionId, sessionId);
      assert.equal(state.sessionFile, file);
      assert.equal(state.autoCompactionEnabled, false);
      const { messages } = await rpc.request('get_messages');
      assert.ok(JSON.stringify(messages).includes(original));
      assert.ok(!JSON.stringify(messages).includes('inactiveleaf'));
      assert.equal(JSON.stringify(messages).includes(marker), after);
      const replies = messages.filter(m => m.role === 'assistant').map(m => JSON.stringify(m.content));
      assert.equal(replies.length, stage === 'seed' ? 0 : after ? 2 : 1);
      if (stage !== 'seed') assert.ok(replies[0].includes('reply-seedturn'));
      if (after) assert.ok(replies[1].includes(`reply-${marker}`));
      assert.equal(messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
        .filter(block => block.type === 'image' && block.data === pixel).length, after ? 2 : 1);
      if (stage === 'seed') {
        const created = (await manage('create', { cron: '0 1 * * *', prompt: 'do-not-run',
          recurring: false, durable: true, runAt: Date.now() + 86400000 })).result;
        job = (await manage('update', { jobId: created.id, expected: created.revision, paused: true })).result;
      }
      const { jobs } = await manage('list');
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].id, job.id);
      assert.equal(jobs[0].status, 'paused');
      assert.equal(jobs[0].sessionFile, file);
      assert.equal(jobs[0].sessionId, sessionId);
      await assert.rejects(manage('list', { sessionId: 'wrong-owner' }), /Session changed/);
      if (stage === 'seed' || stage === 'upgrade') {
        turn = isNew ? marker : 'seedturn';
        await rpc.request('prompt', { message: turn, ...(isNew ? { images: [image] } : {}) });
        await wait(() => events.some(e => e.type === 'agent_settled'), 'fixture reply');
        const text = JSON.stringify((await rpc.request('get_messages')).messages.at(-1));
        assert.ok(text.includes(`reply-${isNew ? marker : 'seedturn'}`), 'Expected a persisted fixture response');
      }
      admin.start(node, join(dir, 'admin.mjs'), project, env);
      const settings = await admin.request('compaction_settings');
      assert.equal(settings.enabled, false);
      assert.equal(settings.triggerRatio, 0.73);
      assert.equal(settings.tokenLimit, 19000);
      const search = text => admin.request('session_search', { query: { text, id: randomUUID() } });
      await wait(async () => (await search(original)).hits.some(hit => hit.sessionId === sessionId), 'original search hit');
      assert.equal((await search(marker)).hits.some(hit => hit.sessionId === sessionId), isNew);
    } finally {
      await Promise.all([rpc.stop(), admin.stop()]);
    }
    const bytes = await readFile(file, 'utf8');
    assert.ok(bytes.startsWith(before), 'History must remain an append-only prefix');
    const additions = bytes.slice(before.length).trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    const discovery = row => row.type === 'custom' && row.customType === 'step.activity'
      && row.data?.sessionId === sessionId && row.data.kind === 'skill' && row.data.stage === 'discovered'
      && builtins.has(row.data.name) && builtins.get(row.data.name) === row.data.resourceId;
    for (const row of additions.filter(row => row.customType === 'step.activity' && row.data?.kind === 'skill')) {
      assert.ok(isNew && discovery(row), 'Unexpected skill activity in isolated profile');
      assert.equal(await realpath(row.data.resourceId), row.data.resourceId);
    }
    if (stage === 'rollback' || after) {
      let leaf = JSON.parse(before.trim().split(/\r?\n/).at(-1)).id;
      for (const row of additions) {
        assert.equal(row.parentId, leaf);
        assert.ok(discovery(row) || (row.type === 'custom' && row.customType === 'step.activity_capabilities'
          && row.data?.sessionId === sessionId), 'Unexpected write on cold open');
        leaf = row.id;
      }
    } else {
      assert.ok(additions.some(row => row.message?.role === 'assistant' && JSON.stringify(row).includes('reply-')));
    }
    assert.equal(bytes.includes('dfsc_image_ref'), isNew);
    assert.equal(bytes.includes(marker), isNew);
    if (unexpected) throw unexpected;
  };
  try {
    for (const dir of ['agent', 'plugins', 'sessions']) await mkdir(join(root, dir), { recursive: true });
    await mkdir(join(project, '.stepcode/cron'), { recursive: true });
    await writeFile(prefs, JSON.stringify({ language: 'en', workspaces: [project], workspace: project }));
    await writeFile(join(root, 'agent/trust.json'), JSON.stringify({ [project]: true }));
    await writeFile(join(root, 'plugins/.stepcode-preinstalled'), '["steppage"]');
    await writeFile(join(root, 'config.toml'), `defaultProvider = "fixture"
defaultModel = "fixture"
permissionPreset = "ask"
[telemetry]
enabled = false
[retry]
enabled = false
[mcp_servers.steppage__steppage]
enabled = false
[compaction]
enabled = false
triggerRatio = 0.73
tokenLimit = 19000
`);
    await writeFile(env.STEPCODE_CONFIG_PATH, JSON.stringify({ providers: { fixture: {
      baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-completions', apiKey: 'local-only',
      models: [{ id: 'fixture', name: 'Fixture', contextWindow: 65536, maxTokens: 2048, input: ['text', 'image'] }],
    } } }));
    const timestamp = new Date().toISOString();
    const message = (id, parentId, content) => ({ type: 'message', id, parentId, timestamp,
      message: { role: 'user', timestamp: Date.parse(timestamp), content } });
    await writeFile(file, [{ type: 'session', version: 3, id: sessionId, cwd: project, timestamp },
      message('picture', null, [{ type: 'text', text: 'legacy picture' }, image]),
      message('inactive', 'picture', 'inactiveleaf'), message('active', 'picture', original),
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    await visit(previous, 'seed');
    const frozen = await snapshot(live);
    const protectedFiles = [cron, prefs, env.STEPCODE_CONFIG_PATH, join(root, 'agent/trust.json'), join(root, 'config.toml')];
    const preserved = () => Promise.all(protectedFiles.map(digest));
    const immutable = await preserved();
    const copy = async () => {
      await cp(backup, live, { recursive: true, force: false, errorOnExist: true });
      assert.deepEqual(await snapshot(live), frozen);
    };
    await rename(live, backup);
    await copy();
    await visit(runtime, 'upgrade');
    assert.deepEqual(await preserved(), immutable);
    const written = await snapshot(live);
    await rename(live, upgraded);
    await copy();
    await visit(previous, 'rollback');
    assert.deepEqual(await preserved(), immutable);
    assert.deepEqual(await snapshot(upgraded), written);
    await rename(live, restored);
    await rename(upgraded, live);
    await visit(runtime, 'reopen');
    assert.deepEqual(await preserved(), immutable);
    assert.deepEqual(await snapshot(backup), frozen);
    assert.deepEqual(requests, ['seedturn', marker]);
    console.log('v018 -> candidate -> restored v018 -> reopened candidate: branch, images, search, settings, paused Cron and frozen snapshot passed');
  } catch (error) {
    retainTestProfile(profile);
    throw error;
  } finally {
    model.closeAllConnections();
    model.close();
  }
}
