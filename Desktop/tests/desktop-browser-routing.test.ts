import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
// @ts-expect-error The staged Step Code extension is an untyped ESM entry point.
import registerDesktopSessions from '../electron/desktop-sessions.mjs';

const embedded = 'desktop_playwright';
const external = 'playwright__playwright__browser_console_messages';

function fixture(t: TestContext) {
  t.mock.method(globalThis, 'fetch', async () => Response.json(null));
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
    call: (toolName: string, confirm?: () => Promise<boolean>) =>
      handlers.get('tool_call')!({ toolName }, { hasUI: !!confirm, ui: { confirm } }),
  };
}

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
