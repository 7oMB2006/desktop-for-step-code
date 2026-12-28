import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import { createServer as createViteServer } from 'vite';
import { prepareAgentPreviewFixture } from './agent-preview-fixture.mjs';
import { waitForBrowserFixtureSnapshot } from './browser-fixture.mjs';
import { submitSessionFixture } from './session-fixture.mjs';
import { settleLayout } from './settle-layout.mjs';
import { mkdtemp } from './test-profile.mjs';
import { outsideSite, publicBrowserFixture, publicHome } from './public-browser-fixture.mjs';

const tool = 'desktop_playwright';
const handoffHost = 'handoff.dfsc-fixture.test';
const browserPermissions = process.argv.includes('--browser-permissions-only');
const childMode = process.argv.includes('--child-resident') ? 'resident' : process.argv.includes('--child-legacy') ? 'legacy' : undefined;
const permissionsOnly = childMode || browserPermissions || process.argv.includes('--local-permissions-only');
const handoffOnly = process.argv.includes('--handoff-only');
assert.ok(!permissionsOnly || !handoffOnly);
const html = `<!doctype html><title>Playwright preview fixture</title><body style="margin:0">
    <canvas width="160" height="160"></canvas>
    <form><label>Name <input required></label><label>Private code <input autocomplete="one-time-code"></label>
    <button disabled>Apply example</button></form>
    <p>Untouched</p><output></output><script type="module">
    import { marker } from './marker.js';
    const output = document.querySelector('output');
    output.textContent = marker;
    import.meta.hot.accept('./marker.js', next => { output.textContent = next.marker; });
    const canvas = document.querySelector('canvas');
    const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true });
    gl.clearColor(.1, .65, .25, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, 20, 20);
    let frames = 0;
    function draw(time) {
      gl.clearColor(.1, (Math.sin(time / 80) + 1) / 2, .25, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      canvas.dataset.frames = String(++frames);
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
    document.querySelector('form').onsubmit = event => {
      event.preventDefault();
      document.querySelector('p').textContent = 'Applied: ' + document.querySelector('input').value;
      console.error('fixture-console-message');
      console.warn('fixture-console-warning');
      console.info('fixture-console-info');
      void fetch('/pulse?fixture-secret=mcp-diagnostics');
    };
    </script>`;
const handoffHtml = `<!doctype html><title>Handoff fixture</title>
    <form method="post" action="/submit-handoff"><label>Name <input name="name" required></label>
    <label>Private code <input autocomplete="one-time-code"></label>
    <label>Choice <select name="choice"><option value="first">First</option><option value="second">Second</option></select></label>
    <button>Apply example</button></form>
    <p>Untouched</p><a href="/popup" target="_blank">Open popup</a><div style="height:2000px"></div>`;
let backend;
let frontend;
let app;
let afterStart;
let retriedInteraction = false;
let afterClick;
let afterShow;
let afterHiddenShow;
let afterReconnect;
let releaseBackgroundPage;
let afterBackgroundConnect;
let afterOwnedConnect;
let afterPublicConnect;
let resumeSharedFixture;
let resumeNavigatedFixture;
const resumeAttached = new Map();
let publicFixture;
let failure;
let page;
const providerSteps = [];
const resultByOperation = new Map();
const contentText = content => typeof content === 'string' ? content
  : content?.filter(part => part.type === 'text').map(part => part.text).join('') ?? '';
