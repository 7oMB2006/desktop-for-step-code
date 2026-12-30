import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { prepareAgentPreviewFixture } from './agent-preview-fixture.mjs';
import { fixtureRuntimeChildren } from './fixture-runtime-children.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { restartIdleSessionFixture, submitSessionFixture, waitForSessionFixtureSnapshot, waitForSessionFixtureTools } from './session-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';
import { sha256File } from './verification-artifacts.mjs';

const resident = process.argv[2] === '--resident';
const [rollbackExecutableArg, receiptArg, ...unexpected] = process.argv.slice(resident ? 3 : 2);
assert.ok(!unexpected.length && Boolean(receiptArg) === Boolean(rollbackExecutableArg),
  'Usage: verify-session-attachments.mjs [--resident] [<v018 packaged exe> <new reference-roundtrip receipt path>]');
const rollbackExecutable = rollbackExecutableArg ? await realpath(rollbackExecutableArg) : undefined;
const tool = 'desktop_session_attachments';
const replies = new Map();
const imageCounts = new Map();
const observed = [];
const filledList = { operation: 'list', messageId: 'latest', imageIndex: 1 };
const malformed = {
  empty: { operation: 'export', messageId: '', imageIndex: 1 },
  alias: { operation: 'export', messageId: 'latest', imageIndex: 1 },
  nullId: { operation: 'export', messageId: null },
  nullIndex: { operation: 'export', imageIndex: null },
  stringIndex: { operation: 'export', imageIndex: '1' },
  booleanIndex: { operation: 'export', imageIndex: true },
  nullOperation: { operation: null },
  missingOperation: { imageIndex: 1 },
  unknown: { ...filledList, path: 'other.png' },
};
let sideResponse;
const resumes = [];
const saved = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/tUAAAAASUVORK5CYII=';
let selectedMessageId;
let serverError;
const text = content => typeof content === 'string' ? content
  : content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'session-attachments', object: 'chat.completion.chunk', created: 1, model: 'fixture',
  choices: [{ index: 0, delta, finish_reason }],
})}\n\n`;
const server = createServer(async (request, response) => {
  try {
    let body = '';
    for await (const part of request) body += part;
    const payload = JSON.parse(body);
    const last = payload.messages.at(-1);
    const prompt = /\bATTACHMENTS (\w+)\b/;
    const user = payload.messages.findLast(message => message.role === 'user' && prompt.test(text(message.content)));
    const scenario = prompt.exec(text(user?.content))?.[1];
    observed.push({ scenario, lastRole: last?.role });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const complete = () => response.end(chunk({ role: 'assistant', content: `Fixture complete: ${scenario}` })
      + chunk({}, 'stop') + 'data: [DONE]\n\n');
    if (JSON.stringify(payload.messages).includes('GUARD-SIDE-HOLD')) {
      sideResponse = response;
      response.write(chunk({ role: 'assistant', content: 'Answering' }));
      return;
    }
    if (!scenario) {
      const input = payload.messages.find(message => message.role === 'user'
        && text(message.content).includes('The previous turn stopped automatically'));
      if (input) resumes.push(text(input.content));
      complete(); return;
    }
    if (last?.role === 'tool') { replies.set(scenario, text(last.content)); complete(); return; }
    const definition = payload.tools.find(entry => entry.function.name === tool)?.function;
    assert.ok(definition, 'Step Code must register the attachment tool');
    assert.deepEqual(definition.parameters.required ?? [], [], 'empty arguments must be possible on the wire');
    assert.equal(definition.parameters.additionalProperties, false);
    imageCounts.set(scenario, payload.messages.reduce((count, message) => count
      + (Array.isArray(message.content) ? message.content.filter(block => block.type === 'image_url').length : 0), 0));
    const args = malformed[scenario] ?? (scenario === 'extra' ? filledList
      : scenario === 'list' || scenario === 'peer' ? { operation: 'list' }
      : scenario === 'history' ? { operation: 'export', messageId: 'old-image', imageIndex: 1 }
      : scenario === 'selected' || scenario === 'followup'
        ? { operation: 'export', messageId: selectedMessageId, imageIndex: 2 }
        : scenario === 'default' ? { operation: 'export' } : {});
    response.end(chunk({ tool_calls: [{ index: 0, id: `call-${scenario}`, type: 'function',
      function: { name: tool, arguments: JSON.stringify(args) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
  } catch (error) { serverError = error; response.destroy(); }
});

const profile = await realpath(await mkdtemp(join(tmpdir(), 'step-session-attachments-')));
const cache = join(profile, 'cache', 'session-attachment-exports');
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let app;
try {
  const root = join(profile, 'step-runtime');
  const sessions = join(root, 'sessions');
  const packagedRuntime = executable => join(dirname(executable), process.platform === 'darwin' ? '../Resources/runtime' : 'resources/runtime');
  const runtimeDir = process.env.DESKTOP_VERIFY_EXE ? packagedRuntime(process.env.DESKTOP_VERIFY_EXE)
    : resolve(process.env.DESKTOP_VERIFY_RUNTIME || 'runtime');
  const boundedImages = !!JSON.parse(await readFile(join(runtimeDir, 'manifest.json'), 'utf8')).patchSha256?.['desktop-session-images.patch'];
  await mkdir(sessions, { recursive: true });
  await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', workspaces: [] }));
  await writeFile(join(profile, 'runtime-execution.json'), JSON.stringify({ mode: resident ? 'resident' : 'legacy' }));
  await writeFile(join(root, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions',
    apiKey: 'local-test-only', models: [{ id: 'fixture', name: 'Fixture', input: ['text', 'image'], contextWindow: 32768, maxTokens: 2048 }],
  } } }));
  for (const id of ['attachment-source', 'attachment-peer', 'attachment-compact', 'attachment-guard', 'attachment-invalid',
    ...(boundedImages ? ['attachment-budget'] : [])]) {
    const timestamp = new Date().toISOString();
    const user = (id, parentId, content) => ({ type: 'message', id, parentId, timestamp,
      message: { role: 'user', content, timestamp: Date.parse(timestamp) } });
    const entries = [{ type: 'session', version: 3, id, cwd: profile, timestamp }];
    if (id === 'attachment-budget') {
      const digest = value => createHash('sha256').update(value).digest('hex');
      const scope = digest(JSON.stringify([profile.toLowerCase(), id, `${id}.jsonl`]));
      const directory = join(sessions, '.dfsc-images-v1', scope);
      await mkdir(directory, { recursive: true });
      const pixels = Buffer.concat([Buffer.from(saved, 'base64'), Buffer.alloc(1024 * 1024)]);
      const sha256 = digest(pixels);
      await writeFile(join(directory, sha256), pixels);
      const ref = { type: 'dfsc_image_ref', version: 1, scope, sha256, bytes: pixels.length, mimeType: 'image/png' };
      entries.push(user('missing-image', null, [{ ...ref, sha256: '0'.repeat(64) }]),
        user('old-image', 'missing-image', [{ type: 'text', text: 'Old image' }, ref]));
      for (let n = 0; n < 49; n++) entries.push(user(`history-${n}`, entries.at(-1).id, [ref]));
      entries.push(user('keep', entries.at(-1).id, 'Continue after image limit'),
        { type: 'compaction', id: 'summary', parentId: 'keep', timestamp,
          summary: 'Earlier image work.', firstKeptEntryId: 'keep', tokensBefore: 200 },
        { type: 'message', id: 'error', parentId: 'summary', timestamp, message: { role: 'assistant',
          provider: 'fixture', model: 'fixture', api: 'openai-completions', timestamp: Date.parse(timestamp),
          content: [], stopReason: 'error', errorMessage: 'Session image: attachment-limit' } });
    } else if (id === 'attachment-invalid') {
      entries.push(user('with-image', null, [{ type: 'image', mimeType: 'image/png', data: saved }]));
    } else if (id === 'attachment-compact') {
      entries.push(user('saved-image', null, [{ type: 'text', text: 'Image before compaction' },
        { type: 'image', mimeType: 'image/png', data: saved }]));
      entries.push(user('keep-text', 'saved-image', [{ type: 'text', text: 'Text kept after compaction' }]));
      entries.push({ type: 'compaction', id: 'compact', parentId: 'keep-text', timestamp,
        summary: 'Earlier message had an image.', firstKeptEntryId: 'keep-text', tokensBefore: 200 });
    } else if (id === 'attachment-guard') {
      entries.push(user('seed', null, [{ type: 'text', text: 'Check attached images' }]),
        { type: 'message', id: 'call', parentId: 'seed', timestamp, message: { role: 'assistant', timestamp: Date.parse(timestamp),
          provider: 'fixture', model: 'fixture', api: 'openai-completions',
          usage: { input: 10, output: 5, totalTokens: 15, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
          content: [{ type: 'toolCall', id: 'bad-call', name: tool, arguments: malformed.alias }], stopReason: 'toolUse' } },
        { type: 'message', id: 'result', parentId: 'call', timestamp, message: { role: 'toolResult', timestamp: Date.parse(timestamp),
          toolCallId: 'bad-call', toolName: tool, content: [{ type: 'text', text: 'Invalid attachment selection' }], isError: true } },
        { type: 'custom', id: 'stop', parentId: 'result', timestamp, customType: 'step-task-stop',
          data: { version: 1, reason: 'repeated_tool_calls' } });
    } else entries.push(user('message-1', null, [{ type: 'text', text: id }]));
    await writeFile(join(sessions, `${id}.jsonl`), entries.map(value => JSON.stringify(value)).join('\n') + '\n');
  }
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  if (rollbackExecutable) assert.ok(executablePath && await realpath(executablePath) !== rollbackExecutable,
    'Reference roundtrip needs two distinct packages');
  const cwd = executablePath ? process.env.DESKTOP_VERIFY_CWD : await mkdtemp(join(tmpdir(), 'step-attachment-tools-'));
  if (!executablePath) await prepareAgentPreviewFixture(cwd);
  app = await launchDesktopAcceptance(electron, { ...(executablePath ? { executablePath } : { args: [resolve('.')] }),
    cwd, env, timeout: 60000 });
  const page = await app.firstWindow();
  await page.getByText('Step Code connected', { exact: true }).waitFor({ state: 'attached', timeout: 60000 });
  const select = async id => {
    const row = page.locator(`[data-reorder-kind="session"][data-reorder-id="${id}"]`);
    const more = page.locator('.session-page').filter({ hasText: 'Show more' }).first();
    await row.or(more).first().waitFor();
    if (!await row.count()) await more.click();
    await row.locator('button').first().click();
    const target = await waitForSessionFixtureSnapshot(page, snapshot => snapshot.state?.sessionId === id && !snapshot.draftId, id);
    await waitForSessionFixtureTools(page, target.runtimeId);
    await page.locator('.composer-wrap.session-navigation-pending').waitFor({ state: 'detached' });
    return target;
  };
  const input = page.locator('.composer > .composer-input');
  const send = async (scenario, runtimeId) => {
    const message = `ATTACHMENTS ${scenario}`;
    if (runtimeId) {
      await waitForSessionFixtureTools(page, runtimeId);
      await page.evaluate(async ({ message, runtimeId }) => window.desktop.command('prompt', { message }, runtimeId),
        { message, runtimeId });
    } else {
      await input.fill(message);
      await submitSessionFixture(page, () => input.press('Enter'));
    }
    await waitForSessionFixtureSnapshot(page, snapshot => {
      if (serverError) throw serverError;
      return replies.has(scenario) && !snapshot.state?.isStreaming;
    }, `settled attachment tool: ${scenario}`).catch(error => {
      throw new Error(`${error.message}; fixture requests: ${JSON.stringify(observed)}`, { cause: error });
    });
    return malformed[scenario] ? replies.get(scenario) : JSON.parse(replies.get(scenario));
  };
  const paste = images => input.evaluate((element, images) => {
    const transfer = new DataTransfer();
    const encoded = images.map(([mime, color]) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      const context = canvas.getContext('2d');
      context.fillStyle = color;
      context.fillRect(0, 0, 8, 8);
      const base64 = canvas.toDataURL(mime).split(',')[1];
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      transfer.items.add(new File([bytes], mime === 'image/jpeg' ? 'sample.jpg' : 'sample.png', { type: mime }));
      return base64;
    });
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    return encoded;
  }, images);
  const checkBytes = async (image, base64) => {
    assert.equal(dirname(image.path), cache);
    assert.equal((await readFile(image.path)).toString('base64'), base64);
  };

  await select('attachment-source');
  const pasted = await paste([['image/png', '#336677'], ['image/jpeg', '#95442a']]);
  await page.waitForFunction(() => document.querySelectorAll('.attachments .attachment-card').length === 2);
  const extra = await send('extra');
  assert.equal(imageCounts.get('extra'), 2);
  assert.deepEqual(await readdir(cache).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  }), [], 'listing with export fields must not create files');
  const pair = await send('pair');
  assert.deepEqual(pair.images.map(image => image.mimeType), ['image/png', 'image/jpeg']);
  for (const [i, image] of pair.images.entries()) {
    await checkBytes(image, pasted[i]);
    assert.ok(!replies.get('pair').includes(pasted[i]));
  }
  const listed = await send('list');
  assert.deepEqual(extra, listed, 'the model can recover from a filled list without losing any images');
  assert.deepEqual(listed.messages.map(group => ({
    messageId: group.messageId, images: group.images,
  })), [{ messageId: pair.messageId, images: [{ imageIndex: 1, mimeType: 'image/png' }, { imageIndex: 2, mimeType: 'image/jpeg' }] }]);
  selectedMessageId = listed.messages[0].messageId;
  assert.ok(selectedMessageId);
  const [newer] = await paste([['image/png', '#3e8352']]);
  await page.waitForFunction(() => document.querySelectorAll('.attachments .attachment-card').length === 1);
  assert.deepEqual(await send('selected'), { messageId: selectedMessageId, images: [pair.images[1]] });
  assert.equal(imageCounts.get('selected'), 3);
  assert.equal((await readdir(cache)).length, 2, 'the explicit repeat reuses the original export');
  const latest = await send('default');
  assert.notEqual(latest.messageId, selectedMessageId);
  assert.equal(latest.images.length, 1);
  await checkBytes(latest.images[0], newer);

  await select('attachment-peer');
  assert.deepEqual(await send('peer'), { messages: [] });
  const source = await select('attachment-source');
  await restartIdleSessionFixture(page, source.runtimeId);
  const reconnected = await waitForSessionFixtureSnapshot(page, async snapshot => snapshot.state?.sessionId === 'attachment-source'
    && snapshot.status === 'connected' && (await readdir(cache)).length === 0, 'reconnected session and cleared exports');
  assert.notEqual(reconnected.runtimeId, source.runtimeId);
  const followup = await send('followup', reconnected.runtimeId);
  assert.equal(followup.messageId, selectedMessageId);
  assert.notEqual(followup.images[0].path, pair.images[1].path);
  await checkBytes(followup.images[0], pasted[1]);

  await select('attachment-compact');
  const compact = await send('compact');
  assert.equal(imageCounts.get('compact'), 0, 'the model context no longer contains the original image');
  assert.equal(compact.messageId, 'saved-image');
  await checkBytes(compact.images[0], saved);
  if (boundedImages) {
    const large = await select('attachment-budget');
    assert.equal(large.runtimeExecution.active, resident ? 'resident' : 'legacy');
    await page.getByText(/Image storage limit reached/).waitFor();
    const old = large.messages.find(message => message.entryId === 'old-image').content[1];
    assert.deepEqual(old.desktopImage, { id: 'old-image', index: 1 });
    const unavailable = await page.evaluate(async runtimeId => {
      const read = (id, index) => window.desktop.conversationImage(runtimeId, 'attachment-budget', { id, index });
      return [await read('old-image', 0), await read('other-message', 1), await read('missing-image', 0).catch(() => null)];
    }, large.runtimeId);
    assert.deepEqual(unavailable, [null, null, null]);
    const original = await page.evaluate(({ runtimeId, selection }) =>
      window.desktop.conversationImage(runtimeId, 'attachment-budget', selection),
    { runtimeId: large.runtimeId, selection: old.desktopImage });
    const expected = Buffer.concat([Buffer.from(saved, 'base64'), Buffer.alloc(1024 * 1024)]).toString('base64');
    assert.equal(original === `data:image/png;base64,${expected}`, true);
    await paste([['image/png', '#556677']]);
    await page.waitForFunction(() => document.querySelectorAll('.attachments .attachment-card').length === 1);
    const history = await send('history');
    assert.equal(imageCounts.get('history'), 1, 'only the new image belongs in model context');
    assert.equal(history.messageId, 'old-image');
    await checkBytes(history.images[0], expected);
    console.log(`Oversized history passed (${large.runtimeExecution.active}): missing blob, indexed read, original export, fresh image and error notice.`);
  }
  await select('attachment-invalid');
  const beforeInvalid = await readdir(cache);
  for (const scenario of Object.keys(malformed)) {
    const error = await send(scenario);
    if (scenario === 'unknown') assert.match(error, /additional properties|unexpected property|unknown property/i);
    else assert.match(error, /\{"operation":"list"\}/);
    if (scenario === 'empty' || scenario === 'alias') assert.match(error, /send \{\} or \{"operation":"export"\}/);
  }
  assert.deepEqual(await readdir(cache), beforeInvalid);
  const guard = await select('attachment-guard');
  const next = page.getByRole('button', { name: 'Try a different approach' });
  await next.waitFor();
  assert.ok(await next.isEnabled());
  await page.evaluate(runtimeId => window.desktop.btwAsk({ runtimeId, sessionId: 'attachment-guard',
    scopeId: 'guard-scope', requestId: 'guard-question', question: 'GUARD-SIDE-HOLD' }), guard.runtimeId);
  await page.locator('.guard-notice').filter({ hasText: 'side question' }).waitFor();
  assert.ok(await next.isDisabled());
  assert.ok(await page.getByRole('button', { name: 'Dismiss', exact: true }).isEnabled());
  await waitForSessionFixtureSnapshot(page, () => !!sideResponse, 'held side request');
  sideResponse.end(chunk({}, 'stop') + 'data: [DONE]\n\n');
  await page.locator('.guard-notice').waitFor({ state: 'detached' });
  assert.ok(await next.isEnabled());
  assert.equal(resumes.length, 0, 'ending a side question cannot replay a stopped task');
  await next.click();
  const resumed = await waitForSessionFixtureSnapshot(page, snapshot => !snapshot.state?.isStreaming
    && snapshot.messages.some(message => message.desktopGuardRequest?.source === 'local-guard-action')
    && snapshot.messages.at(-1)?.role === 'assistant', 'explicit guard resume');
  assert.equal(resumed.messages.filter(message => message.desktopGuardRequest).length, 1);
  const answer = resumed.messages.at(-1);
  assert.equal(answer.stopReason, 'stop', answer.errorMessage);
  assert.equal(resumes.length, 1, JSON.stringify(observed.slice(-3)));
  assert.match(resumes[0], /desktop_session_attachments.*\{\}.*\{"operation":"list"\}.*"export"/);
  await next.waitFor({ state: 'detached' });
  if (process.platform === 'win32') {
    const pid = await app.evaluate(() => process.pid);
    assert.equal(guard.runtimeExecution.active, resident ? 'resident' : 'legacy');
    assert.equal(fixtureRuntimeChildren(pid, { resident: true }).length, resident ? 1 : 0);
    if (resident) assert.deepEqual(fixtureRuntimeChildren(pid), [], 'A CLI fallback is not Resident coverage');
    else assert.ok(fixtureRuntimeChildren(pid).length > 0, 'Expected a dedicated CLI');
  }
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  assert.deepEqual(await readdir(cache), []);
  if (rollbackExecutable) {
    const candidate = await realpath(executablePath);
    const runtime = packagedRuntime(candidate);
    const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
    assert.equal(manifest.evaluationOnly, true);
    const bundle = await import(pathToFileURL(join(runtime, 'step/dist/bundle/index.js')).href);
    const file = join(sessions, 'attachment-source.jsonl');
    const before = await readFile(file);
    const records = before.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    const refs = records.flatMap(row => Array.isArray(row.message?.content) ? row.message.content : [])
      .filter(block => block.type === 'dfsc_image_ref');
    assert.equal(refs.length, 3, 'Packaged candidate must persist the three pasted images by reference');
    const original = [...pasted, newer];
    for (const [i, ref] of refs.entries()) {
      assert.deepEqual(await readFile(join(sessions, '.dfsc-images-v1', ref.scope, ref.sha256)), Buffer.from(original[i], 'base64'));
    }
    const rollback = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-image-rollback-')));
    const rollbackSessions = join(rollback, 'step-runtime', 'sessions');
    await mkdir(rollbackSessions, { recursive: true });
    const output = join(rollbackSessions, 'attachment-source.jsonl');
    bundle.exportInlineSessionImages({ root: sessions, file, cwd: profile, sessionId: 'attachment-source' }, output);
    assert.deepEqual(await readFile(file), before);
    const inlineHashes = refs.map(ref => ref.sha256);
    const exportSha256 = await sha256File(output);
    await writeFile(join(rollback, 'preferences.json'), JSON.stringify({ language: 'en', workspaces: [profile] }));
    for (const name of ['config.toml', 'models.json'])
      await writeFile(join(rollback, 'step-runtime', name), await readFile(join(root, name)));
    app = await launchDesktopAcceptance(electron, { executablePath: rollbackExecutable, cwd: dirname(rollbackExecutable),
      args: ['--disable-background-networking'],
      env: { ...env, DESKTOP_TEST_USER_DATA: rollback, DFSC_RESIDENT_EXECUTOR: '0' }, timeout: 60000 });
    const oldPage = await app.firstWindow();
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    await oldPage.getByText('Step Code connected', { exact: true }).waitFor({ state: 'attached', timeout: 60000 });
    const oldState = await waitForSessionFixtureSnapshot(oldPage, value => value.sessions?.some(session =>
      session.id === 'attachment-source'), 'v018 discovers the exported session');
    let recovered;
    if (oldState.state?.sessionId !== 'attachment-source') {
      recovered = await oldPage.evaluate(() => window.desktop.sessionReading('attachment-source', 1));
    } else {
      recovered = { messages: oldState.messages };
    }
    assert.ok(Array.isArray(recovered?.messages), 'v018 must return the exported history');
    const inline = recovered.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
      .filter(block => block.type === 'image').map(block => block.data);
    assert.deepEqual(inline, original, 'v018 history must return exactly the images written by the packaged candidate');
    await closeDesktopFixtureAndWait(app);
    app = undefined;
    await writeFile(resolve(receiptArg), JSON.stringify({
      candidateSha256: await sha256File(candidate), v018Sha256: await sha256File(rollbackExecutable),
      imageSha256: inlineHashes, exportSha256, sourceUnchanged: true, v018ReadExact: true,
    }) + '\n', { flag: 'wx' });
  }
  console.log('Session attachments passed: filled list, zero-argument export, original bytes, strict selection, reuse, isolation, compaction, reconnect, cleanup, corrective hints and one-shot recovery after a side question.');
} finally {
  try { if (app) await closeDesktopFixtureAndWait(app); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
