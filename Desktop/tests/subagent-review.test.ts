import test from 'node:test';
import assert from 'node:assert/strict';
import { redactSensitiveLines, redactSubagentMessages } from '../src/subagent-redact';
import { subagentTasks, findSubagentTask } from '../src/conversation-presentation';

test('credential-bearing lines are hidden from a subagent transcript, ordinary text is not', () => {
  const { text, redacted } = redactSensitiveLines('Listing done\napi_key = sk-live-1234\nBearer abcdef\npath: D:\\dev');
  assert.equal(redacted, 2);
  assert.ok(!text.includes('sk-live-1234'));
  assert.ok(!text.includes('abcdef'));
  assert.ok(text.includes('Listing done'));
  assert.ok(text.includes('D:\\dev'));
  assert.equal(redactSensitiveLines('').redacted, 0);
  assert.equal(redactSensitiveLines(undefined as unknown as string).text, undefined);
});

test('encoded credential lines are redacted without rewriting safe Markdown or CRLF', () => {
  // Removing entity/escaped-quote recognition would leak token assignments and Bearer values.
  for (const line of [
    'token\\" = synthetic-escaped-token',
    'token&quot; = synthetic-quoted-token',
    'token&#34; = synthetic-numeric-token',
    'token&#x22; = synthetic-hex-token',
    'token&amp;quot; = synthetic-nested-token',
    'Bearer&nbsp;synthetic-bearer',
    'Bearer&#32;synthetic-numeric-bearer',
    'api&#95;key = synthetic-entity-key',
    '&#83;TEP_SERVICE_URL = synthetic-env',
  ]) {
    const original = `**Start**\r\n\r\n${line}\r\n\r\nEnd &amp; safe`;
    assert.deepEqual(redactSensitiveLines(original), {
      text: '**Start**\r\n\r\n[redacted]\r\n\r\nEnd &amp; safe', redacted: 1,
    }, line);
  }
  assert.deepEqual(redactSensitiveLines('**Start**\r\n\r\nEnd &amp; safe'), {
    text: '**Start**\r\n\r\nEnd &amp; safe', redacted: 0,
  });
});

test('deeply encoded child output fails closed instead of requiring unbounded decoding', () => {
  const deepEntity = '&' + 'amp;'.repeat(16) + '#95;';
  const original = `BEGIN\napi${deepEntity}key = synthetic-deep-encoded\nEND`;
  assert.equal(redactSensitiveLines(original).text, 'BEGIN\n[redacted]\nEND');
  assert.equal(redactSensitiveLines(`BEGIN\n${deepEntity}\nEND`).text, 'BEGIN\n[redacted]\nEND');
  const safe = 'ordinary &amp; text';
  assert.equal(redactSensitiveLines(safe).text, safe);
});

test('nested typed notifications retain XML boundaries when redacted before panel presentation', () => {
  const content = '<agent-notification agentId="lane-a" event="background_done" status="completed">token&quot; = synthetic-panel-key\r\n\r\nEnd</agent-notification>';
  const history = [{ role: 'custom', customType: 'agent-notification', content }];
  const original = structuredClone(history);
  const { messages, redacted } = redactSubagentMessages(history);
  assert.equal(messages[0].content, '<agent-notification agentId="lane-a" event="background_done" status="completed">[redacted]\r\n\r\nEnd</agent-notification>');
  assert.equal(redacted, 1);
  assert.deepEqual(history, original);
});

test('tool arguments are dropped wholesale when a secret appears inside them', () => {
  const { messages, redacted } = redactSubagentMessages([{
    role: 'assistant',
    content: [{ type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'curl -H "Authorization: Bearer sk-1" https://x' } }],
  }]);
  assert.equal(redacted, 1);
  assert.deepEqual((messages[0].content as { arguments: unknown }[])[0].arguments, { redacted: '[redacted]' });
});

test('clean tool arguments survive untouched', () => {
  const args = { command: 'ls -la' };
  const { messages, redacted } = redactSubagentMessages([{ role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'bash', arguments: args }] }]);
  assert.equal(redacted, 0);
  assert.deepEqual((messages[0].content as { arguments: unknown }[])[0].arguments, args);
});

