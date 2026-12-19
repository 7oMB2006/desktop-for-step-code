import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { fixtureRuntimeChildren } from './fixture-runtime-children.mjs';
import { waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';

// This is a self-authored synthetic package, not the community Agent Team plugin.
const desktop = resolve(import.meta.dirname, '..');
const output = resolve(process.env.DESKTOP_SUBAGENT_TEAM_OUTPUT ?? join(desktop, 'test-results/subagent-team-fixture'));
const profile = await realpath(await mkdtemp(join(tmpdir(), 'desktop-subagent-team-')));
const workspace = join(profile, 'workspace');
const runtimeData = join(profile, 'step-runtime');
const market = join(profile, 'market');
const pkg = join(market, 'agent-team');
const eventPath = join(profile, 'team-gate-events.jsonl');
const team = `team-${randomUUID()}`;
const round = `round-${randomUUID()}`;
const parentMessage = `parent-${randomUUID()}`;
const childMessage = `reviewer-${randomUUID()}`;
const displayName = '审查员';
const alias = '代码审查员';
const roleId = 'plugin:agent-team:reviewer';
const toolNames = ['report', 'complete', 'wait'].map(name => `agent-team__team-gate__team_${name}`);
const [reportTool, completeTool, waitTool] = toolNames;
const callIds = {
  parentReport: 'TEAM-PARENT-REPORT', delegate: 'TEAM-PARENT-DELEGATE', parentWait: 'TEAM-PARENT-WAIT',
  wrongTeam: 'TEAM-CHILD-WRONG-TEAM', wrongRound: 'TEAM-CHILD-WRONG-ROUND',
  childReport: 'TEAM-CHILD-REPORT', childComplete: 'TEAM-CHILD-COMPLETE',
  displayDelegate: 'TEAM-DISPLAY-DELEGATE',
};
const expectedReports = [
  { actor: 'parent', message: parentMessage },
  { actor: 'reviewer', message: childMessage },
];

await mkdir(output, { recursive: true });
await mkdir(join(market, '.step-plugin'), { recursive: true });
await mkdir(join(pkg, 'roles'), { recursive: true });
await mkdir(join(pkg, 'server'), { recursive: true });
await mkdir(workspace);
await mkdir(join(runtimeData, 'agent'), { recursive: true });
await mkdir(join(runtimeData, 'plugins'));
await writeFile(eventPath, '');
await writeFile(join(runtimeData, 'plugins/.stepcode-preinstalled'), '["steppage"]');
await writeFile(join(runtimeData, 'agent/settings.json'), JSON.stringify({ defaultProjectTrust: 'never' }));
await writeFile(join(runtimeData, 'config.toml'), [
  'permissionPreset = "approve-for-me"', '[telemetry]', 'enabled = false',
  '[mcp_servers.steppage__steppage]', 'enabled = false', '',
].join('\n'));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'zh', theme: 'dark', workspaces: [workspace], autoCheckUpdates: false, autoGenerateSessionTitles: false,
}));
await writeFile(join(market, '.step-plugin/marketplace.json'), JSON.stringify({
  name: 'synthetic-team-market', plugins: [{ name: 'agent-team', source: './agent-team' }],
}));
await writeFile(join(pkg, 'step.plugin.json'), JSON.stringify({
  id: 'agent-team', name: 'Synthetic team compatibility fixture', version: '2.0.0',
  agents: ['roles'], skills: [], commands: [],
  mcpServers: {
    'team-gate': {
      command: process.execPath,
      args: ['server/team-gate.mjs', eventPath, team, round],
    },
  },
}));
await cp(join(desktop, 'scripts/fixture-subagent-team-mcp.mjs'), join(pkg, 'server/team-gate.mjs'));
await writeFile(join(pkg, 'roles/reviewer.md'), [
  '---',
  'name: reviewer',
  'description: Synthetic reviewer for an isolated team round',
  `tools: ${JSON.stringify(toolNames)}`,
  '---',
  'SYNTHETIC-TEAM-REVIEWER-SENTINEL',
  '',
].join('\n'));
const git = (...args) => execFileSync('git', ['-C', market, '-c', 'commit.gpgSign=false',
  '-c', `core.hooksPath=${join(profile, 'no-git-hooks')}`, ...args], { windowsHide: true, stdio: 'pipe' });
git('init', '--template=', '--initial-branch=main');
git('add', '.step-plugin', 'agent-team');
git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Synthetic team fixture');

