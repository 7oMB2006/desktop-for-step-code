import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
// @ts-expect-error The staged Step Code extension is an untyped ESM entry point.
import registerDesktopSessions from '../electron/desktop-sessions.mjs';

const embedded = 'desktop_playwright';
const external = 'playwright__playwright__browser_console_messages';

test('audio discovery checks plugin tools independently of browser availability', () => {
  type Start = (event: { prompt: string; systemPrompt: string }) => { systemPrompt: string } | undefined;
  const handlers: Start[] = [];
  registerDesktopSessions({ registerCommand() {}, registerTool() {}, on(name: string, handler: Start) {
    if (name === 'before_agent_start') handlers.push(handler);
  } },
    { url: 'http://127.0.0.1', token: 'fixture' });
  const start: Start = event => handlers.reduce<ReturnType<Start>>((previous, handler) =>
    handler({ ...event, ...previous }) ?? previous, undefined);
  for (const prompt of ['你能调用step3audio系列的模型吗', 'StepAudio 3', '语音合成']) {
    const result = start({ prompt, systemPrompt: 'base' });
    assert.match(result?.systemPrompt ?? '', /^base\n.*plugin tools.*Do not spend quota/u);
  }
  assert.equal(start({ prompt: '列出聊天模型', systemPrompt: 'base' }), undefined);
});

test('preview grants stay private to one child and expire with the parent turn', async t => {
  const requests: any[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    return Response.json(body.operation === 'shared-context' ? { previewRun: 'fixture-turn' } : { content: [] });
  });
  let tool: any;
  const handlers = new Map<string, (...args: any[]) => Promise<any>>();
  registerDesktopSessions({
    registerCommand() {},
    registerTool(value: any) { if (value.name === embedded) tool = value; },
    on(name: string, handler: (...args: any[]) => Promise<any>) { handlers.set(name, handler); },
  }, { url: 'http://127.0.0.1', token: 'private-parent-token', playwrightPreview: true });
  const start = () => handlers.get('before_agent_start')!({ systemPrompt: '' });
  await start();
  const grant = () => tool[Symbol.for('dfsc.preview.delegate')]();
  const a = grant(), b = grant();
  const first = new AbortController().signal, second = new AbortController().signal;
  a.bind(first);
  b.bind(second);
  assert.throws(() => tool.execute('a', { operation: 'attach' }, first));
  assert.throws(() => tool.execute('b', { operation: 'snapshot', childId: 'other' }, second));
  await tool.execute('a', { operation: 'snapshot' }, first);
  await tool.execute('b', { operation: 'snapshot' }, second);
  assert.notEqual(requests[1].lane, requests[2].lane);
  assert.doesNotMatch(JSON.stringify([a, b, tool, requests]), /private-parent-token/);
  a.release();
  assert.equal(requests[3].lane, requests[1].lane);
  await start();
  assert.throws(() => b.bind(new AbortController().signal), /expired/);
  await handlers.get('tool_call')!({ toolName: external }, { hasUI: true, ui: { confirm: async () => true } });
  assert.equal(grant(), undefined);
});

function fixture(t: TestContext, context: () => unknown = () => null) {
  t.mock.method(globalThis, 'fetch', async () => Response.json(context()));
  const previous = { ...process.env };
  Object.assign(process.env, { DESKTOP_PLAYWRIGHT_PREVIEW: '1', DESKTOP_SESSION_URL: 'http://127.0.0.1',
    DESKTOP_SESSION_TOKEN: 'fixture' });
  delete process.env.STEPCODE_SUBAGENT_CHILD;
  const handlers = new Map<string, (...args: any[]) => Promise<any>>();
  try {
    registerDesktopSessions({ registerCommand() {}, registerTool() {}, on: (name: string, handler: (...args: any[]) => Promise<any>) => handlers.set(name, handler) });
  } finally { process.env = previous; }
  return {
    start: () => handlers.get('before_agent_start')!({ systemPrompt: '' }),
    settle: () => handlers.get('agent_settled')!(),
    call: (toolName: string, confirm?: () => Promise<boolean>) =>
      handlers.get('tool_call')!({ toolName }, { hasUI: !!confirm, ui: { confirm } }),
  };
}

test('display and inspection share a browser route across retry, never across turns', async t => {
  let turnId = 'first';
  const f = fixture(t, () => ({ turnId }));
  await f.start();
  assert.equal(await f.call('desktop_open_preview'), undefined);
  await f.start();
  assert.equal((await f.call(external, async () => assert.fail('automatic fallback'))).block, true);
  turnId = 'second';
  await f.start();
  assert.equal(await f.call(external, async () => true), undefined);
  await f.start();
  assert.equal((await f.call(embedded)).block, true);
  assert.equal((await f.call('desktop_open_preview')).block, true);
  await f.settle();
  await f.start();
  assert.equal(await f.call(embedded), undefined);
});

test('built-in verification stays in the same browser even if the model calls external Playwright', async t => {
  const f = fixture(t), confirm = async () => assert.fail('fallback must not prompt');
  await f.start();
  assert.equal(await f.call(embedded), undefined);
  assert.equal((await f.call(external, confirm)).block, true);
  assert.equal(await f.call('notes__notes__list', confirm), undefined);
});

test('parallel external calls share one confirmation and cannot overtake an embedded call', async t => {
  const f = fixture(t);
  await f.start();
  let prompts = 0, resolve!: (allowed: boolean) => void;
  const approval = new Promise<boolean>(done => { resolve = done; });
  const confirm = () => { prompts++; return approval; };
  const pending = [f.call(external, confirm), f.call('playwright__playwright__browser_snapshot', confirm)];
  assert.equal(await f.call(embedded), undefined);
  resolve(true);
  assert.deepEqual((await Promise.all(pending)).map(result => result.block), [true, true]);
  assert.equal(prompts, 1);
});

test('confirmed external route stays external and a new turn defaults back to built-in', async t => {
  const f = fixture(t);
  await f.start();
  assert.equal((await f.call(external)).block, true);
  await f.start();
  assert.equal(await f.call(external, async () => true), undefined);
  assert.equal((await f.call(embedded)).block, true);
  await f.start();
  assert.equal(await f.call(embedded), undefined);
});
