import test from 'node:test';
import assert from 'node:assert/strict';
import { groupWorkerLines, mergeWorkerPage, workerLines } from '../src/worker-transcript';
import type { WorkerTimelineEvent, WorkerTimelinePage } from '../src/worker-management';

const event = (seq: number, kind: WorkerTimelineEvent['kind'], text: string) => ({ seq, time: seq, kind, text });
const tool = (seq: number, id: string, status: string) => event(seq, 'tool', JSON.stringify({ id, status, action: 'read' }));
const page: WorkerTimelinePage = { taskId: 'task', attemptId: 'attempt', recorded: true, cleared: false, incomplete: false,
  cursor: 4, more: false, recycled: false, events: [event(1, 'request', 'hello'), event(2, 'reply', 'a'),
    event(3, 'reply', 'b'), tool(4, 'one', 'in_progress')] };

test('timeline joins adjacent deltas, deduplicates pages and matches tools by id rather than completion order', () => {
  const events = mergeWorkerPage(page.events, { ...page, cursor: 8, events: [...page.events,
    tool(5, 'two', 'in_progress'), tool(6, 'two', 'failed'), event(7, 'reply', 'c'), tool(8, 'one', 'completed')] });
  assert.equal(events.length, 8);
  assert.deepEqual(workerLines(events).map(line => line.kind === 'tool' ? line.status : line.text),
    ['hello', 'ab', 'completed', 'failed', 'c']);
  assert.equal(page.events[1].text, 'a');
});

test('empty refresh clears cached replies after recycling and the whole projection after local removal', () => {
  assert.deepEqual(mergeWorkerPage(page.events, { ...page, events: [], recycled: true }).map(e => e.seq), [1, 4]);
  assert.deepEqual(mergeWorkerPage(page.events, { ...page, events: [], recorded: false, cleared: true }), []);
});

test('tool groups respect narration and control transitions fold only after confirmation', () => {
  const events = [tool(1, 'a', 'completed'), tool(2, 'b', 'failed'), event(3, 'reply', 'note'),
    tool(4, 'c', 'in_progress'), event(5, 'state', 'control:taking')];
  const pending = workerLines(events);
  assert.equal(groupWorkerLines(pending, false).length, 5);
  assert.deepEqual(groupWorkerLines(pending, true).map(line => line.seq), [1, 3, 4, 5]);
  assert.deepEqual(workerLines([...events, event(6, 'state', 'control:local')]).map(e => e.seq), [1, 2, 3, 4, 6]);
  assert.equal(events[4].text, 'control:taking');
});
