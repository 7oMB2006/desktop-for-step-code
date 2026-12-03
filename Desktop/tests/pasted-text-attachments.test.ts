import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, realpath, rm, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileReferenceMessage } from '../electron/attachment-utils';
import { ComposerStore } from '../electron/composer-store';
import { FilePreviews } from '../electron/file-previews';
import { PastedTextAttachments } from '../electron/pasted-text-attachments';
import { MAX_PASTED_TEXT_BYTES } from '../src/attachment-limits';
import { attachmentPresentation } from '../src/attachment-references';
import { composerKey } from '../src/window-conversation';

const owner = { sessionId: 'session-one' }, other = { sessionId: 'session-two' };
const noHistory = async () => false;
const ownerOnly = async () => { assert.fail('A primary owner must not re-read its session history'); };
const filename = 'pasted-text.txt';

async function setup(t: TestContext) {
  const temp = await realpath(tmpdir());
  const profile = await realpath(await mkdtemp(join(temp, 'dfsc-managed-paste-')));
  assert.equal(dirname(profile), temp);
  assert.ok(basename(profile).startsWith('dfsc-managed-paste-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const directory = join(profile, 'attachments', 'pasted-text');
  const stage = (id: string) => join(directory, 'staging', id, filename);
  const durable = (id: string) => join(directory, id, filename);
  const files = new PastedTextAttachments(profile, value => composerKey(composers.owner(value)));
  const composers: ComposerStore = new ComposerStore(() => {}, (value, item) => files.accepts(value, item));
  return { profile, directory, stage, durable, files, composers };
}

test('pasted text preserves exact UTF-8, including the BOM, whitespace, and CRLF', async t => {
  const { files, stage, durable } = await setup(t);
  const content = '\uFEFF \u6c49\u5b57\u{1f680}\r\n\t<&view>\r\n\r\n';
  const item = await files.import(owner, content);
  assert.deepEqual(item, { kind: 'file', source: 'paste', id: item.id, name: filename, size: Buffer.byteLength(content) });
  assert.deepEqual(await readFile(stage(item.id)), Buffer.from(content));
  assert.deepEqual(await files.preview(owner, item.id, ownerOnly), {
    id: item.id, name: filename, path: filename, size: item.size, mode: 'text', pastedText: true, text: content,
  });
  await assert.rejects(stat(durable(item.id)), { code: 'ENOENT' });
});

test('pasted text rejects oversized UTF-8, invalid Unicode, and empty input without making files', async t => {
  const { files, directory } = await setup(t);
  const boundary = '\u{1f680}'.repeat(MAX_PASTED_TEXT_BYTES / 4);
  for (const value of [undefined, '', 123]) await assert.rejects(files.import(owner, value), /empty/);
  await assert.rejects(files.import(owner, '\uD800'), /invalid Unicode/);
  await assert.rejects(files.import(owner, boundary + 'a'), /exceeds 1 MiB/);
  await assert.rejects(stat(directory), { code: 'ENOENT' });
  const item = await files.import(owner, boundary);
  assert.equal(item.size, MAX_PASTED_TEXT_BYTES);
  assert.equal((await files.preview(owner, item.id, ownerOnly)).text, boundary);
});

test('unpublished pastes are conversation-owned and do not extend generic file preview permissions', async t => {
  const { profile, files, stage, composers } = await setup(t);
  const item = await files.import(owner, 'private paste');
  assert.throws(() => composers.write({ owner: other, revision: 0, value: { attachments: [item] } }), /unavailable/);
  assert.throws(() => composers.write({ owner, revision: 0, value: { attachments: [{ ...item, size: 99 }] } }), /unavailable/);
  await assert.rejects(files.preview(other, item.id, async () => true), /unavailable/);
  await assert.rejects(files.preview(owner, '../owner.json', noHistory), /unavailable/);
  await assert.rejects(files.publish(other, item.id), /unavailable/);
  assert.equal(await files.discard(other, item.id, () => false), false);
  const workspace = join(profile, 'workspace');
  await mkdir(workspace);
  const previews = new FilePreviews(() => workspace);
  await assert.rejects(previews.resolve({ pastedTextId: item.id, owner }), /only supports/);
  await assert.rejects(previews.resolve({ runtimeId: 'session', path: stage(item.id) }), /outside/);
});

test('draft promotion keeps paste ownership, receipts guard sending and prevent early discard', async t => {
  const { composers, files, stage, durable, profile } = await setup(t);
  const draft = { draftId: 'local-draft' };
  const pending = files.import(draft, 'pending clipboard contents');
  assert.equal(files.importing(draft), true);
  assert.equal(files.importing(other), false);
  const item = await pending;
  assert.equal(files.importing(draft), false);
  assert.ok(composers.write({ owner: draft, revision: 0, value: { text: 'Keep my question', attachments: [item] } }).accepted);
  const { receipt } = composers.take(draft, 1);
  composers.promote(draft.draftId, owner.sessionId);
  assert.equal((await files.preview(owner, item.id, ownerOnly)).text, 'pending clipboard contents');
  assert.equal(await files.discard(owner, item.id, () => composers.hasPastedText(owner, item.id)), false);
  assert.equal(composers.submittingPastedText(receipt.token, owner, item.id), false);
  await assert.rejects(composers.submit(receipt.token, other, async () => assert.fail('cross owner submission')), /different conversation/);
  const restored = composers.read(owner);
  const retry = composers.take(owner, restored.revision).receipt;
  const path = await composers.submit(retry.token, owner, async () => {
    assert.equal(composers.submittingPastedText(retry.token, owner, item.id), true);
    assert.equal(composers.submittingPastedText(retry.token, owner, randomUUID()), false);
    return files.publish(owner, item.id);
  });
  files.settle(owner, item.id, () => composers.hasPastedText(owner, item.id));
  assert.equal(path, durable(item.id));
  await assert.rejects(stat(stage(item.id)), { code: 'ENOENT' });
  const payload = fileReferenceMessage(restored.value.text, [path], 'en');
  assert.equal(attachmentPresentation(payload)?.files[0].path, path);
  assert.equal(attachmentPresentation(payload)?.draft, 'Keep my question');
  assert.ok(!payload.includes('pending clipboard contents'), 'only a file reference crosses the model request boundary');
  const restarted = new PastedTextAttachments(profile, composerKey);
  await restarted.clearStaging();
  assert.equal((await restarted.preview(owner, item.id, ownerOnly)).text, 'pending clipboard contents');
  await assert.rejects(restarted.preview(other, item.id, noHistory), /unavailable/);
  assert.equal((await restarted.preview(other, item.id, async candidate => candidate === path)).text, 'pending clipboard contents');
});

test('failed storage and publish leave the composer and bytes recoverable', async t => {
  const { profile, files, composers, durable, stage } = await setup(t);
  assert.ok(composers.write({ owner, revision: 0, value: { text: 'Keep this unsent' } }).accepted);
  const blocker = join(profile, 'attachments');
  await writeFile(blocker, 'unowned blocker');
  await assert.rejects(files.import(owner, 'retryable paste'), /Could not store pasted text/);
  assert.equal(await readFile(blocker, 'utf8'), 'unowned blocker');
  assert.equal(composers.read(owner).value.text, 'Keep this unsent');
  assert.deepEqual(composers.read(owner).value.attachments, []);
  await unlink(blocker);
  const item = await files.import(owner, 'retryable paste');
  assert.ok(composers.write({ owner, revision: 1, value: { attachments: [item] } }).accepted);
  const { receipt } = composers.take(owner, 2);
  await mkdir(dirname(durable(item.id)));
  await writeFile(durable(item.id), 'unowned collision');
  await assert.rejects(composers.submit(receipt.token, owner, () => files.publish(owner, item.id)), /Could not prepare/);
  const restored = composers.read(owner);
  assert.equal(restored.value.text, 'Keep this unsent');
  assert.deepEqual(restored.value.attachments, [item]);
  assert.equal(await readFile(stage(item.id), 'utf8'), 'retryable paste');
  assert.equal(await readFile(durable(item.id), 'utf8'), 'unowned collision');
  await unlink(durable(item.id));
  await rmdir(dirname(durable(item.id)));
  const retry = composers.take(owner, restored.revision).receipt;
  await assert.rejects(composers.submit(retry.token, owner, async () => {
    await files.publish(owner, item.id);
    throw new Error('Ambiguous runtime acknowledgment');
  }), /Ambiguous runtime/);
  assert.equal((await files.preview(owner, item.id, ownerOnly)).text, 'retryable paste');
  assert.equal(await files.publish(owner, item.id), durable(item.id), 'published retries keep the same reference');
  assert.equal(await files.discard(owner, item.id, () => false), true);
  assert.equal(await readFile(durable(item.id), 'utf8'), 'retryable paste');
});

test('discard and startup sweep remove only staged, non-retained app attachments', async t => {
  const { files, directory, profile, stage, durable } = await setup(t);
  const [removed, abandoned, published] = await Promise.all([
    files.import(owner, 'removed before send'), files.import(owner, 'orphaned on exit'), files.import(owner, 'history'),
  ]);
  assert.equal(await files.discard(owner, removed.id, () => false), true);
  await assert.rejects(stat(stage(removed.id)), { code: 'ENOENT' });
  const path = await files.publish(owner, published.id);
  const unowned = join(directory, 'staging', 'important.txt');
  await writeFile(unowned, 'unmanaged');
  await new PastedTextAttachments(profile, composerKey).clearStaging();
  assert.equal(await readFile(unowned, 'utf8'), 'unmanaged');
  await assert.rejects(stat(stage(abandoned.id)), { code: 'ENOENT' });
  assert.equal(path, durable(published.id));
  assert.equal(await readFile(path, 'utf8'), 'history');
});

test('managed paste preview rejects hardlinked files and redirected UUID directories', async t => {
  const { files, directory, durable, profile } = await setup(t);
  const item = await files.import(owner, 'captured paste');
  const saved = await files.publish(owner, item.id);
  const outside = join(profile, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, filename), 'not an attachment');
  await unlink(saved);
  await link(join(outside, filename), saved);
  await assert.rejects(files.preview(owner, item.id, ownerOnly), /unavailable/);
  const id = randomUUID();
  await symlink(outside, join(directory, id), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(files.preview(owner, id, async () => true), /unavailable/);
  assert.equal(await readFile(durable(id), 'utf8'), 'not an attachment');
});