const text = message => typeof message?.content === 'string' ? message.content
  : message?.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
const events = async () => (await readFile(eventPath, 'utf8')).split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line));
const traffic = [];
const childInputs = new Map();
const mappings = new Map();
const observed = {};
let serverFailure;
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, 'Bearer synthetic-team-test');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const index = body.messages.findLastIndex(message => message.role === 'user'
      && /^ROLE-(PARENT|CHILD)-team/.test(text(message).trim()));
    assert.ok(index >= 0, 'model request has an isolated task marker');
    const input = text(body.messages[index]).trim();
    const task = input.split(/\r?\n/u)[0];
    const after = body.messages.slice(index + 1);
    const result = id => after.find(message => message.role === 'tool' && message.tool_call_id === id);
    const readResult = id => JSON.parse(text(result(id)));
    const names = body.tools?.map(tool => tool.function.name).sort() ?? [];
    traffic.push({ task, results: after.filter(message => message.role === 'tool').map(message => message.tool_call_id) });
    if (task.startsWith('ROLE-CHILD-')) childInputs.set(task, {
      system: body.messages.filter(message => message.role === 'system' || message.role === 'developer').map(text).join('\n'),
      tools: names,
    });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
      id: `synthetic-team-${traffic.length}`, object: 'chat.completion.chunk', created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    const call = (id, name, args) => {
      assert.ok(names.includes(name), `model request is missing ${name}`);
      send({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
      send({}, 'tool_calls');
    };
    const done = () => { send({ content: `${task}-DONE` }); send({}, 'stop'); };
    const selectRole = requested => {
      assert.ok(names.includes('subagent_catalog'));
      const catalog = body.messages.map(text).join('\n').split(/\r?\n/u).filter(line => line.startsWith('{"roles":'));
      assert.ok(catalog.length, 'model request contains a role catalog');
      const matches = JSON.parse(catalog.at(-1)).roles.filter(role => role.names.includes(requested));
      assert.equal(matches.length, 1);
      mappings.set(requested, matches[0]);
      return matches[0].id;
    };
    const checkState = (value, reports, completedBy, sequence) => {
      assert.equal(value.team, team);
      assert.equal(value.round, round);
      assert.deepEqual(value.reports, reports);
      assert.equal(value.completedBy, completedBy);
      assert.equal(value.sequence, sequence);
      assert.match(value.instanceId, /^[0-9a-f-]{36}$/u);
      assert.ok(Number.isSafeInteger(value.pid) && value.pid > 0);
    };
    send({ role: 'assistant', content: '' });
    if (task === 'ROLE-PARENT-team') {
      assert.ok(input.includes(`请让${alias}`) && input.includes(team) && input.includes(round));
      if (!result(callIds.parentReport)) {
        call(callIds.parentReport, reportTool, { team, round, actor: 'parent', message: parentMessage });
      } else if (!result(callIds.delegate)) {
        observed.parentReport = readResult(callIds.parentReport);
        checkState(observed.parentReport, [expectedReports[0]], null, 1);
        call(callIds.delegate, 'subagent', { agent: selectRole(alias), requestedDisplayName: alias,
          task: `ROLE-CHILD-team\n请在团队 ${team} 的轮次 ${round} 报告并完成。` });
      } else if (!result(callIds.parentWait)) {
        assert.match(text(result(callIds.delegate)), /ROLE-CHILD-team-DONE/u);
        call(callIds.parentWait, waitTool, { team, round });
      } else {
        observed.parentWait = readResult(callIds.parentWait);
        checkState(observed.parentWait, expectedReports, 'reviewer', 6);
        done();
      }
    } else if (task === 'ROLE-CHILD-team') {
      assert.ok(input.includes(team) && input.includes(round));
      assert.deepEqual(names, [...toolNames].sort());
      if (!result(callIds.wrongTeam)) {
        call(callIds.wrongTeam, reportTool, { team: `${team}-wrong`, round, actor: 'reviewer', message: childMessage });
      } else if (!result(callIds.wrongRound)) {
        assert.match(text(result(callIds.wrongTeam)), /Unknown team or round/u);
        call(callIds.wrongRound, reportTool, { team, round: `${round}-wrong`, actor: 'reviewer', message: childMessage });
      } else if (!result(callIds.childReport)) {
        assert.match(text(result(callIds.wrongRound)), /Unknown team or round/u);
        call(callIds.childReport, reportTool, { team, round, actor: 'reviewer', message: childMessage });
      } else if (!result(callIds.childComplete)) {
        observed.childReport = readResult(callIds.childReport);
        checkState(observed.childReport, expectedReports, null, 4);
        call(callIds.childComplete, completeTool, { team, round, actor: 'reviewer' });
      } else {
        observed.childComplete = readResult(callIds.childComplete);
        checkState(observed.childComplete, expectedReports, 'reviewer', 5);
        done();
      }
    } else if (task === 'ROLE-PARENT-team-display') {
      assert.ok(input.includes(`请让${displayName}`));
      if (!result(callIds.displayDelegate)) {
        call(callIds.displayDelegate, 'subagent', { agent: selectRole(displayName), requestedDisplayName: displayName,
          task: 'ROLE-CHILD-team-display\n完成显示名称派发验收。' });
      } else {
        assert.match(text(result(callIds.displayDelegate)), /ROLE-CHILD-team-display-DONE/u);
        done();
      }
    } else {
      assert.equal(task, 'ROLE-CHILD-team-display');
      assert.deepEqual(names, [...toolNames].sort());
      done();
    }
    res.end('data: [DONE]\n\n');
  } catch (error) {
    serverFailure = error;
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

let app;
let page;
let phase = 'launch';
let passed = false;
let failure;
let evidence;
try {
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1',
    DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs') };
  for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|DESKTOP_DEV_URL|NODE_OPTIONS|NODE_PATH|STEP|PI_|AI_AGENT)/i.test(key)
    || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)
    || /^(?:HTTP|HTTPS|ALL|NO)_PROXY$/i.test(key)) delete env[key];
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  app = await electron.launch({ ...(executablePath ? { executablePath }
    : { args: [desktop], cwd: process.argv[2] ? resolve(process.argv[2]) : desktop }), env, timeout: 60000 });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
  });
  await page.waitForFunction(() => document.querySelector('.composer .composer-input')
    && !document.querySelector('.composer-wrap[aria-busy="true"]')
    && !document.querySelector('.composer .composer-input').disabled);
  phase = 'synthetic-package-install';
  await page.evaluate(async uri => {
    await window.desktop.capabilityMutate({ action: 'marketplace-add', source: uri });
    const available = (await window.desktop.capabilityCatalog()).available.find(item => item.name === 'agent-team');
    if (!available?.package?.ref) throw new Error('Synthetic team package not discovered');
    await window.desktop.capabilityMutate({
      action: 'plugin-install', name: 'agent-team', marketplace: available.marketplace, ref: available.package.ref,
    });
    if (!(await window.desktop.capabilityCatalog()).plugins.some(item => item.id === 'agent-team'))
      throw new Error('Synthetic team package not installed');
  }, pathToFileURL(market).href);
  const definitions = await page.evaluate(() => window.desktop.subagentDefinitions());
  assert.equal(definitions.nameMappingAvailable, true);
  assert.equal(definitions.pluginAuthorityAvailable, true);
  const role = definitions.roles.find(item => item.id === roleId);
  assert.deepEqual({
    id: role?.id, source: role?.source, pluginId: role?.pluginId, displayName: role?.displayName,
    displayNameSource: role?.displayNameSource, aliases: role?.aliases, aliasesSource: role?.aliasesSource,
    tools: role?.tools,
  }, {
    id: roleId, source: 'plugin', pluginId: 'agent-team', displayName, displayNameSource: 'compatibility',
    aliases: [alias, '代码审查'], aliasesSource: 'compatibility', tools: toolNames,
  });
  assert.match(role.prompt, /SYNTHETIC-TEAM-REVIEWER-SENTINEL/u);

  phase = 'parent-service-start';
  const provider = await page.evaluate(async ({ workspace, baseUrl }) => {
    await window.desktop.saveProvider({ id: '', name: 'Synthetic team fixture', baseUrl, api: 'openai-completions',
      enabled: true, keyless: false, models: [{ id: 'fixture', name: 'fixture', reasoning: true, vision: false,
        contextWindow: 128000, maxTokens: 16384, thinkingLevels: ['high'],
        thinkingControl: { source: 'manual', levels: ['high'], defaultLevel: 'high', mapping: { high: 'high' } },
      }] }, 'synthetic-team-test');
    await window.desktop.beginSession(workspace);
    return (await window.desktop.settings()).providers.find(item => item.name === 'Synthetic team fixture').id;
  }, { workspace, baseUrl: `http://127.0.0.1:${server.address().port}/fixture` });
  const draft = await page.evaluate(async provider => {
    const state = await window.desktop.snapshot();
    await window.desktop.command('set_model', { provider, modelId: 'fixture' }, state.runtimeId);
    await window.desktop.command('set_thinking_level', { level: 'high' }, state.runtimeId);
    return state.draftId;
  }, provider);
  await page.evaluate(id => window.desktop.createDraftSession(id), draft);
  await waitForSessionFixtureTools(page, undefined, 60000);
  const before = await page.evaluate(() => window.desktop.snapshot());
  const summary = await page.evaluate(id => window.desktop.summary(id), before.runtimeId);
  assert.ok(summary.mcp?.some(server => server.name === 'agent-team__team-gate' && server.status === 'connected'),
    'the parent session connected the synthetic team service');
  const fixtureParents = fixtureRuntimeChildren(await app.evaluate(() => process.pid));
  assert.equal(fixtureParents.length, 1);
  const parentPid = fixtureParents[0];
  const previousChildren = new Set(fixtureRuntimeChildren(parentPid));
  const initialized = (await events()).filter(item => item.event === 'initialize');
  assert.equal(initialized.length, 1, 'the session starts exactly one synthetic team service');
  assert.equal(initialized[0].parent, parentPid);
  let approvals = 0;
  const run = async (task, userText, expectApproval) => {
    await page.evaluate(message => window.desktop.command('prompt', { message }), `${task}\n${userText}`);
    const deadline = Date.now() + 90000;
    let settled;
    while (Date.now() < deadline) {
      if (serverFailure) throw serverFailure;
      const snapshot = await page.evaluate(() => window.desktop.snapshot());
      for (const request of snapshot.requests ?? []) {
        assert.equal(expectApproval, true, 'the current session grant should be reused');
        assert.equal(request.method, 'confirm');
        assert.equal(request.title, 'Allow plugin role in this session?');
        assert.ok(request.message.includes(`Role: ${roleId}`));
        assert.ok(request.message.includes(`Project: ${await realpath(workspace)}`));
        assert.match(request.message, /Call these tools on this plugin's running services/u);
        for (const name of toolNames) assert.ok(request.message.includes(name));
        assert.match(request.message, /Normal session restrictions and per-tool approvals still apply/u);
        assert.equal(childInputs.has('ROLE-CHILD-team'), false, 'the child model has not started before approval');
        assert.deepEqual(fixtureRuntimeChildren(parentPid).filter(pid => !previousChildren.has(pid)), [],
          'the child process has not started before approval');
        const calls = (await events()).filter(item => item.event === 'call');
        assert.deepEqual(calls.map(item => [item.name, item.input.actor]), [['team_report', 'parent']]);
        approvals++;
        await page.getByRole('dialog', { name: request.title }).getByRole('button', { name: '确认', exact: true }).click();
        await waitForSessionFixtureSnapshot(page, next => !(next.requests ?? []).some(item => item.id === request.id),
          'plugin role authorization to clear');
      }
      if (!snapshot.state?.isStreaming && snapshot.messages.some(message =>
        message.role === 'assistant' && text(message) === `${task}-DONE`)) {
        settled = snapshot;
        break;
      }
      await page.waitForTimeout(100);
    }
    assert.ok(settled, `parent did not settle for ${task}`);
    if (serverFailure) throw serverFailure;
    assert.equal(settled.runtimeId, before.runtimeId);
    assert.equal(settled.state.sessionId, before.state.sessionId);
    assert.equal(settled.state.model.provider, provider);
    assert.equal(settled.state.model.id, 'fixture');
    return settled;
  };
  phase = 'alias-delegation';
  const first = await run('ROLE-PARENT-team', `请让${alias}完成团队 ${team} 的轮次 ${round}。`, true);
  const firstResult = first.messages.find(message => message.role === 'toolResult' && message.toolCallId === callIds.delegate);
  assert.equal(firstResult?.isError, false);
  assert.equal(firstResult?.details?.results?.length, 1);
  assert.deepEqual({
    agent: firstResult.details.results[0].agent, source: firstResult.details.results[0].agentSource,
    displayName: firstResult.details.results[0].displayName, status: firstResult.details.results[0].status,
  }, { agent: roleId, source: 'plugin', displayName, status: 'completed' });
  phase = 'display-name-delegation';
  const second = await run('ROLE-PARENT-team-display', `请让${displayName}完成一次检查。`, false);
  const secondResult = second.messages.find(message =>
    message.role === 'toolResult' && message.toolCallId === callIds.displayDelegate);
  assert.equal(secondResult?.isError, false);
  assert.deepEqual({
    agent: secondResult.details.results[0].agent, source: secondResult.details.results[0].agentSource,
    displayName: secondResult.details.results[0].displayName, status: secondResult.details.results[0].status,
  }, { agent: roleId, source: 'plugin', displayName, status: 'completed' });
  assert.equal(approvals, 1);
  for (const requested of [alias, displayName]) {
    const match = mappings.get(requested);
    assert.equal(match?.id, roleId);
    assert.equal(match?.source, 'plugin');
    assert.equal(match?.displayName, displayName);
    assert.ok(match?.names.includes(requested));
  }
  for (const task of ['ROLE-CHILD-team', 'ROLE-CHILD-team-display']) {
    const input = childInputs.get(task);
    assert.match(input?.system, /SYNTHETIC-TEAM-REVIEWER-SENTINEL/u);
    assert.deepEqual(input?.tools, [...toolNames].sort());
  }
  phase = 'shared-service-assertions';
  const recorded = await events();
  assert.equal(recorded.filter(item => item.event === 'initialize').length, 1,
    'the child did not start a second service');
  const calls = recorded.filter(item => item.event === 'call');
  assert.deepEqual(calls.map(item => [item.name, item.accepted, item.input.team, item.input.round]), [
    ['team_report', true, team, round],
    ['team_report', false, `${team}-wrong`, round],
    ['team_report', false, team, `${round}-wrong`],
    ['team_report', true, team, round],
    ['team_complete', true, team, round],
    ['team_wait', true, team, round],
  ]);
  assert.deepEqual(calls.map(item => item.sequence), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(calls[1].snapshot.reports, [expectedReports[0]]);
  assert.deepEqual(calls[2].snapshot.reports, [expectedReports[0]]);
  assert.deepEqual(calls[3].snapshot.reports, expectedReports);
  assert.equal(calls[4].snapshot.completedBy, 'reviewer');
  const identity = { instanceId: initialized[0].instanceId, pid: initialized[0].pid, parent: parentPid };
  for (const call of calls) assert.deepEqual({ instanceId: call.instanceId, pid: call.pid, parent: call.parent }, identity);
  for (const name of ['parentReport', 'childReport', 'childComplete', 'parentWait']) {
    assert.equal(observed[name]?.instanceId, identity.instanceId);
    assert.equal(observed[name]?.pid, identity.pid);
  }
  evidence = {
    role: { id: roleId, displayName, alias, displayNameSource: 'compatibility', aliasesSource: 'compatibility' },
    approvals, instance: identity, calls: calls.map(({ name, accepted, input, sequence, snapshot }) =>
      ({ name, accepted, input, sequence, reports: snapshot.reports, completedBy: snapshot.completedBy })),
    observed, mappings: Object.fromEntries(mappings), childTasks: [...childInputs.keys()],
  };
  passed = true;
  phase = 'shutdown';
} catch (error) {
  failure = (serverFailure ?? error).message;
  console.error('Synthetic team model traffic:', JSON.stringify(traffic));
  throw serverFailure ?? error;
} finally {
  if (page) await page.evaluate(async () => {
    const snapshot = await window.desktop.snapshot();
    for (const request of snapshot.requests ?? [])
      await window.desktop.command('extension_ui_response', { id: request.id, cancelled: true }, request.runtimeId);
    if (snapshot.state?.isStreaming) await window.desktop.command('abort', {}, snapshot.runtimeId);
  }).catch(() => {});
  server.closeAllConnections();
  try {
    if (app) await closeDesktopFixtureAndWait(app);
  } catch (error) {
    passed = false;
    failure ??= error.message;
    throw error;
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (passed) phase = 'complete';
    await writeFile(join(output, 'results.json'), JSON.stringify({
      complete: passed, phase, ...(failure ? { failure } : {}), ...evidence, traffic,
      scope: 'Self-authored synthetic package and loopback model only; not real community Agent Team acceptance.',
    }, null, 2) + '\n');
  }
}
console.log('PASS: synthetic agent-team@2.0.0 compatibility names and alias dispatch, explicit role approval, and parent/child report-complete-wait through one stateful MCP instance.');
console.log(`Evidence: ${join(output, 'results.json')}`);
console.log('Scope: self-authored synthetic package and loopback model only; no real community Agent Team acceptance.');
