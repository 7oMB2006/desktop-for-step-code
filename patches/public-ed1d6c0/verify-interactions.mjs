import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RpcProcess } from '../../Desktop/electron/runtime.ts';
import { planReview } from '../../Desktop/src/plan-review.ts';
import { questionnaire, serializeAnswers } from '../../Desktop/src/questionnaire.ts';
import { retainTestProfile } from '../../Desktop/scripts/test-profile.mjs';
import { verifyResident } from './verify-resident.mjs';

export async function verifyInteractions(context) {
  const { desktop, upstream, profile, parent, tsx, bundle, node, prelude } = context;
  const dedicated = { name: 'dedicated', cwd: join(profile, 'dedicated'), events: [] };
  await verifyResident(context, {
    dedicated,
    manualConfirmTool: 'clarify_user',
    async reply(lane, body) {
      const turn = lane.turn;
      assert.ok(turn, `Unexpected request for ${lane.name}`);
      turn.requests.push(body);
      assert.ok(turn.requests.length <= 2, 'Unexpected extra model turn');
      if (turn.requests.length === 1) return turn.tool;
      if (turn.hold) await turn.hold;
    },
    async run({ lanes, wait, origin, config, env }) {
      await mkdir(dedicated.cwd);
      const rpc = dedicated.rpc = new RpcProcess(event => dedicated.events.push(event));
      try {
        rpc.start(node, join(bundle, 'step.js'), dedicated.cwd, { ...env, STEPCODE_CONFIG_PATH: config,
          STEPCODE_DISABLE_TELEMETRY: '1', NODE_OPTIONS: prelude(`const send = globalThis.fetch;
            globalThis.fetch = async (input, init) => new URL(input.url ?? input).origin === '${origin}'
              ? send(input, init) : Response.json({data:[]});`) },
        ['--include-live-events', '--desktop-plan-review', '--plan-review-surface', '--desktop-clarification',
          '--append-system-prompt', 'policy-dedicated']);
        dedicated.sessionId = (await rpc.request('get_state')).sessionId;
        await dialogs(dedicated, lanes[0], wait);
        await dialogs(lanes[0], lanes[1], wait);
        await dialogs(lanes[1], lanes[0], wait);
        await residentReview(lanes[0], lanes[1], wait);
      } finally {
        await rpc.stop();
      }
    },
  });
  const tests = ['btw', 'btw-usage', 'btw-runtime', 'completion-review', 'completion-review-runtime',
    'template-input', 'template-input-runtime', 'plan-review', 'questionnaire', 'extension-ui-cancellation'];
  const result = spawnSync(process.execPath, ['--import', tsx, '--test', '--test-reporter=tap',
    '--test-concurrency=1', ...tests.map(name => join(desktop, 'tests', `${name}.test.ts`))], {
    cwd: profile, windowsHide: true, env: { ...parent, DFSC_TEST_INTERACTIONS_SOURCE: upstream }, encoding: 'utf8',
  });
  if (result.error || result.signal) retainTestProfile(profile);
  if (result.error) throw result.error;
  if (result.status !== 0) console.error(result.stdout, result.stderr);
  assert.equal(result.status, 0);
  for (const name of ['fail', 'cancelled', 'skipped', 'todo']) {
    assert.match(result.stdout, new RegExp(`^# ${name} 0$`, 'm'));
  }
  const passed = Number(result.stdout.match(/^# pass (\d+)$/m)?.[1]);
  assert.ok(passed >= tests.length);
  console.log(`Desktop interaction contracts and RPC: ${passed} passed`);
}

async function residentReview(lane, peer, wait) {
  const { rpc, sessionId, events } = lane;
  const start = events.length;
  const current = () => events.slice(start);
  const held = Promise.withResolvers();
  const turn = lane.turn = { requests: [], hold: held.promise };
  const terminal = () => current().find(e => e.type === 'desktop_completion_review' &&
    !['pending', 'reviewing'].includes(e.review.status));
  try {
    await rpc.request('prompt', { message: 'Review this task once', completionReview: true, desktopHookOrigin: 'local' });
    await wait(() => turn.requests.length === 2 || terminal());
    assert.equal(turn.requests.length, 2, JSON.stringify(terminal()));
    assert.match(JSON.stringify(turn.requests[1].messages), /Final self-review:/);
    assert.equal((await rpc.request('get_state')).isStreaming, true);
    assert.equal((await peer.rpc.request('get_state')).isStreaming, false);
    await assert.rejects(rpc.request('desktop_plugin_reload', { sessionId }), /completion review/);
    await assert.rejects(rpc.request('desktop_startup', { sessionId, action: 'model' }), /during execution/);
    await assert.rejects(rpc.request('desktop_restore_retry', { sessionId }), /completion review/);
    const prompts = current().filter(e => e.type === 'desktop_hook_request' && e.phase === 'before-prompt');
    assert.deepEqual(prompts.map(e => [e.source, e.unattended]), [['local', false], ['external', true]]);
  } finally {
    held.resolve();
  }
  await wait(terminal);
  assert.equal(terminal().completed, true);
  assert.deepEqual(current().filter(e => e.type === 'desktop_completion_review').map(e => e.review.status),
    ['pending', 'reviewing', 'ended']);
  assert.equal(turn.requests.length, 2);
  console.log('Resident review: fresh unattended origin, single follow-up and busy guards passed');
}

async function dialogs(lane, peer, wait) {
  const { rpc, sessionId, events } = lane;
  const prompt = message => rpc.request('prompt', { message, desktopHookOrigin: 'local' });
  const ask = async (name, args, parse) => {
    const start = events.length;
    const turn = lane.turn = { requests: [], tool: { id: randomUUID(), name, args } };
    const current = () => events.slice(start);
    const settled = () => current().some(e => e.type === 'agent_settled');
    const dialog = () => current().find(e => e.type === 'extension_ui_request' && parse(e));
    await prompt(`Submit ${name} now`);
    const deadline = Date.now() + 12000;
    if (name === 'clarify_user' || (name === 'exit_plan_mode' && !rpc.isResident)) {
      const confirmation = () => current().find(e => e.type === 'extension_ui_request' && e.method === 'confirm');
      await wait(() => confirmation() || settled() || dialog());
      assert.ok(confirmation()?.title?.startsWith(`Approve ${name} [`),
        `${lane.name}: permission must precede ${name}; ${JSON.stringify(current().slice(-12).map(e =>
          [e.type, e.method, e.title?.slice(0, 96), e.toolName, e.result?.content?.[0]?.text?.slice(0, 120)]))}`);
      assert.ok(!dialog());
      rpc.respond({ id: confirmation().id, confirmed: true });
    }
    await wait(() => dialog() || settled() || Date.now() > deadline ||
      current().some(e => e.type === 'extension_ui_request' && ['select', 'input'].includes(e.method)));
    const request = dialog();
    assert.ok(request, `${lane.name} did not receive ${name} after ${turn.requests.length} model requests: ${
      JSON.stringify(current().slice(-16).map(e => [e.type, e.method, e.title?.slice(0, 96), e.toolName,
        e.result?.content?.[0]?.text?.slice(0, 160), e.error?.slice?.(0, 120)]))}`);
    const result = () => current().find(e => e.type === 'tool_execution_end' && e.toolName === name);
    const answer = async value => {
      peer.rpc.respond({ id: request.id, value });
      await delay(100);
      assert.ok(!result() && !settled());
      rpc.respond({ id: request.id, value });
      await wait(settled);
      assert.equal(turn.requests.length, 2);
      assert.ok(result() && !result().isError);
      assert.ok(result().result.details.waitingForUserMs >= 0);
      return result().result.details;
    };
    return { request, turn, current, settled, answer };
  };
  const questions = [{ id: 'scope', question: 'Scope?', options: [{ label: 'Local only', value: 'local' }],
    allow_freeform: false }, { id: 'notes', question: 'Notes?', allow_freeform: true }];
  const clarify = () => ask('clarify_user', { questions }, questionnaire);
  const cancelled = await clarify();
  await rpc.request('abort');
  await wait(cancelled.settled);
  assert.equal(cancelled.current().filter(e => e.type === 'extension_ui_cancel' && e.id === cancelled.request.id).length, 1);
  assert.equal(cancelled.turn.requests.length, 1);
  const active = await clarify();
  const form = questionnaire(active.request);
  assert.equal(form.callId, active.turn.tool.id);
  assert.equal(active.request.timeout, undefined);
  const value = serializeAnswers(form, [{ id: 'scope', value: 'local', wasCustom: false },
    { id: 'notes', value: `  answer-${lane.name}  `, wasCustom: true }]);
  rpc.respond({ id: cancelled.request.id, value: value.replace('answer-', 'STALE-') });
  const details = await active.answer(value);
  assert.equal(details.answers[0].label, 'Local only');
  assert.equal(details.answers[1].value, `answer-${lane.name}`);
  assert.ok(!JSON.stringify(active.turn.requests[1]).includes('STALE-'));
  await prompt('/plan on');
  await assert.rejects(rpc.request('prompt', { message: 'review', completionReview: true }), /ordinary/);
  const directory = join(lane.cwd, '.stepcode', 'plans');
  await mkdir(directory, { recursive: true });
  const path = join(directory, `session-${sessionId}.md`);
  const content = `# Proposal ${lane.name}\n\nTest the approved path.`;
  await writeFile(path, content);
  const plan = await ask('exit_plan_mode', {}, planReview);
  assert.deepEqual(planReview(plan.request), { path, content });
  assert.equal(plan.request.timeout, 240000);
  const approved = await plan.answer('Approve plan');
  assert.equal(approved.outcome, 'approved');
  assert.equal(approved.planModeExited, true);
  assert.equal(approved.planContents, content);
  assert.ok(!events.some(e => e.type === 'extension_error'));
  console.log(`${lane.name}: cancellation, stale and cross-session answers, clarification and plan approval passed`);
}
