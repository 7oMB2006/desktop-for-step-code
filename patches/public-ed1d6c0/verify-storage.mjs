import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { retainTestProfile } from '../../Desktop/scripts/test-profile.mjs';
import { importEnvironment, SessionImports } from '../../Desktop/electron/session-import.ts';

export async function verifyStorage({ desktop, runtime, node, bundle, parent, profile, build, tsx }) {
  await cp(join(desktop, 'electron/session-import.mjs'), join(runtime, 'session-import.mjs'));
  await build({ entryPoints: [join(desktop, 'electron/session-import-sources.mjs')],
    outfile: join(runtime, 'session-import-sources.mjs'), bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire as desktopCreateRequire } from 'node:module'; const require = desktopCreateRequire(import.meta.url);" } });
  const run = (args, env, expected = 0) => {
    const result = spawnSync(process.execPath, ['--import', tsx, ...args], {
      cwd: profile, env, stdio: 'inherit', windowsHide: true, timeout: 120000,
    });
    if (result.error || result.signal || result.status !== expected) retainTestProfile(profile);
    if (result.error) throw result.error;
    assert.equal(result.status, expected);
  };
  const root = join(profile, 'managed');
  const cwd = join(profile, 'project A');
  const codexRoot = join(profile, 'source');
  await Promise.all([mkdir(root), mkdir(cwd), mkdir(join(codexRoot, 'sessions'), { recursive: true })]);
  const source = join(codexRoot, 'sessions/rollout-test.jsonl');
  const attachment = join(codexRoot, 'pixel.png');
  const pixels = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/tUAAAAASUVORK5CYII=', 'base64');
  const timestamp = '2026-11-01T00:00:00.000Z';
  const original = [
    { type: 'session_meta', timestamp, payload: { id: 'fixture', cwd, cli_version: '0.163.0' } },
    { type: 'response_item', timestamp, payload: { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: 'Caption' }, { type: 'input_image', image_url: attachment }] } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n';
  await writeFile(source, original);
  await writeFile(attachment, pixels);
  const env = importEnvironment(root, parent);
  const previous = process.env.DFSC_VERIFY_PREVIEW_RUNTIME;
  const args = JSON.stringify({ root, cwd, codexRoot, node, runtime, bundle, profile, previous });
  const invoke = method => ['--input-type=module', '-e',
    `import { ${method} } from ${JSON.stringify(import.meta.url)}; await ${method}(${args});`];
  // Exit in the gap between publishing the copy and updating the journal.
  run(invoke('exitAfterPublication'), env, 73);
  const imported = join(root, 'sessions/imported');
  const names = await readdir(imported);
  assert.equal(names.length, 1);
  assert.match(names[0], /\.jsonl$/);
  const copy = join(imported, names[0]);
  const published = await readFile(copy, 'utf8');
  assert.ok(published.includes(pixels.toString('base64')));
  run(invoke('verifyRestart'), env);
  assert.deepEqual(await readdir(imported), names);
  assert.equal(await readFile(copy, 'utf8'), published);
  assert.equal(await readFile(source, 'utf8'), original);
  assert.deepEqual(await readFile(attachment), pixels);
  console.log('Import process interruption, restart, explicit retry and stable source bytes passed');
  run(invoke('verifyNewImport'), env);
  run(invoke('verifyCopies'), env);
  if (previous) {
    assert.ok(isAbsolute(previous));
    const manifest = JSON.parse(await readFile(join(previous, 'manifest.json'), 'utf8'));
    assert.equal(manifest.patchedTree, 'd627c7b30f7d282891e01b831fd2134092c760fa');
    for (const method of ['seedPreview', 'continuePreview', 'reopenPreview']) run(invoke(method), env);
    console.log('Packaged d627c7b3 -> candidate -> d627c7b3 scoped attachment round trip passed');
  }
  run(['--test', '--test-concurrency=1', ...['session-import', 'session-import-acceptance', 'migration-sources',
    'session-history', 'session-history-readers', 'session-branching', 'session-move-error']
    .map(name => join(desktop, `tests/${name}.test.ts`))], parent);
}

const load = path => import(pathToFileURL(path).href);
const previewImage = { type: 'image', mimeType: 'image/png', data: 'AQID' };
const previewApi = previous => load(join(previous, 'step/dist/bundle/index.js'));

export async function seedPreview({ previous, cwd, root }) {
  const { SessionManager } = await previewApi(previous);
  const session = SessionManager.create(cwd, join(root, 'sessions'));
  session.appendMessage({ role: 'user', timestamp: 1, content: [previewImage] });
  session.appendMessage({ role: 'assistant', timestamp: 2, content: [{ type: 'text', text: 'old reply' }] });
  await writeFile(join(root, 'preview-path'), session.getSessionFile());
}

export async function continuePreview({ bundle, cwd, root }) {
  const { SessionManager } = await load(join(bundle, 'index.js'));
  const file = await readFile(join(root, 'preview-path'), 'utf8');
  const original = await readFile(file, 'utf8');
  assert.match(original, /dfsc_image_ref/);
  const session = SessionManager.open(file, join(root, 'sessions'), cwd);
  assert.deepEqual(session.buildSessionContext().messages[0].content, [previewImage]);
  assert.equal(await readFile(file, 'utf8'), original);
  session.appendMessage({ role: 'user', timestamp: 3, content: [{ ...previewImage, data: 'BAUG' }] });
  const appended = await readFile(file, 'utf8');
  assert.ok(appended.startsWith(original));
  assert.match(appended.slice(original.length), /dfsc_image_ref/);
}

export async function reopenPreview({ previous, cwd, root }) {
  const { SessionManager } = await previewApi(previous);
  const file = await readFile(join(root, 'preview-path'), 'utf8');
  const session = SessionManager.open(file, join(root, 'sessions'), cwd);
  const messages = session.buildSessionContext().messages;
  assert.deepEqual(messages[0].content, [previewImage]);
  assert.deepEqual(messages.at(-1).content, [{ ...previewImage, data: 'BAUG' }]);
}

export async function exitAfterPublication({ root, cwd, codexRoot, bundle }) {
  const { SessionImportService } = await load(join(bundle, 'index.js'));
  const service = new SessionImportService({ agentDir: join(root, 'agent'), sessionRoot: join(root, 'sessions'),
    onPersisted: () => process.exit(73) });
  const scan = await service.scan({ selectedSource: 'codex', codexRoot });
  assert.deepEqual(scan.errors, []);
  const preview = await service.preview(scan.candidates[0].id);
  const job = await service.start([{ candidateId: preview.id, fingerprint: preview.fingerprint, cwd }]);
  while ((await service.getJob(job.id)).status === 'running') await delay(20);
  assert.fail('Missing publication callback');
}

export async function verifyRestart({ node, runtime, root, cwd, codexRoot }) {
  const service = new SessionImports(node, join(runtime, 'session-import.mjs'), root, () => {});
  try {
    const jobs = await service.jobs();
    assert.deepEqual(jobs.map(job => [job.status, job.results]), [['interrupted', []]]);
    const scan = await service.scan({ source: 'codex', codexRoot });
    assert.deepEqual(scan.errors, []);
    assert.equal(scan.candidates.length, 1);
    const reviewed = await service.preview(scan.candidates[0].id);
    assert.deepEqual(await service.jobs(), jobs);
    const job = await service.start([{ candidateId: reviewed.id, fingerprint: reviewed.fingerprint, cwd }]);
    const deadline = Date.now() + 15000;
    for (;;) {
      const current = (await service.jobs()).find(row => row.id === job.id);
      if (current.status !== 'running') {
        assert.equal(current.status, 'completed');
        assert.deepEqual(current.results.map(result => result.status), ['skipped']);
        assert.ok(!('path' in current.results[0]));
        break;
      }
      assert.ok(Date.now() < deadline, 'Desktop import did not finish');
      await delay(25);
    }
  } finally { await service.close(); }
}

export async function verifyNewImport({ node, runtime, root, cwd, bundle, codexRoot }) {
  const { SessionManager } = await load(join(bundle, 'index.js'));
  const source = join(codexRoot, 'sessions/rollout-test.jsonl');
  const changed = await readFile(source, 'utf8') + JSON.stringify({ type: 'response_item', payload: {
    type: 'message', role: 'user', content: [{ type: 'input_text', text: 'new revision' }] } }) + '\n';
  await writeFile(source, changed);
  const service = new SessionImports(node, join(runtime, 'session-import.mjs'), root, () => {});
  try {
    const scan = await service.scan({ source: 'codex', codexRoot });
    const reviewed = await service.preview(scan.candidates[0].id);
    const job = await service.start([{ candidateId: reviewed.id, fingerprint: reviewed.fingerprint, cwd }]);
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const current = (await service.jobs()).find(row => row.id === job.id);
      if (current.status === 'running') { await delay(25); continue; }
      assert.equal(current.status, 'completed');
      const [result] = current.results;
      assert.equal(result.status, 'imported');
      assert.ok(!('path' in result));
      const file = join(root, 'sessions/imported', `${result.sessionId}.jsonl`);
      const messages = SessionManager.open(file).buildSessionContext().messages;
      assert.match(JSON.stringify(messages), /new revision/);
      assert.equal((await readdir(join(root, 'sessions/imported'))).length, 2);
      assert.equal(await readFile(source, 'utf8'), changed);
      return;
    }
    assert.fail('Desktop import did not finish');
  } finally { await service.close(); }
}

