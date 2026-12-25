import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SessionRuntimes, type RuntimeStartupDiagnostic } from '../electron/session-runtimes';
import { isolatedEnvironment } from '../electron/runtime';
import { quitReasons } from '../electron/quit-review';
import type { RuntimeEvent } from '../src/contracts';
import { BackgroundAgents } from '../electron/background-agents';
import { backgroundSubagentStates, projectBackgroundSubagentStates } from '../src/conversation-presentation';
import { mkdtemp } from '../scripts/test-profile.mjs';
import { runtimeContextReminder } from './runtime-fixture-input';

type BackgroundSlotStatus = {
  slot: number;
  admission: 'pending' | 'admitted' | 'rejected' | 'invalid' | 'duplicate';
  lane: 'unknown' | 'running' | 'completed' | 'failed' | 'aborted' | 'invalid';
  model: 'missing' | 'held';
};

function backgroundDispatchDiagnostics(events: readonly RuntimeEvent[], model: {
  parent: 'missing' | 'not-last' | 'requested'; child: boolean;
}): string {
  const dispatch = events.find(event => event.type === 'tool_execution_end' && event.toolName === 'subagent'
    && event.toolCallId === 'background-call');
  const text = dispatch?.result?.content?.find((part: any) => part?.type === 'text')?.text;
  const disposition = !dispatch ? 'missing' : !dispatch.isError && !dispatch.result?.isError ? 'accepted'
    : typeof text === 'string' && text.startsWith('Subagent catalog could not be read completely') ? 'catalog-incomplete'
    : typeof text === 'string' && text.startsWith('The role candidates changed') ? 'candidate-changed'
    : typeof text === 'string' && text.startsWith('Unknown agent:') ? 'unknown-role'
    : typeof text === 'string' && text.startsWith('The selected role') ? 'role-unavailable' : 'rejected';
  const failed = events.some(event => event.type === 'message_end' && event.message?.customType === 'agent-notification'
    && event.message.details?.event === 'background_failed');
  const catalog = typeof text === 'string'
    ? /^Subagent catalog could not be read completely \((user|project): (missing|access-denied|invalid-path|io|unavailable)\)/.exec(text)?.[0]
    : undefined;
  return `model-parent=${model.parent} model-child=${model.child} dispatch=${disposition} lane-failed=${failed}${catalog ? ` ${catalog}` : ''}`;
}

async function backgroundProfile() {
  const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-background-runtime-')));
  const workspace = join(profile, 'workspace');
  // The background fixture uses only built-in roles; stop ancestor discovery at its own catalog.
  await Promise.all([
    mkdir(join(workspace, '.stepcode', 'agents'), { recursive: true }),
    mkdir(join(profile, 'agent', 'agents'), { recursive: true }),
  ]);
  return { profile, workspace };
}

function backgroundSlotStatuses(events: readonly RuntimeEvent[], slots: ReadonlyMap<string, unknown>): BackgroundSlotStatus[] {
  const admissions = Array.from({ length: 8 }, () => ({
    admission: 'pending' as BackgroundSlotStatus['admission'], laneId: undefined as string | undefined,
  }));
  const owners = new Map<string, number>();
  const terminals = new Map<string, BackgroundSlotStatus['lane']>();
  for (const event of events) {
    if (event.type === 'tool_execution_end' && event.toolName === 'subagent') {
      const match = typeof event.toolCallId === 'string' && /^background-slot-([0-7])$/.exec(event.toolCallId);
      if (!match) continue;
      const slot = Number(match[1]);
      const admission = admissions[slot];
      if (admission.admission !== 'pending') {
        admission.admission = 'duplicate';
        continue;
      }
      const details = event.result?.details;
      if (event.isError === true || event.result?.isError === true) admission.admission = 'rejected';
      else if (event.isError !== false || details?.mode !== 'single' || details?.status !== 'running'
        || typeof details?.agentId !== 'string' || !/^lane_[0-9a-f]{8}$/.test(details.agentId)) {
        admission.admission = 'invalid';
      } else {
        admission.laneId = details.agentId;
        const owner = owners.get(details.agentId);
        if (owner !== undefined) {
          admission.admission = 'duplicate';
          admissions[owner].admission = 'duplicate';
        } else {
          owners.set(details.agentId, slot);
          admission.admission = 'admitted';
        }
      }
    }
    const message = event.type === 'message_end' ? event.message : undefined;
    if (message?.role === 'custom' && message.customType === 'agent-notification'
      && ['background_done', 'background_failed', 'background_interrupted'].includes(message.details?.event)) {
      const { agentId, status } = message.details;
      if (typeof agentId === 'string' && /^lane_[0-9a-f]{8}$/.test(agentId))
        terminals.set(agentId, status === 'completed' || status === 'failed' || status === 'aborted' ? status : 'invalid');
    }
  }
  // Keep lane ids and all native payloads internal, including out-of-order terminal notices.
  return admissions.map((admission, slot) => ({
    slot, admission: admission.admission,
    lane: admission.laneId ? terminals.get(admission.laneId) ?? 'running' : 'unknown',
    model: slots.has(`BACKGROUND-SLOT-${slot}`) ? 'held' : 'missing',
  }));
}

test('background capacity diagnostics require eight distinct admissions and held model requests', () => {
  const events = Array.from({ length: 8 }, (_, slot) => ({
    type: 'tool_execution_end', toolName: 'subagent', toolCallId: `background-slot-${slot}`, isError: false,
    result: { details: { agentId: `lane_${slot.toString(16).padStart(8, '0')}`, mode: 'single', status: 'running' } },
  }));
  const slots = new Map(events.map((_, slot) => [`BACKGROUND-SLOT-${slot}`, () => {}]));
  assert.deepEqual(backgroundSlotStatuses(events, slots), events.map((_, slot) => ({
    slot, admission: 'admitted', lane: 'running', model: 'held',
  })));
  slots.delete('BACKGROUND-SLOT-7');
  events[7].result.details.agentId = events[0].result.details.agentId;
  const snapshot = backgroundSlotStatuses(events, slots);
  assert.equal(snapshot[0].admission, 'duplicate');
  assert.deepEqual(snapshot[7], { slot: 7, admission: 'duplicate', lane: 'running', model: 'missing' });
  events[7].result.details.agentId = 'lane_00000007';
  assert.equal(backgroundSlotStatuses([...events, events[0]], slots)[0].admission, 'duplicate');
});

