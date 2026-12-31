import assert from 'node:assert/strict';
import test from 'node:test';
import { groupProcesses, hideOrdinaryProcess, liveThinkingKey, processGroupSummary, settledTurnProcess, thinkingPreview, type ProcessGroup } from '../src/process-groups';
import type { ResponseItem } from '../src/conversation-presentation';
import type { Message } from '../src/contracts';
import type { ToolItem } from '../src/tool-groups';

const thought = (key: string): ResponseItem => ({ type: 'thinking', key, index: 0, block: { type: 'thinking', thinking: 'First paragraph.\n\n**Latest thought.**' } });
const tool = (key: string, completed = true, name = 'read_file'): ToolItem => ({
  type: 'tool', key, index: 0, call: { type: 'toolCall', id: key, name, arguments: { path: 'src/main.ts' } },
  ...(completed ? { result: { role: 'toolResult', toolName: name, toolCallId: key, content: 'ok' } } : {}),
});
const prose: ResponseItem = { type: 'text', key: 'prose', index: 0, block: { type: 'text', text: 'Actual reply.' } };

test('Simple only folds verified, same-run process, including ordinary tool failures', () => {
  const timing = { run: { startedAt: 1000, endedAt: 17000 }, thinking: {} };
  const earlier: Message = { role: 'assistant', content: 'Independent answer', stopReason: 'stop',
    desktopTiming: { ...timing, run: { startedAt: 0, endedAt: 500 } } };
  const narration: Message = { role: 'assistant', content: 'Checking', stopReason: 'toolUse', desktopTiming: timing };
  const final: Message = { role: 'assistant', content: 'Actual reply', stopReason: 'stop',
    desktopTiming: { ...timing, completed: true } };
  const items = [narration, earlier, final].map((message, index) => ({ message, index }));
  const failed = tool('failed');
  failed.result!.isError = true;
  const content = [{ ...prose, key: 'narration' }, thought('thought'), tool('completed'), tool('missing', false), failed,
    tool('approval', true, 'clarify_user'), { ...prose, index: 1, key: 'earlier' }, { ...prose, index: 2 }];
  const before = structuredClone(content);
  assert.deepEqual(settledTurnProcess(items, content, false), {
    keys: new Set(['narration', 'thought', 'completed', 'failed']), failures: 1, duration: 16000,
  });
  assert.deepEqual(content, before);
  assert.equal(settledTurnProcess(items, content, true), undefined, 'streaming final text does not settle the turn');
  assert.equal(settledTurnProcess(items, content, false, ['missing']), undefined);
  assert.deepEqual(settledTurnProcess(items, content, false, ['other-turn', 'project-trust']),
    settledTurnProcess(items, content, false), 'unrelated approvals must not reopen settled history');
  assert.equal(settledTurnProcess(items, [...content, { ...failed, call: undefined }], false, ['failed']), undefined);
  for (const message of [{ ...final, stopReason: 'aborted' }, { ...final, desktopTiming: timing },
    { ...final, desktopTiming: { ...final.desktopTiming!, run: { startedAt: 1000 } } }]) {
    assert.equal(settledTurnProcess([...items.slice(0, -1), { message, index: 2 }], content, false), undefined);
  }
});

test('hidden process omits routine activity but retains prose, images and exceptional tool records', () => {
  const image: ResponseItem = { type: 'image', key: 'image', index: 0, block: { type: 'image' } };
  const running = tool('running', false);
  const waiting = tool('waiting', false);
  const failed = { ...tool('failed'), result: { ...tool('failed').result!, isError: true } };
  const question = tool('question', true, 'clarify_user');
  const input = [prose, thought('think'), tool('read'), running, failed, image, waiting, question];
  const before = structuredClone(input);
  assert.deepEqual(hideOrdinaryProcess(input, true, ['waiting']), [prose, failed, image, waiting, question]);
  assert.deepEqual(hideOrdinaryProcess(input, false), [prose, running, failed, image, waiting, question]);
  assert.deepEqual(input, before);
});

test('compact process combines thoughts and tools but never crosses prose or image boundaries', () => {
  const input = [thought('a'), tool('b'), thought('c'), tool('d'), prose, thought('e')];
  const before = structuredClone(input);
  const groups = groupProcesses(input, false);
  assert.equal(groups.length, 3);
  const first = groups[0] as ProcessGroup;
  assert.deepEqual(first.items, input.slice(0, 4));
  assert.equal(first.running, false);
  assert.equal(groups[1], prose);
  assert.deepEqual(input, before);
  assert.deepEqual(processGroupSummary(first, 'zh'), { label: '已完成：读取文件 2 项', detail: '' });
  const image: ResponseItem = { type: 'image', key: 'image', index: 0, block: { type: 'image' } };
  assert.equal(groupProcesses([thought('a'), image, tool('b')], false).length, 3);
});