export async function verifyCopies({ bundle, runtime, root, cwd, profile }) {
  const api = await load(join(bundle, 'index.js'));
  const { prepareSelectedSessionCopy, readHistorySource } = await load(join(runtime, 'session-history.mjs'));
  const { parseNativeSession } = await load(join(runtime, 'session-import-sources.mjs'));
  const sessions = join(root, 'sessions');
  const session = api.SessionManager.create(cwd, sessions);
  const image = { type: 'image', mimeType: 'image/png', data: 'AQID' };
  const first = session.appendMessage({ role: 'user', timestamp: 1, content: [image] });
  const entryId = session.appendMessage({ role: 'user', timestamp: 2, content: 'second' });
  const leafId = session.appendMessage({ role: 'assistant', timestamp: 3, content: [{ type: 'text', text: 'reply' }] });
  const file = session.getSessionFile();
  const id = session.getSessionId();
  const raw = await readFile(file, 'utf8');
  const read = (path, sessionId) => readHistorySource(api, sessions, path, sessionId, undefined, true, cwd);
  const params = { sessionPath: file, sessionId: id, cwd, entryId, leafId, kind: 'fork' };
  const copy = options => prepareSelectedSessionCopy(api, sessions, { ...params, ...options });
  await assert.rejects(copy({ leafId: first }), /changed/);
  const scope = bytes => JSON.parse(bytes.split('\n')[1]).message.content[0].scope;
  assert.match(scope(raw), /^[a-f0-9]{64}$/);
  for (const [options, count] of [[{}, 1], [{ kind: 'clone', entryId: leafId }, 3]]) {
    const branch = await copy(options);
    const history = await read(branch.path, branch.id);
    assert.equal(history.messages.length, count);
    assert.deepEqual(history.messages[0].content, [image]);
    assert.notEqual(branch.id, id);
    const branchScope = scope(await readFile(branch.path, 'utf8'));
    assert.match(branchScope, /^[a-f0-9]{64}$/);
    assert.notEqual(branchScope, scope(raw));
  }
  assert.equal(await readFile(file, 'utf8'), raw);
  const native = join(sessions, 'native.jsonl');
  const rows = raw.trimEnd().split('\n').map(line => JSON.parse(line));
  rows[1].message.content = [{ ...image, attachment: { id: 'untrusted' } }];
  const mixed = rows.map(row => JSON.stringify(row)).join('\n');
  await writeFile(native, mixed);
  assert.throws(() => parseNativeSession('step-cli', Buffer.from(mixed)), /verified inline export/);
  await assert.rejects(read(native, id), /attachment-invalid/);
  assert.throws(() => api.SessionManager.open(native, sessions, cwd), /attachment-invalid/);
  assert.equal(await readFile(native, 'utf8'), mixed);
  const other = join(profile, 'project B');
  await mkdir(other);
  assert.throws(() => api.SessionManager.open(file, sessions, other), /attachment-scope/);
  const portable = join(profile, 'portable.jsonl');
  api.exportInlineSessionImages({ root: sessions, file, cwd, sessionId: id }, portable);
  const moved = api.SessionManager.forkFrom(portable, other, sessions);
  assert.deepEqual(moved.buildSessionContext().messages[0].content, [image]);
  assert.equal(moved.getCwd(), other);
  assert.notEqual(moved.getSessionId(), id);
  assert.equal(await readFile(file, 'utf8'), raw);
  console.log('Real snapshot fork and clone, stale leaf, native reference refusal and portable remap passed');
}
