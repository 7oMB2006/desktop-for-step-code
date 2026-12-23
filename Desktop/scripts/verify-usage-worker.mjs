import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';
import { join, resolve } from 'node:path';
import { readRuntimeBaseline } from './runtime-baseline.mjs';

if (import.meta.main) {
  assert.ok(['win32', 'darwin'].includes(process.platform), 'This check covers the pinned runtime');
  const runtime = process.env.DESKTOP_MACOS_RESOURCES ? join(process.env.DESKTOP_MACOS_RESOURCES, 'runtime') : resolve('runtime');
  const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
  const { manifest: baseline } = await readRuntimeBaseline();
  assert.equal(manifest.commit, baseline.commit);
  await verifyUsageWorker(runtime, baseline.patchIds?.includes('desktop-usage-recency') ?? false);
}

export async function verifyUsageWorker(runtime, recency) {
for (const worker of ['activity-worker.js', 'session-index-worker.js', 'image-resize-worker.js']) {
  await readFile(join(runtime, 'step/dist/bundle/chunks', worker)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return readFile(join(runtime, 'step/dist/bundle', worker));
  });
}
await mkdir('test-results', { recursive: true });
const root = await mkdtemp(resolve('test-results/usage-worker-'));
try {
  const bundle = join(root, 'standalone-bundle');
  await cp(join(runtime, 'step/dist/bundle'), bundle, { recursive: true });
  await cp(join(runtime, 'step/package.json'), join(root, 'package.json'));
  const sessions = join(root, 'sessions');
  await mkdir(sessions);
  const timestamp = new Date().toISOString();
  const rows = [
    { type: 'session', id: 'isolated-usage', cwd: root, timestamp },
    { type: 'custom', id: 'capabilities', customType: 'step.activity_capabilities', timestamp,
      data: { version: 1, sessionId: 'isolated-usage', sessionRole: 'user' } },
    { type: 'message', id: 'usage', timestamp, message: { role: 'assistant',
      content: [{ type: 'text', text: 'Fixture only' }], usage: { input: 100, output: 5, cacheRead: 20, cacheWrite: 10 } } },
    { type: 'message', id: 'question', parentId: 'usage', timestamp, message: { role: 'user',
      content: [{ type: 'text', text: 'isolated index marker' }], timestamp: Date.now() } },
  ];
  await writeFile(join(sessions, 'session.jsonl'), `${rows.map(row => JSON.stringify(row)).join('\n')}\n`);
  const probe = `
    import assert from 'node:assert/strict';
    import { mkdir, unlink, utimes, writeFile } from 'node:fs/promises';
    import { pathToFileURL } from 'node:url';
    import { join } from 'node:path';
    const root = process.cwd();
    const { scanUsageOverview, openSessionIndex } = await import(pathToFileURL(join(root, 'standalone-bundle/index.js')));
    const scan = signal => scanUsageOverview([join(root, 'sessions')], join(root, 'cache'), root, 'all', signal);
    const first = await scan(new AbortController().signal);
    assert.equal(first.tokens, 135);
    assert.equal(first.chats, 1);
    const cached = await scan(new AbortController().signal);
    assert.equal(cached.tokens, first.tokens);
    const controller = new AbortController();
    const pending = scan(controller.signal);
    controller.abort();
    await assert.rejects(pending, /cancelled/);
    if (${recency}) {
      const { scanDesktopUsage } = await import(${JSON.stringify(new URL('../electron/usage-overview.mjs', import.meta.url).href)});
      const sessions = join(root, 'saturated-sessions');
      const cacheDir = join(root, 'saturated-cache');
      await mkdir(sessions);
      const older = new Date(Date.now() - 2 * 86400000);
      const recent = new Date();
      const writeSession = async (name, time, count, model, input) => {
        const path = join(sessions, name + '.jsonl');
        const timestamp = time.toISOString();
        const rows = [{ type: 'session', id: name, cwd: root, timestamp }];
        for (let i = 0; i < count; i++) {
          rows.push({ type: 'message', id: 'usage-' + i, timestamp, message: {
            role: 'assistant', provider: 'step', model, usage: { input, output: 0, cacheRead: 0, cacheWrite: 0 },
          } });
        }
        await writeFile(path, rows.map(row => JSON.stringify(row)).join('\\n') + '\\n');
        await utimes(path, time, time);
        return path;
      };
      await writeSession('00-archive', older, 25000, 'step-3.5-flash', 1);
      const scanBudget = stage => scanDesktopUsage({ scanUsageOverview }, sessions, cacheDir)
        .catch(error => { throw new Error('Record budget scan failed: ' + stage, { cause: error }); });
      const before = await scanBudget('full archive');
      assert.equal(before.days.at(-3).official, 25000);
      const added = await writeSession('99-recent', recent, 2, 'step-5', 123);
      const skipped = await writeSession('01-oldest', new Date(Date.now() - 4 * 86400000), 1, 'older', 777);
      for (let i = 0; i < 2; i++) {
        const overview = await scanBudget(i === 0 ? 'new session' : 'warm cache');
        const today = overview.days.at(-1);
        assert.equal(today.official, 246);
        assert.equal(today.samples.find(sample => sample.model === 'step-5')?.total, 246);
        assert.equal(overview.days.at(-3).official, 24998);
        assert.equal(overview.days.at(-5).official, 0);
        assert.ok(overview.limited.includes('Record inventory budget exceeded'));
        assert.ok(!overview.limited.includes('detail-unavailable'));
      }
      await unlink(added);
      await unlink(skipped);
      const recovered = await scanBudget('archive recovery');
      assert.equal(recovered.days.at(-3).official, 25000);
      assert.equal(recovered.days.at(-1).official, 0);
      assert.ok(!recovered.limited.includes('Record inventory budget exceeded'));
    }
    const index = await openSessionIndex({ agentDir: join(root, 'index-profile'),
      roots: [{ path: join(root, 'sessions'), kind: 'default' }], backfill: false });
    try {
      for await (const progress of index.reindex({ full: true })) {}
      assert.equal((await index.status()).state, 'ready', 'The SQLite worker must load, not silently use JSONL fallback');
      const hits = [];
      for await (const batch of index.search({ text: 'isolated index marker', limit: 10 })) hits.push(...batch.hits);
      assert.ok(hits.some(hit => hit.sessionId === 'isolated-usage'));
    } finally { await index.close(); }
    console.log('Standalone workers passed: usage totals/cache/cancellation, recent usage under budget pressure, and SQLite session index search.');
  `;
  const probePath = join(root, 'probe.mjs');
  await writeFile(probePath, probe);
  const result = spawnSync(join(runtime, 'node', process.platform === 'win32' ? 'node.exe' : 'node'), [probePath], {
    cwd: root, encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  console.log(result.stdout.trim());
} finally {
  await removeTestProfile(root);
}
}
