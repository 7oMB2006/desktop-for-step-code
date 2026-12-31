import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { mkdtemp } from '../scripts/test-profile.mjs';
import { UndoDrafts } from '../electron/undo-draft';
import { ComposerStore } from '../electron/composer-store';
import type { SessionRuntime } from '../electron/session-runtimes';

const owner = { sessionId: 's' };
const target = { ...owner, sessionFile: 's.jsonl', entryId: 'user', expectedLeaf: 'old' };
const value = { text: 'original', quotes: [], attachments: [{ kind: 'image' as const, name: '1.png',
  content: { type: 'image' as const, mimeType: 'image/png', data: 'AA==' } }] };
const storage = { isEncryptionAvailable: () => true, encryptString: (v: string) => Buffer.from(v),
  decryptString: (v: Buffer) => v.toString() };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'undo-test-'));
  const drafts = new UndoDrafts(root, storage);
  const store = new ComposerStore(() => {}, undefined, owner => drafts.discard(owner));
  const calls: string[] = [];
  const record = { operationId: 'op', entryId: 'user', previousLeafId: 'old', scope: 'conversation', files: [] };
  const entries: object[] = [{ type: 'custom', customType: 'prompt-undo', data: record, id: 'undo', parentId: null }];
  const worker = { state: { ...target, desktopPromptUndo: 1 }, rpc: { async request(type: string) {
    calls.push(type);
    return { entries, leafId: (entries.at(-1) as { id: string }).id };
  } } } as unknown as SessionRuntime;
  const reopen = async () => {
    const next = new UndoDrafts(root, storage);
    const restored = new ComposerStore(() => {}, undefined, owner => next.discard(owner));
    await next.recover(worker, restored, () => {});
    return restored;
  };
  return { root, store, drafts, worker, calls, record, entries, reopen };
}

test('undo cancellation preserves the command and rejects concurrent writes', async () => {
  const { drafts, store, root } = await fixture();
  store.write({ owner, revision: 0, value: { text: '/undo' } });
  const reservation = store.reserveUndo({ owner, revision: 1, value });
  const recovery = await drafts.prepare(target, value);
  assert.equal(store.write({ owner, revision: 1, value: { text: 'race' } }).accepted, false);
  assert.throws(() => store.take(owner, 1), /progress/);
  await recovery.cancel();
  reservation.cancel();
  assert.equal(store.read(owner).value.text, '/undo');
  assert.deepEqual(await readdir(root), []);
});

test('only matching conversation journal recovers, without overwriting typed input or replaying files', async () => {
  const { drafts, store, worker, calls, record, entries, reopen } = await fixture();
  await drafts.prepare(target, value);
  record.previousLeafId = 'foreign';
  assert.equal((await reopen()).hasInput(owner), false);
  record.previousLeafId = 'old';
  record.scope = 'files';
  assert.equal((await reopen()).hasInput(owner), false);
  assert.deepEqual(calls, ['get_entries', 'get_entries']);
  record.scope = 'conversation';
  store.write({ owner, revision: 0, value: { text: 'new' } });
  await drafts.recover(worker, store, () => {});
  assert.equal(store.read(owner).value.text, 'new');
  assert.equal(calls.at(-1), 'desktop_prompt_undo');
  entries.push({ type: 'custom', customType: 'prompt-undo-acked', id: 'ack', parentId: 'undo', data: record });
  assert.deepEqual((await reopen()).read(owner).value, value);
  assert.equal(calls.at(-1), 'get_entries');
  entries.push({ type: 'message', id: 'sent', parentId: 'ack', message: { role: 'user' } });
  assert.equal((await reopen()).hasInput(owner), false);
});

test('take and failed submission retain undo; confirmed send or explicit clear consumes it', async () => {
  const { drafts, store, reopen } = await fixture();
  const recovery = await drafts.prepare(target, value);
  store.reserveUndo({ owner, revision: 0, value }).publish();
  recovery.published();
  const { receipt } = store.take(owner, 1);
  assert.deepEqual((await reopen()).read(owner).value, value);
  await assert.rejects(store.submit(receipt.token, owner, async () => { throw new Error('offline'); }));
  const retry = await reopen();
  assert.deepEqual(retry.read(owner).value, value);
  await retry.submit(retry.take(owner, 1).receipt.token, owner, async () => true);
  assert.equal((await reopen()).hasInput(owner), false);
  await drafts.prepare(target, value);
  (await reopen()).write({ owner, revision: 1, value: { text: '', attachments: [] } });
  assert.equal((await reopen()).hasInput(owner), false);
});