const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'pw-preview-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
  choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const listen = async server => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
};
const close = async server => {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
};
const waitFor = async (read, description) => {
  for (let i = 0; i < (childMode ? 1200 : 300); i++) {
    if (failure) throw failure;
    const output = await read();
    if (output) return output;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out: ${description}`);
};
const ref = (text, label) => {
  const line = text.split('\n').find(value => value.includes(label) && value.includes('[ref='));
  assert.ok(line, text);
  return /\[ref=((?:f\d+)?e\d+)\]/.exec(line)[1];
};
// Vite's file access checks must see the real path, not a Windows TEMP short-name alias.
const workspace = await realpath(await mkdtemp(join(tmpdir(), 'step-playwright-preview-')));
const profile = join(workspace, 'profile');
await mkdir(profile);
verification: try {
  const frontendRoot = join(workspace, 'frontend');
  const marker = join(frontendRoot, 'marker.js');
  let outsideHits = 0;
  const submissions = [];
  const ownedPortPath = join(workspace, 'owned-preview-port.txt');
  await mkdir(frontendRoot);
  await writeFile(join(frontendRoot, 'index.html'), html);
  await writeFile(marker, 'export const marker = "Initial Vite marker";\n');
  await writeFile(join(workspace, 'owned-preview.cjs'), `
    const { createServer } = require('node:http');
    const { writeFileSync } = require('node:fs');
    const server = createServer((_req, res) => res.end('<title>Owned preview fixture</title><h1>Started by this turn</h1>'));
    server.listen(0, '127.0.0.1', () => writeFileSync('owned-preview-port.txt', String(server.address().port)));
  `);
  frontend = await createViteServer({ configFile: false, root: frontendRoot, logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, preTransformRequests: false, allowedHosts: [handoffHost],
      // Avoid a libuv fs-event assertion on Windows runner temp paths. Vite still watches real edits.
      watch: { usePolling: process.platform === 'win32' },
    },
    plugins: [{ name: 'fixture-network-response', configureServer(server) {
      server.middlewares.use((request, _response, next) => {
        if (request.url === '/?background-connect' && !releaseBackgroundPage) releaseBackgroundPage = next;
        else next();
      });
      server.middlewares.use('/pulse', (_request, response) => { response.writeHead(418).end(); });
      server.middlewares.use('/same-redirect', (_request, response) => { response.writeHead(302, { location: '/?same-final' }).end(); });
      server.middlewares.use('/cross-redirect', (_request, response) => {
        const { port } = server.httpServer.address();
        response.writeHead(302, { location: `http://127.0.0.1:${port}/outside-handoff` }).end();
      });
      server.middlewares.use('/outside-handoff', (_request, response) => { outsideHits++; response.end('outside'); });
      server.middlewares.use('/submit-handoff', async (request, response) => {
        let data = '';
        for await (const chunk of request) data += chunk;
        submissions.push({ method: request.method, body: Object.fromEntries(new URLSearchParams(data)) });
        response.writeHead(303, { location: '/?submitted' }).end();
      });
      server.middlewares.use((request, response, next) => {
        if (request.headers.host?.split(':')[0] !== handoffHost || !request.headers.accept?.includes('text/html')) return next();
        response.writeHead(200, { 'content-type': 'text/html' }).end(request.url === '/?submitted'
          ? handoffHtml.replace('Untouched', 'Submitted') : handoffHtml);
      });
    } }],
  });
  await frontend.listen();
  const origin = `http://127.0.0.1:${frontend.httpServer.address().port}`;
  const handoffOrigin = origin.replace('127.0.0.1', handoffHost);
  const index = await fetch(origin, { headers: { Accept: 'text/html' } });
  assert.equal(index.status, 200, 'Vite must serve the isolated frontend index');
  assert.match(await index.text(), /<title>Playwright preview fixture<\/title>/);
  const padded = () => ({ childId: '', key: '', level: 'error', ref: '', text: '', url: '', values: [''] });
  const stoppedOperations = [
    ['start', () => ({ ...padded(), url: origin })],
    ['snapshot', padded],
    ['type', () => ({ ref: ref(resultByOperation.get('snapshot'), 'textbox "Name"'), text: 'Right sidebar' })],
    ['snapshot'],
    ['click', () => ({ ref: ref(resultByOperation.get('snapshot'), 'button "Apply example"') })],
    ['console'], ['console', () => ({ level: 'warning' })], ['screenshot', padded], ['network'],
    ['show'], ['show'], ['snapshot'], ['start', () => ({ url: origin })],
  ];
  const normalOperations = [['start', () => ({ url: origin })], ['snapshot']];
  const recoveryOperations = [['start', () => ({ url: origin })], ['snapshot'],
    ['type', () => ({ ref: ref(resultByOperation.get('recovery:snapshot'), 'textbox "Name"'), text: 'Recovered draft' })],
    ['press', () => ({ key: 'End' })], ['snapshot']];
  const deniedOperations = [['start', () => ({ url: origin })], ['start', () => ({ url: 'https://127.0.0.1/' })],
    ['snapshot', () => ({ ref: '', text: '', url: '', key: '', values: [''], level: 'error' })],
    ['type', () => ({ ref: ref(resultByOperation.get('denied:snapshot'), 'textbox "Name"'), text: 'Denied edit' })],
    ['press', () => ({ key: 'Enter' })], ['snapshot']];
  const backgroundOperations = [['start', () => ({ url: `${origin}/?background-connect` })]];
  let ownedOrigin;
  const ownedOperations = [['command'], ['start', () => ({ ...padded(), url: ownedOrigin })], ['snapshot', padded], ['start', () => ({ url: ownedOrigin })]];
  const unrelatedOperations = [['start', () => ({ url: origin })], ['snapshot'],
    ['type', () => ({ ref: ref(resultByOperation.get('unrelated:snapshot'), 'textbox "Name"'), text: 'Full access edit' })], ['snapshot']];
  const publicDeniedOperations = [['start', () => ({ url: publicHome })], ['snapshot'], ['press', () => ({ key: 'Enter' })]];
  const publicOperations = browserPermissions ? [
    ['start', () => ({ url: publicHome })], ['navigate', () => ({ url: outsideSite })],
    ['stop'], ['start', () => ({ url: outsideSite })], ['snapshot'],
  ] : [['start', () => ({ url: publicHome })], ['snapshot'],
    ['type', () => ({ ref: ref(resultByOperation.get('public:snapshot:2'), 'textbox "Search"'), text: 'browser fixture' })],
    ['press', () => ({ key: 'Enter' })], ['snapshot'], ['navigate', () => ({ url: outsideSite })],
    ['click', () => ({ ref: ref(resultByOperation.get('public:snapshot:5'), 'Open profile') })],
    ['snapshot'], ['stop'], ['start', () => ({ url: outsideSite })]];
  const shared = mode => [['attach'], ['snapshot'],
    ['type', () => ({ ref: ref(resultByOperation.get(`${mode}:snapshot`), 'textbox "Name"'), text: 'Agent draft' })],
    ['type', () => ({ ref: ref(resultByOperation.get(`${mode}:snapshot`), 'textbox "Private code"'), text: 'not allowed' })],
    ['press', () => ({ key: 'Enter' })], ['navigate', () => ({ url: origin })], ['stop'],
    ['start', () => ({ url: origin })]];
  const staleOperations = [['attach'], ['start', () => ({ url: origin })]];
  const fill = (mode, text) => ['type', () => ({ ref: ref(resultByOperation.get(`${mode}:snapshot`), 'textbox "Name"'), text })];
  const handoffClick = (mode, name) => ['click', () => ({ ref: ref(resultByOperation.get(`${mode}:snapshot`), name) })];
  const deniedAfterAttach = mode => [['attach'], ['snapshot'], fill(mode, 'Stale mutation')];
  const signedInOperations = [['start', () => ({ url: publicHome })], ['snapshot'],
    ['type', () => ({ ref: ref(resultByOperation.get('signedIn:snapshot'), 'textbox "Search"'), text: 'not allowed' })],
    ['navigate', () => ({ url: publicHome })]];
  const liveUrl = process.env.DESKTOP_VERIFY_PLAYWRIGHT_BILIBILI === '1'
    ? `https://search.bilibili.com/upuser?keyword=${encodeURIComponent('\u67d2\u62fe\u5146\u5b57\u8282')}` : undefined;
  const liveProfile = /space\.bilibili\.com\/506159361/;
  const liveOperations = [['start', () => ({ url: liveUrl })], ['snapshot'], ['snapshot'], ['snapshot']];
  const stages = { stopped: 0, normal: 0, denied: 0, recovery: 0, background: 0, owned: 0, unrelated: 0,
    publicDenied: 0, public: 0, live: 0, sharedRead: 0, sharedFollowup: 0,
    sharedIndependent: 0, sharedOnce: 0, afterDowngrade: 0, afterOnce: 0, stale: 0, navigated: 0, signedIn: 0,
    sharedFill: 0, sharedSubmit: 0, sharedWrong: 0, sharedUnshared: 0, sharedRevoked: 0, sharedDown: 0, sharedClosed: 0,
    sharedStopped: 0, sharedCross: 0, sharedRestart: 0 };
  const scenarios = { stopped: stoppedOperations, normal: normalOperations, denied: deniedOperations, recovery: recoveryOperations,
    background: backgroundOperations, owned: ownedOperations, unrelated: unrelatedOperations,
    publicDenied: publicDeniedOperations, public: publicOperations, live: liveOperations,
    sharedRead: shared('sharedRead'), sharedFollowup: [['attach'], ['snapshot']],
    sharedIndependent: [['start', () => ({ url: origin })]], sharedOnce: shared('sharedOnce'), afterDowngrade: [['attach']], afterOnce: [['attach']],
    sharedFill: [['attach'], ['snapshot'], fill('sharedFill', 'Owner submits'),
      ['select', () => ({ ref: ref(resultByOperation.get('sharedFill:snapshot'), 'combobox "Choice"'), values: ['second'] })], ['snapshot']],
    sharedSubmit: [['attach'], ['snapshot'], fill('sharedSubmit', 'Agent submitted'), handoffClick('sharedSubmit', 'Apply example'), ['snapshot'],
      handoffClick('sharedSubmit', 'Open popup'), ['press', () => ({ key: 'PageDown' })],
      ['navigate', () => ({ url: `${handoffOrigin}/same-redirect` })], ['snapshot']],
    sharedWrong: [['attach'], ['press', () => ({ key: 'Enter' })]],
    sharedUnshared: [['attach'], ['press', () => ({ key: 'Enter' })]],
    sharedRestart: [['attach']],
    sharedRevoked: deniedAfterAttach('sharedRevoked'), sharedDown: deniedAfterAttach('sharedDown'),
    sharedClosed: deniedAfterAttach('sharedClosed'), sharedStopped: deniedAfterAttach('sharedStopped'),
    sharedCross: [['attach'], ['navigate', () => ({ url: origin })],
      ['navigate', () => ({ url: `${handoffOrigin}/cross-redirect` })], ['snapshot']],
    stale: staleOperations,
    navigated: staleOperations, signedIn: signedInOperations };
  const pendingTools = new Map();
  const childSteps = new Map();
  let inspectedChild;
  let goalStep;
  backend = createServer(async (request, response) => {
    try {
      let data = '';
      for await (const body of request) data += body;
      const payload = JSON.parse(data);
      const playwright = payload.tools?.find(entry => entry.function.name === tool);
      if (childMode) {
        const task = payload.messages.filter(m => m.role === 'user').map(m => contentText(m.content)).join('\n');
        const id = task.match(/PREVIEW-CHECK-([ABCD])/)?.[1] ?? 'parent';
        const stage = childSteps.get(id) ?? 0;
        childSteps.set(id, stage + 1);
        const last = contentText(payload.messages.findLast(message => message.role === 'tool')?.content);
        providerSteps.push([id, stage, last.slice(0, 160)]);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const invoke = (name, args) => response.end(chunk({ tool_calls: [{ index: 0, id: `preview-${id}-${stage}`,
          type: 'function', function: { name, arguments: JSON.stringify(args) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
        const done = () => response.end(chunk({ role: 'assistant', content: `Verified preview ${id}.` }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
        if (id === 'parent') {
          assert.ok(playwright);
          if (!stage) return invoke('subagent', { tasks: ['A', 'B', 'C'].map(key =>
            ({ agent: key === 'C' ? 'explore' : 'general', task: `PREVIEW-CHECK-${key}` })), run_in_background: false });
          if (stage === 1) {
            for (const key of ['A', 'B', 'C']) assert.ok(last.includes(`Verified preview ${key}`));
            return invoke('subagent', { agent: 'general', task: 'PREVIEW-CHECK-D', run_in_background: true });
          }
          if (stage === 2) {
            await waitFor(() => childSteps.get('D') === 2, 'background preview');
            return invoke(tool, { operation: 'list_children', ...padded() });
          }
          if (stage === 3) {
            const ids = JSON.parse(last);
            assert.equal(ids.length, 1);
            inspectedChild = ids[0];
            return invoke(tool, { operation: 'snapshot', ...padded(), childId: inspectedChild });
          }
          if (stage === 4) {
            assert.match(last, /Apply example/);
            return invoke(tool, { operation: 'press', key: 'Enter', childId: inspectedChild });
          }
          if (stage === 5) assert.match(last, /read-only/);
          return done();
        }
        if (id === 'C') {
          assert.equal(playwright, undefined);
          return done();
        }
        assert.ok(playwright, `Missing child preview: ${payload.tools?.map(t => t.function.name)}`);
        for (const name of ['read_file', 'write_file']) assert.ok(payload.tools.some(t => t.function.name === name), name);
        assert.ok(!playwright.function.parameters.properties.childId);
        assert.match(JSON.stringify(payload.messages), /use desktop_playwright by default/);
        if (!stage) return invoke(tool, { operation: 'start', url: origin });
        if (stage === 1) {
          assert.match(last, /original preview tab/);
          if (id === 'D') {
            await waitFor(() => childSteps.get('parent') >= 6, 'parent inspection');
            return done();
          }
          await waitFor(() => childSteps.get(id === 'A' ? 'B' : 'A') >= 2, 'parallel child connections');
          return invoke(tool, { operation: 'snapshot' });
        }
        if (stage === 2) {
          assert.match(last, /Apply example/);
          return invoke(tool, { operation: 'type', ref: ref(last, 'Name'), text: `sample-${id}` });
        }
        if (stage === 3) return invoke(tool, { operation: 'snapshot' });
        if (stage === 4) {
          assert.match(last, new RegExp(`sample-${id}`));
          assert.doesNotMatch(last, new RegExp(`sample-${id === 'A' ? 'B' : 'A'}`));
          return invoke(tool, { operation: 'screenshot' });
        }
        assert.doesNotMatch(last, /error|failed|oversized|unavailable/i);
        return done();
      }
      assert.match(playwright?.function.description ?? '', /Default tool for local frontend verification/);
      const user = payload.messages.findLast(message => message.role === 'user' && (
        contentText(message.content).startsWith('Run browser scenario ')
        || [
          'Verify the local frontend with Playwright.',
          'Verify normal handoff after the next local frontend check.',
          'Verify a background connection in the browser.',
          'Verify that I can decline anonymous interaction.',
          'Verify denied approval in a later local turn.',
          'Verify the same-turn owned preview without confirmation.',
          'Try the unrelated local service in Full Access.',
          'Run the public browser fixture in the built-in browser.',
          'Run a live Bilibili search in the built-in browser.',
        ].includes(contentText(message.content))));
      const prompt = contentText(user?.content);
      const last = payload.messages.findLast(message => message.role === 'tool');
      if (goalStep !== undefined) {
        const index = goalStep++;
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        if (index % 3 !== 0 || index === 9) {
          assert.equal(last?.tool_call_id, `goal-preview-${index - 1}`);
          if (index % 3 === 1) assert.match(contentText(last.content), /original preview tab/);
          if (index % 3 === 2) assert.match(contentText(last.content), /Apply example/);
        }
        if (index === 5) return response.write(chunk({ role: 'assistant' })); // Pause mid-stream, then resume.
        // Return prose once without completing the Goal to exercise native auto-continuation.
        if (index === 2 || index === 9)
          return response.end(chunk({ role: 'assistant', content: `Goal preview pass ${index}.` }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
        assert.ok(index < 9);
        const operation = index % 3 === 0 ? { operation: 'start', url: origin } : { operation: 'snapshot' };
        const call = index === 8 ? { name: 'update_goal', arguments: '{"status":"complete"}' }
          : { name: tool, arguments: JSON.stringify(operation) };
        return response.end(chunk({ tool_calls: [{ index: 0, id: `goal-preview-${index}`, type: 'function', function: call }] })
          + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
      }
      // Context compaction can omit the latest user prompt from a tool continuation.
      const explicit = Object.keys(scenarios).find(key => prompt.includes(`browser scenario ${key}.`));
      const scenario = pendingTools.get(last?.tool_call_id) ?? explicit ?? (prompt.includes('normal handoff') ? 'normal'
        : prompt.includes('denied approval') ? 'denied' : prompt.includes('background connection') ? 'background'
          : prompt.includes('same-turn owned preview') ? 'owned' : prompt.includes('unrelated local service') ? 'unrelated'
            : prompt.includes('decline anonymous interaction') ? 'publicDenied'
              : prompt.includes('public browser fixture') ? 'public' : prompt.includes('live Bilibili search') ? 'live' : 'stopped');
      const operations = scenarios[scenario];
      const stage = stages[scenario];
      if (scenario === 'recovery' && stage === 3 && !retriedInteraction) {
        retriedInteraction = true;
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        return response.end(chunk({ role: 'assistant', content: '' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
      }
      if (stage === 0) {
        const system = payload.messages.filter(message => ['system', 'developer'].includes(message.role))
          .map(message => contentText(message.content)).join('\n');
        assert.match(system, /use desktop_playwright in the current conversation by default/);
        assert.match(system, /Do not work around that outcome by launching a headed browser/);
        if (['sharedFollowup', 'sharedIndependent', 'stale', 'navigated', 'sharedFill', 'sharedSubmit', 'sharedRevoked', 'sharedDown',
          'sharedClosed', 'sharedStopped', 'sharedCross'].includes(scenario))
          assert.match(system, /kept an existing browser tab shared \(Full Access tab control\)/);
        if (['sharedRead', 'sharedOnce'].includes(scenario)) assert.match(system, /shared an existing browser tab for this turn \(view only\)/);
        if (['afterDowngrade', 'afterOnce', 'sharedWrong', 'sharedUnshared', 'sharedRestart'].includes(scenario))
          assert.doesNotMatch(system, /(?:kept|shared) an existing browser tab/);
        assert.match(system, /If the user says they will submit, fill and verify, then stop without submitting/);
      }
      providerSteps.push([scenario, stage, last?.tool_call_id]);
      if (scenario === 'stopped' && stage === 9) {
        for (const [index, label] of [[6, 'warnings'], [7, 'screenshot'], [8, 'network']]) {
          const id = `pw-call-stopped-${index}`;
          const result = payload.messages.find(message => message.role === 'tool' && message.tool_call_id === id);
          assert.ok(result, `missing result for parallel browser operation ${label}`);
          resultByOperation.set(label, contentText(result.content));
          pendingTools.delete(id);
        }
      } else if (stage > 0) {
        if (last?.tool_call_id !== `pw-call-${scenario}-${stage - 1}`) {
          const fixtureId = value => typeof value === 'string' && /^pw-call-[A-Za-z]+-\d+$/.test(value)
            ? value.slice(0, 80) : undefined;
          console.error('Fixture tool sequence mismatch:', JSON.stringify({
            scenario, stage, requestBytes: Buffer.byteLength(data), messageCount: payload.messages.length,
            pending: [...pendingTools.keys()].map(fixtureId).filter(Boolean).slice(-20),
            messages: payload.messages.slice(-30).map(message => ({
              role: ['system', 'developer', 'user', 'assistant', 'tool'].includes(message.role) ? message.role : 'other',
              result: fixtureId(message.tool_call_id),
              calls: (Array.isArray(message.tool_calls) ? message.tool_calls : [])
                .map(call => fixtureId(call.id)).filter(Boolean).slice(0, 10),
            })),
          }));
        }
        assert.equal(last?.tool_call_id, `pw-call-${scenario}-${stage - 1}`, 'expected the matching runtime tool result');
        pendingTools.delete(last.tool_call_id);
        const [operation] = operations[stage - 1];
        resultByOperation.set(scenario === 'denied' && stage === 2 ? 'invalid:start'
          : scenario === 'owned' && stage === 4 ? 'owned:reconnect'
            : scenario === 'public' ? `public:${operation}:${stage}`
            : scenario.startsWith('shared') && ['type', 'navigate'].includes(operation) ? `${scenario}:${operation}:${stage}`
            : `${scenario === 'stopped' ? '' : `${scenario}:`}${operation}`, contentText(last.content));
        if (scenario === 'owned' && stage === 1) {
          const port = await waitFor(() => readFile(ownedPortPath, 'utf8').catch(() => ''), 'owned dev server ready');
          ownedOrigin = `http://127.0.0.1:${port}`;
        }
      }
      const complete = () => response.end(chunk({ role: 'assistant', content: `Fixture ${scenario} verification finished.` })
        + chunk({}, 'stop') + 'data: [DONE]\n\n');
      const send = () => {
        if (stage === operations.length || scenario === 'live' && stage > 1 && liveProfile.test(contentText(last?.content))) {
          complete(); return;
        }
        const count = scenario === 'stopped' && stage === 6 ? 3 : 1;
        const calls = operations.slice(stage, stage + count).map(([operation, args], index) => {
          const id = `pw-call-${scenario}-${stage + index}`;
          pendingTools.set(id, scenario);
          const call = operation === 'command'
            ? { name: 'run_command', arguments: JSON.stringify({ command: 'node owned-preview.cjs', run_in_background: true }) }
            : { name: tool, arguments: JSON.stringify({ operation, ...args?.() }) };
          return { index, id, type: 'function', function: call };
        });
        stages[scenario] += count;
        response.end(chunk({ tool_calls: calls }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
      };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (scenario === 'stopped' && stage === 1) { response.write(chunk({ role: 'assistant' })); afterStart = send; }
      else if (scenario === 'stopped' && stage === 5) { response.write(chunk({ role: 'assistant' })); afterClick = send; }
      else if (scenario === 'stopped' && stage === 10) { response.write(chunk({ role: 'assistant' })); afterShow = send; }
      else if (scenario === 'stopped' && stage === 11) { response.write(chunk({ role: 'assistant' })); afterHiddenShow = send; }
      else if (scenario === 'stopped' && stage === stoppedOperations.length) {
        response.write(chunk({ role: 'assistant' })); afterReconnect = send;
      } else if (scenario === 'background' && stage === 1) {
        response.write(chunk({ role: 'assistant' })); afterBackgroundConnect = send;
      } else if (scenario === 'owned' && stage === 2) {
        response.write(chunk({ role: 'assistant' })); afterOwnedConnect = send;
      } else if (scenario === 'public' && stage === 1) {
        response.write(chunk({ role: 'assistant' })); afterPublicConnect = send;
      } else if (scenario === 'stale' && stage === 0) {
        response.write(chunk({ role: 'assistant' })); resumeSharedFixture = send;
      } else if (scenario === 'navigated' && stage === 0) {
        response.write(chunk({ role: 'assistant' })); resumeNavigatedFixture = send;
      } else if ((['sharedRevoked', 'sharedDown', 'sharedClosed', 'sharedStopped'].includes(scenario) && stage === 2)
        || (scenario === 'sharedSubmit' && stage === 7)) {
        response.write(chunk({ role: 'assistant' })); resumeAttached.set(scenario, send);
      } else if (scenario === 'live' && stage > 1) setTimeout(send, 650);
      else send();
    } catch (error) { failure = error; response.destroy(); }
  });
  const model = await listen(backend);
  const desktop = resolve('.');
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  if (!executablePath) await prepareAgentPreviewFixture(workspace);
  const root = join(profile, 'step-runtime');
  await mkdir(join(root, 'sessions'), { recursive: true });
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', workspaces: [] }));
  if (childMode) await writeFile(join(profile, 'runtime-execution.json'), JSON.stringify({ mode: childMode }));
  await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  // Keep the long browser history and native tool results in context; this fixture does not model compaction.
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl: `${model}/v1`, api: 'openai-completions',
    apiKey: 'local-test-only', models: [{ id: 'fixture', name: 'Fixture', contextWindow: 100000, maxTokens: 2048 }] } } }));
  for (const id of ['playwright-a', 'playwright-b']) {
    const timestamp = new Date().toISOString();
    await writeFile(join(root, 'sessions', `${id}.jsonl`), [
      { type: 'session', version: 3, id, cwd: workspace, timestamp },
      { type: 'message', id: 'seed', parentId: null, timestamp,
        message: { role: 'user', content: [{ type: 'text', text: id }], timestamp: Date.parse(timestamp) } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
  }
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
  if (childMode) {
    for (const key of Object.keys(env))
      if (!/^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles(?:\(x86\))?|programw6432|processor_architecture|processor_architew6432|DESKTOP_TEST_USER_DATA|DESKTOP_TEST_NO_FOCUS)$/i.test(key)) delete env[key];
    const home = join(profile, 'home');
    Object.assign(env, { HOME: home, DESKTOP_ACCEPTANCE_MODE: 'background',
      DESKTOP_STEPPAGE_BUNDLE: join(profile, 'no-personal-steppage.mjs'),
      HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1',
      APPDATA: join(home, 'AppData/Roaming'), LOCALAPPDATA: join(home, 'AppData/Local'),
      TEMP: join(profile, 'temp'), TMP: join(profile, 'temp') });
    for (const dir of [env.APPDATA, env.LOCALAPPDATA, env.TEMP]) await mkdir(dir, { recursive: true });
  }
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.DESKTOP_EXPERIMENTAL_PLAYWRIGHT_PREVIEW;
  const launch = () => launchDesktopAcceptance(_electron, { ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : [desktop]), ...(permissionsOnly ? [] : [`--host-resolver-rules=MAP ${handoffHost} 127.0.0.1`])],
    cwd: workspace, env, timeout: 60_000 });
  app = await launch();
  if (executablePath) assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  await app.evaluate(({ BrowserWindow, app }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const focus = [];
    globalThis.previewFixtureFocus = focus;
    app.on('browser-window-focus', () => focus.push('focus'));
    app.on('browser-window-created', () => focus.push('new window'));
    for (const method of ['focus', 'show', 'moveTop']) {
      const original = window[method].bind(window);
      window[method] = (...args) => { focus.push(method); return original(...args); };
    }
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') {
      window.setOpacity(0);
      window.setIgnoreMouseEvents(true);
      window.showInactive();
    }
    window.setSize(1500, 960);
  });
  await page.getByText('Step Code connected', { exact: true }).waitFor({ state: 'attached', timeout: 60_000 });
  await page.evaluate(() => {
    window.previewFixture = { confirmations: [], publicConfirmations: [], uiRequestCount: 0, images: [], reveals: [], recoveries: 0 };
    window.desktop.onBrowserEvent(event => {
      if (event.type === 'open-preview') window.previewFixture.reveals.push(event.owner);
    });
    window.desktop.onEvent(event => {
      if (event.desktopRecoveryContinuation) window.previewFixture.recoveries++;
      if (event.type === 'extension_ui_request' && ['select', 'confirm', 'input', 'editor'].includes(event.method))
        window.previewFixture.uiRequestCount++;
      if (event.type === 'extension_ui_request' && event.title === 'Allow Playwright to test this local preview?')
        window.previewFixture.confirmations.push(event);
      if (event.type === 'extension_ui_request' && event.title === 'Allow the agent to browse this site?')
        window.previewFixture.publicConfirmations.push(event);
      if (event.type === 'tool_execution_end' && event.toolName === 'desktop_playwright')
        window.previewFixture.images.push(...event.result?.content?.filter(item => item.type === 'image') ?? []);
    });
  });
  const select = async id => {
    await page.locator(`[data-reorder-kind="session"][data-reorder-id="${id}"]`).locator('button').first().click();
    await waitForBrowserFixtureSnapshot(page, value => value.owner === `session:${id}`, id);
    await page.waitForFunction(() => !document.querySelector('.composer-wrap.session-navigation-pending'));
  };
  await select('playwright-a');
  const input = page.locator('.composer > .composer-input');
  const permission = preset => page.evaluate(async preset => {
    const { runtimeId } = await window.desktop.snapshot();
    return window.desktop.command('set_permission_preset', { preset }, runtimeId);
  }, preset);
  const fullAccess = async () => {
    const enabling = permission('full-access');
    const confirm = page.getByRole('dialog', { name: 'Enable full access?', exact: true })
      .getByRole('button', { name: 'Enable for this session', exact: true });
    if (await Promise.race([enabling.then(() => false), confirm.waitFor().then(() => true)])) await confirm.click();
    await enabling;
  };
  const approval = page.getByRole('dialog', { name: 'Allow Playwright to test this local preview?', exact: true });
  const stop = page.getByRole('button', { name: 'Stop Playwright testing', exact: true });
  const panel = page.getByRole('complementary', { name: 'Browser', exact: true });
  const rail = page.locator('button[aria-controls="browser-panel"]');
  const activity = panel.locator('.browser-tab-activity');
  let verifyGoalPreview;
  if (childMode) {
    assert.equal((await page.evaluate(() => window.desktop.snapshot())).runtimeExecution.active, childMode);
    await fullAccess();
    const prompt = 'Use parallel subagents to verify the local frontend.';
    await input.fill(prompt);
    await submitSessionFixture(page, async () => {
      // Runtime readiness can precede the editor's committed draft after session selection.
      await page.waitForFunction(text => document.querySelector('.composer > .composer-input')?.value === text
        && document.querySelector('.composer-action-button[data-action="send"]')?.disabled === false, prompt);
      await input.press('Enter');
    });
    await page.locator('.messages').getByText(prompt, { exact: true }).first().waitFor({ state: 'attached' });
    assert.equal((await page.evaluate(() => window.desktop.snapshot())).state.sessionId, 'playwright-a');
    await waitFor(() => failure || childSteps.get('parent') >= 6, 'parallel preview results');
    if (failure) throw failure;
    await page.getByText('Verified preview parent.', { exact: true }).first().waitFor();
    // The final message can render before agent_end releases the background child's tab.
    await waitFor(() => page.evaluate(async () => (await window.desktop.browserList()).tabs.every(tab => !tab.testing)),
      'parallel child preview release');
    const tabs = (await page.evaluate(() => window.desktop.browserList())).tabs;
    assert.equal(tabs.filter(tab => tab.url.startsWith(origin)).length, 3);
    assert.ok(tabs.every(tab => !tab.testing));
    assert.deepEqual(await app.evaluate(() => globalThis.previewFixtureFocus), []);
    console.log(`Closing parallel preview fixture: ${childMode}`);
    break verification;
  }
  if (!handoffOnly) {
  const reveals = () => page.evaluate(() => window.previewFixture.reveals);
  const publicApproval = page.getByRole('dialog', { name: 'Allow interaction with this anonymous page?', exact: true });
  const publicConfirmations = () => page.evaluate(() => window.previewFixture.publicConfirmations.length);
  if (permissionsOnly) {
    await verifyDenial();
    await permission('approve-for-me');
    await input.fill('Run browser scenario recovery.');
    await submitSessionFixture(page, () => input.press('Enter'));
    await approval.waitFor();
    assert.equal(stages.recovery, 3);
    await approval.getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.getByText('Fixture recovery verification finished.', { exact: true }).waitFor();
    assert.match(resultByOperation.get('recovery:snapshot'), /Recovered draft/);
    assert.doesNotMatch(resultByOperation.get('recovery:press'), /not approved|unavailable|failed|expired|requires an active/i);
    assert.equal(await page.evaluate(() => window.previewFixture.recoveries), 1);
    assert.equal(await page.evaluate(() => window.previewFixture.confirmations.length), 2);
    assert.deepEqual(await reveals(), ['session:playwright-a', 'session:playwright-a']);
  } else {
  await input.fill('Verify the local frontend with Playwright.');
  await submitSessionFixture(page, () => input.press('Enter'));
  const title = panel.getByRole('tab', { name: 'Playwright preview fixture', exact: true });
  const pulse = panel.locator('.browser-tab')
    .filter({ has: page.getByRole('tab', { name: 'Playwright preview fixture', exact: true }) }).locator('.matrix-pulse');
  const flow = activity.locator('.task-progress-current');
  const playingPixel = pulse.locator('.matrix-executing .matrix-pixel').first();
  await waitFor(() => afterStart, 'Playwright start acknowledged');
  assert.equal(await page.evaluate(() => window.previewFixture.confirmations.length), 0);
  assert.match(resultByOperation.get('start'), /original preview tab/);
  const nativeTab = () => app.evaluate(({ BrowserWindow }, url) =>
    BrowserWindow.getAllWindows().flatMap(window => window.contentView.children).filter(view => view.webContents?.getURL() === url)
      .map(view => ({ id: view.webContents.id, visible: view.getVisible(), bounds: view.getBounds(),
        attached: view.webContents.debugger.isAttached(), throttled: view.webContents.getBackgroundThrottling() })), `${origin}/`);
  const pageState = id => app.evaluate(({ BrowserWindow }, id) => {
    const view = BrowserWindow.getAllWindows().flatMap(window => window.contentView.children).find(view => view.webContents?.id === id);
    return view.webContents.executeJavaScript(`({
      applied: document.querySelector('p').textContent,
      marker: document.querySelector('output').textContent,
    })`);
  }, id);
  const webglFrames = id => app.evaluate(({ BrowserWindow }, id) => {
    const view = BrowserWindow.getAllWindows().flatMap(window => window.contentView.children).find(view => view.webContents?.id === id);
    return view.webContents.executeJavaScript("Number(document.querySelector('canvas').dataset.frames)");
  }, id);
  await stop.waitFor();
  await page.waitForFunction(() => !document.querySelector('.browser-panel').getAnimations().some(item => item.playState === 'running'));
  const original = await waitFor(async () => {
    const [tab] = await nativeTab();
    return tab?.visible && tab.bounds.width > 0 ? tab : undefined;
  }, 'auto-revealed native guest');
  assert.ok(original, 'expected a native preview guest before control approval');
  assert.equal(original.attached, true);
  assert.equal(original.throttled, false);
  assert.deepEqual(await reveals(), ['session:playwright-a']);
  assert.equal(await title.getAttribute('aria-description'), 'Playwright connected');
  assert.equal(await title.getAttribute('aria-selected'), 'true');
  assert.equal(await pulse.count(), 0);
  await activity.waitFor();
  assert.deepEqual(await flow.evaluate(element => {
    const { width, height, bottom } = element.getBoundingClientRect();
    const tab = element.closest('.browser-tab').getBoundingClientRect();
    return { fillsUnderline: width === tab.width && height === 2 && bottom === tab.bottom,
      animation: getComputedStyle(element).animationName };
  }), { fillsUnderline: true, animation: 'task-progress-flow' }, 'the full-width line animates while the connected tab is idle');
  if (process.env.DESKTOP_TAB_ACTIVITY_SCREENSHOT)
    await panel.locator('.browser-tabs').screenshot({ path: process.env.DESKTOP_TAB_ACTIVITY_SCREENSHOT });
  const colored = await title.locator('.browser-tab-title').evaluate(element => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--primary)';
    document.body.append(probe);
    const matches = getComputedStyle(probe).color === getComputedStyle(element).color;
    probe.remove();
    return matches;
  });
  assert.ok(colored, 'the connected title must use the theme accent');
  const idleWidth = (await title.boundingBox()).width;
  afterStart();
  await approval.waitFor();
  assert.match(resultByOperation.get('snapshot'), /Apply example/);
  assert.equal(stages.stopped, 3, 'first interaction, not start or snapshot, requires approval');
  await approval.getByRole('button', { name: 'Confirm', exact: true }).click();
  await waitFor(() => stages.stopped === 5, 'fixture requests the held click');
  await pulse.waitFor();
  assert.equal(await activity.count(), 1);
  assert.equal(await title.getAttribute('aria-description'), 'Agent is using this tab');
  assert.equal((await title.boundingBox()).width, idleWidth, 'the activity icon must not resize the tab');
  assert.equal(await playingPixel.evaluate(el => getComputedStyle(el).animationName), 'matrix-clockwise');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await playingPixel.evaluate(el => getComputedStyle(el).animationName), 'none');
  assert.equal(await flow.evaluate(el => getComputedStyle(el).animationName), 'none');
  assert.notEqual(await activity.locator('.task-progress-fill').evaluate(el => getComputedStyle(el).backgroundImage), 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await select('playwright-b');
  assert.equal((await nativeTab())[0].visible, false);
  const frames = await webglFrames(original.id);
  await waitFor(async () => (await webglFrames(original.id)) >= frames + 3, 'WebGL frames advance while the guest is hidden');
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows().flatMap(window => window.contentView.children)
    .find(view => view.webContents?.id === id).webContents.executeJavaScript("document.querySelector('button').disabled = false"), original.id);
  await waitFor(() => afterClick, 'hidden test form submitted');
  await pulse.waitFor({ state: 'hidden' });
  assert.equal((await pageState(original.id)).applied, 'Applied: Right sidebar');
  afterClick();
  await waitFor(() => afterShow, 'background Playwright operations and show completed');
  assert.match(resultByOperation.get('console'), /fixture-console-message/);
  assert.doesNotMatch(resultByOperation.get('console'), /fixture-console-warning/);
  assert.match(resultByOperation.get('warnings'), /fixture-console-warning/);
  assert.match(resultByOperation.get('warnings'), /fixture-console-message/);
  assert.doesNotMatch(resultByOperation.get('warnings'), /fixture-console-info/);
  assert.match(resultByOperation.get('network'), /GET \/pulse \[418\]/);
  assert.doesNotMatch(resultByOperation.get('network'), /fixture-secret/);
  const shots = await page.evaluate(() => window.previewFixture.images);
  assert.equal(shots.length, 1, 'screenshot must go through the real Step Code tool result');
  const pixel = await app.evaluate(({ nativeImage }, data) => {
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
    return { size: image.getSize(), bgra: [...image.crop({ x: 30, y: 30, width: 1, height: 1 }).toBitmap()] };
  }, shots[0].data);
  assert.deepEqual(pixel.size, { width: original.bounds.width, height: original.bounds.height });
  assert.equal(pixel.bgra[3], 255, 'the captured WebGL pixel must be opaque');
  // Graphics backends may quantize the same floating-point clear color one byte apart.
  assert.ok([64, 166, 25].every((expected, index) => Math.abs(pixel.bgra[index] - expected) <= 1),
    `Expected the WebGL clear color, got BGRA ${pixel.bgra}`);
  assert.deepEqual(await page.evaluate(async () => (await window.desktop.browserList()).tabs), []);
  assert.equal(await panel.count(), 0);
  assert.deepEqual(await reveals(), ['session:playwright-a'], 'background Show must not steal the panel');
  assert.equal((await nativeTab())[0].visible, false);
  assert.deepEqual(await pageState(original.id), { applied: 'Applied: Right sidebar', marker: 'Initial Vite marker' });
  await writeFile(marker, 'export const marker = "Hot updated in the background";\n');
  for (let i = 0; i < 120; i++) {
    if ((await pageState(original.id)).marker === 'Hot updated in the background') break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.deepEqual(await pageState(original.id), { applied: 'Applied: Right sidebar', marker: 'Hot updated in the background' });
  await select('playwright-a');
  await stop.waitFor();
  await activity.waitFor();
  assert.equal(await pulse.count(), 0, 'the idle icon is restored before the turn-level line ends');
  await panel.getByRole('button', { name: 'Close browser panel' }).click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal((await nativeTab())[0].attached, true, 'hiding the panel must not stop Playwright');
  afterShow();
  await waitFor(() => afterHiddenShow, 'legacy Show after manual close');
  assert.equal(await rail.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(await reveals(), ['session:playwright-a'], 'legacy Show must respect manual closure');
  await rail.click();
  await stop.click();
  await stop.waitFor({ state: 'hidden' });
  await activity.waitFor({ state: 'detached' });
  assert.equal(await title.getAttribute('aria-description'), null, 'stopping returns the tab to ordinary chrome');
  assert.equal(await title.getAttribute('aria-selected'), 'true');
  await settleLayout(panel);
  const [retained] = await nativeTab();
  assert.equal(retained.id, original.id);
  assert.equal(retained.attached, false);
  assert.equal(retained.throttled, true);
  assert.equal(retained.visible, true);
  assert.ok(retained.bounds.width > 0);
  assert.deepEqual(await pageState(original.id), { applied: 'Applied: Right sidebar', marker: 'Hot updated in the background' });
  await panel.getByRole('button', { name: 'Close browser panel' }).click();
  afterHiddenShow();
  await approval.getByRole('button', { name: 'Confirm', exact: true }).click();
  await waitFor(() => afterReconnect, 'same-turn reconnection acknowledged');
  assert.match(resultByOperation.get('start'), /connected to the original preview tab/);
  assert.equal(await rail.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(await reveals(), ['session:playwright-a'], 'reconnecting in the same turn must not reveal twice');
  assert.equal((await nativeTab())[0].id, original.id);
  assert.equal((await nativeTab())[0].attached, true);
  afterReconnect();
  await page.getByText('Fixture stopped verification finished.', { exact: true }).waitFor();
  assert.match(resultByOperation.get('snapshot'), /No approved Playwright preview/);
  assert.equal(await page.evaluate(() => window.previewFixture.confirmations.length), 2);
  await input.fill('Verify normal handoff after the next local frontend check.');
  await submitSessionFixture(page, () => input.press('Enter'));
  await page.getByText('Fixture normal verification finished.', { exact: true }).waitFor();
  await stop.waitFor({ state: 'hidden' });
  await activity.waitFor({ state: 'detached' });
  assert.match(resultByOperation.get('normal:start'), /original preview tab/);
  assert.match(resultByOperation.get('normal:snapshot'), /Applied: Right sidebar/);
  assert.match(resultByOperation.get('normal:snapshot'), /Hot updated in the background/);
  assert.equal(await page.evaluate(() => window.previewFixture.confirmations.length), 2);
  assert.deepEqual(await reveals(), ['session:playwright-a', 'session:playwright-a'], 'the next turn can reveal without control');
  await panel.waitFor();
  await settleLayout(panel);
  assert.deepEqual(await nativeTab(), [retained]);
  await verifyDenial();
  assert.equal(await page.evaluate(() => window.previewFixture.confirmations.length), 3);
  assert.equal((await reveals()).length, 3, 'the read-only connection reveals once, before denial');
  await settleLayout(panel);
  assert.deepEqual(await nativeTab(), [retained]);

  await panel.getByRole('button', { name: 'Close browser panel' }).click();
  await input.fill('Verify a background connection in the browser.');
  await submitSessionFixture(page, () => input.press('Enter'));
  await waitFor(() => releaseBackgroundPage, 'held local page loading');
  assert.equal(await rail.getAttribute('aria-pressed'), 'false', 'loading has not yet made a connection');
  await select('playwright-b');
  releaseBackgroundPage();
  await waitFor(() => afterBackgroundConnect, 'connection made while viewing B');
  assert.equal(await rail.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(await page.evaluate(async () => (await window.desktop.browserList()).tabs), []);
  await select('playwright-a');
  await stop.waitFor();
  assert.match(await panel.getByRole('textbox', { name: 'Web address' }).inputValue(), /background-connect/);
  assert.deepEqual(await reveals(), Array(4).fill('session:playwright-a'));
  afterBackgroundConnect();
  await page.getByText('Fixture background verification finished.', { exact: true }).waitFor();
  await stop.waitFor({ state: 'hidden' });
  }
  async function verifyDenial() {
    const before = await page.evaluate(() => window.previewFixture.confirmations.length);
    await input.fill('Verify denied approval in a later local turn.');
    await submitSessionFixture(page, () => input.press('Enter'));
    await approval.waitFor();
    assert.equal(stages.denied, 4);
    assert.match(resultByOperation.get('denied:snapshot'), /Apply example/);
    await approval.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByText('Fixture denied verification finished.', { exact: true }).waitFor();
    assert.match(resultByOperation.get('denied:type'), /not approved/);
    assert.match(resultByOperation.get('denied:press'), /not approved/);
    assert.doesNotMatch(resultByOperation.get('denied:snapshot'), /Denied edit/);
    assert.match(resultByOperation.get('denied:snapshot'), /Apply example/);
    assert.equal(await page.evaluate(() => window.previewFixture.confirmations.length), before + 1);
    assert.match(resultByOperation.get('invalid:start'), /loopback|localhost|local HTTP/i);
  }
  const totalConfirmations = () => page.evaluate(() => window.previewFixture.confirmations.length);
  const beforeFullAccess = await totalConfirmations();
  await fullAccess();
  await input.fill('Verify the same-turn owned preview without confirmation.');
  await submitSessionFixture(page, () => input.press('Enter'));
  await Promise.race([
    waitFor(() => afterOwnedConnect, 'Full Access connection to its own dev server'),
    approval.waitFor().then(() => { throw new Error('Full Access prompted for the same-turn dev server'); }),
  ]);
  assert.match(resultByOperation.get('owned:start'), /original preview tab/);
  assert.equal(await totalConfirmations(), beforeFullAccess);
  await stop.click();
  afterOwnedConnect();
  await approval.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByText('Fixture owned verification finished.', { exact: true }).waitFor();
  assert.match(resultByOperation.get('owned:snapshot'), /No approved Playwright preview/);
  assert.match(resultByOperation.get('owned:reconnect'), /not approved/);
  assert.equal(await totalConfirmations(), beforeFullAccess + 1);
  await input.fill('Try the unrelated local service in Full Access.');
  await submitSessionFixture(page, () => input.press('Enter'));
  await page.getByText('Fixture unrelated verification finished.', { exact: true }).waitFor();
  assert.match(resultByOperation.get('unrelated:start'), /original preview tab/);
  assert.match(resultByOperation.get('unrelated:snapshot'), /Full access edit/);
  assert.equal(await totalConfirmations(), beforeFullAccess + 1);
  verifyGoalPreview = async () => {
    const previousTabs = await page.evaluate(async () => (await window.desktop.browserList()).tabs.map(tab => tab.id));
    const confirmations = await totalConfirmations();
    goalStep = 0;
    await page.evaluate(async () => {
      const { runtimeId } = await window.desktop.snapshot();
      await window.desktop.command('set_launch_mode', { mode: 'goal', enabled: true }, runtimeId);
      await window.desktop.command('prompt', { message: 'Check the local preview twice.' }, runtimeId);
    });
    await waitFor(() => goalStep === 6, 'two local Goal preview runs');
    const goalAction = action => page.evaluate(async action => {
      const { runtimeId } = await window.desktop.snapshot();
      await window.desktop.command('goal_action', { action }, runtimeId);
    }, action);
    await goalAction('pause');
    await page.waitForFunction(async () => (await window.desktop.snapshot()).launch.goal?.status === 'paused');
    await goalAction('resume');
    await waitFor(() => goalStep === 10, 'resumed Goal preview');
    await page.waitForFunction(async () => (await window.desktop.snapshot()).launch.goal?.status === 'complete');
    goalStep = undefined;
    const tabs = await page.evaluate(async () => (await window.desktop.browserList()).tabs);
    assert.equal(tabs.filter(tab => !previousTabs.includes(tab.id) && tab.url === `${origin}/`).length, 3);
    assert.equal(await totalConfirmations(), confirmations);
    console.log('Goal preview opened and read separate local tabs on first, continued and manually resumed turns.');
  };
  if (permissionsOnly && !browserPermissions) {
    await verifyGoalPreview();
    console.log('Local Playwright verification passed, including Full Access, existing services and user stop.');
    break verification;
  }
  await panel.getByRole('button', { name: 'Close browser panel' }).click();
  publicFixture = await publicBrowserFixture(profile);
  const profiles = () => page.evaluate(() => window.desktop.browserProfiles());
  assert.deepEqual(await profiles(), { sites: { personal: [], agent: [] }, presets: [] });
  await publicFixture.attach(app);
  await permission('ask');
  const beforePublicDenial = await page.evaluate(() => window.desktop.browserList());
  await input.fill('Verify that I can decline anonymous interaction.');
  await submitSessionFixture(page, () => input.press('Enter'));
  await publicApproval.waitFor();
  assert.match(resultByOperation.get('publicDenied:snapshot'), /Guest access/);
  await publicApproval.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByText('Fixture publicDenied verification finished.', { exact: true }).waitFor();
  assert.match(resultByOperation.get('publicDenied:press'), /not approved/);
  assert.equal(await publicConfirmations(), 0);
  const afterPublicDenial = await page.evaluate(() => window.desktop.browserList());
  assert.equal(afterPublicDenial.activeId, beforePublicDenial.activeId);
  const added = afterPublicDenial.tabs.filter(tab => !beforePublicDenial.tabs.some(old => old.id === tab.id));
  assert.equal(added.length, 1);
  await page.evaluate(({ id, context }) => window.desktop.browserClose(id, context),
    { id: added[0].id, context: afterPublicDenial.context });
  await fullAccess();
  const cookieRows = (await profiles()).sites.personal;
  assert.deepEqual(cookieRows.map(site => site.domain), ['example.com']);
  assert.equal(cookieRows[0].openOrigin, undefined, 'unvisited cookies do not create an openable URL');
  await assert.rejects(page.evaluate(async origin => {
    const { context } = await window.desktop.browserList();
    return window.desktop.browserProfileOpen('personal', { origin }, context);
  }, new URL(publicHome).origin), /No known address/);
  await input.fill('Run the public browser fixture in the built-in browser.');
  await submitSessionFixture(page, () => input.press('Enter'));
  await waitFor(() => afterPublicConnect, 'Full Access public browsing');
  assert.match(resultByOperation.get('public:start:1'), /isolated built-in tab/);
  assert.equal(await panel.count(), 0, 'public browsing must not open the panel');
  assert.equal(await publicConfirmations(), 0, 'Full Access must not prompt for the first public site');
  if (browserPermissions) {
    afterPublicConnect();
    await page.getByText('Fixture public verification finished.', { exact: true }).waitFor();
    assert.match(resultByOperation.get('public:navigate:2'), /outside the attached browser site/);
    assert.match(resultByOperation.get('public:start:4'), /isolated built-in tab/);
    assert.match(resultByOperation.get('public:snapshot:5'), /Guest access/);
    assert.equal(await publicConfirmations(), 0);
    assert.ok(publicFixture.requests.some(request => request.host === new URL(outsideSite).hostname));
    assert.ok(publicFixture.requests.every(request => request.method === 'GET' && !request.cookie && request.path !== '/private'));
    await verifyGoalPreview();
    console.log('Local and anonymous cross-site browser permissions passed.');
    break verification;
  }
  await rail.click();
  await activity.waitFor();
  assert.equal(await activity.locator('xpath=..').getByRole('tab').getAttribute('aria-selected'), 'false',
    'the line marks the Agent tab even when a different tab is selected');
  assert.equal(await panel.locator('.browser-tab.is-active .browser-tab-activity').count(), 0);
  await panel.getByRole('button', { name: 'Close browser panel' }).click();
  afterPublicConnect();
  await page.getByText('Fixture public verification finished.', { exact: true }).waitFor();
  assert.match(resultByOperation.get('public:snapshot:2'), /Public CDN loaded/);
  assert.match(resultByOperation.get('public:snapshot:5'), /Anonymous search result/);
  assert.match(resultByOperation.get('public:navigate:6'), /outside the attached browser site/);
  assert.match(resultByOperation.get('public:snapshot:8'), /Public profile opened/);
  assert.match(resultByOperation.get('public:start:10'), /isolated built-in tab/);
  assert.equal(await panel.count(), 0);
  assert.equal(await publicConfirmations(), 0);
  assert.deepEqual(await reveals(), Array(6).fill('session:playwright-a'));
  assert.ok(publicFixture.requests.some(request => request.path === '/asset.js'));
  assert.ok(publicFixture.requests.some(request => request.path === '/profile'));
  assert.ok(publicFixture.requests.some(request => request.host === new URL(outsideSite).hostname));
  assert.ok(publicFixture.requests.every(request => request.method === 'GET' && !request.cookie && request.path !== '/private'));
  const guest = await page.evaluate(async () =>
    (await window.desktop.browserList()).tabs.find(tab => tab.title === 'Public profile'));
  assert.ok(guest, 'the public guest remains available after the turn');
  const manual = await page.evaluate(async url => {
    const { context } = await window.desktop.browserList();
    return window.desktop.browserOpenLink(url, context);
  }, guest.url);
  assert.ok(manual.activeId && manual.activeId !== guest.id, 'manually opening the same URL must create a separate tab');
  assert.ok(manual.tabs.some(tab => tab.id === guest.id));
  await page.evaluate(({ activeId, context }) => window.desktop.browserClose(activeId, context), manual);
  }
  // Exercise the production settings, including native tab creation in a different partition.
  const runScenario = async (mode, wait = true, intent = '') => {
    const input = page.locator('.composer > .composer-input');
    await input.fill(`Run browser scenario ${mode}. ${intent}`.trim());
    await submitSessionFixture(page, () => page.getByRole('button', { name: 'Send', exact: true }).click());
    if (wait) await page.getByText(`Fixture ${mode} verification finished.`, { exact: true }).waitFor();
  };
  const profiles = () => page.evaluate(() => window.desktop.browserProfiles());
  if (!handoffOnly) {
  const { hostname: publicHost, origin: publicOrigin } = new URL(publicHome);
  const settings = page.locator('.sidebar-settings');
  const presetSection = page.locator('[data-settings-anchor="browser-presets"]');
  await settings.click();
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  await search.fill('Cookie');
  await search.press('Enter');
  await page.locator('[data-settings-anchor="browser-profiles"][data-settings-located]').waitFor();
  await presetSection.getByRole('button', { name: 'Add site preset', exact: true }).click();
  await presetSection.getByRole('textbox', { name: 'Site domain' }).fill(new URL(publicHome).hostname);
  await presetSection.getByRole('button', { name: 'Save', exact: true }).click();
  await presetSection.getByText('example.com', { exact: true }).waitFor();
  const settingsDialog = page.locator('.settings-dialog');
  await settingsDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await settingsDialog.waitFor({ state: 'hidden' });
  await runScenario('signedIn');
  assert.match(resultByOperation.get('signedIn:start'), /configured Agent profile/);
  assert.match(resultByOperation.get('signedIn:snapshot'), /Agent profile sign-in/);
  assert.match(resultByOperation.get('signedIn:snapshot'), /Public CDN loaded/);
  assert.match(resultByOperation.get('signedIn:type'), /does not allow/);
  assert.match(resultByOperation.get('signedIn:navigate'), /does not allow/);
  assert.ok(publicFixture.requests.some(request => request.cookie === 'agent_fixture=isolated'));
  assert.ok(publicFixture.requests.filter(request => request.path === '/asset.js').every(request => !request.cookie));
  assert.ok(publicFixture.requests.every(request => !request.cookie?.includes('manual_fixture')));
  assert.equal(await panel.count(), 0, 'signed-in browsing must not open the panel');
  assert.ok((await profiles()).sites.agent.some(site =>
    site.domain === 'example.com' && site.host === publicHost && site.openOrigin === publicOrigin));
  assert.doesNotMatch(JSON.stringify(await profiles()), /agent_fixture|manual_fixture|asset_fixture/);
  await settings.click();
  await page.getByRole('button', { name: 'Built-in browser', exact: true }).click();
  const agentProfile = page.locator('.bs-profile').filter({ hasText: 'Agent profile' });
  await agentProfile.locator('summary').click();
  const cookieOnly = agentProfile.getByRole('listitem').filter({ hasText: 'example.net' });
  await cookieOnly.getByText('Site data only', { exact: true }).waitFor();
  assert.equal(await cookieOnly.getByRole('button', { name: /^Open / }).count(), 0);
  await agentProfile.getByRole('button', { name: `Open ${publicHost}`, exact: true }).click();
  await panel.waitFor();
  await waitForBrowserFixtureSnapshot(page, snapshot => snapshot.tabs.some(tab =>
    tab.id === snapshot.activeId && tab.profile === 'agent' && tab.url === publicHome && !tab.loading && !tab.error),
  'opening the recorded subdomain in its profile');
  await settings.click();
  await page.getByRole('button', { name: 'Built-in browser', exact: true }).click();
  if (await agentProfile.locator('summary').getAttribute('aria-expanded') === 'false') await agentProfile.locator('summary').click();
  const clearSite = agentProfile.getByRole('button', { name: `Clear site data for ${publicHost}`, exact: true });
  await clearSite.click();
  await page.getByRole('dialog', { name: 'Clear site data?', exact: true })
    .getByText('This also affects other subdomains of example.com.', { exact: true }).waitFor();
  await page.getByRole('dialog', { name: 'Clear site data?', exact: true }).getByRole('button', { name: 'Clear data' }).click();
  await clearSite.waitFor({ state: 'hidden' });
  assert.deepEqual(await app.evaluate(async ({ session }, url) => {
    const list = partition => session.fromPartition(partition).cookies.get({ url }).then(cookies => cookies.map(cookie => cookie.name));
    return Promise.all([list('persist:desktop-browser'), list('persist:desktop-browser-agent')]);
  }, publicHome), [['manual_fixture'], []]);
  assert.ok((await profiles()).sites.agent.some(site => site.domain === 'example.net'), 'clearing one site leaves other domains intact');
  await agentProfile.getByRole('textbox', { name: 'Domain to open' }).fill(new URL(publicHome).hostname);
  await agentProfile.getByRole('button', { name: 'Open site', exact: true }).click();
  await panel.waitFor();
  const agentManual = await page.evaluate(() => window.desktop.browserList());
  assert.equal(agentManual.tabs.find(tab => tab.id === agentManual.activeId)?.profile, 'agent');
  await settingsDialog.waitFor({ state: 'hidden' });
  } else {
    await rail.click();
    await panel.waitFor();
    await fullAccess();
  }

  // Use a non-loopback HTTP URL so the localhost preview exception cannot mask a handoff regression.
  const existingUrl = `${handoffOrigin}/?user-draft`;
  const openManual = async url => page.evaluate(async url => {
    const { context } = await window.desktop.browserList();
    return window.desktop.browserOpenLink(url, context);
  }, url);
  const prefilled = await openManual(existingUrl);
  const findNative = () => app.evaluate(({ webContents }, url) => webContents.getAllWebContents()
    .find(view => view.getURL() === url && !view.isLoading())?.id, existingUrl);
  const samePage = await waitFor(findNative, 'original user tab');
  const setDraft = value => app.evaluate(({ webContents }, { id, value }) => webContents.fromId(id)
    .executeJavaScript(`document.querySelector('input').value = ${JSON.stringify(value)}; document.querySelector('input').value`), { id: samePage, value });
  const inspectDraft = () => app.evaluate(({ webContents }, id) => webContents.fromId(id)
    .executeJavaScript(`({name: document.querySelector('input').value, code: document.querySelectorAll('input')[1].value,
      state: document.querySelector('p').textContent})`), samePage);
  await setDraft('User draft');
  const other = await openManual(`${origin}/?other-tab`);
  await page.evaluate(({ activeId, context }) => window.desktop.browserSelect(activeId, context), prefilled);
  const share = async (mode = 'control') => {
    await app.evaluate(({ Menu }, mode) => {
      // Select the real menu action without opening a foreground OS menu.
      const popup = Menu.prototype.popup;
      Menu.prototype.popup = function (options) {
        Menu.prototype.popup = popup;
        const label = mode === 'control' ? 'Keep shared: Allow control of this tab' : 'Share next turn: View only';
        if (this.items.length !== 2 || this.items[0].label !== label || this.items[1].label !== 'Remove sharing')
          throw new Error('Unexpected shared-tab permission options');
        this.items[0].click();
        options.callback?.();
      };
    }, mode);
    await panel.getByRole('button', { name: 'Share tab with Agent' }).click();
    await panel.getByRole('button', { name: 'Remove sharing' }).waitFor();
  };
  await runScenario('sharedUnshared');
  assert.match(resultByOperation.get('sharedUnshared:attach'), /No tab is available/);
  assert.match(resultByOperation.get('sharedUnshared:press'), /No approved Playwright preview/);
  await permission('ask');
  await share('read');
  await fullAccess();
  await page.evaluate(({ activeId, context }) => window.desktop.browserSelect(activeId, context), other);
  await runScenario('sharedRead');
  assert.match(resultByOperation.get('sharedRead:attach'), /view-only/);
  assert.match(resultByOperation.get('sharedRead:snapshot'), /User draft/);
  assert.match(resultByOperation.get('sharedRead:type:3'), /does not allow/);
  assert.match(resultByOperation.get('sharedRead:type:4'), /does not allow/);
  assert.match(resultByOperation.get('sharedRead:press'), /does not allow/);
  assert.match(resultByOperation.get('sharedRead:navigate:6'), /does not allow/);
  assert.match(resultByOperation.get('sharedRead:start'), /shared tab only/);
  assert.deepEqual(await inspectDraft(), { name: 'User draft', code: '', state: 'Untouched' });

  await page.evaluate(({ activeId, context }) => window.desktop.browserSelect(activeId, context), prefilled);
  await share();
  await select('playwright-b');
  await fullAccess();
  await runScenario('sharedWrong');
  assert.match(resultByOperation.get('sharedWrong:attach'), /No tab is available/);
  assert.match(resultByOperation.get('sharedWrong:press'), /No approved Playwright preview/);
  await select('playwright-a');
  await panel.getByText('Kept shared · Can interact', { exact: true }).waitFor();
  const countApprovals = () => page.evaluate(() => window.previewFixture.uiRequestCount);
  const shareApprovals = await countApprovals();
  await runScenario('sharedFill', true, 'Fill this form; I will submit it.');
  assert.match(resultByOperation.get('sharedFill:attach'), /Full Access tab control/);
  assert.match(resultByOperation.get('sharedFill:snapshot'), /Owner submits/);
  assert.match(resultByOperation.get('sharedFill:snapshot'), /option "Second" \[selected\]/);
  assert.deepEqual(submissions, [], 'owner-submit intent leaves the form unsubmitted');
  assert.deepEqual(await inspectDraft(), { name: 'Owner submits', code: '', state: 'Untouched' });
  // The next local turn may attach again without a second share; the debugger and activity stay per-turn.
  await runScenario('sharedFollowup');
  assert.match(resultByOperation.get('sharedFollowup:attach'), /Full Access tab control/);
  assert.match(resultByOperation.get('sharedFollowup:snapshot'), /Owner submits/);
  await panel.getByText('Kept shared · Can interact', { exact: true }).waitFor();
  await activity.waitFor({ state: 'detached' });
  assert.equal(await findNative(), samePage);
  assert.equal(await app.evaluate(({ webContents }, id) => webContents.fromId(id).debugger.isAttached(), samePage), false);
  const handoffState = () => page.evaluate(() => window.desktop.browserList());
  const beforeSubmit = await handoffState();
  await runScenario('sharedSubmit', false, 'Fill and submit this test form, then navigate.');
  const resumeSubmit = await waitFor(() => resumeAttached.get('sharedSubmit'), 'submit, popup attempt and scroll on original tab');
  assert.deepEqual(submissions, [{ method: 'POST', body: { name: 'Agent submitted', choice: 'second' } }]);
  assert.equal((await inspectDraft()).state, 'Submitted');
  await waitFor(() => app.evaluate(({ webContents }, id) => webContents.fromId(id)
    .executeJavaScript('scrollY > 0'), samePage), 'original tab scrolled');
  assert.deepEqual((await handoffState()).tabs.map(tab => tab.id), beforeSubmit.tabs.map(tab => tab.id));
  resumeSubmit();
  await page.getByText('Fixture sharedSubmit verification finished.', { exact: true }).waitFor();
  assert.match(resultByOperation.get('sharedSubmit:snapshot'), /Untouched/);
  assert.deepEqual(submissions, [{ method: 'POST', body: { name: 'Agent submitted', choice: 'second' } }]);
  assert.equal(await app.evaluate(({ webContents }, id) => webContents.fromId(id).getURL(), samePage), `${handoffOrigin}/?same-final`);
  assert.equal((await handoffState()).activeId, prefilled.activeId);
  assert.equal(await countApprovals(), shareApprovals);
  console.log('Original shared WebContents filled, selected, clicked submit, scrolled, and navigated via same-origin redirect without approvals.');
  await runScenario('sharedIndependent');
  assert.match(resultByOperation.get('sharedIndependent:start'), /original preview tab/);
  assert.equal(await countApprovals(), shareApprovals);
  assert.ok((await handoffState()).tabs.some(tab => tab.id === prefilled.activeId && tab.handoff === 'control'
    && tab.handoffPersistent), 'independent preview must preserve the original shared tab');
  assert.equal(await app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), samePage),
    `${handoffOrigin}/?same-final`);
  await page.evaluate(async id => {
    const { context } = await window.desktop.browserList();
    return window.desktop.browserSelect(id, context);
  }, prefilled.activeId);
  await panel.getByText('Kept shared · Can interact', { exact: true }).waitFor();
  await runScenario('stale', false);
  await waitFor(() => resumeSharedFixture, 'submitted turn waiting before attach');
  await panel.getByRole('button', { name: 'Remove sharing' }).click();
  resumeSharedFixture();
  await page.getByText('Fixture stale verification finished.', { exact: true }).waitFor();
  assert.match(resultByOperation.get('stale:attach'), /shared tab is no longer available/);
  assert.match(resultByOperation.get('stale:start'), /shared tab only/);
  assert.equal((await handoffState()).activeId, prefilled.activeId);
  await share();
  await runScenario('navigated', false);
  await waitFor(() => resumeNavigatedFixture, 'submitted turn waiting before same-origin navigation');
  await page.evaluate(async ({ id, url }) => {
    const { context } = await window.desktop.browserList();
    return window.desktop.browserAction(id, 'navigate', url, context);
  }, { id: prefilled.activeId, url: `${handoffOrigin}/?different-document` });
  resumeNavigatedFixture();
  await page.getByText('Fixture navigated verification finished.', { exact: true }).waitFor();
  assert.match(resultByOperation.get('navigated:attach'), /shared tab is no longer available/);
  assert.match(resultByOperation.get('navigated:start'), /shared tab only/);
  await share();
  await runScenario('sharedCross');
  assert.match(resultByOperation.get('sharedCross:navigate:2'), /outside the attached browser site/);
  assert.match(resultByOperation.get('sharedCross:snapshot'), /No approved Playwright preview/);
  assert.equal(outsideHits, 0, 'a cross-origin redirect may not request its destination');
  assert.equal(await app.evaluate(({ webContents }, id) => webContents.fromId(id).getURL(), samePage),
    `${handoffOrigin}/?different-document`);
  for (const scenario of ['sharedRevoked', 'sharedDown', 'sharedStopped', 'sharedClosed']) {
    await share();
    await runScenario(scenario, false);
    const resume = await waitFor(() => resumeAttached.get(scenario), `attached before ${scenario}`);
    assert.match(resultByOperation.get(`${scenario}:attach`), /Full Access tab control/);
    assert.equal(await app.evaluate(({ webContents }, id) => webContents.fromId(id).debugger.isAttached(), samePage), true);
    if (scenario === 'sharedRevoked') await stop.click();
    if (scenario === 'sharedDown') await permission('ask');
    if (scenario === 'sharedClosed') await page.evaluate(({ activeId, context }) => window.desktop.browserClose(activeId, context), await handoffState());
    if (scenario === 'sharedStopped') await page.getByRole('button', { name: 'Stop response', exact: true }).click();
    resume();
    await waitFor(() => app.evaluate(({ webContents }, id) =>
      !webContents.fromId(id)?.debugger.isAttached(), samePage), `detached after ${scenario}`);
    if (scenario !== 'sharedStopped') {
      await page.getByText(`Fixture ${scenario} verification finished.`, { exact: true }).waitFor();
      assert.match(resultByOperation.get(`${scenario}:type:3`), /No approved Playwright preview|requires an active local/);
    }
    assert.ok((await handoffState()).tabs.every(tab => !tab.handoff));
    if (scenario !== 'sharedClosed') assert.equal((await inspectDraft()).name, '');
    if (scenario === 'sharedStopped') await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
    if (scenario === 'sharedDown') {
      await runScenario('afterDowngrade');
      assert.match(resultByOperation.get('afterDowngrade:attach'), /No tab is available/);
      await fullAccess();
    }
  }
  if (liveUrl) {
    await input.fill('Run a live Bilibili search in the built-in browser.');
    await submitSessionFixture(page, () => input.press('Enter'));
    await page.getByText('Fixture live verification finished.', { exact: true, timeout: 45_000 }).waitFor();
    assert.match(resultByOperation.get('live:start'), /built-in tab for bilibili\.com/);
    assert.match(resultByOperation.get('live:snapshot'), liveProfile);
    console.log('Live Bilibili: anonymous user search returned the requested account in the embedded tab.');
  }
  await openManual(existingUrl);
  await permission('ask');
  const removeShare = panel.getByRole('button', { name: 'Remove sharing' });
  await share('read');
  await panel.getByText('Shared next turn · View only', { exact: true }).waitFor();
  await runScenario('sharedOnce');
  assert.match(resultByOperation.get('sharedOnce:attach'), /view-only/);
  assert.match(resultByOperation.get('sharedOnce:type:3'), /does not allow/);
  assert.match(resultByOperation.get('sharedOnce:press'), /does not allow/);
  await removeShare.waitFor({ state: 'hidden' });
  await runScenario('afterOnce');
  assert.match(resultByOperation.get('afterOnce:attach'), /No tab is available/);
  assert.deepEqual(await app.evaluate(() => globalThis.previewFixtureFocus), []);
  await fullAccess();
  await share();
  if (!handoffOnly) {
    await verifyGoalPreview();
    await app.evaluate(async ({ session }, url) => {
      const agent = session.fromPartition('persist:desktop-browser-agent');
      await agent.cookies.set({ url, name: 'persist_fixture', value: 'restart', expirationDate: Date.now() / 1000 + 86400 });
      await agent.cookies.flushStore();
    }, publicHome);
  }
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await page.getByText('Step Code connected', { exact: true }).waitFor({ state: 'attached', timeout: 60_000 });
  await select('playwright-a');
  await runScenario('sharedRestart');
  assert.match(resultByOperation.get('sharedRestart:attach'), /No tab is available/);
  if (!handoffOnly) {
    const restored = await profiles();
    assert.ok(restored.presets.some(preset => preset.domain === 'example.com' && preset.mode === 'agent'));
    assert.ok(restored.sites.agent.some(site => site.domain === 'example.com'));
    assert.ok(await app.evaluate(async ({ session }, url) =>
      (await session.fromPartition('persist:desktop-browser-agent').cookies.get({ url, name: 'persist_fixture' }))
        .some(cookie => cookie.value === 'restart'), publicHome));
    console.log('Playwright browser: local and public browsing, profiles, existing HTTP tab handoff, background form, WebGL, and HMR passed.');
  }
  console.log('Playwright handoff: read grants, exact-tab control, native POST, redirects, scope isolation and revocation passed.');
} catch (error) {
  if (failure) console.error('Fixture provider failed:', failure);
  console.error('Fixture provider steps:', providerSteps);
  console.error('Fixture tool results:', [...resultByOperation].map(([operation, text]) => [operation, text.slice(0, 200)]));
  if (page) {
    console.error('Fixture browser snapshot:', await page.evaluate(() => window.desktop.browserList()).catch(() => undefined));
    console.error('Fixture conversation tail:', (await page.locator('.messages').innerText({ timeout: 2000 }).catch(() => '')).slice(-2200));
  }
  console.error(error);
  await app?.evaluate(({ app }) => { setTimeout(() => app.exit(1), 50).unref(); }).catch(() => {});
  throw error;
} finally {
  if (backend?.listening) backend.closeAllConnections();
  try {
    if (childMode && app && app.process().exitCode === null) await closeDesktopFixtureAndWait(app);
    else await app?.close();
  }
  finally { await Promise.all([frontend?.close(), publicFixture?.close(), close(backend)]); }
}
if (childMode) console.log(`Parallel general preview and explore exclusion passed: ${childMode}`);
