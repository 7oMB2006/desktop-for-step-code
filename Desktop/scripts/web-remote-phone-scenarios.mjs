import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import { planContext, planPath } from './plan-context.mjs';

export const phonePrompts = {
  inspect: 'PHONE-INSPECT', question: 'PHONE-QUESTION', plan: 'PHONE-PLAN', stop: 'PHONE-STOP',
};
export const phoneNote = { path: 'phone-note.txt', before: 'status: draft\n', after: 'status: verified\n' };
export const phoneModel = { id: 'fixture', name: 'Local phone test', contextWindow: 32768, maxTokens: 2048 };
export const phoneReasoningModels = [phoneModel, { ...phoneModel, id: 'fixture-b', name: 'Local phone test B' }].map(model => ({
  ...model, reasoning: true, thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
}));

const content = message => typeof message?.content === 'string' ? message.content
  : message?.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';

// CLM serializes context pressure as a user message, including between tool calls.
const contextPressure = /^Working context is approximately [\d,]+ \/ [\d,]+ tokens\. (?:The host handles routine context reductions at safe boundaries|Consider one batched edit of ")/u;

function isPhoneInput(message) {
  if (message.role !== 'user') return false;
  const text = content(message);
  return !text.startsWith('<collaboration_mode>')
    && !text.startsWith('Current task state (read-only runtime metadata;')
    && !(text.startsWith('[Desktop Plan mode active]') && text.endsWith('This is runtime state, not an additional user message.'))
    && !contextPressure.test(text);
}

export function latestPhoneInput(messages) {
  return content(messages.findLast(isPhoneInput));
}

export function replyPhoneScenario({ messages }, response, workspace) {
  const input = messages.findLastIndex(isPhoneInput);
  const prompt = content(messages[input]);
  if (!Object.values(phonePrompts).includes(prompt)) return false;
  const results = messages.slice(input + 1).filter(message => message.role === 'tool').map(content);
  const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
    id: 'phone-scenario', object: 'chat.completion.chunk', model: 'fixture',
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`;
  const end = (delta, reason) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(chunk({ role: 'assistant', ...delta }, reason) + 'data: [DONE]\n\n');
    return true;
  };
  const say = text => end({ content: text }, 'stop');
  const tool = (name, args) => end({ tool_calls: [{ index: 0, id: `phone-${randomUUID()}`,
    type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');

  switch (prompt) {
    case phonePrompts.inspect: {
      if (!results.length) return tool('task_create', {
        newPlan: 'Phone acceptance checklist', subject: 'Update the sample note', description: 'Verify the recorded file change.',
      });
      if (results.some(text => /Tool call denied|^Error:/iu.test(text))) return say('The test stopped at a denied or failed tool.');
      const { id: taskId } = JSON.parse(results[0]);
      assert.equal(typeof taskId, 'string');
      if (results.length === 1) return tool('task_update', { taskId, status: 'in_progress' });
      if (results.length === 2) return tool('edit_file', {
        path: phoneNote.path, search: phoneNote.before.trimEnd(), replace: phoneNote.after.trimEnd(),
      });
      if (results.length === 3) return tool('task_update', { taskId, status: 'completed' });
      return say('The sample note was updated.');
    }
    case phonePrompts.question: {
      if (results.length) return say(/answer: ui\b/u.test(results[0]) ? 'Received: UI check.'
        : /answer: unit\b/u.test(results[0]) ? 'Received: unit test.' : 'No answer was submitted.');
      return tool('clarify_user', { questions: [{ id: 'scope', label: 'Verification',
        question: 'Which check should I record?', options: [
          { label: 'UI check', value: 'ui' }, { label: 'Unit test', value: 'unit' },
        ], allow_freeform: false }] });
    }
    case phonePrompts.plan: {
      const context = planContext(messages);
      if (!context.includes('# Plan Mode')) return say(/Plan mode exited/u.test(results.at(-1) ?? '')
        ? 'Plan approved. No implementation files were changed.' : 'Start this example in Plan mode on the isolated Desktop.');
      const supplied = planPath(context);
      assert.ok(supplied && isAbsolute(supplied), 'Expected an absolute fixture proposal path');
      const path = resolve(supplied);
      assert.match(relative(resolve(workspace, '.stepcode', 'plans'), path), /^session-[\w-]+\.md$/u,
        'Fixture proposals must stay in the isolated project');
      if (results.length === 0 || results.length === 2 && /requested refinements/u.test(results[1])) {
        return tool('write_file', { path, content: results.length
          ? '# Revised phone acceptance plan\n\n## Verification\n\nCompare the final sample note with its recorded change.'
          : '# Phone acceptance plan\n\nInspect the sample note and record the result.' });
      }
      if (results.length === 1 || results.length === 3) return tool('exit_plan_mode', {});
      return say('The review ended without an approval. No implementation files were changed.');
    }
    case phonePrompts.stop: {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(chunk({ role: 'assistant', content: 'Waiting for you to stop this test turn.' }));
      const timeout = setTimeout(() => response.end(chunk({}, 'stop') + 'data: [DONE]\n\n'), 120_000);
      response.once('close', () => clearTimeout(timeout));
      return true;
    }
  }
}