test('background capacity diagnostics retain early termination and allowlist rejected or malformed payloads', () => {
  for (const status of ['completed', 'failed', 'aborted', 'cookie=private-status']) {
    const events: RuntimeEvent[] = [
      { type: 'message_end', message: { role: 'custom', customType: 'agent-notification',
        details: { agentId: 'lane_00000000', event: 'background_failed', status, detail: 'cookie=private-detail' } } },
      { type: 'tool_execution_end', toolName: 'subagent', toolCallId: 'background-slot-0', isError: false,
        result: { details: { agentId: 'lane_00000000', mode: 'single', status: 'running' } } },
      { type: 'tool_execution_end', toolName: 'subagent', toolCallId: 'background-slot-1', isError: true,
        result: { content: [{ type: 'text', text: 'authorization: Bearer private-rejection' }] } },
      { type: 'tool_execution_end', toolName: 'subagent', toolCallId: 'background-slot-2', isError: false,
        result: { details: { agentId: 'private-path', mode: 'single', status: 'running' } } },
    ];
    assert.deepEqual(backgroundSlotStatuses(events, new Map()), Array.from({ length: 8 }, (_, slot) => ({
      slot, admission: slot === 0 ? 'admitted' : slot === 1 ? 'rejected' : slot === 2 ? 'invalid' : 'pending',
      lane: slot === 0 ? status === 'cookie=private-status' ? 'invalid' : status : 'unknown', model: 'missing',
    })));
  }
});

