import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RpcProcess, isolatedEnvironment } from '../../Desktop/electron/runtime.ts';
import { verifyResident } from './verify-resident.mjs';

export async function verifyUsage(context) {
  const { desktop, profile, runtime, bundle, parent, node, prelude, tsx } = context;
  const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
  assert.ok(manifest.evaluationOnly && manifest.patches.includes('desktop-usage-ledger')
    && manifest.patches.includes('desktop-usage-recency'));
  const run = (...args) => execFileSync(process.execPath, args, {
    cwd: profile, env: parent, windowsHide: true, stdio: 'inherit', timeout: 120000,
  });
  const dedicated = { name: 'dedicated', cwd: join(profile, 'dedicated'), events: [] };
  const usageEnv = { STEPCODE_DESKTOP_USAGE_ROOT: join(profile, 'ledger'),
    STEPCODE_DESKTOP_USAGE_MODULE: join(runtime, 'usage-ledger.cjs') };
  await verifyResident(context, {
    dedicated, usageEnv,
    reply(lane) {
      assert.equal(lane.sent, undefined, 'Unexpected additional model request');
      lane.sent = true;
    },
    async run({ lanes, wait, origin, config, env }) {
      await mkdir(dedicated.cwd);
      const rpc = dedicated.rpc = new RpcProcess(event => dedicated.events.push(event));
      const managed = { ...env, STEPCODE_CONFIG_PATH: config, STEPCODE_DISABLE_TELEMETRY: '1',
        NODE_OPTIONS: prelude(`const send = globalThis.fetch;
          globalThis.fetch = async (input, init) => new URL(input.url ?? input).origin === '${origin}'
            ? send(input, init) : Response.json({data:[]});`) };
      const adminRead = async fn => {
        const admin = new RpcProcess(() => {});
        try {
          admin.start(node, join(runtime, 'admin.mjs'), dedicated.cwd, managed);
          return await fn(admin);
        } finally { await admin.stop(); }
      };
      // Complete historical migration before any live request. A scan must not mask a missing writer.
      await adminRead(admin => admin.request('prepare_usage'));
      const all = [...lanes, dedicated];
      try {
        rpc.start(node, join(bundle, 'step.js'), dedicated.cwd, managed,
          ['--include-live-events', '--append-system-prompt', 'policy-dedicated']);
        dedicated.sessionId = (await rpc.request('get_state')).sessionId;
        assert.equal(new Set(all.map(lane => lane.sessionId)).size, 3);
        await Promise.all(all.map(async (lane, index) => {
          const input = 100 * (index + 1);
          lane.usage = { prompt_tokens: input + 30, completion_tokens: 9, total_tokens: input + 39,
            prompt_tokens_details: { cached_tokens: 20, cache_write_tokens: 10 },
            completion_tokens_details: { reasoning_tokens: 4 } };
          const start = lane.events.length;
          await lane.rpc.request('prompt', { message: `Usage ${lane.name}` });
          await wait(() => lane.events.slice(start).some(e => e.type === 'agent_settled'));
          assert.ok(lane.sent);
          const stats = await lane.rpc.request('get_session_stats');
          assert.equal(stats.sessionId, lane.sessionId);
          assert.deepEqual(stats.tokens, { input, output: 9, cacheRead: 20, cacheWrite: 10, total: input + 39 });
        }));
      } finally { await rpc.stop(); }
      for (let pass = 0; pass < 2; pass++) await adminRead(async admin => {
        const result = await admin.request('usage_overview');
        assert.deepEqual(result.limited, []);
        assert.deepEqual(result.chats, { all: 3, official: 0, custom: 3 });
        const samples = result.days.flatMap(day => day.samples);
        assert.ok(samples.every(s => s.source === 'custom' && s.model === 'fixture-response'));
        const sum = field => samples.reduce((n, s) => n + s[field], 0);
        assert.deepEqual(['input', 'output', 'cached', 'written', 'total'].map(sum), [600, 27, 60, 30, 717]);
        for (const [i, lane] of all.entries()) {
          const project = await admin.request('project_usage', { cwd: lane.cwd });
          assert.equal(project.chats.all, 1);
          assert.equal(project.days.reduce((n, d) => n + d.custom, 0), 139 + i * 100);
          assert.ok(project.days.every(day => !day.samples.length));
        }
      });
      console.log('PASS live dedicated + two resident lanes: 717 tokens, isolated projects, reopened admin and warm scans');
    },
  });
  await verifyInterrupted(context);
  await verifyHistory(context);
  for (const probe of ['verify-usage-ledger', 'verify-usage-overview-runtime'])
    run(join(desktop, 'scripts', `${probe}.mjs`));
  const worker = pathToFileURL(join(desktop, 'scripts/verify-usage-worker.mjs')).href;
  await writeFile(join(profile, 'worker.mjs'), `import { verifyUsageWorker } from ${JSON.stringify(worker)};
    await verifyUsageWorker(${JSON.stringify(runtime)}, true);`);
  run('worker.mjs');
  run('--import', tsx, '--test', '--test-concurrency=1', '--test-reporter=spec',
    ...['usage-overview', 'usage-estimates', 'usage-range', 'usage-unit', 'account-allowance', 'btw-usage',
      'context-usage-runtime'].map(name => join(desktop, 'tests', `${name}.test.ts`)));
}