test('compact progress retains identity and switches from thinking to tool activity to completion', () => {
  const first = groupProcesses([thought('a')], true)[0] as ProcessGroup;
  assert.deepEqual(processGroupSummary(first, 'zh'), { label: '正在思考', detail: 'Latest thought.' });
  const next = groupProcesses([thought('a'), tool('b', false)], true)[0] as ProcessGroup;
  assert.equal(next.key, first.key);
  assert.equal(processGroupSummary(next, 'en').detail, 'src/main.ts');
  assert.match(processGroupSummary(next, 'en').label, /Reading/);
  const ended = groupProcesses([thought('a'), tool('b'), prose], true)[0] as ProcessGroup;
  assert.equal(ended.running, false, 'later prose closes the process even while the turn is active');
  assert.equal(ended.key, first.key);
});

test('compact process leaves errors approvals missing results and dedicated tools outside', () => {
  const failed = { ...tool('b'), result: { ...tool('b').result!, isError: true } };
  for (const item of [failed, tool('b', false), ...['subagent', 'workflow', 'enter_plan_mode', 'exit_plan_mode', 'clarify_user', 'desktop_send_message'].map(name => tool('b', true, name))]) {
    const result = groupProcesses([thought('a'), item, thought('c')], false);
    assert.equal(result[1], item);
    assert.equal(result.length, 3);
  }
  const awaiting = tool('b', false);
  assert.equal(groupProcesses([thought('a'), awaiting], true, ['b'])[1], awaiting);
  const pending = { ...tool('b'), result: { ...tool('b').result!, desktopToolPending: true } };
  assert.equal((groupProcesses([thought('a'), pending], true)[0] as ProcessGroup).running, true);
  assert.equal(groupProcesses([thought('a'), pending], false)[1], pending);
});

test('Simple explicitly reports failures in mixed, running and failure-only groups', () => {
  const failed = tool('failed', true, 'run_command');
  failed.result!.details = { execution: { status: 'exited', exitCode: 2, signal: null, timedOut: false, aborted: false } };
  const input = [thought('start'), tool('read'), failed, tool('another'), prose];
  const groups = groupProcesses(input, true, [], { simple: true });
  assert.equal(groups.length, 2);
  const [group, answer] = groups;
  assert.equal(answer, prose);
  assert.equal(group.type, 'process-group');
  assert.deepEqual(group.items, input.slice(0, -1));
  assert.deepEqual(group.failedToolKeys, new Set(['failed']));
  assert.deepEqual(processGroupSummary(group, 'zh'), { label: '1 项工具操作失败', detail: '' });
  const [running] = groupProcesses([failed, tool('pending', false)], true, [], { simple: true });
  assert.equal(running.type, 'process-group');
  assert.match(processGroupSummary(running, 'en').label, /^1 tool operation failed · Reading/);
  const [onlyFailure] = groupProcesses([failed], false, [], { simple: true });
  assert.equal(onlyFailure.type, 'process-group');
  assert.equal(processGroupSummary(onlyFailure, 'en').label, '1 tool operation failed');
});

test('Simple never absorbs approvals, dedicated errors, unresolved results or records from a different fold range', () => {
  const failed = tool('failed');
  failed.result!.isError = true;
  const question = tool('question', true, 'clarify_user');
  question.result!.isError = true;
  const missing = tool('missing', false);
  const first = thought('old');
  const groups = groupProcesses([first, failed, question, missing, tool('approval')], false, ['approval'],
    { simple: true, foldableKeys: new Set(['failed']) });
  assert.deepEqual(groups.map(item => item.key), ['process:thinking:old', 'process:tool:failed', 'question', 'missing', 'approval']);
});

test('thinking activity ends on tools or prose and ignores empty text placeholders', () => {
  assert.equal(liveThinkingKey([thought('a')], true), 'a');
  assert.equal(liveThinkingKey([thought('a'), tool('b', false)], true), undefined);
  assert.equal(liveThinkingKey([thought('a'), prose], true), undefined);
  assert.equal(liveThinkingKey([thought('a')], false), undefined);
  const empty: ResponseItem = { ...prose, block: { type: 'text', text: '' } };
  assert.equal(liveThinkingKey([thought('a'), empty], true), 'a');
  assert.equal(groupProcesses([thought('a'), empty, tool('b')], false).length, 1);
  assert.equal(thinkingPreview('**First line.**\nmore\n\nNewest line.', false), 'First line.');
  assert.equal(thinkingPreview('**First line.**\nmore\n\nNewest line.', true), 'Newest line.');
});
