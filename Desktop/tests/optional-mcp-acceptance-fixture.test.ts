import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

async function script(name: string) {
  return ts.createSourceFile(name, await readFile(new URL(`../scripts/${name}`, import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
}
const summary = await script('verify-summary-runtime.mjs');
const capabilities = await script('verify-capabilities.mjs');
const diagnostics = await script('verify-capability-diagnostics.mjs');
function variable(source: ts.SourceFile, name: string): ts.VariableDeclaration {
  let found: ts.VariableDeclaration | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) found = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(found, `Missing actual fixture variable ${name}`);
  return found;
}
const degradedCall = variable(summary, 'degraded').initializer;
assert.ok(degradedCall && ts.isAwaitExpression(degradedCall) && ts.isCallExpression(degradedCall.expression));
assert.equal(degradedCall.expression.expression.getText(summary), 'waitForSessionFixtureSnapshot');
const ready = new Function(`return (${degradedCall.expression.arguments[1].getText(summary)});`)() as (value: unknown) => boolean;
function snapshot() {
  return { status: 'connected', state: { desktopStartup: {
    targetBound: true, modelReady: true, discovery: 'ready', cleanupConfirmed: true,
    tools: [{ name: 'local-search', status: 'failed', cleanupConfirmed: true },
      { name: 'disabled-fixture', status: 'disabled', cleanupConfirmed: true }],
  } } };
}
test('Summary fixture admits only its intended settled optional MCP failure', () => {
  assert.equal(ready(snapshot()), true);
});
for (const [name, mutate] of [
  ['disconnected runtime', (value: ReturnType<typeof snapshot>) => { value.status = 'connecting'; }],
  ['unbound target', (value: ReturnType<typeof snapshot>) => { value.state.desktopStartup.targetBound = false; }],
  ['unready model', (value: ReturnType<typeof snapshot>) => { value.state.desktopStartup.modelReady = false; }],
  ['failed discovery', (value: ReturnType<typeof snapshot>) => { value.state.desktopStartup.discovery = 'failed'; }],
  ['unconfirmed cleanup', (value: ReturnType<typeof snapshot>) => { value.state.desktopStartup.cleanupConfirmed = false; }],
  ['unclean failed tool', (value: ReturnType<typeof snapshot>) => { value.state.desktopStartup.tools[0].cleanupConfirmed = false; }],
  ['still connecting tool', (value: ReturnType<typeof snapshot>) => { value.state.desktopStartup.tools[0].status = 'connecting'; }],
  ['missing failure fixture', (value: ReturnType<typeof snapshot>) => { value.state.desktopStartup.tools.shift(); }],
  ['another failed tool', (value: ReturnType<typeof snapshot>) => { value.state.desktopStartup.tools[1].status = 'failed'; }],
] as const) {
  test(`Summary fixture rejects ${name}`, () => {
    const value = snapshot();
    mutate(value);
    assert.equal(Boolean(ready(value)), false);
  });
}

const body = capabilities.statements.find(ts.isTryStatement)?.tryBlock.statements;
assert.ok(body);
function assertionBlock(startText: string, endText: string, ...parameters: string[]) {
  const start = body!.findIndex(node => node.getText(capabilities).startsWith(startText));
  const end = body!.findIndex((node, index) => index > start && node.getText(capabilities).startsWith(endText));
  assert.ok(start >= 0 && end > start, 'Exercise actual native removal assertions');
  return new Function(...parameters, `return (async () => {
    ${body!.slice(start, end).map(node => node.getText(capabilities)).join('\n')}
  })();`);
}
const verifyBlocked = assertionBlock('const canRelease =', 'assert.ok((await page.evaluate',
  'page', 'assert', 'openExampleRemoval', 'beforeBlockedRemoval', 'window', 'sessionFile', 'rename', 'process');
function blockedFixture(platform: 'win32' | 'darwin',
  overrides: { owners?: number; buttons?: number; runtimeId?: string; sessionId?: string; messages?: readonly unknown[] } = {}) {
  const events: string[] = [];
  const before = { runtimeId: 'resident', state: { sessionId: 'empty' }, messages: [] };
  const after = { runtimeId: overrides.runtimeId ?? before.runtimeId,
    state: { sessionId: overrides.sessionId ?? before.state.sessionId }, messages: overrides.messages ?? [] };
  const dialog = {
    getByText(text: string | RegExp) {
      if (typeof text === 'string') assert.equal(text, '需要重新检查');
      else assert.match(platform === 'win32' ? '会话尚无可用的持久历史' : '当前平台尚未提供可验证的自动释放', text);
      return { async waitFor() { events.push('blocked-reason'); } };
    },
    locator(selector: string) {
      if (selector === '.pc-update-reasons') return dialog;
      assert.equal(selector, '.pc-update-sessions li');
      return { async count() { return overrides.owners ?? 1; } };
    },
    getByRole(role: string, input: { name: string | RegExp }) {
      assert.equal(role, 'button');
      if (input.name === '取消') return { async click() { events.push('cancel'); } };
      assert.ok(String(input.name).includes('释放占用并卸载'));
      return { async count() { return overrides.buttons ?? 0; } };
    },
    async waitFor(input: { state: string }) { assert.equal(input.state, 'hidden'); events.push('hidden'); },
  };
  const window = { desktop: { async snapshot() { events.push('snapshot'); return after; } } };
  const page = { async evaluate(callback: () => unknown) { return callback(); } };
  const sessionFile = 'fixture.jsonl';
  let available = true;
  const rename = async (source: string, destination: string) => {
    const hidden = `${sessionFile}.unavailable`;
    assert.deepEqual([source, destination], available ? [sessionFile, hidden] : [hidden, sessionFile]);
    events.push(available ? 'hide-history' : 'restore-history');
    available = !available;
  };
  return { events, run: () => verifyBlocked(page, assert, async () => dialog, before, window, sessionFile, rename, { platform }) };
}
for (const platform of ['win32', 'darwin'] as const) {
  const canRelease = platform === 'win32';
  test(`Occupied removal acceptance verifies read-only preflight on ${platform}`, async () => {
    const value = blockedFixture(platform);
    await value.run();
    assert.deepEqual(value.events, [
      ...(canRelease ? ['hide-history'] : []),
      'blocked-reason', 'blocked-reason', 'cancel', 'hidden',
      ...(canRelease ? ['restore-history'] : []),
      'snapshot',
    ]);
  });
  for (const [name, overrides] of [
    ['missing owner', { owners: 0 }], ['unsafe apply action', { buttons: 1 }],
    ['replaced worker', { runtimeId: 'replacement' }], ['replaced session', { sessionId: 'other' }],
    ['modified history', { messages: [{ role: 'user', content: 'unexpected' }] }],
  ] as const) {
    test(`Occupied removal acceptance rejects ${name} on ${platform}`, async () => {
      const value = blockedFixture(platform, overrides);
      await assert.rejects(value.run(), assert.AssertionError);
      assert.equal(value.events.includes('restore-history'), canRelease);
    });
  }
}

const verifyRemoved = assertionBlock('assert.equal(removedOperation.phase', "await removal.getByRole('button'",
  'page', 'assert', 'removedOperation', 'beforeRemoval', 'window');
for (const [name, operation, runtimeId] of [
  ['committed unowned removal', { phase: 'done', installation: 'committed', sessions: [] }, 'resident'],
  ['unfinished removal', { phase: 'applying', installation: 'committed', sessions: [] }, 'resident'],
  ['unknown installation', { phase: 'done', installation: 'unknown', sessions: [] }, 'resident'],
  ['unrelated release', { phase: 'done', installation: 'committed', sessions: [{ runtimeId: 'other' }] }, 'resident'],
  ['replaced worker', { phase: 'done', installation: 'committed', sessions: [] }, 'replacement'],
] as const) {
  test(`Unowned removal acceptance checks ${name}`, async () => {
    const before = { runtimeId: 'resident', state: { sessionId: 'empty' }, messages: [] };
    const window = { desktop: { async snapshot() { return { ...before, runtimeId }; } } };
    const page = { async evaluate(callback: () => unknown) { return callback(); } };
    const result = verifyRemoved(page, assert, operation, before, window);
    if (name === 'committed unowned removal') await result;
    else await assert.rejects(result, assert.AssertionError);
  });
}

const themeRemoval = variable(diagnostics, 'confirmThemeRemoval').initializer;
assert.ok(themeRemoval && ts.isArrowFunction(themeRemoval));
const verifyTheme = new Function('page', 'assert', 'window', `return (${themeRemoval.getText(diagnostics)})();`);
for (const [name, owners, operation] of [
  ['committed theme removal', 0, { phase: 'done', installation: 'committed', sessions: [] }],
  ['preflight owner', 1, { phase: 'done', installation: 'committed', sessions: [] }],
  ['unfinished operation', 0, { phase: 'restoring', installation: 'committed', sessions: [] }],
  ['unknown removal', 0, { phase: 'attention', installation: 'unknown', sessions: [] }],
  ['unexpected release', 0, { phase: 'done', installation: 'committed', sessions: [{ runtimeId: 'peer' }] }],
] as const) {
  test(`Diagnostics native theme confirmation rejects unsafe outcomes: ${name}`, async () => {
    const events: string[] = [];
    const dialog = {
      getByText(text: string) { return { async waitFor() { events.push(text); } }; },
      locator(selector: string) {
        assert.equal(selector, '.pc-update-sessions li');
        return { async count() { return owners; } };
      },
      getByRole(role: string, input: { name: string }) {
        assert.equal(role, 'button');
        return { async click() { events.push(input.name); } };
      },
      async waitFor(input: { state: string }) { assert.equal(input.state, 'hidden'); events.push('hidden'); },
    };
    const page = {
      getByRole(role: string, input: { name: string }) {
        assert.equal(role, 'dialog');
        assert.equal(input.name, '卸载插件');
        return dialog;
      },
      async evaluate(callback: () => unknown) { return callback(); },
    };
    const window = { desktop: { async pluginRemovalOperation(input: { pluginId: string }) {
      assert.equal(input.pluginId, 'stellar-cruise');
      return operation;
    } } };
    const pending = verifyTheme(page, assert, window);
    if (name === 'committed theme removal') {
      await pending;
      assert.deepEqual(events, ['确认卸载插件', '卸载插件', '插件已卸载', '关闭', 'hidden']);
    } else {
      await assert.rejects(pending, assert.AssertionError);
      assert.ok(!events.includes('关闭'), 'A failed operation cannot be dismissed as successful');
    }
  });
}

test('Diagnostics refresh after removal supports both automatic native return and retained legacy detail', async () => {
  const statements = diagnostics.statements.find(ts.isTryStatement)?.tryBlock.statements;
  assert.ok(statements);
  const removal = statements.findIndex(node => node.getText(diagnostics).includes("'theme uninstalled'"));
  assert.ok(removal > 1);
  const refresh = statements[removal - 1];
  assert.ok(refresh.getText(diagnostics).includes("'检查插件更新'"));
  const guard = statements[removal - 2];
  assert.ok(ts.isIfStatement(guard), 'A native removal already returned to the list; do not click a missing detail action');
  const run = new Function('allPlugins', `return (async () => { ${guard.getText(diagnostics)} })();`);
  for (const visible of [false, true]) {
    let clicks = 0;
    await run({
      async isVisible() { return visible; },
      async click() { assert.equal(visible, true); clicks++; },
    });
    assert.equal(clicks, visible ? 1 : 0);
  }
});