async function verifyHistory({ profile, runtime, node, parent }) {
  const root = join(profile, 'usage-history');
  const env = { ...isolatedEnvironment(root, parent), STEPCODE_DISABLE_TELEMETRY: '1',
    STEPCODE_DESKTOP_USAGE_ROOT: join(root, 'ledger') };
  const sessions = env.STEP_CODING_AGENT_SESSION_DIR;
  await mkdir(sessions, { recursive: true });
  const timestamp = new Date(Date.now() - 60000).toISOString();
  const usage = { input: 11, output: 7, cacheRead: 5, cacheWrite: 3 };
  const save = (id, entries, extra = {}) => writeFile(join(sessions, `${id}.jsonl`),
    [{ type: 'session', version: 3, id, cwd: root, timestamp, ...extra }, ...entries]
      .map(row => JSON.stringify({ timestamp, ...row })).join('\n') + '\n');
  const assistant = { type: 'message', id: 'reply', message: { role: 'assistant', provider: 'step-api', model: 'key', usage } };
  const imported = { source: 'codex', sessionId: 'foreign', itemId: 'private' };
  await save('foreign-copy', [{ type: 'message', id: 'user', message: { role: 'user' }, imported }, { ...assistant, imported }]);
  await save('child', [assistant], { origin: 'subagent' });
  await save('main', [
    { ...assistant, message: { ...assistant.message, provider: 'desktop-custom-example' } },
    { type: 'compaction', id: 'summary', usage },
    { type: 'custom', id: 'trace', customType: 'step.usage_provenance',
      data: { originSessionId: 'main', summaryEntryId: 'summary', requestedProvider: 'step', requestedModel: 'summary-model' } },
    { type: 'custom', id: 'clm', customType: 'step-auto-clm-usage',
      data: { sessionId: 'main', provider: 'step-api', model: 'maintenance', usage } },
  ]);
  for (const mode of ['ledger', 'scan', 'scan']) {
    const admin = new RpcProcess(() => {});
    const settings = { ...env };
    if (mode === 'scan') delete settings.STEPCODE_DESKTOP_USAGE_ROOT;
    try {
      admin.start(node, join(runtime, 'admin.mjs'), root, settings);
      for (const method of ['usage_overview', 'project_usage']) {
        const out = await admin.request(method, { cwd: root });
        assert.deepEqual(out.chats, { all: 1, official: 0, custom: 1 });
        assert.deepEqual(['official', 'custom', 'unknown'].map(k => out.days.reduce((n, d) => n + d[k], 0)), [78, 26, 0]);
        if (method === 'usage_overview') {
          const samples = out.days.flatMap(d => d.samples);
          assert.deepEqual(samples.map(s => `${s.source}:${s.model}:${s.total}`).sort(),
            ['custom:key:26', 'official:key:26', 'official:maintenance:26', 'official:summary-model:26']);
        }
      }
    } finally { await admin.stop(); }
  }
  console.log('PASS migrated ledger, cold/warm scanner and project: import exclusion, child header, CLM and summary attribution');
}

async function verifyInterrupted({ profile, runtime, bundle, parent, node }) {
  const root = join(profile, 'transcript-failure');
  await mkdir(root);
  const env = { ...isolatedEnvironment(root, parent), STEPCODE_DISABLE_TELEMETRY: '1',
    STEPCODE_DESKTOP_USAGE_ROOT: join(root, 'ledger'), STEPCODE_DESKTOP_USAGE_MODULE: join(runtime, 'usage-ledger.cjs') };
  const read = async () => {
    const admin = new RpcProcess(() => {});
    try {
      admin.start(node, join(runtime, 'admin.mjs'), root, env);
      return await admin.request('usage_overview');
    } finally { await admin.stop(); }
  };
  assert.equal((await read()).chats.all, 0);
  const script = `
    import assert from 'node:assert/strict';
    import { mkdirSync, renameSync } from 'node:fs';
    import { SessionManager } from ${JSON.stringify(pathToFileURL(join(bundle, 'index.js')).href)};
    const manager = SessionManager.create(process.cwd(), process.env.STEP_CODING_AGENT_SESSION_DIR);
    const file = manager.persistNewSessionHeader();
    renameSync(file, file + '.header');
    mkdirSync(file);
    const message = { role: 'assistant', provider: 'step-api', model: 'router', responseModel: 'resolved',
      api: 'openai-completions', timestamp: Date.now(), stopReason: 'aborted', content: [],
      usage: { input: 31, output: 7, cacheRead: 5, cacheWrite: 2, reasoning: 4 } };
    assert.throws(() => manager.appendMessage(message), error => ['EISDIR','EPERM','EACCES'].includes(error.code));
    assert.equal(manager.getEntries().length, 0);
    const child = SessionManager.inMemory(process.cwd(), { id: 'ordinary-id', origin: 'subagent' });
    child.appendMessage({ ...message, provider: 'desktop-custom-example' });`;
  execFileSync(node, ['--input-type=module', '-e', script], { cwd: root, env, windowsHide: true, timeout: 20000 });
  for (let pass = 0; pass < 2; pass++) {
    const result = await read();
    assert.deepEqual(result.limited, []);
    assert.deepEqual(result.chats, { all: 1, official: 1, custom: 0 });
    const samples = result.days.flatMap(d => d.samples);
    assert.equal(samples.length, 2);
    for (const source of ['official', 'custom']) {
      const sample = samples.find(s => s.source === source);
      assert.equal(sample.model, 'resolved');
      assert.equal(sample.total, 45);
    }
  }
  console.log('PASS transcript write failure, aborted usage, child header, same-model custom provider and two admin restarts');
}
