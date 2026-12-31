import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMessageEvent, applyToolResult, awaitingTurnMessage } from '../src/message-events';
import { backgroundSubagentStates, conversationEntries, responsePresentation, subagentTasks } from '../src/conversation-presentation';
import type { Message } from '../src/contracts';

test('a new run waits for its own visible transcript before taking over the last response', () => {
  assert.equal(awaitingTurnMessage({ type: 'agent_start' }), true);
  assert.equal(awaitingTurnMessage({ type: 'turn_start' }), undefined);
  assert.equal(awaitingTurnMessage({ type: 'message_start', message: { role: 'user', display: false } }), undefined);
  assert.equal(awaitingTurnMessage({ type: 'message_start', message: { role: 'user', content: 'next' } }), false);
  assert.equal(awaitingTurnMessage({ type: 'message_start', message: { role: 'assistant', content: [] } }), false);
  assert.equal(awaitingTurnMessage({ type: 'message_update', assistantMessageEvent: { type: 'text_delta' } }), false);
  assert.equal(awaitingTurnMessage({ type: 'agent_start', desktopReviewContinuation: true }), false);
  assert.equal(awaitingTurnMessage({ type: 'agent_start', desktopRecoveryContinuation: true }), false);
  assert.equal(awaitingTurnMessage({ type: 'agent_end' }), false);
});

test('hidden discovery and lane messages remain hidden throughout live events and replay', () => {
  const hidden: Message = {
    role: 'custom', customType: 'ultraloop-discovery', display: false, content: 'Internal discovery reminder',
  };
  let messages: Message[] = [{ role: 'user', content: 'Hello' }];
  for (const type of ['message_start', 'message_update', 'message_end']) {
    messages = applyMessageEvent(messages, { type, message: hidden });
    assert.equal(messages.at(-1)?.display, false);
    assert.equal(conversationEntries(messages).length, 1, 'no empty assistant turn before real output');
    assert.equal(responsePresentation(messages.map((message, index) => ({ message, index }))).text, 'Hello');
  }
  const assistant: Message = { role: 'assistant', content: [{ type: 'text', text: 'Hello back' }] };
  messages = applyMessageEvent(messages, { type: 'message_start', message: assistant });
  messages = applyMessageEvent(messages, { type: 'message_end', message: assistant });
  const tool: Message = { role: 'toolResult', toolName: 'subagent', toolCallId: 's1', content: 'Started',
    details: { agentId: 'lane-a', status: 'running' } };
  messages = applyMessageEvent(messages, { type: 'message_start', message: tool });
  const notification: Message = { role: 'custom', customType: 'agent-notification', display: false,
    content: 'Internal lane notification', details: { agentId: 'lane-a', event: 'background_done', status: 'completed' } };
  messages = applyMessageEvent(messages, { type: 'message_start', message: notification });
  messages = applyMessageEvent(messages, { type: 'message_end', message: notification });
  assert.equal(backgroundSubagentStates(messages).get('lane-a'), 'completed');
  const replayed = JSON.parse(JSON.stringify(messages)) as Message[];
  assert.deepEqual(conversationEntries(replayed), conversationEntries(messages));
  const response = conversationEntries(replayed)[1];
  assert.equal(response.type, 'response');
  if (response.type === 'response') {
    assert.equal(responsePresentation(response.items).text, 'Hello back');
    assert.deepEqual(response.items.map(item => item.index), [2, 3]);
  }
  assert.equal(messages.filter(message => message.display === false).length, 2);
});

test('chain completion stays one tool through execution and message lifecycle before agent end', () => {
  const tasks = ['explore', 'review', 'general'].map(agent => ({ agent, task: agent, status: 'completed', messages: [] }));
  const call: Message = { role: 'assistant', content: [
    { type: 'toolCall', id: 'chain', name: 'subagent', arguments: { tasks } },
  ] };
  const final: Message = { role: 'toolResult', toolCallId: 'chain', toolName: 'subagent',
    content: 'done', details: { results: tasks }, timestamp: 123 };
  let messages = applyToolResult([call], { type: 'tool_execution_update', toolCallId: 'chain',
    toolName: 'subagent', partialResult: { ...final, details: { results: tasks.map(task => ({ ...task, status: 'running' })) } } });
  const original = messages;
  messages = applyToolResult(messages, { type: 'tool_execution_end', toolCallId: 'chain',
    toolName: 'subagent', result: final });
  for (const type of ['message_start', 'message_end', 'message_end']) {
    messages = applyMessageEvent(messages, { type, message: final });
    assert.equal(messages.length, 2);
    const tools = responsePresentation(messages.map((message, index) => ({ message, index }))).content;
    assert.equal(tools.length, 1);
    assert.ok(tools[0].type === 'tool');
    assert.equal(subagentTasks(tools[0].call, tools[0].result).length, 3);
  }
  assert.equal((original[1].details?.results as { status: string }[])[0].status, 'running');
  assert.equal(messages[1], final, 'authoritative result replaces progress in the same slot');
});

