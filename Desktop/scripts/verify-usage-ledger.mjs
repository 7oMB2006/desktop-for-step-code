import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { mkdtemp } from './test-profile.mjs';
import { migrateUsage, readUsage, recoverUsage } from '../electron/usage-ledger-overview.mjs';
import { ledger, recordEntry } from '../electron/usage-ledger.cjs';

const run = promisify(execFile), profile = await mkdtemp(join(tmpdir(), 'dfsc-usage-ledger-'));
const sessions = join(profile, 'sessions'), imported = join(sessions, 'imported'), root = join(profile, 'ledger');
await mkdir(imported, { recursive: true });
const now = new Date(), at = +now - 86400000, timestamp = new Date(at).toISOString();
const usage = input => ({ input, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: input,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
const message = (input, timestamp = at) => ({ role: 'assistant', api: 'openai-completions',
  provider: 'step', model: 'step-5', content: [{ type: 'text', text: 'PRIVATE-CONTENT' }],
  usage: usage(input), timestamp, stopReason: 'stop' });
const entry = (id, input) => ({ type: 'message', timestamp, id, parentId: null, message: message(input) });
const header = (id, extra) => ({ type: 'session', version: 3, id, cwd: profile, timestamp, ...extra });
const save = (path, rows) => writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
const original = join(sessions, 'original.jsonl'), inbound = join(imported, 'inbound.jsonl');
await save(original, [header('original'), ...Array.from({ length: 25001 }, (_, i) => entry(`a${i}`, 1))]);
await save(inbound, [header('inbound'), { ...entry('old', 10000), imported: {
  sessionId: 'remote', itemId: '1', source: 'codex',
} }, { type: 'custom', customType: 'stepcode.session-import', id: 'meta', timestamp }]);
const fork = join(sessions, 'old-fork.jsonl');
await save(fork, [header('old-fork', { parentSession: original }), entry('a0', 1),
  { type: 'custom', id: 'lineage', timestamp, customType: 'step.usage_lineage',
    data: { version: 1, sessionId: 'old-fork', origins: { a0: { sessionId: 'original' } } } }]);
const overview = () => readUsage(root);
const total = () => overview().days.reduce((n, d) => n + d.official + d.custom + d.unknown, 0);
try {
  await migrateUsage(root, sessions);
  assert.equal(total(), 25001);
  assert.equal(overview().days.at(-1).official, 0);
  assert.deepEqual(overview().limited, []);
  await unlink(original);
  await migrateUsage(root, sessions);
  assert.equal(total(), 25001);

  const uncertain = { ...entry('uncertain', 0), message: { ...message(0), stopReason: 'aborted' } };
  recordEntry(root, 'inbound', uncertain);
  assert.ok(overview().limited.includes('usage-unreported'));
  recordEntry(root, 'inbound', { ...uncertain, message: { ...message(7), stopReason: 'aborted' } });
  recordEntry(root, 'inbound', { ...uncertain, message: message(7) });
  assert.equal(total(), 25008);
  assert.ok(!overview().limited.includes('usage-unreported'));

  const runtime = process.env.DESKTOP_MACOS_RESOURCES
    ? join(process.env.DESKTOP_MACOS_RESOURCES, 'runtime') : resolve('runtime');
  const bundle = pathToFileURL(join(runtime, 'step/dist/bundle/index.js')).href;
  const env = { ...process.env, HOME: profile, USERPROFILE: profile, STEP_CLIENT: 'desktop-for-step-code',
    STEPCODE_STORAGE_ROOT_DIR: profile, STEP_CODING_AGENT_SESSION_DIR: sessions,
    STEPCODE_DESKTOP_USAGE_ROOT: root, STEPCODE_DESKTOP_USAGE_MODULE: join(runtime, 'usage-ledger.cjs') };
  const launch = source => run(join(runtime, 'node', process.platform === 'win32' ? 'node.exe' : 'node'),
    ['--input-type=module', '-e', `const { SessionManager } = await import(${JSON.stringify(bundle)}); ${source}`],
    { env, cwd: profile, windowsHide: true });
  await Promise.all([
    launch(`
      const manager = SessionManager.open(${JSON.stringify(inbound)});
      manager.appendMessage(${JSON.stringify(message(11, +now))});
      const copy = SessionManager.forkFrom(manager.getSessionFile(), ${JSON.stringify(profile)}, ${JSON.stringify(sessions)});
      copy.appendMessage(${JSON.stringify(message(13, +now))});
    `),
    launch(`
      const manager = SessionManager.inMemory(${JSON.stringify(profile)}, { id: 'subagent-test' });
      manager.appendMessage(${JSON.stringify(message(17, +now))});
      manager.appendCompaction('PRIVATE-SUMMARY', manager.getLeafId(), 1, undefined, false, ${JSON.stringify(usage(3))});
    `),
  ]);
  assert.equal(total(), 25052);
  const today = overview().days.at(-1);
  assert.equal(today.official, 41);
  assert.equal(today.unknown, 3);
  assert.equal(today.chats, 2);
  await unlink(inbound);
  ledger(root).close();
  await migrateUsage(root, sessions);
  assert.equal(total(), 25052);
  assert.ok(!(await readFile(join(root, 'usage.sqlite'))).includes('PRIVATE-'));

  const interrupted = join(profile, 'interrupted');
  const unavailable = join(interrupted, 'usage.sqlite');
  await mkdir(unavailable, { recursive: true });
  recordEntry(interrupted, 'original', entry('outbox', 19));
  recordEntry(interrupted, 'original', entry('outbox', 19));
  const summary = { type: 'branch_summary', id: 'summary', timestamp, usage: usage(23), summary: 'PRIVATE-SUMMARY' };
  const provenance = { type: 'custom', id: 'trace', timestamp, customType: 'step.usage_provenance',
    data: { originSessionId: 'original', summaryEntryId: 'summary', requestedProvider: 'step-api',
      requestedModel: 'summary-model', requestId: 'PRIVATE-REQUEST' } };
  recordEntry(interrupted, 'original', summary);
  recordEntry(interrupted, 'original', { ...provenance, imported: { source: 'codex' } });
  recordEntry(interrupted, 'original', { ...provenance, data: { ...provenance.data, originSessionId: 'other' } });
  await rmdir(unavailable);
  // SQLite is available for the trace but the linked summary has not been replayed yet.
  recordEntry(interrupted, 'original', provenance);
  ledger(interrupted).close();
  assert.equal(await recoverUsage(interrupted), true);
  assert.equal(await recoverUsage(interrupted), true);
  const recovered = readUsage(interrupted);
  assert.equal(recovered.days.reduce((sum, day) => sum + day.official, 0), 42);
  assert.equal(recovered.days.flatMap(day => day.samples).find(s => s.model === 'summary-model')?.total, 23);
  const clm = { type: 'custom', customType: 'step-auto-clm-usage', id: 'clm', timestamp,
    data: { sessionId: 'original', provider: 'step-api', model: 'maintenance', missingUsage: true, stopReason: 'error' } };
  recordEntry(interrupted, 'original', clm);
  assert.ok(readUsage(interrupted).limited.includes('usage-unreported'));
  recordEntry(interrupted, 'original', { ...clm, data: { ...clm.data, usage: usage(0) } });
  assert.ok(readUsage(interrupted).limited.includes('usage-unreported'));
  recordEntry(interrupted, 'original', { ...clm, data: { ...clm.data, usage: usage(29), missingUsage: false } });
  assert.ok(!readUsage(interrupted).limited.includes('usage-unreported'));
  assert.equal(readUsage(interrupted).days.flatMap(day => day.samples).find(s => s.model === 'maintenance')?.total, 29);
  await writeFile(join(interrupted, 'pending', '00000000-0000-0000-0000-000000000000.tmp'), '{"partial":');
  assert.ok(readUsage(interrupted, now, await recoverUsage(interrupted)).limited.includes('write-incomplete'));
  ledger(interrupted).close();
  assert.ok(!(await readFile(join(interrupted, 'usage.sqlite'))).includes('PRIVATE-'));
  console.log('PASS usage ledger: 25,001 historical events, import/fork, continuation, concurrent runtime processes, in-memory child, maintenance, idempotence, outbox recovery and reopen');
} finally { ledger(root).close(); }
