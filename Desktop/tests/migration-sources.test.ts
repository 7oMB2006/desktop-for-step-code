import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { isImportedHistoryEntry } from '../electron/session-transcript';
import { importScanOptions } from '../electron/session-import';
import { mkdtemp as createTestProfile, removeTestProfile } from '../scripts/test-profile.mjs';
const sourcePath = new URL('../electron/session-import-sources.mjs', import.meta.url).href;
const fixturePath = new URL('../scripts/migration-fixtures.mjs', import.meta.url).href;
const { discoverExternalSessions, parseDshSession, parseNativeSession, parsePartsSession } = await import(sourcePath);
const { defaultMigrationFixtures, linuxProject, migrationFixtures, nativeFixture, openCodeFixture } = await import(fixturePath);

test('five source adapters use stable, read-only snapshots, with explicit destination mapping', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-migration-formats-')));
  try {
    const { paths, dfscRoot }: { paths: Record<string, string>; dfscRoot: string } = await migrationFixtures(root);
    const destination = join(root, 'active', 'sessions');
    await mkdir(destination, { recursive: true });
    for (const [source, path] of Object.entries(paths)) {
      const before = await readFile(path);
      const first = await discoverExternalSessions(source, source === 'dfsc' ? dfscRoot : path, destination);
      const second = await discoverExternalSessions(source, path, destination);
      assert.equal(first.errors.length, 0, source);
      assert.equal(first.files.length, 1, source);
      const { candidate, read } = first.files[0];
      assert.equal(candidate.source, source);
      assert.equal(candidate.cwd, linuxProject);
      assert.equal(candidate.requiresDestination, true);
      const { parsed, fingerprint } = await read();
      assert.equal((await second.files[0].read()).fingerprint, fingerprint);
      assert.ok(parsed.entries.every(isImportedHistoryEntry));
      assert.ok(parsed.entries.some((entry: any) => entry.message.role === 'assistant'));
      assert.deepEqual(await readFile(path), before);
      if (source === 'dsh') assert.deepEqual(parsed.warnings.map((warning: any) => warning.code).sort(),
        ['attachment_missing', 'child_history_excluded', 'source_instructions_excluded']);
    }
    await assert.rejects(discoverExternalSessions('dfsc', root, destination), /external session source/);
    await writeFile(paths.zcode + '-wal', 'not checkpointed');
    const wal = await discoverExternalSessions('zcode', paths.zcode, destination);
    assert.equal(wal.files.length, 0);
    assert.equal(await readFile(paths.zcode + '-wal', 'utf8'), 'not checkpointed');
    const broken = join(root, 'unknown.zip');
    await writeFile(broken, 'not an archive');
    assert.equal((await discoverExternalSessions('dsh', broken, destination)).files.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('native imports project the active branch without source model state', () => {
  const parsed = parseNativeSession('step-cli', Buffer.from(nativeFixture('example')));
  const data = JSON.stringify(parsed.entries);
  assert.match(data, /Historical output/);
  assert.doesNotMatch(data, /Inactive branch|foreign-provider|must-not-load/);
  assert.equal(parsed.warnings[0].code, 'inactive_branches_excluded');
  assert.throws(() => parseNativeSession('dfsc', Buffer.from(nativeFixture('example').replace('"version":3', '"version":99'))));
});

test('one-click defaults locate native history, exclude children and never touch a live WAL', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-migration-defaults-')));
  try {
    const { paths } = await migrationFixtures(root);
    const local = await defaultMigrationFixtures(root, paths);
    const active = join(root, 'active', 'sessions');
    const discover = (source: string, home = root) => discoverExternalSessions(source,
      importScanOptions({ source }, {}, home).sourcePath, active);
    for (const source of ['zcode', 'opencode', 'dsh', 'step-cli']) {
      const result = await discover(source);
      assert.deepEqual(result.errors, [], source);
      assert.equal(result.files.length, 1, source);
      assert.equal(result.files[0].candidate.requiresDestination, true, source);
      assert.equal((await result.files[0].read()).parsed.entries[0].message.role, 'user', source);
    }
    const beforeDsh = await readFile(local.dsh);
    const dsh = (await discover('dsh')).files[0];
    assert.equal(dsh.candidate.title, 'DSH v4 fixture');
    assert.equal(dsh.candidate.version, 'JSONL v4');
    const { parsed } = await dsh.read();
    const messages = parsed.entries.map((entry: any) => entry.message);
    assert.equal(messages[2].content[0].id, messages[3].toolCallId);
    assert.equal(messages[3].isError, true);
    assert.equal(messages[3].content[0].text, 'DSH fixture tool output');
    assert.doesNotMatch(JSON.stringify(messages), /Must not import runtime context/);
    assert.deepEqual(parsed.warnings, [{ code: 'source_instructions_excluded', count: 2 }]);
    assert.deepEqual(await readFile(local.dsh), beforeDsh);
    assert.throws(() => parseDshSession(Buffer.from(JSON.stringify({
      type: 'session', version: 5, id: 'foreign', createdAt: 0, delegationDepth: 0,
    }))), /Not a supported DSH session artifact/);
    assert.equal((await discover('dsh', join(root, 'missing-home'))).errors[0].code, 'not-found');
    const db = new DatabaseSync(local.opencode);
    try {
      db.exec("PRAGMA journal_mode = WAL; UPDATE session SET title = 'pending' WHERE parent_id IS NULL;");
      const walPath = local.opencode + '-wal';
      const before = await readFile(walPath);
      const result = await discover('opencode');
      assert.equal(result.files.length, 0);
      assert.equal(result.errors[0].code, 'database-busy');
      assert.deepEqual(await readFile(walPath), before);
    } finally { db.close(); }
    assert.equal((await discover('opencode')).files[0].candidate.title, 'pending');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('OpenCode excludes source instructions, child sessions, and rolled-back messages', () => {
  const source = structuredClone(openCodeFixture) as any;
  source.messages[0].info.system = 'Private system instructions';
  source.info.revert = { messageID: source.messages[1].info.id };
  const parsed = parsePartsSession('opencode', source);
  assert.equal(parsed.entries.length, 1);
  assert.doesNotMatch(JSON.stringify(parsed.entries), /Private system instructions/);
  assert.deepEqual(parsed.warnings.map((warning: any) => warning.code), ['source_instructions_excluded', 'rolled_back_history']);
  source.info.parentID = 'another-session';
  assert.throws(() => parsePartsSession('opencode', source));
});

test('a large ZCode library still lists and reads a short conversation, and rejects uncheckpointed writes', async () => {
  const root = await realpath(await createTestProfile(join(tmpdir(), 'dfsc-zcode-large-')));
  try {
    const { paths } = await migrationFixtures(root);
    const path: string = paths.zcode;
    const active = join(root, 'active', 'sessions');
    const scan = () => discoverExternalSessions('zcode', path, active);
    const original = await scan();
    assert.equal(original.files.length, 1);
    const expected = await original.files[0].read();
    const writer = new DatabaseSync(path);
    try {
      // Data unrelated to the selected conversation puts the database above the old file limit.
      writer.exec('CREATE TABLE other_history (data BLOB); INSERT INTO other_history VALUES (zeroblob(64 * 1024 * 1024));');
      const scanned = await scan();
      assert.deepEqual(scanned.errors, []);
      assert.equal(scanned.files.length, 1);
      assert.equal(scanned.files[0].candidate.sessionId, original.files[0].candidate.sessionId);
      const actual = await scanned.files[0].read();
      assert.equal(actual.fingerprint, expected.fingerprint);
      assert.deepEqual(actual.parsed.entries.map((entry: any) => entry.message),
        expected.parsed.entries.map((entry: any) => entry.message));

      writer.exec("PRAGMA journal_mode = WAL; UPDATE session SET title = 'Not checkpointed' WHERE parent_id IS NULL;");
      const walBefore = await readFile(path + '-wal');
      assert.ok(walBefore.length > 0);
      const busy = await scan();
      assert.equal(busy.files.length, 0);
      assert.equal(busy.errors[0]?.code, 'database-busy');
      await assert.rejects(scanned.files[0].read);
      assert.deepEqual(await readFile(path + '-wal'), walBefore);
    } finally { writer.close(); }
    const settled = await scan();
    assert.deepEqual(settled.errors, []);
    assert.equal(settled.files[0].candidate.title, 'Not checkpointed');
  } finally { await removeTestProfile(root); }
});
