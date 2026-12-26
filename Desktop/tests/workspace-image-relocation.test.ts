import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, link, mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { mkdtemp } from '../scripts/test-profile.mjs';
import { prepareSessionMove, recoverSessionMove } from '../electron/session-move-files';
// @ts-expect-error The admin adapter is staged verbatim.
import { stageSessionMove, readSessionHistory } from '../electron/session-history.mjs';

const bundle = resolve('runtime/step/dist/bundle/index.js');
const upstream = existsSync(bundle) ? await import(pathToFileURL(bundle).href) : undefined;
const skip = !upstream?.hydrateSessionImageEntries;
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/tUAAAAASUVORK5CYII=', 'base64');

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-relocate-')));
  const cwd = join(root, 'old'), destination = join(root, 'renamed'), sessions = join(root, 'sessions');
  await mkdir(cwd);
  await mkdir(sessions);
  const history = async (sessionId: string, withImage = true) => {
    const name = sessionId + '.jsonl', file = join(sessions, name);
    const scope = digest(JSON.stringify([process.platform === 'win32' ? cwd.toLowerCase() : cwd, sessionId, name]));
    const ref = { type: 'dfsc_image_ref', version: 1, bytes: image.length, mimeType: 'image/png', sha256: digest(image), scope };
    const folder = join(sessions, '.dfsc-images-v1', scope), blob = join(folder, ref.sha256);
    if (withImage) {
      await mkdir(folder, { recursive: true });
      await writeFile(blob, image);
    }
    const original = [
      { type: 'session', version: 3, id: sessionId, cwd },
      { type: 'message', id: 'a', parentId: null, message: { role: 'user', timestamp: 1,
        content: [{ type: 'text', text: 'hello' }, ...(withImage ? [ref] : [])] } },
    ].map(row => JSON.stringify(row)).join('\r\n') + '\r\n';
    await writeFile(file, original);
    return { move: { sessionId, file, cwd, destination }, blob, original, ref };
  };
  const first = await history('one'), second = await history('two'), text = await history('text', false);
  await rename(cwd, destination);
  const stage = (input: typeof first.move & { token: string }) =>
    stageSessionMove(upstream, sessions, { ...input, relocation: true });
  const prepare = () => prepareSessionMove(root, [first.move, text.move, second.move], stage);
  return { root, sessions, first, second, text, stage, prepare };
}

test('locating a renamed project rebinds its image histories together and leaves plain text intact', { skip }, async () => {
  const { root, sessions, first, second, text, stage, prepare } = await fixture();
  const { cwd, destination } = first.move;
  assert.equal(await stage({ ...text.move, token: randomUUID() }), null);
  const verify = async (project: string) => {
    for (const { move, blob } of [first, second]) {
      const result = await readSessionHistory(upstream, sessions, move.file, move.sessionId, undefined, project);
      assert.equal(result.unavailable, undefined);
      assert.equal(result.messages[0].content[1].data, image.toString('base64'));
      assert.deepEqual(await readFile(blob), image);
    }
    assert.equal(await readFile(text.move.file, 'utf8'), text.original);
  };
  await prepare();
  await recoverSessionMove(root, undefined);
  for (const { move, original } of [first, second]) assert.equal(await readFile(move.file, 'utf8'), original);
  await prepare();
  await recoverSessionMove(root, { one: destination, two: destination, text: destination });
  await verify(destination);
  await mkdir(cwd);
  const wrong = await readSessionHistory(upstream, sessions, first.move.file, 'one', undefined, cwd);
  assert.equal(wrong.unavailable, 'attachment-scope');
});

test('oversized text can still relocate, but image histories keep the size limit', { skip }, async () => {
  const { first, text, stage } = await fixture();
  const padding = Buffer.alloc(1024 * 1024, 32);
  for (const { move } of [text, first]) {
    for (let i = 0; i < 64; i++) await appendFile(move.file, padding);
  }
  const before = await stat(text.move.file);
  assert.equal(await stage({ ...text.move, token: randomUUID() }), null);
  assert.equal((await stat(text.move.file)).mtimeMs, before.mtimeMs);
  await assert.rejects(stage({ ...first.move, token: randomUUID() }), /attachment-limit/);
});

