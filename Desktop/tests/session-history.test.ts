import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, open, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Message } from '../src/contracts';
import { sessionTranscript } from '../electron/session-transcript';
import { assertReadingBudget, readingTail } from '../electron/session-reading-budget';
// @ts-expect-error Node ESM adapter is staged verbatim beside admin.mjs.
import { readSessionHistory, readHistorySource, assertHistoryUnchanged, prepareSelectedSessionCopy, MAX_HISTORY_PREVIEW_BYTES } from '../electron/session-history.mjs';

const bundle = resolve('runtime/step/dist/bundle/index.js');
const native = existsSync(bundle) ? await import(pathToFileURL(bundle).href) : undefined;
const header = { type: 'session', id: 'history', version: 3, cwd: 'fixture', timestamp: '2026-10-24T00:00:00Z' };
const message = (id: string, parentId: string | null, text: string) => ({
  type: 'message', id, parentId, timestamp: header.timestamp,
  message: { role: 'user', content: text, timestamp: 1 },
});
const upstream = {
  CURRENT_SESSION_VERSION: 3,
  parseSessionEntries: (text: string) => text.split('\n').flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  }),
  migrateSessionEntries: () => {},
  buildSessionContext: (entries: any[]) => ({ messages: entries.filter(entry => entry.type === 'message').map(entry => entry.message) }),
};
async function fixture(t: TestContext, values: unknown[] = [header, message('a', null, 'readable')], tail = '') {
  const root = await mkdtemp(join(tmpdir(), 'desktop-history-'));
  const sessions = join(root, 'sessions');
  await mkdir(sessions);
  const file = join(sessions, 'history.jsonl');
  await writeFile(file, values.map(value => JSON.stringify(value)).join('\n') + tail);
  t.after(async () => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + '\\') || resolve(root).startsWith(resolve(tmpdir()) + '/'));
    await rm(root, { recursive: true, force: true });
  });
  return { root, sessions, file };
}
test('preview never repairs a missing newline or malformed final record, and hashes the original bytes', async t => {
  const { sessions, file } = await fixture(t, undefined, '\n{"type":"message"');
  const before = await readFile(file), metadata = await stat(file);
  const first = await readSessionHistory(upstream, sessions, file, 'history');
  const second = await readSessionHistory(upstream, sessions, file, 'history');
  assert.deepEqual(first.messages, [{ role: 'user', content: 'readable', timestamp: 1 }]);
  assert.equal(first.version, second.version);
  assert.equal(first.version.length, 64);
  assert.deepEqual(await readFile(file), before);
  assert.equal((await stat(file)).mtimeMs, metadata.mtimeMs);
});
test('preview rejects another identity and malformed active paths', async t => {
  const { sessions, file } = await fixture(t);
  await assert.rejects(readSessionHistory(upstream, sessions, file, 'other'), /identity/);
  for (const entries of [
    [message('a', null, 'first'), message('a', null, 'duplicate')],
    [message('a', 'missing', 'missing')],
    [message('a', 'b', 'a'), message('b', 'a', 'b')],
  ]) {
    await writeFile(file, [header, ...entries].map(value => JSON.stringify(value)).join('\n'));
    await assert.rejects(readSessionHistory(upstream, sessions, file, 'history'), /history/);
  }
});
test('reference-backed preview needs the candidate projector and preserves attachment diagnostics', async t => {
  const ref = { type: 'dfsc_image_ref', version: 1 };
  const entry = message('a', null, 'with image');
  const { sessions, file } = await fixture(t, [header, { ...entry, message: { ...entry.message, content: [ref] } }]);
  assert.deepEqual(await readSessionHistory(upstream, sessions, file, 'history', undefined, 'approved-project'),
    { sessionId: 'history', unavailable: 'attachment-format' });
  const verified = { ...upstream, hydrateSessionImageEntries(_values: unknown, authority: unknown) {
    assert.deepEqual(authority, { root: sessions, file, sessionId: 'history', cwd: 'approved-project' });
    throw Object.assign(new Error('Missing verified attachment'), { reason: 'attachment-missing' });
  } };
  assert.deepEqual(await readSessionHistory(verified, sessions, file, 'history', undefined, 'approved-project'),
    { sessionId: 'history', unavailable: 'attachment-missing' });
});
test('large image previews keep prose and indices but never return storage references or change native reads', async t => {
  const entry = message('a', null, '');
  const content = [{ type: 'text', text: 'body' }, { type: 'dfsc_image_ref', scope: 'private' }];
  const { sessions, file } = await fixture(t, [header, { ...entry, message: { ...entry.message, content } }]);
  const limited = { ...upstream, hydrateSessionImageEntries() {
    throw Object.assign(new Error('limit'), { reason: 'attachment-limit' });
  } };
  const before = await readFile(file);
  const preview = await readSessionHistory(limited, sessions, file, 'history', undefined, 'fixture');
  assert.deepEqual(preview.messages[0].content, [content[0], { type: 'image', mimeType: 'desktop/deferred-image' }]);
  assert.ok(!JSON.stringify(preview).includes('private'));
  await assert.rejects(readHistorySource(limited, sessions, file, 'history'), /limit/);
  assert.deepEqual(await readFile(file), before);
  const messages = Array.from({ length: 2843 }, (_, i) => ({ ...preview.messages[0], entryId: String(i) }));
  const tail = readingTail(messages);
  assertReadingBudget({ ...preview, messages: tail });
  assert.equal(tail.at(-1)?.entryId, '2842');
  assert.equal(messages.length, 2843);
});
test('preview cannot follow an out-of-profile file or junction', async t => {
  const { root, sessions, file } = await fixture(t);
  await assert.rejects(readSessionHistory(upstream, join(root, 'elsewhere'), file, 'history'));
  const external = join(root, 'external');
  await mkdir(external);
  const outside = join(external, 'history.jsonl');
  await writeFile(outside, JSON.stringify(header));
  await assert.rejects(readSessionHistory(upstream, sessions, outside, 'history'), /outside Desktop/);
  const link = join(sessions, 'linked');
  await symlink(external, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(readSessionHistory(upstream, sessions, join(link, 'history.jsonl'), 'history'), /outside Desktop/);
});
test('large and future-format histories fall back without projection or rewrite', async t => {
  const { sessions, file } = await fixture(t, [{ ...header, version: 999 }]);
  assert.equal(await readSessionHistory(upstream, sessions, file, 'history'), null);
  const handle = await open(file, 'r+');
  try { await handle.truncate(MAX_HISTORY_PREVIEW_BYTES + 1); }
  finally { await handle.close(); }
  assert.equal(await readSessionHistory(upstream, sessions, file, 'history'), null);
  assert.equal((await stat(file)).size, MAX_HISTORY_PREVIEW_BYTES + 1);
});
test('expanded projection cannot overflow the shared management response', async t => {
  const { sessions, file } = await fixture(t);
  assert.equal(await readSessionHistory({ ...upstream,
    buildSessionContext: () => ({ messages: [{ role: 'user', content: 'x'.repeat(24 * 1024 * 1024) }] }),
  }, sessions, file, 'history'), null);
});
test('source reader allows case-sized histories without changing the small management cap', async t => {
  const { sessions, file } = await fixture(t, [header, message('a', null, 'x'.repeat(15 * 1024 * 1024))]);
  const before = await readFile(file);
  assert.equal(await readSessionHistory(upstream, sessions, file, 'history'), null);
  const history = await readHistorySource(upstream, sessions, file, 'history');
  assert.equal(history.messages[0].content.length, 15 * 1024 * 1024);
  await assertHistoryUnchanged(sessions, file, history.source);
  assert.deepEqual(await readFile(file), before);
});
test('current canonical path is checked even when the old handle metadata is unchanged', async t => {
  const { sessions, file } = await fixture(t);
  const history = await readHistorySource(upstream, sessions, file, 'history');
  await rename(file, file + '.old');
  await writeFile(file, [header, message('a', null, 'replaced')].map(value => JSON.stringify(value)).join('\n'));
  await assert.rejects(assertHistoryUnchanged(sessions, file, history.source), /changed/);
});
test('appends and non-UTF-8 bytes cannot publish a mixed or corrupted version', async t => {
  const { sessions, file } = await fixture(t);
  const history = await readHistorySource(upstream, sessions, file, 'history');
  await writeFile(file, Buffer.concat([await readFile(file), Buffer.from('\n')]));
  await assert.rejects(assertHistoryUnchanged(sessions, file, history.source), /changed/);
  await writeFile(file, Buffer.from([0xff, 0xfe, 0x00]));
  await assert.rejects(readHistorySource(upstream, sessions, file, 'history'));
});
test('selected copy uses only the saved active path and preserves the clone metadata leaf', async t => {
  const reply = (id: string, parentId: string) => ({
    ...message(id, parentId, id), message: { role: 'assistant', content: id },
  });
  const { root, sessions, file } = await fixture(t, [
    header, message('a', null, 'first'), reply('old', 'a'), message('b', 'old', 'selected'),
    message('off-path', 'a', 'abandoned'), reply('latest', 'b'),
    { type: 'custom', id: 'leaf', parentId: 'latest', customType: 'fixture', data: {} },
  ]);
  const alias = join(root, 'sessions-alias');
  await symlink(sessions, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const [canonicalFile, canonicalSessions] = await Promise.all([realpath(file), realpath(sessions)]);
  const before = await readFile(file), targets: (string | null)[] = [];
  const branchRuntime = { ...upstream, SessionManager: {
    branchFromSnapshot(source: string, _cwd: string, output: string, records: unknown[], leaf: string | null) {
      assert.equal(source, canonicalFile);
      assert.equal(output, canonicalSessions);
      assert.deepEqual(records[0], header);
      targets.push(leaf);
      return { getSessionFile: () => join(sessions, 'branch.jsonl'), getSessionId: () => 'new-copy' };
    },
  } };
  const request = { sessionPath: join(alias, 'history.jsonl'), sessionId: header.id, cwd: header.cwd, leafId: 'leaf' };
  await assert.rejects(prepareSelectedSessionCopy(branchRuntime, alias, { ...request, kind: 'clone', entryId: 'old' }), /latest/);
  await assert.rejects(prepareSelectedSessionCopy(branchRuntime, alias, { ...request, kind: 'fork', entryId: 'off-path' }), /branch point/);
  await assert.rejects(prepareSelectedSessionCopy(branchRuntime, alias, { ...request, kind: 'clone', entryId: 'latest', leafId: 'latest' }), /changed/);
  assert.deepEqual(targets, []);
  assert.equal((await prepareSelectedSessionCopy(branchRuntime, alias, { ...request, kind: 'clone', entryId: 'latest' })).id, 'new-copy');
  await prepareSelectedSessionCopy(branchRuntime, alias, { ...request, kind: 'fork', entryId: 'b' });
  await prepareSelectedSessionCopy(branchRuntime, alias, { ...request, kind: 'fork', entryId: 'a' });
  assert.deepEqual(targets, ['leaf', 'old', null]);
  assert.deepEqual(await readFile(file), before);
});
test('native preview follows the active branch including custom and compacted context', { skip: !native }, async t => {
  const entries = [
    header, message('a', null, 'original'),
    message('abandoned', 'a', 'hidden branch'),
    message('b', 'a', 'kept'),
    { type: 'compaction', id: 'compact', parentId: 'b', timestamp: header.timestamp,
      summary: 'earlier work', firstKeptEntryId: 'b', tokensBefore: 100 },
    { type: 'custom_message', id: 'custom', parentId: 'compact', timestamp: header.timestamp,
      customType: 'fixture', content: 'visible custom', display: true },
    { type: 'session_info', id: 'name', parentId: 'custom', timestamp: header.timestamp, name: 'Branched' },
  ];
  const { sessions, file } = await fixture(t, entries);
  const history = await readSessionHistory(native, sessions, file, 'history');
  const copy = join(sessions, 'copy.jsonl');
  await writeFile(copy, await readFile(file));
  const manager = native.SessionManager.open(copy, sessions);
  const [summary, ...remaining] = manager.buildSessionContext().messages;
  // Newer managers supply an active transcript to the model. A read-only
  // preview must never advertise that path, including the test copy's path.
  const { transcriptPath, ...previewSummary } = summary;
  if ('transcriptPath' in summary) assert.equal(transcriptPath, copy);
  assert.equal('transcriptPath' in history.messages[0], false);
  assert.deepEqual(history.messages, [previewSummary, ...remaining]);
  assert.equal(history.leafId, manager.getLeafId());
  assert.ok(JSON.stringify(history.messages).includes('earlier work'));
  assert.ok(!JSON.stringify(history.messages).includes('hidden branch'));
  assert.ok(!(history.messages as Message[]).some(value => value.content === 'original'));
  const projected = sessionTranscript(history.entries, history.leafId);
  assert.deepEqual(projected.map(value => value.entryId), ['a', 'b', 'custom']);
  assert.deepEqual(projected.map(value => value.content), ['original', 'kept', 'visible custom']);
});
test('native legacy migration stays in memory and imported tool display retains original identities', { skip: !native }, async t => {
  const { sessions, file } = await fixture(t, [{ ...header, version: 1 },
    { type: 'message', message: { role: 'user', content: 'old history', timestamp: 1 } }]);
  const before = await readFile(file), metadata = await stat(file);
  const legacy = await readSessionHistory(native, sessions, file, 'history');
  assert.equal(legacy.messages[0].content, 'old history');
  assert.ok(legacy.entries[0].id);
  assert.deepEqual(await readFile(file), before);
  assert.equal((await stat(file)).mtimeMs, metadata.mtimeMs);
  await writeFile(file, [header, {
    ...message('imported', null, 'placeholder'),
    imported: { source: 'codex', sessionId: 'source', itemId: 'source-item' },
    message: { role: 'toolResult', toolCallId: 'call', toolName: 'run_command',
      content: [{ type: 'text', text: 'original tool output' }], timestamp: 1 },
  }].map(value => JSON.stringify(value)).join('\n'));
  const history = await readSessionHistory(native, sessions, file, 'history');
  const display = sessionTranscript(history.entries, history.leafId);
  assert.equal(display[0].role, 'toolResult');
  assert.equal(display[0].entryId, 'imported');
  assert.deepEqual(display[0].content, [{ type: 'text', text: 'original tool output' }]);
  assert.match(display[0].toolCallId!, /^desktop-import:/);
});