test('a rejected dispatch never renders planned single, parallel or chain lanes', () => {
  const rejected = { role: 'toolResult', toolCallId: 's1', toolName: 'subagent', isError: true,
    content: 'Role name is ambiguous', details: { results: [] } };
  for (const arguments_ of [
    { agent: '审查员', task: 'Scan' },
    { tasks: [{ agent: '审查员', task: 'Scan' }, { agent: 'general', task: 'Report' }] },
    { chain: [{ agent: '审查员', task: 'Scan' }, { agent: 'general', task: 'Report' }] },
  ]) {
    const block = { type: 'toolCall', id: 's1', name: 'subagent', arguments: arguments_ };
    assert.deepEqual(subagentTasks(block, rejected), []);
  }
});

test('a record-level failure keeps the lane view and reports failure', () => {
  const failed = { role: 'toolResult', toolCallId: 's1', toolName: 'subagent', isError: true, content: 'Partial: 1/2 succeeded', details: { results: [
    { agent: 'explore', task: 'Scan', status: 'failed', messages: [] },
    { agent: 'general', task: 'Answer', status: 'completed', messages: [{ role: 'assistant', content: [{ type: 'text', text: '34' }] }] },
  ] } };
  const tasks = subagentTasks(undefined, failed);
  assert.equal(tasks[0].status, 'failed');
  assert.equal(tasks[1].status, 'completed');
  assert.ok(!(!failed.isError || tasks.every(task => task.status === 'running')), 'a settled record must not be treated as a dispatch failure');
});

test('the open panel tracks a subagent record across updates', () => {
  const key = { agent: 'explore', task: 'Scan' };
  const call = { role: 'assistant', content: [{ type: 'toolCall', id: 's1', name: 'subagent', arguments: { tasks: [key] } }] } as { role: string; content: { type: string; id: string; name: string; arguments: { tasks: { agent: string; task: string }[] } }[] };
  // A planned call is not evidence that a particular child has started.
  assert.equal(findSubagentTask([call], key), null);
  assert.equal(findSubagentTask([], key), null);
  // A partial then a final result for the same call must both resolve to the same task.
  const partial = { role: 'toolResult', toolCallId: 's1', toolName: 'subagent', isError: false, content: 'running', details: { results: [{ ...key, status: 'running', messages: [] }] } };
  assert.equal(findSubagentTask([call, partial], key)?.status, 'running');
  const final = { role: 'toolResult', toolCallId: 's1', toolName: 'subagent', isError: false, content: 'done', details: { results: [{ ...key, status: 'completed', messages: [{ role: 'assistant', content: [{ type: 'text', text: 'ok' }] }] }] } };
  const found = findSubagentTask([call, final], key);
  assert.equal(found?.status, 'completed');
  assert.equal(found?.messages.length, 1);
});

test('recorded display names survive history reload and keep the stable task identity', () => {
  const block = { type: 'toolCall', id: 'named', name: 'subagent',
    arguments: { agent: 'custom:reviewer', task: 'Inspect' } };
  const result = { role: 'toolResult', toolCallId: 'named', toolName: 'subagent', content: '', details: { results: [
    { agent: 'custom:reviewer', displayName: '代码审查员', task: 'Inspect', status: 'completed', messages: [] },
  ] } };
  const messages = [{ role: 'assistant', content: [block] }, result];
  const original = subagentTasks(block, result)[0];
  const restored = findSubagentTask(JSON.parse(JSON.stringify(messages)), original);
  assert.equal(restored?.agent, 'custom:reviewer');
  assert.equal(restored?.displayName, '代码审查员');
  const legacy = structuredClone(result);
  delete (legacy.details.results[0] as { displayName?: string }).displayName;
  assert.equal(subagentTasks(block, legacy)[0].displayName, undefined);
  for (const displayName of ['api_key = synthetic-secret', 'a\nb', 'x'.repeat(81)]) {
    const unsafe = structuredClone(result);
    unsafe.details.results[0].displayName = displayName;
    const projected = subagentTasks(block, unsafe)[0];
    assert.doesNotMatch(JSON.stringify(projected), /synthetic-secret/);
    assert.equal(projected.displayName, displayName.startsWith('api_key') ? '[redacted]' : undefined);
  }
});