for (const outcome of ['complete', 'suspend', 'control', 'reply', 'retry', 'plan'] as const) {
test(`pinned RPC background lane survives parent end and navigation: ${outcome}`, { timeout: outcome === 'retry' ? 90000 : 60000 }, async t => {
  const { profile, workspace } = await backgroundProfile();
  let releaseChild!: () => void;
  const childGate = new Promise<void>(resolve => { releaseChild = resolve; });
  let releaseOther!: () => void, releaseParent!: () => void;
  const otherGate = new Promise<void>(resolve => { releaseOther = resolve; });
  const parentGate = new Promise<void>(resolve => { releaseParent = resolve; });
  let childRequested = false;
  let parentDispatch: 'missing' | 'not-last' | 'requested' = 'missing';
  let otherRequested = false, parentRequested = false, modelRequests = 0;
  const followUps: string[] = [];
  let releaseReply!: () => void;
  const replyGate = new Promise<void>(resolve => { releaseReply = resolve; });
  const slots = new Map<string, () => void>();
  const failures: unknown[] = [];
  const text = (message: any) => typeof message?.content === 'string' ? message.content
    : message?.content?.filter((block: any) => block.type === 'text').map((block: any) => block.text).join('\n') ?? '';
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer isolated-background-fixture');
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      modelRequests++;
      let task = text(body.messages.findLast((message: any) => message.role === 'user' && !runtimeContextReminder(message)));
      if (outcome === 'plan') {
        // Native mode announcements can follow the fixture's own user input.
        const input = body.messages.findLast((message: any) => message.role === 'user'
          && ['BACKGROUND-PLAN', 'BACKGROUND-PLAN-QUESTION'].includes(text(message)));
        if (input) task = text(input);
      }
      const toolReturned = body.messages.some((message: any) => message.role === 'tool');
      if (!toolReturned && body.messages.some((message: any) => message.role === 'user' && text(message) === 'BACKGROUND-PARENT'))
        parentDispatch = task === 'BACKGROUND-PARENT' ? 'requested' : 'not-last';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (delta: unknown, finish_reason: string | null = null) => res.write(`data: ${JSON.stringify({
        id: 'background-fixture', object: 'chat.completion.chunk', created: 1, model: body.model,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`);
      send({ role: 'assistant', content: '' });
      if (task === 'BACKGROUND-CHILD' || task === 'BACKGROUND-CHILD-A') {
        childRequested = true;
        await childGate;
        if (res.destroyed) return;
        send({ content: 'BACKGROUND-CHILD-DONE' }, 'stop');
      } else if (task === 'BACKGROUND-CHILD-B') {
        otherRequested = true;
        await otherGate;
        if (res.destroyed) return;
        // Keep the secret longer than the output limit without triggering the single-turn repetition guard.
        const secret = Array.from({ length: 2000 }, (_, index) => `private-value-${index.toString(36).padStart(4, '0')}`).join(' ');
        send({ content: `cookie=${secret}\nBACKGROUND-OTHER-DONE` }, 'stop');
      } else if (/^BACKGROUND-SLOT-[0-7]$/.test(task)) {
        await new Promise<void>(resolve => { slots.set(task, resolve); });
        if (res.destroyed) return;
        send({ content: `${task}-DONE` }, 'stop');
      } else if (['BACKGROUND-FOLLOW-UP', 'BACKGROUND-CONTINUE', 'BACKGROUND-RETRY'].includes(task)) {
        followUps.push(task);
        assert.ok(body.messages.some((message: any) => text(message).includes('BACKGROUND-CHILD-DONE')),
          'follow-up retains the original child context');
        if (task === 'BACKGROUND-CONTINUE') {
          assert.ok(body.messages.some((message: any) => text(message).includes('FOLLOW-UP-DONE')));
          await replyGate;
        }
        if (res.destroyed) return;
        send({ content: task === 'BACKGROUND-FOLLOW-UP' ? 'FOLLOW-UP-DONE' : 'CONTINUATION-DONE' }, 'stop');
      } else if (task === 'BACKGROUND-KEEP-RUNNING') {
        parentRequested = true;
        await parentGate;
        if (res.destroyed) return;
        send({ content: 'PARENT-STILL-USABLE' }, 'stop');
      } else if (task === 'BACKGROUND-PLAN') {
        const context = [...body.messages.map(text).join('\n')
          .matchAll(/<collaboration_mode>[\s\S]*?<\/collaboration_mode>/g)].at(-1)?.[0] ?? '';
        assert.match(context, /# Plan Mode/);
        assert.ok(!body.tools.some((tool: any) => tool.function?.name === 'enter_plan_mode'));
        const path = /Write the plan to (.*) with write_file/.exec(context)?.[1];
        assert.ok(path);
        const written = body.messages.some((message: any) => message.tool_call_id === 'background-plan-write');
        assert.ok(!body.messages.some((message: any) => message.tool_call_id === 'background-plan-review'),
          'Dismissed review cannot cause another model turn');
        send({ tool_calls: [{ index: 0, id: written ? 'background-plan-review' : 'background-plan-write',
          type: 'function', function: { name: written ? 'exit_plan_mode' : 'write_file',
            arguments: JSON.stringify(written ? {} : { path, content: '# Proposal\nWait for the user decision.' }) } }] }, 'tool_calls');
      } else if (task === 'BACKGROUND-PLAN-QUESTION') {
        const context = [...body.messages.map(text).join('\n')
          .matchAll(/<collaboration_mode>[\s\S]*?<\/collaboration_mode>/g)].at(-1)?.[0] ?? '';
        assert.match(context, /# Plan Mode/, 'An ordinary question after reopening is not approval');
        send({ content: 'STILL-PLANNING' }, 'stop');
      } else if (task === 'BACKGROUND-PARENT' && !toolReturned) {
        assert.ok(body.tools.some((tool: any) => tool.function?.name === 'subagent'));
        send({ tool_calls: [{ index: 0, id: 'background-call', type: 'function',
          function: { name: 'subagent', arguments: JSON.stringify({
            agent: 'general', task: ['control', 'reply'].includes(outcome) ? 'BACKGROUND-CHILD-A' : 'BACKGROUND-CHILD', run_in_background: true,
          }) } }] }, 'tool_calls');
      } else if (task === 'BACKGROUND-START-OTHER' && !body.messages.some((message: any) =>
        message.role === 'tool' && message.tool_call_id === 'background-other')) {
        send({ tool_calls: [{ index: 0, id: 'background-other', type: 'function',
          function: { name: 'subagent', arguments: JSON.stringify({
            agent: 'general', task: 'BACKGROUND-CHILD-B', run_in_background: true,
          }) } }] }, 'tool_calls');
      } else if (task === 'BACKGROUND-PARALLEL' && !body.messages.some((message: any) =>
        message.role === 'tool' && message.tool_call_id === 'background-parallel')) {
        send({ tool_calls: [{ index: 0, id: 'background-parallel', type: 'function',
          function: { name: 'subagent', arguments: JSON.stringify({ tasks: [
            { agent: 'general', task: 'PARALLEL-ONE' }, { agent: 'general', task: 'PARALLEL-TWO' },
          ], run_in_background: true }) } }] }, 'tool_calls');
      } else if (task === 'BACKGROUND-CAPACITY' && !body.messages.some((message: any) =>
        message.role === 'tool' && message.tool_call_id === 'background-slot-0')) {
        send({ tool_calls: Array.from({ length: 8 }, (_, index) => ({
          index, id: `background-slot-${index}`, type: 'function',
          function: { name: 'subagent', arguments: JSON.stringify({
            agent: 'general', task: `BACKGROUND-SLOT-${index}`, run_in_background: true,
          }) },
        })) }, 'tool_calls');
      } else {
        send({ content: task.includes('agent-notification') ? 'BACKGROUND-ACKNOWLEDGED' : 'PARENT-IDLE' }, 'stop');
      }
      res.end('data: [DONE]\n\n');
    } catch (error) { failures.push(error); if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  await writeFile(join(profile, 'config.toml'),
    'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(join(profile, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: origin, apiKey: 'isolated-background-fixture',
    models: [{ id: 'fixture', name: 'Background fixture', contextWindow: 100000, maxTokens: 2048 }],
  } } }));
  const events: RuntimeEvent[] = [];
  const settlements: string[] = [];
  const children = new Set<ChildProcessWithoutNullStreams>();
  let startup: RuntimeStartupDiagnostic | undefined, observedAt = 0;
  const pool = new SessionRuntimes(event => {
    events.push(event);
    if (event.type === 'desktop_background_changed') for (const worker of pool.workers.values())
      settlements.push(...worker.backgroundLanes?.filter(lane => lane.status === 'settling').map(lane => lane.id) ?? []);
  }, undefined, {
    idleLimit: () => 0,
    launch: () => ({ env: {}, args: outcome === 'plan' ? ['--desktop-plan-review', '--plan-review-surface'] : [] }),
    startup: diagnostic => {
      startup = diagnostic;
      observedAt = performance.now();
      const rpc = pool.workers.get(diagnostic.runtimeId)?.rpc;
      const child = (rpc as { child?: ChildProcessWithoutNullStreams } | undefined)?.child;
      if (child) children.add(child);
      console.error(`background-runtime[${outcome}] startup=${JSON.stringify(diagnostic)}`);
    },
  });
  const node = resolve('runtime/node', process.platform === 'win32' ? 'node.exe' : 'node');
  const entry = resolve('runtime/step/dist/bundle/step.js');
  const env = isolatedEnvironment(profile);
  let capacityDiagnostics: (() => string) | undefined;
  const waitFor = async (predicate: () => boolean, deadlineMs = 25000) => {
    const until = Date.now() + deadlineMs;
    while (!predicate()) {
      t.signal.throwIfAborted();
      assert.deepEqual(failures, []);
      for (const worker of pool.workers.values()) for (const request of worker.pendingUI.values()) {
        if (outcome === 'plan' && request.method === 'select' && request.title?.startsWith('Desktop Plan review\n')) continue;
        assert.equal(request.method, 'confirm');
        assert.match(request.title ?? '', /subagent/i);
        pool.respondToRequest(worker, { id: request.id, confirmed: true });
      }
      if (Date.now() > until) throw new Error(`Background fixture timed out after ${deadlineMs}ms: ${capacityDiagnostics?.()
        ?? `child=${childRequested}, events=${events.map(event => event.type).slice(-15)}`}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const PHASES = ['start', 'open', 'parent dispatched', 'child held', 'child released', 'capacity requested', 'capacity held', 'review pending', 'review dismissed', 'restored',
    'ownership cleared', 'ack', 'idle', 'cleanup-server', 'runtime'] as const;
  let phase: typeof PHASES[number] = 'start';
  // Bounded, redacted progress output: only these allow-listed phase names ever
  // leave the fixture, so a CI timeout names the stalled phase without leaking
  // logs, environment, requests or credentials.
  const bump = (next: typeof PHASES[number]) => {
    phase = next;
    console.error(`background-runtime[${outcome}] phase=${next}`);
  };
  const diagnostics = () => capacityDiagnostics?.() ?? [
    `phase=${phase}`,
    `startup=${startup ? JSON.stringify({ ...startup,
      elapsedMs: Math.round(startup.elapsedMs + (startup.status === 'starting' ? performance.now() - observedAt : 0)),
      phaseMs: Math.round(startup.phaseMs + (startup.status === 'starting' ? performance.now() - observedAt : 0)),
    }) : 'none'}`,
    `workers=${[...pool.workers.values()].map(worker => `${worker.id}:${worker.status}:busy=${pool.isBusy(worker)}:bg=${worker.backgroundActive === true}:lanes=${worker.backgroundLanes?.length ?? '-'}`).join(',') || 'none'}`,
    `lastEvents=${events.map(event => event.type).slice(-15).join('>')}`,
    backgroundDispatchDiagnostics(events, { parent: parentDispatch, child: childRequested }),
    `child=${childRequested} other=${otherRequested} parent=${parentRequested} slots=${slots.size} failures=${failures.length}`,
  ].join(' | ');
  let aborting: Promise<void> | undefined;
  const abort = () => {
    console.error(`background-runtime[${outcome}] aborted: ${diagnostics()}`);
    // Node's test deadline can beat the RPC deadline. Capture evidence before
    // disposal and interrupt pending requests instead of leaving a live child.
    aborting = pool.stopAll();
    void aborting.catch(() => {});
  };
  t.signal.addEventListener('abort', abort, { once: true });
  try {
    bump('open');
    const host = await pool.open(node, entry, workspace, env);
    bump('parent dispatched');
    await host.rpc.request('prompt', { message: 'BACKGROUND-PARENT' });
    await waitFor(() => childRequested && host.backgroundActive === true && !pool.isBusy(host) && text(host.messages.at(-1)) === 'PARENT-IDLE');
    bump('child held');
    assert.equal(pool.running, true);
    assert.equal(quitReasons(pool, false).runningTasks, 1);
    await assert.rejects(pool.assertAllIdle(), /background/i);
    assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
    if (outcome === 'plan') {
      await host.rpc.request('prompt', { message: '/plan' });
      await host.rpc.request('prompt', { message: 'BACKGROUND-PLAN' });
      await waitFor(() => [...host.pendingUI.values()].some(request => request.title?.startsWith('Desktop Plan review\n')));
      bump('review pending');
      const review = [...host.pendingUI.values()].find(request => request.title?.startsWith('Desktop Plan review\n'))!;
      const requests = modelRequests;
      bump('child released');
      releaseChild();
      // The final ownership event invalidates reads started while the lane is settling.
      await waitFor(() => host.backgroundActive === false);
      const snapshot = await pool.readBackground(host);
      assert.equal(snapshot.lanes[0].status, 'completed');
      assert.equal(modelRequests, requests, 'Background completion cannot start a model turn during review');
      assert.equal(host.pendingUI.has(review.id), true);
      assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
      pool.respondToRequest(host, { id: review.id, cancelled: true });
      await waitFor(() => !host.runActive && !host.pendingUI.size);
      bump('review dismissed');
      const dismissed = [...host.messages].reverse().find(message => message.toolName === 'exit_plan_mode');
      assert.equal(dismissed?.details?.outcome, 'dismissed');
      assert.equal(dismissed?.details?.planModeExited, false);
      assert.equal(modelRequests, requests, 'Cancellation cannot release the queued background wake-up');
      const state = await host.rpc.request('get_state');
      assert.ok(state.sessionFile);
      await pool.stopAll();
      const restored = await pool.open(node, entry, workspace, env, state.sessionFile);
      bump('restored');
      assert.equal(restored.state?.sessionId, state.sessionId);
      assert.equal(restored.launch?.plan, true);
      assert.equal(restored.pendingUI.size, 0, 'Restart does not recreate an approval or grant');
      assert.equal(modelRequests, requests, 'Restoring the pending proposal does not auto-run it');
      assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
      await restored.rpc.request('prompt', { message: 'BACKGROUND-PLAN-QUESTION' });
      await waitFor(() => !restored.runActive && text(restored.messages.at(-1)) === 'STILL-PLANNING');
      await pool.read(restored);
      assert.equal(restored.launch?.plan, true);
      assert.deepEqual(failures, []);
      bump('idle');
      return;
    }
    if (outcome === 'retry') {
      const sessionId = host.state!.sessionId!;
      const controls = new BackgroundAgents(pool.workers, undefined, true, true);
      bump('child released');
      releaseChild();
      await waitFor(() => !host.backgroundActive && !pool.isBusy(host));
      const first = (await controls.read(host.id, sessionId)).lanes[0];
      assert.equal(first.status, 'completed');
      const capacityStart = events.length;
      const capacity = () => backgroundSlotStatuses(events.slice(capacityStart), slots);
      capacityDiagnostics = () => `slots=${JSON.stringify(capacity())}`;
      bump('capacity requested');
      await host.rpc.request('prompt', { message: 'BACKGROUND-CAPACITY' });
      // Eight children start cold and their first model requests can trail the
      // parent's settled turn on shared runners. This is a fixture mechanics
      // budget for those spawns, not a product assertion: every capacity,
      // dedup and retry check below keeps its original semantics.
      await waitFor(() => {
        const snapshot = capacity();
        if (snapshot.some(slot => !['pending', 'admitted'].includes(slot.admission)
          || !['unknown', 'running'].includes(slot.lane)))
          throw new Error(`Background capacity admission or lane termination failed: slots=${JSON.stringify(snapshot)}`);
        return slots.size === 8 && snapshot.every(slot => slot.admission === 'admitted' && slot.model === 'held')
          && !pool.isBusy(host);
      }, 45000);
      capacityDiagnostics = undefined;
      bump('capacity held');
      const request = { sessionId, action: 'reply', laneId: first.id,
        requestId: '45678901-1234-1234-1234-123456789abc', prompt: 'BACKGROUND-RETRY' };
      const reply = (patch = {}) => host.rpc.request('desktop_subagents', { ...request, ...patch });
      await assert.rejects(reply(), /Background reply/);
      await assert.rejects(reply({ prompt: 'DIFFERENT-TEXT' }), /identity was reused/);
      assert.deepEqual(followUps, [], 'capacity refusal never delivers the task');
      slots.get('BACKGROUND-SLOT-0')!();
      await waitFor(() => host.backgroundLanes?.length === 7 && !pool.isBusy(host));
      const receipts = await Promise.all([reply(), reply()]);
      assert.deepEqual(receipts.map(receipt => receipt.delivery), ['started', 'started'],
        'unchanged manual retry succeeds after capacity frees, concurrent attempts share one delivery');
      await waitFor(() => followUps.length === 1 && host.backgroundLanes?.length === 7 && !pool.isBusy(host), 45000);
      assert.deepEqual(followUps, ['BACKGROUND-RETRY']);
      assert.equal((await reply()).delivery, 'started', 'successful retry retains its receipt');
      assert.deepEqual(followUps, ['BACKGROUND-RETRY']);
      await assert.rejects(reply({ prompt: 'DIFFERENT-TEXT' }), /identity was reused/);
      for (const release of slots.values()) release();
      await waitFor(() => !host.backgroundActive && !pool.isBusy(host));
      bump('idle');
      await pool.assertAllIdle();
      assert.deepEqual(failures, []);
      return;
    }
    if (outcome === 'control' || outcome === 'reply') {
      const sessionId = host.state!.sessionId!;
      const controls = new BackgroundAgents(pool.workers, undefined, true, true);
      await host.rpc.request('prompt', { message: 'BACKGROUND-START-OTHER' });
      await waitFor(() => otherRequested && !pool.isBusy(host));
      bump('child held');
      const beforeFile = await readFile(host.state!.sessionFile!, 'utf8');
      const beforeMessages = await host.rpc.request('get_messages');
      const requests = modelRequests;
      const snapshot = await controls.read(host.id, sessionId);
      assert.equal(snapshot.lanes.length, 2);
      const first = snapshot.lanes.find(lane => lane.steps.some(step => step.task === 'BACKGROUND-CHILD-A'))!;
      const second = snapshot.lanes.find(lane => lane.steps.some(step => step.task === 'BACKGROUND-CHILD-B'))!;
      assert.ok(first && second);
      assert.equal(first.status, 'running'); assert.equal(second.status, 'running');
      assert.equal(await readFile(host.state!.sessionFile!, 'utf8'), beforeFile, 'Reading controls never writes JSONL');
      assert.deepEqual(await host.rpc.request('get_messages'), beforeMessages);
      assert.equal(modelRequests, requests, 'Reading controls never invokes the model');
      for (const args of [
        { sessionId: 'other-session', action: 'list' }, { sessionId, action: 'reply', laneId: first.id },
        { sessionId, action: 'stop', laneId: 'lane_deadbeef' }, { sessionId, action: 'stop', laneId: '../lane' },
      ]) await assert.rejects(host.rpc.request('desktop_subagents', args));
      if (outcome === 'reply') {
        assert.equal(snapshot.replyAvailable, true);
        const request = { runtimeId: host.id, sessionId, laneId: first.id,
          requestId: '12345678-1234-1234-1234-123456789abc', prompt: 'BACKGROUND-FOLLOW-UP' };
        assert.equal((await controls.reply(request)).delivery, 'queued');
        assert.equal((await controls.reply(request)).delivery, 'queued', 'same request is acknowledged without a second delivery');
        await assert.rejects(controls.reply({ ...request, prompt: 'DIFFERENT-TEXT' }), /identity was reused/);
        assert.equal(followUps.length, 0, 'queue does not interrupt the current child turn');
        assert.equal(await readFile(host.state!.sessionFile!, 'utf8'), beforeFile, 'sending never writes a main prompt');
        assert.deepEqual(await host.rpc.request('get_messages'), beforeMessages);
        assert.equal(modelRequests, requests);
        assert.equal((await controls.read(host.id, sessionId)).lanes.find(lane => lane.id === second.id)?.status, 'running');
        bump('child released');
        releaseChild();
        await waitFor(() => followUps.length === 1 && !pool.isBusy(host)
          && host.backgroundLanes?.length === 1);
        assert.deepEqual(followUps, ['BACKGROUND-FOLLOW-UP']);
        const settled = await controls.read(host.id, sessionId);
        assert.equal(settled.lanes.find(lane => lane.id === first.id)?.status, 'completed');
        assert.equal(settled.lanes.find(lane => lane.id === second.id)?.status, 'running');
        assert.equal((await controls.reply(request)).delivery, 'queued', 'receipt is retained after the child finishes');
        const next = { ...request, requestId: '23456789-1234-1234-1234-123456789abc', prompt: 'BACKGROUND-CONTINUE' };
        assert.equal((await controls.reply(next)).delivery, 'started');
        await waitFor(() => followUps.length === 2 && host.backgroundLanes?.length === 2);
        assert.equal(host.backgroundActive, true);
        assert.equal(quitReasons(pool, false).runningTasks, 1);
        const mainMessages = (await host.rpc.request('get_messages')).messages;
        assert.equal(mainMessages.some((message: any) => message.role === 'user'
          && ['BACKGROUND-FOLLOW-UP', 'BACKGROUND-CONTINUE'].includes(text(message))), false);
        releaseReply(); releaseOther();
        bump('ownership cleared');
        await waitFor(() => !host.backgroundActive && !pool.isBusy(host));
        assert.deepEqual(followUps, ['BACKGROUND-FOLLOW-UP', 'BACKGROUND-CONTINUE']);
        await host.rpc.request('prompt', { message: 'BACKGROUND-PARALLEL' });
        await waitFor(() => !host.backgroundActive && !pool.isBusy(host)
          && host.messages.some((message: any) => message.role === 'toolResult' && message.toolCallId === 'background-parallel'));
        const parallel = (await controls.read(host.id, sessionId)).lanes.find(lane => lane.mode === 'parallel');
        assert.ok(parallel);
        await assert.rejects(controls.reply({ ...next, laneId: parallel.id,
          requestId: '34567890-1234-1234-1234-123456789abc' }), /Single background lane/);
        bump('idle');
        await pool.assertAllIdle();
        assert.deepEqual(failures, []);
        return;
      }
      await host.rpc.request('prompt', { message: 'BACKGROUND-KEEP-RUNNING' });
      await waitFor(() => parentRequested && pool.isBusy(host));
      await controls.stop(host.id, sessionId, first.id);
      let current = await controls.read(host.id, sessionId);
      assert.equal(current.lanes.find(lane => lane.id === first.id)?.status, 'aborted');
      assert.equal(current.lanes.find(lane => lane.id === second.id)?.status, 'running');
      assert.equal(pool.isBusy(host), true, 'Targeted stop does not abort the parent request');
      assert.ok(settlements.includes(first.id), 'Native ownership includes a real settlement handoff');
      releaseParent();
      await waitFor(() => !pool.isBusy(host));
      releaseOther();
      bump('child released');
      await waitFor(() => !host.backgroundActive && !pool.isBusy(host));
      bump('ownership cleared');
      current = await controls.read(host.id, sessionId);
      assert.equal(current.lanes.find(lane => lane.id === first.id)?.status, 'aborted');
      assert.equal(current.lanes.find(lane => lane.id === second.id)?.status, 'completed');
      const native = await host.rpc.request('desktop_subagents', { sessionId, action: 'list' });
      assert.doesNotMatch(JSON.stringify(native), /private-value|sessionFile|activeToolArgs|messages/);
      assert.ok(current.lanes.find(lane => lane.id === second.id)?.steps.some(step => step.output.includes('BACKGROUND-OTHER-DONE')));
      bump('idle');
      await pool.assertAllIdle();
      return;
    }
    const other = await pool.open(node, entry, workspace, env);
    host.touched = 0;
    await pool.recycle();
    assert.equal(pool.workers.has(host.id), true);
    assert.equal(pool.activeId, other.id);
    if (outcome === 'suspend') {
      await pool.suspend([host]);
      bump('ownership cleared');
      assert.equal(host.status, 'disconnected');
      assert.equal(host.backgroundActive, false);
      assert.equal(pool.running, false);
      assert.equal(quitReasons(pool, false).runningTasks, 0);
      assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
      assert.equal(pool.activeId, other.id);
      return;
    }
    bump('child released');
    releaseChild();
    await waitFor(() => !host.backgroundActive && !pool.isBusy(host)
      && host.messages.some(message => text(message).includes('BACKGROUND-ACKNOWLEDGED')));
    bump('ack');
    assert.deepEqual(failures, []);
    assert.equal(pool.activeId, other.id, 'Background wake-up does not navigate the user');
    const completed = events.filter(event => event.type === 'desktop_task_completed');
    assert.equal(completed.length, 1);
    assert.equal(completed[0].runtimeId, host.id);
    assert.equal(pool.unreadSessionIds.has(host.state!.sessionId!), true);
    bump('idle');
    await pool.assertAllIdle();
    assert.equal(quitReasons(pool, false).runningTasks, 0);
  } catch (error) {
    // Bounded failure diagnostics only: current phase, worker status booleans and the
    // last event types. Full logs, environment, requests and credentials are never
    // printed, and the original failure is rethrown unchanged.
    console.error(`background-runtime[${outcome}] failed: ${diagnostics()}`);
    throw error;
  } finally {
    t.signal.removeEventListener('abort', abort);
    bump('cleanup-server');
    releaseChild();
    releaseOther(); releaseParent(); releaseReply();
    for (const release of slots.values()) release();
    server.closeAllConnections();
    bump('runtime');
    try {
      await aborting;
      await pool.stopAll();
      for (const child of children)
        assert.ok(child.exitCode !== null || child.signalCode !== null, 'Native host must exit before fixture cleanup completes');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
});
}

test('legal agent_send reply resumes a lane: real tool array, derived running, completed after release', { timeout: 60000 }, async () => {
  const { profile, workspace } = await backgroundProfile();
  let releaseChild!: () => void;
  const childGate = new Promise<void>(resolve => { releaseChild = resolve; });
  let releaseReply!: () => void;
  const replyGate = new Promise<void>(resolve => { releaseReply = resolve; });
  let childRequested = false, replyRequested = false, laneId = '', modelRequests = 0;
  const failures: unknown[] = [];
  const text = (message: any) => typeof message?.content === 'string' ? message.content
    : message?.content?.filter((block: any) => block.type === 'text').map((block: any) => block.text).join('\n') ?? '';
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer isolated-background-fixture');
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      modelRequests++;
      const task = text(body.messages.findLast((message: any) => message.role === 'user' && !runtimeContextReminder(message)));
      const toolReturned = body.messages.some((message: any) => message.role === 'tool');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (delta: unknown, finish_reason: string | null = null) => res.write(`data: ${JSON.stringify({
        id: 'background-fixture', object: 'chat.completion.chunk', created: 1, model: body.model,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`);
      send({ role: 'assistant', content: '' });
      if (task === 'BACKGROUND-CHILD') {
        childRequested = true;
        await childGate;
        if (res.destroyed) return;
        send({ content: 'BACKGROUND-CHILD-DONE' }, 'stop');
      } else if (task === 'BACKGROUND-REPLY') {
        replyRequested = true;
        await replyGate;
        if (res.destroyed) return;
        send({ content: 'REPLY-DONE' }, 'stop');
      } else if (task === 'BACKGROUND-PARENT' && !toolReturned) {
        assert.ok(body.tools.some((tool: any) => tool.function?.name === 'subagent'));
        send({ tool_calls: [{ index: 0, id: 'background-call', type: 'function',
          function: { name: 'subagent', arguments: JSON.stringify({
            agent: 'general', task: 'BACKGROUND-CHILD', run_in_background: true,
          }) } }] }, 'tool_calls');
      } else if (task === 'BACKGROUND-FOLLOWUP' && !body.messages.some((message: any) =>
        message.role === 'tool' && message.tool_call_id === 'reply-call')) {
        send({ tool_calls: [{ index: 0, id: 'reply-call', type: 'function', function: { name: 'agent_send',
          arguments: JSON.stringify({ lane_id: laneId, action: 'reply', prompt: 'BACKGROUND-REPLY' }) } }] }, 'tool_calls');
      } else {
        send({ content: task.includes('agent-notification') ? 'BACKGROUND-ACKNOWLEDGED' : 'PARENT-IDLE' }, 'stop');
      }
      res.end('data: [DONE]\n\n');
    } catch (error) { failures.push(error); if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  await writeFile(join(profile, 'config.toml'),
    'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(join(profile, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: origin, apiKey: 'isolated-background-fixture',
    models: [{ id: 'fixture', name: 'Background fixture', contextWindow: 100000, maxTokens: 2048 }],
  } } }));
  const pool = new SessionRuntimes(() => {}, undefined, { idleLimit: () => 0 });
  const node = resolve('runtime/node', process.platform === 'win32' ? 'node.exe' : 'node');
  const entry = resolve('runtime/step/dist/bundle/step.js');
  const env = isolatedEnvironment(profile);
  const waitFor = async (predicate: () => boolean) => {
    const until = Date.now() + 25000;
    while (!predicate()) {
      assert.deepEqual(failures, []);
      for (const worker of pool.workers.values()) for (const request of worker.pendingUI.values()) {
        assert.equal(request.method, 'confirm');
        assert.match(request.title ?? '', /subagent/i);
        pool.respondToRequest(worker, { id: request.id, confirmed: true });
      }
      if (Date.now() > until) throw new Error(`Background fixture timed out: child=${childRequested}, reply=${replyRequested}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  try {
    const host = await pool.open(node, entry, workspace, env);
    await host.rpc.request('prompt', { message: 'BACKGROUND-PARENT' });
    await waitFor(() => childRequested && host.backgroundActive === true && !pool.isBusy(host) && text(host.messages.at(-1)) === 'PARENT-IDLE');
    releaseChild();
    await waitFor(() => !host.backgroundActive && !pool.isBusy(host)
      && host.messages.some(message => text(message).includes('BACKGROUND-ACKNOWLEDGED')));
    assert.deepEqual(failures, []);
    laneId = host.messages.find(message => message.role === 'toolResult' && message.toolName === 'subagent')!.details!.agentId as string;
    assert.match(laneId, /^lane_[0-9a-f]{8}$/);
    assert.equal(backgroundSubagentStates(host.messages).get(laneId), 'completed');
    await host.rpc.request('prompt', { message: 'BACKGROUND-FOLLOWUP' });
    await waitFor(() => replyRequested && host.backgroundActive === true && !pool.isBusy(host));
    const native = await host.rpc.request('desktop_subagents', { sessionId: host.state!.sessionId, action: 'list' });
    const reply = host.messages.filter(message => message.role === 'toolResult' && message.toolName === 'agent_send').at(-1)!;
    assert.equal(Array.isArray(reply.details), true, 'agent_send reply returns a real lane array');
    assert.deepEqual((reply.details as unknown as { agentId: string; status: string }[]).map(row => ({ id: row.agentId, status: row.status })),
      [{ id: laneId, status: 'running' }]);
    assert.equal(native.lanes.length, 1);
    assert.equal(native.lanes.find((lane: any) => lane.agentId === laneId)?.status, 'running');
    assert.equal(backgroundSubagentStates(host.messages).get(laneId), 'running');
    assert.equal(pool.running, true);
    assert.equal(quitReasons(pool, false).runningTasks, 1);
    let guardRejected = false;
    try { await pool.assertBackgroundIdle(host); } catch { guardRejected = true; }
    assert.equal(guardRejected, true, 'assertBackgroundIdle rejects a genuinely active lane');
    releaseReply();
    await waitFor(() => !host.backgroundActive && !pool.isBusy(host)
      && backgroundSubagentStates(host.messages).get(laneId) === 'completed');
    assert.deepEqual(failures, []);
    await pool.assertAllIdle();
    assert.equal(quitReasons(pool, false).runningTasks, 0);
  } finally {
    releaseReply();
    releaseChild();
    await pool.stopAll();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('suspended background lane stays gone on reopen: native lanes empty, known-empty cache, unknown projection, untouched JSONL', { timeout: 60000 }, async () => {
  const { profile, workspace } = await backgroundProfile();
  let releaseChild!: () => void;
  const childGate = new Promise<void>(resolve => { releaseChild = resolve; });
  let childRequested = false, modelRequests = 0;
  const failures: unknown[] = [];
  const text = (message: any) => typeof message?.content === 'string' ? message.content
    : message?.content?.filter((block: any) => block.type === 'text').map((block: any) => block.text).join('\n') ?? '';
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer isolated-background-fixture');
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      modelRequests++;
      const task = text(body.messages.findLast((message: any) => message.role === 'user' && !runtimeContextReminder(message)));
      const toolReturned = body.messages.some((message: any) => message.role === 'tool');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (delta: unknown, finish_reason: string | null = null) => res.write(`data: ${JSON.stringify({
        id: 'background-fixture', object: 'chat.completion.chunk', created: 1, model: body.model,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`);
      send({ role: 'assistant', content: '' });
      if (task === 'BACKGROUND-CHILD') {
        childRequested = true;
        await childGate;
        if (res.destroyed) return;
        send({ content: 'BACKGROUND-CHILD-DONE' }, 'stop');
      } else if (task === 'BACKGROUND-PARENT' && !toolReturned) {
        assert.ok(body.tools.some((tool: any) => tool.function?.name === 'subagent'));
        send({ tool_calls: [{ index: 0, id: 'background-call', type: 'function',
          function: { name: 'subagent', arguments: JSON.stringify({
            agent: 'general', task: 'BACKGROUND-CHILD', run_in_background: true,
          }) } }] }, 'tool_calls');
      } else {
        send({ content: task.includes('agent-notification') ? 'BACKGROUND-ACKNOWLEDGED' : 'PARENT-IDLE' }, 'stop');
      }
      res.end('data: [DONE]\n\n');
    } catch (error) { failures.push(error); if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  await writeFile(join(profile, 'config.toml'),
    'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "approve-for-me"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(join(profile, 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: origin, apiKey: 'isolated-background-fixture',
    models: [{ id: 'fixture', name: 'Background fixture', contextWindow: 100000, maxTokens: 2048 }],
  } } }));
  const events: RuntimeEvent[] = [];
  const pool = new SessionRuntimes(event => { events.push(event); }, undefined, { idleLimit: () => 0 });
  const node = resolve('runtime/node', process.platform === 'win32' ? 'node.exe' : 'node');
  const entry = resolve('runtime/step/dist/bundle/step.js');
  const env = isolatedEnvironment(profile);
  const waitFor = async (predicate: () => boolean) => {
    const until = Date.now() + 25000;
    while (!predicate()) {
      assert.deepEqual(failures, []);
      for (const worker of pool.workers.values()) for (const request of worker.pendingUI.values()) {
        assert.equal(request.method, 'confirm');
        assert.match(request.title ?? '', /subagent/i);
        pool.respondToRequest(worker, { id: request.id, confirmed: true });
      }
      if (Date.now() > until) throw new Error(`Background fixture timed out: child=${childRequested}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  try {
    const host = await pool.open(node, entry, workspace, env);
    await host.rpc.request('prompt', { message: 'BACKGROUND-PARENT' });
    await waitFor(() => childRequested && host.backgroundActive === true && !pool.isBusy(host) && text(host.messages.at(-1)) === 'PARENT-IDLE');
    assert.equal(pool.running, true);
    assert.equal(quitReasons(pool, false).runningTasks, 1);
    await assert.rejects(pool.assertAllIdle(), /background/i);
    assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
    const other = await pool.open(node, entry, workspace, env);
    host.touched = 0;
    await pool.recycle();
    assert.equal(pool.workers.has(host.id), true);
    assert.equal(pool.activeId, other.id);
    await pool.suspend([host]);
    assert.equal(host.status, 'disconnected');
    assert.equal(host.backgroundActive, false);
    assert.equal(pool.running, false);
    assert.equal(quitReasons(pool, false).runningTasks, 0);
    assert.equal(events.filter(event => event.type === 'desktop_task_completed').length, 0);
    assert.equal(pool.activeId, other.id);
    const sessionId = host.state!.sessionId!;
    const savedPath = host.state!.sessionFile!;
    const laneId = host.messages.find(message => message.role === 'toolResult' && message.toolName === 'subagent')!.details!.agentId as string;
    assert.match(laneId, /^lane_[0-9a-f]{8}$/);
    const beforeFile = await readFile(savedPath, 'utf8');
    const reopened = await pool.prepare(node, entry, workspace, env, savedPath);
    await waitFor(() => reopened.status === 'connected' && reopened.state?.sessionId === sessionId);
    assert.equal(reopened.state!.sessionId, sessionId, 'Reopen restores the same saved session');
    assert.equal(reopened.backgroundActive, false);
    const reopenedFile = await readFile(savedPath, 'utf8');
    assert.ok(reopenedFile.startsWith(beforeFile), 'Reopen preserves every pre-existing journal entry byte-for-byte');
    const additions = reopenedFile.slice(beforeFile.length).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert.ok(additions.every(entry => entry.type === 'custom' && ['step.activity', 'step.activity_capabilities'].includes(entry.customType)),
      'Only native resource-discovery records may be appended during this fixture reopening');
    await pool.assertBackgroundIdle(reopened);
    const requests = modelRequests;
    const loadedMessages = await reopened.rpc.request('get_messages');
    const native = await reopened.rpc.request('desktop_subagents', { sessionId, action: 'list' });
    assert.equal(native.lanes.length, 0, 'The authoritative native query reports no live lanes');
    await pool.assertBackgroundIdle(reopened);
    await pool.readBackground(reopened);
    const activity = pool.summaries().find(runtime => runtime.runtimeId === reopened.id)!.background;
    assert.deepEqual(activity, { status: 'known', lanes: [] }, 'The desktop display cache knows the lane set is empty');
    const historical = backgroundSubagentStates(reopened.messages);
    // Preserve the outcome actually returned in saved messages; the cloud run
    // observed failed while the local probe retained running. Do not infer why
    // shutdown produced that outcome solely from the operating system.
    const historicalStatus = historical.get(laneId);
    assert.ok(historicalStatus === 'running' || historicalStatus === 'failed' || historicalStatus === 'aborted',
      `Reopen preserves the recorded dispatch outcome, got ${historicalStatus}`);
    const projected = projectBackgroundSubagentStates(historical, activity);
    assert.equal(['running', 'queued'].includes(projected.get(laneId)!), false,
      'Known-empty ownership never displays unresolved history as in progress');
    if (historicalStatus === 'running') {
      assert.equal(projected.get(laneId), 'unknown', 'Known-empty ownership downgrades stale running history to unknown');
    }
    assert.equal([...projected.values()].some(status => status === 'running' || status === 'queued'), false,
      'No projected lane still claims to run after reopen');
    assert.deepEqual(await reopened.rpc.request('get_messages'), loadedMessages, 'Lane reads never append messages');
    assert.equal(modelRequests, requests, 'Lane reads never invoke the model');
    assert.equal(await readFile(savedPath, 'utf8'), reopenedFile, 'Lane reads never rewrite or append to the reopened JSONL');
    await pool.assertAllIdle();
    assert.equal(quitReasons(pool, false).runningTasks, 0);
  } finally {
    releaseChild();
    await pool.stopAll();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
