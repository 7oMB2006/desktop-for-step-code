import test from 'node:test';
import assert from 'node:assert/strict';
import { withPluginHostAccount } from '../electron/plugin-host-account';
import { modelServicesSettings, saveModelServices } from '../electron/model-services';
import { promptSuggestion, ReplyPredictions, suggestionTurn } from '../electron/prompt-suggestions';
import type { Message } from '../src/contracts';
import { fileReferenceMessage } from '../electron/attachment-utils';
import { predictionContext } from '../electron/prediction-context';
import { requestText } from '../electron/model-text-gateway';
import { ReplyCache } from '../electron/reply-cache';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const auth = withPluginHostAccount({ step: { type: 'oauth', profile: 'step_plan', access: 'fixture', expires: Date.now() + 60000 } });
const settings = modelServicesSettings(auth);
const ref = settings.resources[0].ref;
const configured = saveModelServices(auth, { revision: 0, policy: {
  ...settings.policy, history: true, auxiliaryPool: { members: [ref], default: ref },
  next: 'inherit', completion: 'inherit',
}, confirmDraftTarget: ref });
const live = () => true;
const signal = new AbortController().signal;
const messages: Message[] = [
  { role: 'user', content: 'Check this project' },
  { role: 'toolResult', content: 'hidden tool result' },
  { role: 'assistant', content: [{ type: 'thinking', thinking: 'hidden thinking' }, { type: 'text', text: 'Two files changed' }] },
];
const reply = (content: string) => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
const assistantOffer = '你打算用哪个音频编辑软件做延长呀？我可以给你推荐适合Prog House无缝衔接的工具哦';
test('next-message suggestions speak as the user, not an assistant asking a question and offering help', async () => {
  const exchange = [{ role: 'user', content: 'music能扩写吗' }, { role: 'assistant', content: '可以用音频编辑软件手动延长。' }];
  for (const [candidate, expected] of [
    [assistantOffer, 'filtered'],
    ['我可以帮你挑一个合适的工具。', 'filtered'],
    ['你用的什么软件？我来帮你看看。', 'filtered'],
    ['助手：你想先试哪个？', 'filtered'],
    ['Which editor do you use? I can recommend a tool for you.', 'filtered'],
    ['Sure, let me walk you through that.', 'filtered'],
    ['你能给我推荐适合 Prog House 的工具吗？', 'generated'],
    ['你打算用哪个音频编辑软件做延长呀？', 'generated'],
    ['我可以给你发一段参考音频吗？', 'generated'],
    ['我帮你测过了，还是不行。', 'generated'],
    ['那我可以自己做吗？你教我一下', 'generated'],
    ['Can you recommend an editor? I can send a sample.', 'generated'],
  ] as const) {
    const outcomes: string[] = [];
    let calls = 0;
    const result = await promptSuggestion(configured, exchange, '', async () => {
      calls++;
      return reply(candidate);
    }, signal, live, value => outcomes.push(value));
    assert.equal(result, expected === 'generated' ? candidate : undefined, candidate);
    assert.deepEqual(outcomes, [expected]);
    assert.equal(calls, 1);
  }
});
test('a cached assistant offer from an earlier version is suppressed without another model request', async () => {
  const cache = new ReplyCache('unused', {
    isEncryptionAvailable: () => false, encryptString: () => assert.fail(), decryptString: () => assert.fail(),
  });
  cache.get = () => assistantOffer;
  const predictions = new ReplyPredictions(cache), worker = {};
  await predictions.startup('enabled');
  const round = predictions.snapshot(worker, 'a', messages, true)!;
  assert.ok(round);
  assert.equal(await predictions.read(worker, round, async () => assert.fail('unexpected retry')), undefined);
});
test('only the first selected conversation gets a cold miss; cached replies and dismissals survive restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'reply-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'cache');
  const boot = async (scope = 'account-a') => {
    const predictions = new ReplyPredictions(new ReplyCache(file, {
      isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text).reverse(),
      decryptString: bytes => bytes.reverse().toString(),
    }));
    await predictions.startup(scope);
    return predictions;
  };
  const worker = {};
  const first = await boot();
  assert.equal(first.snapshot(worker, 'a', messages), undefined);
  const round = first.snapshot(worker, 'a', messages, true)!;
  assert.ok(round);
  assert.equal(first.snapshot({}, 'other', messages, true), undefined);
  assert.equal(await first.read(worker, round, async () => 'Show me more'), 'Show me more');
  const disk = await readFile(file, 'utf8');
  assert.doesNotMatch(disk, /Show me more|Check this project|Two files changed/);
  const second = await boot();
  const offline = async () => { throw new Error('unexpected repeat request'); };
  const restored = second.snapshot(worker, 'a', structuredClone(messages), true)!;
  assert.equal(await second.read(worker, restored, offline), 'Show me more');
  const other = await boot('account-b');
  assert.equal(await other.read(worker, other.snapshot(worker, 'a', messages, true)!, async () => undefined), undefined);
  await second.dismiss(worker, restored);
  assert.equal(await second.read(worker, restored, offline), undefined);
  assert.equal((await boot()).snapshot({}, 'a', messages, true), undefined);
  for (const declined of [false, true]) {
    const current = await boot(), session = declined ? 'classified' : 'transient';
    const id = current.snapshot(worker, session, messages, true)!;
    await current.read(worker, id, async () => undefined, () => declined);
    assert.equal(!!(await boot()).snapshot({}, session, messages, true), !declined);
  }
  assert.ok((await boot()).snapshot({}, 'a', [...messages, { role: 'assistant', content: 'New answer' }], true));
  assert.equal((await boot('')).snapshot({}, 'a', messages, true), undefined);
});
test('incomplete or unshareable replies never become cold prediction rounds', async () => {
  for (const last of [{ isError: true }, { stopReason: 'aborted' }, { desktopImported: true },
    { content: 'api_key=private' }, { role: 'user' }, { desktopToolPending: true }]) {
    const predictions = new ReplyPredictions();
    await predictions.startup('enabled');
    assert.equal(predictions.snapshot({}, 'a', [...messages, { role: 'assistant', content: 'text', ...last }], true), undefined);
  }
});
test('a truncated prediction records numeric usage only and never retries or inserts partial text', async () => {
  let calls = 0, usage, outcome;
  const result = await promptSuggestion(configured, messages, '', async (_, init) => {
    calls++;
    assert.equal(JSON.parse(String(init.body)).max_tokens, 2048);
    return Response.json({ choices: [{ finish_reason: 'length', message: { content: 'partial' } }],
      usage: { prompt_tokens: 'private', completion_tokens: 2048, total_tokens: -1,
        completion_tokens_details: { reasoning_tokens: 2048, extra: 'private' } } });
  }, signal, live, value => { outcome = value; }, value => { usage = value; });
  assert.equal(result, undefined);
  assert.equal(calls, 1);
  assert.equal(outcome, 'output-limit');
  assert.deepEqual(usage, { maxTokens: 2048, outputTokens: 2048, reasoningTokens: 2048 });
});
test('Responses tracks reasoning on output-limit and omits unsupported effort controls', async () => {
  for (const lowEffort of [false, true]) {
    let usage;
    const result = await requestText({ api: 'openai-responses', billing: 'custom', model: 'fixture',
      endpoint: 'https://example.test/v1', maxTokens: 128, lowEffort }, '', '', async (_, init) => {
      const body = JSON.parse(String(init.body));
      assert.deepEqual(body.reasoning, lowEffort ? { effort: 'low' } : undefined);
      assert.equal(body.max_output_tokens, 128);
      return Response.json({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
        usage: { input_tokens: 30, output_tokens: 128, output_tokens_details: { reasoning_tokens: 0 } } });
    }, signal, undefined, counts => { usage = counts; });
    assert.deepEqual(result, { stage: 'response', reason: 'output-limit' });
    assert.deepEqual(usage, { inputTokens: 30, outputTokens: 128, reasoningTokens: 0 });
  }
});
test('background replies wait for a reader, then both surfaces share the pending and finished result', async () => {
  const predictions = new ReplyPredictions(), worker = {};
  const turn = suggestionTurn(messages);
  const round = predictions.finish(worker, 'a', turn);
  assert.equal(predictions.round(worker, 'b', turn), undefined);
  assert.equal(predictions.round(worker, 'a', 'changed'), undefined);
  let calls = 0;
  const generate = async () => { calls++; return 'next'; };
  assert.equal(predictions.read({}, round, generate), undefined);
  assert.equal(calls, 0);
  const pending = predictions.read(worker, round, generate);
  assert.equal(predictions.read(worker, round, generate), pending);
  assert.equal(await pending, 'next');
  assert.equal(predictions.finish(worker, 'a', suggestionTurn(structuredClone(messages))), round);
  assert.equal(await predictions.read(worker, round, generate), 'next');
  assert.equal(calls, 1);
});
test('new turns and route changes abort late replies; an empty result is not retried', async () => {
  const predictions = new ReplyPredictions(), worker = {};
  for (const reset of [() => predictions.clear(worker), () => predictions.reset()]) {
    const round = predictions.finish(worker, 'a', 'turn');
    let cancelled = false;
    const pending = predictions.read(worker, round, async signal => {
      signal.addEventListener('abort', () => { cancelled = true; });
      return 'late';
    });
    reset();
    assert.equal(cancelled, true);
    assert.equal(await pending, undefined);
    assert.equal(predictions.read(worker, round, async () => 'stale'), undefined);
  }
  const round = predictions.finish(worker, 'a', 'turn');
  await predictions.read(worker, round, async () => undefined);
  assert.equal(await predictions.read(worker, round, async () => 'retried'), undefined);
});
test('prediction survives snapshot reconstruction but never crosses exchanges', () => {
  const refreshed = structuredClone(messages);
  refreshed.at(-1)!.entryId = 'persisted';
  assert.equal(suggestionTurn(refreshed), suggestionTurn(messages));
  refreshed[0].content = 'different question';
  assert.notEqual(suggestionTurn(refreshed), suggestionTurn(messages));
  assert.notEqual(suggestionTurn([...messages, ...messages]), suggestionTurn(messages));
});
test('history completes locally, commands and credentials are not transmitted', async () => {
  const offline = async () => { throw new Error('unexpected model request'); };
  assert.equal(await promptSuggestion(configured, messages, 'Check', offline, signal, live), ' this project');
  for (const draft of ['/init', 'api_key=private', 'read @file', 'x', 'a'.repeat(513)])
    assert.equal(await promptSuggestion(configured, messages, draft, offline, signal, live), undefined);
  assert.equal(await promptSuggestion(auth, messages, 'Please', offline, signal, live), undefined);
});
test('draft completion sends only the prefix, and a matching echoed prefix is stripped', async () => {
  const result = await promptSuggestion(configured, messages, 'Please', async (_, init) => {
    const body = JSON.parse(String(init.body));
    assert.deepEqual(JSON.parse(body.messages[1].content), { draft: 'Please' });
    assert.equal(body.max_tokens, 512);
    assert.doesNotMatch(String(init.body), /project|hidden|files changed/);
    return reply('Please run tests');
  }, signal, live);
  assert.equal(result, ' run tests');
});
test('an unsent request can continue in the same voice or end, never turn into an assistant reply', async () => {
  const draft = '这个图标挺可爱的！既然是用 SVG 画的，我觉得你还可以再精修精修！';
  const request = 'Could you refine this a bit more?';
  const replyText = '好哒！那我来继续给他们细化一下线条';
  const detail = '尤其是眼睛旁边那几根线，能不能再细一点？';
  for (const [prefix, response, expected, outcome] of [
    [draft, replyText, undefined, 'filtered'],
    [draft, draft + '  好的，那我来继续优化。', undefined, 'filtered'],
    [draft, '我来帮你把线条改细一点。', undefined, 'filtered'],
    [draft, '助手：已经改好了。', undefined, 'filtered'],
    [request, ' Sure! I’ll refine those lines.', undefined, 'filtered'],
    [request, 'Of course, let me fix that.', undefined, 'filtered'],
    [draft, 'NONE', undefined, 'abstained'],
    [draft, detail, detail, 'generated'],
    [draft, '我觉得现在的线条有点粗。', '我觉得现在的线条有点粗。', 'generated'],
    [draft, '根据你的描述，改起来应该不难吧？', '根据你的描述，改起来应该不难吧？', 'generated'],
    [draft, '好呀，那你再试一版？', '好呀，那你再试一版？', 'generated'],
    ['这部分你先别动，', '我来自己改。', '我来自己改。', 'generated'],
    [request, ' I can send another reference.', ' I can send another reference.', 'generated'],
  ] as const) {
    const outcomes: string[] = [];
    let calls = 0;
    const result = await promptSuggestion(configured, messages, prefix, async (_, init) => {
      calls++;
      const [system, input] = JSON.parse(String(init.body)).messages;
      assert.deepEqual(JSON.parse(input.content), { draft: prefix });
      assert.match(system.content, /same user.*same message/);
      if (prefix === draft) assert.match(system.content, /return NONE/);
      return reply(response);
    }, signal, live, value => outcomes.push(value));
    assert.equal(result, expected, response);
    assert.deepEqual(outcomes, [outcome], response);
    assert.equal(calls, 1);
  }
  const prior: Message[] = [{ role: 'user', content: draft + replyText }];
  assert.equal(await promptSuggestion(configured, prior, draft, async () => assert.fail('history is local'), signal, live), replyText);
});
test('short terms invite a question without retrying or sending extra context', async () => {
  for (const [draft, response, expected, outcome] of [
    ['human loop', 'human loop 是什么意思？', ' 是什么意思？', 'generated'],
    ['human loop', ' in practice?', ' in practice?', 'generated'],
    ['这个 RAG', '怎么用？', '怎么用？', 'generated'],
    ['human loop', 'NONE', undefined, 'abstained'],
    ['human loop', ' api_key=private', undefined, 'filtered'],
  ] as const) {
    let calls = 0;
    const outcomes: string[] = [];
    const result = await promptSuggestion(configured, messages, draft, async (_, init) => {
      calls++;
      const [system, input] = JSON.parse(String(init.body)).messages;
      assert.deepEqual(JSON.parse(input.content), { draft });
      assert.match(system.content, /short or ambiguous/);
      assert.doesNotMatch(system.content, /NONE/i);
      return reply(response);
    }, signal, live, value => outcomes.push(value));
    assert.equal(calls, 1);
    assert.equal(result, expected);
    assert.deepEqual(outcomes, [outcome]);
  }
});
test('context is target-bound, redacted, and never sent to a decision model during typing', async () => {
  const saved = modelServicesSettings(configured);
  const policy = { ...saved.policy, completionContextTarget: ref, decisionPool: { members: [ref], default: ref }, decision: 'inherit' };
  assert.throws(() => saveModelServices(configured, { ...saved, policy: { ...policy, completionContextTarget: 'other' } }), /invalid/);
  const enabled = saveModelServices(configured, { ...saved, policy });
  const draft = '冒泡鸭当初是';
  const history: Message[] = [...messages, { role: 'user', content: '冒泡鸭是？' },
    { role: 'assistant', content: 'AI 互动产品，详见 [资料](https://example.test/private)' }];
  let calls = 0;
  const result = await promptSuggestion(enabled, history, draft, async (_, init) => {
    calls++;
    const body = JSON.parse(String(init.body));
    assert.deepEqual(JSON.parse(body.messages[1].content), { draft,
      context: { user: '冒泡鸭是？', assistant: 'AI 互动产品，详见 [链接]' } });
    assert.match(body.messages[0].content, /Never answer/);
    return reply('当初是怎么获客的？');
  }, signal, live);
  assert.equal(result, '怎么获客的？');
  assert.equal(calls, 1);
  assert.equal(await promptSuggestion(enabled, history, '你再帮我看一眼！',
    async () => reply('没问题，我这就帮你看看。'), signal, live), undefined);
  assert.equal(await promptSuggestion(enabled, history, draft, async () => reply('当初抖音爆火的玩偶'), signal, live), undefined);
  for (const content of ['api_key=private', '```js\nprivate()\n```']) {
    const value = await promptSuggestion(enabled, [history[3], { role: 'assistant', content }], draft, async (_, init) => {
      assert.deepEqual(JSON.parse(JSON.parse(String(init.body)).messages[1].content), { draft });
      return reply('何时上线的？');
    }, signal, live);
    assert.equal(value, '何时上线的？');
  }
});
test('operation words are allowed in discussion, draft completion and local history', async () => {
  for (const text of ['发布前需要跑哪些测试？', '先不要合并', '帮我确认一下问题原因', 'How does git push work?']) {
    assert.equal(await promptSuggestion(configured, messages, '', async () => reply(text), signal, live), text);
  }
  assert.equal(await promptSuggestion(configured, messages, '发布', async () => reply('发布前怎么测试？'), signal, live), '前怎么测试？');
  assert.equal(await promptSuggestion(configured, [{ role: 'user', content: '确认删除的影响' }], '确认删除',
    async () => { throw new Error('expected local history'); }, signal, live), '的影响');
});
test('follow-up uses prose only, discourages approvals and rejects multiline and stale responses', async () => {
  const result = await promptSuggestion(configured, messages, '', async (_, init) => {
    assert.match(String(init.body), /Two files changed/);
    assert.match(String(init.body), /Never invent commitments or suggest approvals/);
    assert.doesNotMatch(String(init.body), /hidden/);
    return reply('Run the tests');
  }, signal, live);
  assert.equal(result, 'Run the tests');
  for (const unsafe of ['NONE', 'multiple\nlines', '/run', '!command', 'text\u202Ehidden'])
    assert.equal(await promptSuggestion(configured, messages, '', async () => reply(unsafe), signal, live), undefined);
  let current = true;
  assert.equal(await promptSuggestion(configured, messages, '', async () => {
    current = false; return reply('Do more tests');
  }, signal, () => current), undefined);
});
test('assistant citations are removed before classification and prediction without relaxing input guards', async () => {
  const saved = modelServicesSettings(configured);
  const gated = saveModelServices(configured, { ...saved, policy: { ...saved.policy,
    decisionPool: { members: [ref], default: ref }, decision: 'inherit' } });
  const citation = 'private label https://example.test/path?q=123';
  const calls: string[] = [];
  const run = (content: string, user = 'Which products?', prefix = '') => promptSuggestion(gated,
    [{ role: 'user', content: user }, { role: 'assistant', content }], prefix, async (_, init) => {
      calls.push(String(init.body));
      return reply(calls.length === 1 ? 'yes' : 'Which is most popular?');
    }, signal, live);
  assert.equal(await run(`Two products.\r\n${citation}\nSecond paragraph.`), 'Which is most popular?');
  assert.equal(calls.length, 2);
  for (const body of calls) {
    assert.match(body, /Two products/);
    assert.match(body, /Second paragraph/);
    assert.doesNotMatch(body, /private label|example\.test|q=123/);
  }
  for (const blocked of ['https://example.test', `Answer\n${citation}&token=secret`, '```code```', 'C:\\data'])
    assert.equal(await run(blocked), undefined);
  assert.equal(await run('Answer', '[private label](https://example.test)'), undefined);
  assert.equal(await run('Answer', 'Question', citation), undefined);
  assert.equal(calls.length, 2);
  assert.equal(await run('Answer', `Question\n${citation}`), 'Which is most popular?');
  assert.equal(calls.length, 4);
  for (const body of calls.slice(2)) {
    assert.match(body, /Question/);
    assert.doesNotMatch(body, /private label|example\.test|q=123/);
  }
});
test('coding exchanges mask attachments, links, code and local paths before either model sees them', async () => {
  const saved = modelServicesSettings(configured);
  const gated = saveModelServices(configured, { ...saved, policy: { ...saved.policy,
    decisionPool: { members: [ref], default: ref }, decision: 'inherit' } });
  const raw = fileReferenceMessage('Review [private label](<../private space/hidden.ts>)', ['/tmp/secret-name.xyz'], 'en');
  const answer = '已修复 `D:\\Project\\main.ts` 中的登录问题，详见[文档](https://example.test/a)。\n'
    + '```js\nprivateCall()\n```\n测试通过。';
  const sent: string[] = [];
  const outcome = await promptSuggestion(gated, [{ role: 'user', content: raw }, { role: 'assistant', content: answer }],
    '', async (_, init) => {
      sent.push(JSON.parse(String(init.body)).messages[1].content);
      return reply(sent.length === 1 ? 'yes' : '能说明一下修复思路吗？');
    }, signal, live);
  assert.equal(outcome, '能说明一下修复思路吗？');
  assert.deepEqual(sent.map(text => JSON.parse(text)), Array(2).fill({
    user: 'Review [文件] [文件]', assistant: '已修复 [文件] 中的登录问题，详见[链接]。\n[代码]\n测试通过。',
  }));
});
test('paths, references and fenced blocks leave prose; markers alone are not a prediction context', () => {
  for (const location of ['C:\\data', 'D:/private folder/hidden.ts', 'file:///private/hidden.txt',
    '\\\\server\\share\\hidden', '/Users/private/hidden.ts', '~/private/a', '@src/hidden.ts',
    '[hidden](../private/hidden.ts)', '![hidden](<file:///private/cache.png>)', 'src/hidden.ts:15', '.env.local']) {
    assert.equal(predictionContext(`检查 ${location}，测试通过`, false, 1024), '检查 [文件]，测试通过', location);
  }
  assert.equal(predictionContext('完成\n~~~py\nprivate()\n~~~\n通过', false, 1024), '完成\n[代码]\n通过');
  assert.equal(predictionContext('详见 https://example.test/x，已修复', false, 1024), '详见 [链接]，已修复');
  assert.equal(predictionContext('修复结果详见 https://example.test/x', false, 1024), '修复结果详见 [链接]');
  assert.equal(predictionContext('See https://example.test/x, fixed.', false, 1024), 'See [链接] fixed.');
  assert.equal(predictionContext('参见 stepcode-desktop://sessions/private，已修复', true, 512), '参见 [链接]，已修复');
  assert.equal(predictionContext('```js\nprivate()\n```', false, 1024), '');
  assert.equal(predictionContext('看下 `private()` 的实现', true, 512), '看下 [代码] 的实现');
  assert.notEqual(suggestionTurn([{ role: 'assistant', content: 'See `a()`' }]),
    suggestionTurn([{ role: 'assistant', content: 'See `b()`' }]));
});
test('credential checks precede projection and truncation; drafts and candidate echoes stay strict', async () => {
  let calls = 0;
  const fetch = async () => { calls++; return reply('okay'); };
  for (const secret of ['{"password":"fixture"}', 'Authorization: Basic abc', 'Cookie: sid=abc',
    'github_pat_12345678901234567890123', '-----BEGIN PRIVATE KEY-----', '密钥：测试值']) {
    const content = `Answer\n\`\`\`\n${secret}\n\`\`\`\n${'a'.repeat(1100)}`;
    assert.equal(await promptSuggestion(configured, [messages[0], { role: 'assistant', content }], '', fetch, signal, live), undefined);
  }
  for (const text of ['See file:///tmp/hidden', 'Look at D:/project/main.ts', 'Read ~/private', 'See `code`', 'See [文件]']) {
    assert.equal(await promptSuggestion(configured, messages, text, fetch, signal, live), undefined);
    assert.equal(await promptSuggestion(configured, messages, '', async () => reply(text), signal, live), undefined);
  }
  assert.equal(calls, 0);
});
test('next message always asks for one candidate unless the explicit filter declines', async () => {
  const outcomes: string[] = [];
  const report = (value: string) => outcomes.push(value);
  const result = await promptSuggestion(configured, messages, '', async (_, init) => {
    const system = JSON.parse(String(init.body)).messages[0].content;
    assert.doesNotMatch(system, /NONE/i);
    assert.match(system, /even if the exchange seems complete/i);
    return reply('Which two files?');
  }, signal, live, report);
  assert.equal(result, 'Which two files?');
  for (const response of [reply('NONE'), reply('/run'), new Response(null, { status: 429 })])
    assert.equal(await promptSuggestion(configured, messages, '', async () => response, signal, live, report), undefined);
  const saved = modelServicesSettings(configured);
  const gated = saveModelServices(configured, { ...saved, policy: { ...saved.policy,
    decisionPool: { members: [ref], default: ref }, decision: 'inherit' } });
  let calls = 0;
  assert.equal(await promptSuggestion(gated, messages, '', async () => {
    calls++;
    return reply('no');
  }, signal, live, report), undefined);
  assert.equal(calls, 1);
  assert.deepEqual(outcomes, ['generated', 'abstained', 'filtered', 'http-error', 'decision-skipped']);
});
