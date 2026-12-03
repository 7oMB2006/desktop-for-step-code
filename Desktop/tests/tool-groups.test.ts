import assert from 'node:assert/strict';
import test from 'node:test';
import { toolPresentation, type ResponseItem } from '../src/conversation-presentation';
import { groupConsecutiveTools, groupHistoricalTools, toolGroupLabel, type ToolItem } from '../src/tool-groups';
import { groupProcesses, hideOrdinaryProcess } from '../src/process-groups';

const tool = (id: string, name = 'read_file', result = true): ToolItem => ({
  type: 'tool', key: id, index: Number(id) || 0, call: { type: 'toolCall', id, name, arguments: { path: `${id}.ts` } },
  ...(result ? { result: { role: 'toolResult', toolName: name, toolCallId: id, content: 'ok' } } : {}),
});
const text: ResponseItem = { type: 'text', key: 'text', index: 4, block: { type: 'text', text: 'Prose boundary' } };

test('only adjacent ordinary tools combine without changing source items', () => {
  const a = tool('1'), b = tool('2'), c = tool('3');
  const input = [a, b, text, c];
  const output = groupConsecutiveTools(input, false);
  assert.deepEqual(output, [{ type: 'tool-group', key: 'tools:1', index: 1, items: [a, b] }, text, c]);
  assert.deepEqual(input, [a, b, text, c]);
});

function savedTool(id: string, name = 'read_file'): ToolItem {
  const value = tool(id, name);
  return { ...value, call: { ...value.call!, historical: true },
    result: { ...value.result!, desktopImported: true, details: { importedStatus: 'unknown' } } };
}

test('adjacent paired historical tools fold into a neutral, independent group', () => {
  const a = savedTool('1'), b = savedTool('2');
  const c = tool('3'), d = tool('4');
  const presentation = groupConsecutiveTools(groupHistoricalTools([a, b, c, d, text, a]), true);
  assert.deepEqual(presentation, [
    { type: 'historical-tool-group', key: 'historical-tools:1', index: 1, items: [a, b] },
    { type: 'tool-group', key: 'tools:3', index: 3, items: [c, d] }, text, a,
  ]);
});

test('preset projection cannot regroup historical tools across a hidden boundary', () => {
  const thinking: ResponseItem = { ...text, type: 'thinking' };
  const a = savedTool('1'), b = savedTool('2'), c = savedTool('3'), d = savedTool('4');
  const raw = groupHistoricalTools([a, b, thinking, c, d, text]);
  const [left, , right] = raw;
  assert.equal(left.type, 'historical-tool-group');
  assert.equal(right.type, 'historical-tool-group');
  assert.deepEqual(hideOrdinaryProcess(raw, false), [left, right, text]);
  assert.deepEqual(groupConsecutiveTools(raw, false), raw);
  for (const options of [undefined, { simple: true } as const]) {
    const compact = groupProcesses(raw, false, [], options);
    assert.equal(compact[0], left);
    assert.equal(compact[2], right);
  }
});

test('historical failures, missing halves and dedicated interactions remain separate', () => {
  const call = savedTool('3');
  for (const boundary of [
    { ...call, result: undefined },
    { ...call, call: undefined },
    { ...call, result: { ...call.result!, toolCallId: 'different' } },
    { ...call, result: { ...call.result!, isError: true } },
    { ...call, result: { ...call.result!, details: { importedStatus: 'failed' } } },
    { ...call, result: { ...call.result!, desktopToolPending: true } },
    ...['subagent', 'workflow', 'exit_plan_mode', 'clarify_user', 'desktop_send_message'].map(name => savedTool('3', name)),
    ...(['text', 'thinking', 'image'] as const).map(type => ({ ...text, type })),
  ]) {
    const input = [savedTool('1'), boundary, savedTool('2')];
    assert.deepEqual(groupHistoricalTools(input), input);
  }
  const input = [savedTool('1'), call, savedTool('2')];
  assert.deepEqual(groupHistoricalTools(input, ['3']), input);
});

test('approvals, errors, missing results and special tools remain visible boundaries', () => {
  for (const boundary of [
    { ...tool('3'), result: { ...tool('3').result!, isError: true } },
    ...['subagent', 'workflow', 'enter_plan_mode', 'exit_plan_mode', 'desktop_send_message', 'clarify_user'].map(name => tool('3', name)),
    tool('3', 'run_command', false),
  ]) {
    const input = [tool('1'), tool('2'), boundary, tool('4')];
    const output = groupConsecutiveTools(input, false);
    assert.equal(output[0].type, 'tool-group');
    assert.equal(output[1], boundary);
    assert.equal(output[2], input[3]);
  }
  const waiting = tool('2', 'run_command', false);
  assert.deepEqual(groupConsecutiveTools([tool('1'), waiting, tool('3')], true, ['2']), [tool('1'), waiting, tool('3')]);
});

test('pending structured questions stay outside live groups before and after answers', () => {
  for (const completed of [false, true]) {
    const question = tool('2', 'clarify_user', completed);
    const input = [tool('1'), question, tool('3')];
    assert.deepEqual(groupConsecutiveTools(input, true), input);
  }
});

test('live group identity survives arriving tools and results', () => {
  const a = tool('1'), b = tool('2', 'run_command', false);
  const first = groupConsecutiveTools([a, b], true)[0];
  const next = groupConsecutiveTools([a, tool('2', 'run_command'), tool('3', 'search', false)], true)[0];
  assert.equal(first.key, next.key);
  assert.equal(toolGroupLabel([a, b], 'zh'), '正在处理工具 · 1 / 2 项已返回');
  assert.equal(toolGroupLabel([a, tool('2', 'run_command')], 'zh'), '已完成：读取文件 1 项、命令执行 1 项');
  assert.match(toolGroupLabel([a, b], 'en'), /1 \/ 2 results received/);
});

test('image and thinking blocks also prevent cross-boundary grouping', () => {
  for (const type of ['image', 'thinking'] as const) {
    const boundary: ResponseItem = { type, key: type, index: 2, block: { type } };
    const input = [tool('1'), boundary, tool('3')];
    assert.deepEqual(groupConsecutiveTools(input, false), input);
  }
});

test('partial tool output remains running and becomes unreturned on interruption', () => {
  const partial = { ...tool('2'), result: { ...tool('2').result!, desktopToolPending: true } };
  assert.equal(toolGroupLabel([tool('1'), partial], 'zh'), '正在处理工具 · 1 / 2 项已返回');
  assert.equal(toolPresentation('read_file', partial.result, true, 'zh').state, 'running');
  assert.equal(toolPresentation('read_file', partial.result, false, 'zh').state, 'missing');
  assert.deepEqual(groupConsecutiveTools([tool('1'), partial], false), [tool('1'), partial]);
});

test('failed embedded checks stay visible outside successful tool and compact process groups', () => {
  for (const timedOut of [false, true]) {
    const boundary = tool('2', 'write_file');
    boundary.result!.details = { changed: true, thenRun: { command: 'check', exitCode: timedOut ? null : 7, timedOut } };
    const input = [tool('1'), boundary, tool('3')];
    assert.deepEqual(groupConsecutiveTools(input, false), input);
    const compact = groupProcesses(input, false);
    assert.equal(compact[1], boundary, 'a failed check cannot become a completed process summary');
  }
});
