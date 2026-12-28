import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile, cp, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';
import { prepareSessionMove, recoverSessionMove } from '../electron/session-move-files';
// @ts-expect-error Staged runtime adapter.
import { stageSessionMove } from '../electron/session-history.mjs';
import { mkdtemp } from '../scripts/test-profile.mjs';
// @ts-expect-error Native background launcher.
import { launchDesktopAcceptance } from '../scripts/desktop-acceptance.mjs';
// @ts-expect-error Native shutdown helper.
import { closeDesktopFixtureAndWait } from '../scripts/close-desktop-fixture.mjs';

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
async function fixture() {
  const build = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-move-')));
  const profile = join(build, 'profile'), root = join(profile, 'step-runtime'), sessions = join(root, 'sessions');
  const cwd = join(profile, 'source'), destination = join(profile, 'target');
  for (const dir of [sessions, cwd, destination]) await mkdir(dir, { recursive: true });
  const file = join(sessions, 'history.jsonl'), sessionId = 'history';
  const move = { file, sessionId, cwd, destination };
  const header = { type: 'session', version: 3, id: sessionId, cwd, timestamp: new Date().toISOString() };
  const original = JSON.stringify(header) + '\n';
  await writeFile(file, original);
  return { build, profile, root, sessions, move, header, original };
}

test('move rolls back before preference commit and recovers either side of interrupted publication', async () => {
  const { root, move, original, header } = await fixture();
  const next = JSON.stringify({ ...header, cwd: move.destination }) + '\n';
  const stage = async ({ token }: { token: string }) => {
    await writeFile(`${move.file}.${token}`, next);
    return { original: digest(original), moved: digest(next) };
  };
  const finish = await prepareSessionMove(root, move, stage);
  await finish!(false);
  assert.equal(await readFile(move.file, 'utf8'), original);
  await prepareSessionMove(root, move, stage);
  await recoverSessionMove(root, undefined);
  assert.equal(await readFile(move.file, 'utf8'), original);
  await prepareSessionMove(root, move, stage);
  await recoverSessionMove(root, { history: move.destination });
  assert.equal(await readFile(move.file, 'utf8'), next);
});

const candidate = process.env.DFSC_MOVE_TEST_RUNTIME;
test('candidate: first image after moving a text history persists under the new project', { skip: !candidate }, async () => {
  const { root, sessions, move, original } = await fixture();
  const upstream = await import(pathToFileURL(join(candidate!, 'step/dist/bundle/index.js')).href);
  await writeFile(move.file, original + JSON.stringify({ type: 'message', id: 'text', parentId: null,
    timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello', timestamp: Date.now() } }) + '\n');
  const finish = await prepareSessionMove(root, move, input => stageSessionMove(upstream, sessions, input));
  await finish!(true);
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/tUAAAAASUVORK5CYII=';
  const previous = process.env;
  try {
    process.env = { ...previous, STEP_CLIENT: 'desktop-for-step-code', STEP_CODING_AGENT_SESSION_DIR: sessions };
    const manager = upstream.SessionManager.open(move.file, sessions);
    assert.equal(manager.getCwd(), move.destination);
    manager.appendMessage({ role: 'user', timestamp: Date.now(), content: [{ type: 'image', mimeType: 'image/png', data }] });
    const rows = (await readFile(move.file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.at(-1).message.content[0].type, 'dfsc_image_ref');
    const verified = upstream.hydrateSessionImageEntries(rows, { ...move, root: sessions, cwd: move.destination });
    assert.equal(verified.at(-1).message.content[0].data, data);
  } finally { process.env = previous; }
});

test('candidate: hidden Desktop verifies scoped history across move, restart and return', { skip: !candidate }, async () => {
  const { build, profile, root, sessions, move, header, original } = await fixture();
  const runtime = join(build, 'runtime');
  await mkdir(runtime);
  for (const entry of await readdir(candidate!, { withFileTypes: true })) {
    const source = join(candidate!, entry.name), target = join(runtime, entry.name);
    if (entry.isDirectory()) await symlink(source, target, 'junction');
    else await cp(source, target);
  }
  for (const name of ['admin.mjs', 'session-history.mjs']) await cp(resolve('electron', name), join(runtime, name));
  const upstream = await import(pathToFileURL(join(runtime, 'step/dist/bundle/index.js')).href);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgQIAK7Z9WQAAAABJRU5ErkJggg==', 'base64');
  const key = (s: string) => process.platform === 'win32' ? s.toLowerCase() : s;
  const scope = digest(JSON.stringify([key(move.cwd), move.sessionId, 'history.jsonl']));
  const ref = { type: 'dfsc_image_ref', version: 1, bytes: image.length, sha256: digest(image), mimeType: 'image/png', scope };
  const dir = join(sessions, '.dfsc-images-v1', scope);
  await mkdir(dir, { recursive: true });
  const blob = join(dir, ref.sha256);
  const history = original + Array.from({ length: 34 }, (_, i) => JSON.stringify({
    type: 'message', id: `m${i}`, parentId: i ? `m${i - 1}` : null, timestamp: header.timestamp,
    message: { role: 'user', timestamp: Date.now(), content: [{ type: 'text', text: 'fixture' }, ref] },
  }) + '\n').join('');
  await writeFile(move.file, history);
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ workspaces: [move.cwd, move.destination], autoCheckUpdates: false }));
  await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'test-only',
    models: [{ id: 'fixture', name: 'Fixture', contextWindow: 32768, maxTokens: 1024 }],
  } } }));
  const verify = async (cwd: string, other: string) => {
    const rows = (await readFile(move.file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const auth = { root: sessions, file: move.file, sessionId: move.sessionId, cwd };
    assert.throws(() => upstream.hydrateSessionImageEntries(rows, { ...auth, cwd: other }), /attachment-scope/);
    const result = upstream.hydrateSessionImageEntries(rows, auth);
    for (let i = 1; i <= 34; i++) assert.equal(result[i].message.content[1].data, image.toString('base64'));
  };
  for (const first of [true, false]) {
    const app = await launchDesktopAcceptance(electron, { args: [resolve('.')], cwd: build,
      env: { ...process.env, DESKTOP_TEST_USER_DATA: profile }, timeout: 60000 });
    try {
      const page = await app.firstWindow();
      await page.waitForURL('**/renderer/index.html');
      await page.waitForFunction(() => window.desktop?.snapshot);
      await page.evaluate(() => window.desktop!.finishFirstRun('skipped'));
      const run = (destination: string) => page.evaluate((path: string) => window.desktop!.moveSessionToProject('history', path), destination);
      if (first) {
        await assert.rejects(run(move.destination), /attachment-missing/);
        await writeFile(blob, Buffer.alloc(image.length));
        await assert.rejects(run(move.destination), /attachment-corrupt/);
        assert.equal(await readFile(move.file, 'utf8'), history);
        await writeFile(blob, image);
        await verify(move.cwd, move.destination);
      } else {
        await verify(move.destination, move.cwd);
        const reading = await page.evaluate(() => window.desktop!.sessionReading('history', 1));
        assert.equal(reading?.messages?.length, 34);
        assert.equal(reading.messages[0].content[1].data, image.toString('base64'));
      }
      const destination = first ? move.destination : move.cwd;
      const result = await run(destination);
      assert.equal(result.preferences.workspaceSessionRedirects.history, destination);
      await verify(destination, first ? move.cwd : move.destination);
    } finally { await closeDesktopFixtureAndWait(app); }
  }
});