test('a conflicting write during publication restores only the histories already replaced', async () => {
  const { root, sessions, first, second, text } = await fixture();
  const external = second.original + JSON.stringify({ type: 'message', id: 'external' });
  await assert.rejects(prepareSessionMove(root, [first.move, second.move, text.move], async ({ file, token }) => {
    if (file === text.move.file) {
      await writeFile(second.move.file, external);
      return null;
    }
    const original = await readFile(file);
    await writeFile(`${file}.${token}`, 'staged');
    return { original: digest(original), moved: digest('staged') };
  }), /attachment-conflict/);
  assert.equal(await readFile(first.move.file, 'utf8'), first.original);
  assert.equal(await readFile(second.move.file, 'utf8'), external);
  assert.ok(!existsSync(join(root, 'session-move.pending')));
  assert.ok(!(await readdir(sessions)).some(name => name.includes('.jsonl.')));
});

test('missing old folder does not authorize a foreign scope, unsafe link or broken image', { skip }, async () => {
  const { root, sessions, first, second, prepare } = await fixture();
  const { move, blob, ref, original } = second;
  const check = async (reason: RegExp) => {
    await assert.rejects(prepare(), reason);
    assert.equal(await readFile(first.move.file, 'utf8'), first.original);
    assert.ok(!existsSync(join(root, 'session-move.pending')));
  };
  await assert.rejects(stageSessionMove(upstream, sessions, { ...move, token: randomUUID() }), /attachment-scope/);
  await writeFile(move.file, original.replace(ref.scope, first.ref.scope));
  await check(/attachment-scope/);
  await writeFile(move.file, original.replace(JSON.stringify(move.cwd), JSON.stringify(join(root, 'foreign'))));
  await check(/attachment-scope/);
  await writeFile(move.file, original.replace('image/png', 'text/plain'));
  await check(/attachment-invalid/);
  await writeFile(move.file, original.replace('"version":1', '"version":1,"data":""'));
  await check(/attachment-invalid/);
  await writeFile(move.file, original.replace('"dfsc_image_ref"', '"image","attachment":{}'));
  await check(/attachment-invalid/);
  await writeFile(move.file, original);
  await unlink(blob);
  await check(/attachment-missing/);
  await writeFile(blob, Buffer.alloc(image.length));
  await check(/attachment-corrupt/);
  await writeFile(blob, image);
  await link(blob, join(root, 'alias'));
  await check(/attachment-scope/);
  await unlink(join(root, 'alias'));
  const finish = await prepare();
  await finish!(false);
  assert.equal(await readFile(move.file, 'utf8'), original);
});

test('relocation checks the destination copy even when the original folder is still present', { skip }, async () => {
  const { root, sessions, first, stage } = await fixture();
  const { move, original, ref } = first;
  await assert.rejects(stage({ ...move, token: randomUUID(), cwd: join(root, 'different') }), /attachment-scope/);
  await mkdir(move.cwd);
  const key = process.platform === 'win32' ? move.destination.toLowerCase() : move.destination;
  const folder = join(sessions, '.dfsc-images-v1', digest(JSON.stringify([key, move.sessionId, 'one.jsonl'])));
  await mkdir(folder);
  await writeFile(join(folder, ref.sha256), Buffer.alloc(image.length));
  await assert.rejects(prepareSessionMove(root, move, stage), /attachment-corrupt/);
  assert.equal(await readFile(move.file, 'utf8'), original);
  await unlink(join(folder, ref.sha256));
  const finish = await prepareSessionMove(root, move, stage);
  await finish!(true);
  const history = await readSessionHistory(upstream, sessions, move.file, move.sessionId, undefined, move.destination);
  assert.equal(history.unavailable, undefined);
  assert.equal(history.messages[0].content[1].data, image.toString('base64'));
});