test('tool lifecycle matches call IDs even when results and assistant messages interleave', () => {
  const a: Message = { role: 'toolResult', toolCallId: 'a', content: 'A' };
  const b: Message = { role: 'toolResult', toolCallId: 'b', content: 'B' };
  const assistant: Message = { role: 'assistant', content: 'continuing' };
  let messages = applyMessageEvent([], { type: 'message_start', message: a });
  messages = applyMessageEvent(messages, { type: 'message_start', message: b });
  messages = applyMessageEvent(messages, { type: 'message_start', message: assistant });
  messages = applyMessageEvent(messages, { type: 'message_end', message: a });
  messages = applyMessageEvent(messages, { type: 'message_update', message: b });
  assert.deepEqual(messages, [a, b, assistant]);
  messages = applyToolResult(messages, { type: 'tool_execution_end', toolCallId: 'a', result: { content: 'final A' } });
  assert.equal(messages.length, 3);
  assert.equal(messages[0].content, 'final A');
  assert.equal(messages[1], b);
});

test('wire deltas without message snapshots update text, thinking and tool calls without mutating prior state', () => {
  const start = applyMessageEvent([], { type: 'message_start', message: { role: 'assistant', content: [] } });
  let next = start;
  for (const delta of [
    { type: 'thinking_start', contentIndex: 0 }, { type: 'thinking_delta', contentIndex: 0, delta: 'Thinking' },
    { type: 'text_start', contentIndex: 1 }, { type: 'text_delta', contentIndex: 1, delta: '你好' },
    { type: 'toolcall_start', contentIndex: 2, id: 'a', toolName: 'read_file' },
    { type: 'toolcall_delta', contentIndex: 2, delta: '{' },
  ]) next = applyMessageEvent(next, { type: 'message_update', assistantMessageEvent: delta });
  assert.deepEqual(start[0].content, []);
  assert.deepEqual(next[0].content, [{ type: 'thinking', thinking: 'Thinking' }, { type: 'text', text: '你好' }, { type: 'toolCall', id: 'a', name: 'read_file', arguments: {} }]);
  const final = { role: 'assistant', content: [{ type: 'text', text: '你好！' }] };
  assert.deepEqual(applyMessageEvent(next, { type: 'message_end', message: final }), [final]);
});

test('tool results arrive while the turn runs, so a long call does not read as unfinished until the turn ends', () => {
  const call = { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'subagent', arguments: { tasks: [{ agent: 'explore', task: 'Scan' }] } }] };
  const withFinal = applyToolResult([call], {
    type: 'tool_execution_end', toolCallId: 'c1', toolName: 'subagent', isError: false,
    result: { content: [{ type: 'text', text: 'done' }], details: { mode: 'parallel', results: [{ agent: 'explore', status: 'completed', messages: [] }] } },
  });
  assert.equal(withFinal.length, 2);
  assert.equal(withFinal[1].role, 'toolResult');
  assert.equal(withFinal[1].toolCallId, 'c1');
  assert.deepEqual(withFinal[1].details?.results, [{ agent: 'explore', status: 'completed', messages: [] }]);
});

test('partial results are replaced in place, never duplicated, and errors only come from the final event', () => {
  let messages = applyToolResult([], {
    type: 'tool_execution_update', toolCallId: 'c1', toolName: 'subagent',
    partialResult: { content: [{ type: 'text', text: 'running' }], details: { results: [{ agent: 'explore', status: 'running', messages: [] }] } },
  });
  messages = applyToolResult(messages, {
    type: 'tool_execution_update', toolCallId: 'c1', toolName: 'subagent',
    partialResult: { content: [{ type: 'text', text: 'running' }], details: { results: [{ agent: 'explore', status: 'running', messages: [{ role: 'user', content: 'go' }] }] } },
  });
  assert.equal(messages.filter(m => m.role === 'toolResult').length, 1, 'a repeat update must not orphan the earlier result');
  assert.equal(messages[0].isError, false, 'a partial is never an error');
  assert.equal(messages[0].desktopToolPending, true, 'a partial must not be summarized as completed');
  assert.equal((messages[0].details?.results as { messages: unknown[] }[])[0].messages.length, 1);
  messages = applyToolResult(messages, {
    type: 'tool_execution_end', toolCallId: 'c1', toolName: 'subagent', isError: true,
    result: { content: [{ type: 'text', text: 'boom' }] },
  });
  assert.equal(messages.filter(m => m.role === 'toolResult').length, 1);
  assert.equal(messages[0].isError, true);
  assert.equal(messages[0].desktopToolPending, false);
  assert.equal(messages[0].details, undefined, 'the final event without details clears the partial details');
});

test('tool result events without a call id or a payload are ignored', () => {
  const base = [{ role: 'user', content: 'hi' }];
  assert.deepEqual(applyToolResult(base, { type: 'tool_execution_end', toolName: 'x', result: { content: 'y' } }), base);
  assert.deepEqual(applyToolResult(base, { type: 'tool_execution_end', toolCallId: 'c1', result: null }), base);
  assert.deepEqual(applyToolResult(base, { type: 'tool_execution_end', toolCallId: 'c1', result: 'plain' }), base);
  assert.deepEqual(applyToolResult(base, { type: 'message_update' }), base);
  assert.deepEqual(applyToolResult(base, { type: 'agent_end' }), base);
});

