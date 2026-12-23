import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { submitColdSessionFixture, submitSessionFixture, waitForNewSessionButton, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-composer-paste-')));
const runtime = join(profile, 'step-runtime');
const store = join(profile, 'attachments', 'pasted-text');
const staging = join(store, 'staging');
const output = resolve('test-results/output/playwright/composer-paste');
const fileName = 'pasted-text.txt';
const message = 'Read the original pasted text.';
const contentMarker = 'PASTED_TEXT_READ_BY_NATIVE_TOOL';
const done = 'Pasted text fixture complete.';
const holdMessage = 'Hold the current response for the queue fixture.';
const queuedDraft = 'Read this attachment after the current response.';
const first = { message, contentMarker, done, requests: 0, read: false };
const queued = {
  message: 'Read this queued attachment with the edited prompt.', contentMarker: 'QUEUED_PASTE_READ_BY_NATIVE_TOOL',
  done: 'Queued attachment fixture complete.', requests: 0, read: false,
};
const longPaste = `\ufeff${contentMarker}\r\n${'\u6587\u672c\u{1f9ea} with an intact Windows line ending.\r\n'.repeat(3000)}\r\nEND.`;
const maxInline = 100000;
const maxBytes = 1024 * 1024;
assert.ok(longPaste.length > maxInline && Buffer.byteLength(longPaste) < maxBytes);
const text = value => typeof value?.content === 'string' ? value.content
  : value?.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
let releaseHold;
const hold = new Promise(resolve => { releaseHold = resolve; });
let providerFailure, requests = 0, holdObserved = false;
const server = createServer(async (request, response) => {
  try {
    requests++;
    assert.equal(request.url, '/v1/chat/completions');
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = text(body.messages.findLast(value => value.role === 'user'
      && !text(value).startsWith('<system-reminder>\nCurrent runtime context. This snapshot supersedes earlier runtime-context snapshots.')));
    const last = body.messages.at(-1);
    const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
      id: 'composer-paste-fixture', object: 'chat.completion.chunk', created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (prompt === holdMessage) {
      assert.equal(holdObserved, false, 'The held turn is delivered once');
      holdObserved = true;
      response.write(chunk({ role: 'assistant', content: 'Holding the current turn.' }));
      await hold;
      response.end(chunk({}, 'stop') + 'data: [DONE]\n\n');
      return;
    }
    const scenario = [first, queued].find(value => prompt.startsWith(`${value.message}\n\nThe user attached these local file paths.`));
    assert.ok(scenario && scenario.path, 'Expected a recognized prompt with a pasted text attachment');
    scenario.requests++;
    assert.ok(prompt.endsWith(`\n- ${JSON.stringify(scenario.path)} (${JSON.stringify(fileName)})`));
    assert.ok(prompt.length < 1000 && !prompt.includes(scenario.contentMarker), 'Only the file reference goes into the prompt');
    if (last?.role === 'tool') {
      assert.ok(text(last).includes(scenario.contentMarker), 'The pinned read_file tool could not read the pasted text');
      scenario.read = true;
      response.end(chunk({ role: 'assistant', content: scenario.done }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
    } else {
      assert.ok(body.tools?.some(tool => tool.function?.name === 'read_file'));
      const id = scenario === first ? 'read-first-paste' : 'read-queued-paste';
      response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
        function: { name: 'read_file', arguments: JSON.stringify({ path: scenario.path, end_line: 1 }) } }] })
        + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    }
  } catch (error) {
    providerFailure ??= error;
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});
await mkdir(runtime, { recursive: true });
await mkdir(output, { recursive: true });
await writeFile(join(profile, 'preferences.json'), JSON.stringify({
  language: 'en', theme: 'light', workspaces: [], autoCheckUpdates: false, autoGenerateSessionTitles: false,
}));
await writeFile(join(runtime, 'config.toml'), [
  'defaultProvider = "fixture"', 'defaultModel = "fixture"', 'permissionPreset = "ask"',
  '[telemetry]', 'enabled = false', '[mcp_servers.steppage__steppage]', 'enabled = false', '',
].join('\n'));
const executablePath = process.env.DESKTOP_VERIFY_EXE;
const desktop = resolve(import.meta.dirname, '..');
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const errors = [];
let app, page, phase;
async function launch() {
  app = await launchDesktopAcceptance(electron, { ...(executablePath ? { executablePath, args: [] } : { args: [desktop] }),
    cwd: process.env.DESKTOP_VERIFY_CWD ?? desktop, env, timeout: 60000 });
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ app, BrowserWindow, clipboard }, profile) => {
    if (app.getPath('userData') !== profile) throw new Error('Fixture must use its own profile');
    const window = BrowserWindow.getAllWindows()[0];
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') {
      window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    }
    // Never use the user's system clipboard.
    globalThis.composerPasteCopies = [];
    clipboard.writeText = text => { globalThis.composerPasteCopies.push(text); };
  }, profile);
  await waitForNewSessionButton(page);
}
const input = () => page.getByRole('textbox', { name: 'Message', exact: true });
const staged = () => page.locator('.attachments').getByRole('button', { name: 'Preview pasted text', exact: true });
const preview = () => page.getByRole('complementary', { name: 'File preview', exact: true });
const recovery = () => page.locator('.composer-paste-recovery');
const content = expected => page.waitForFunction(expected => {
  const editor = document.querySelector('.composer > .composer-input');
  return editor?.value === expected && editor.dataset.empty === String(!expected);
}, expected);
async function paste(value, selection) {
  await input().focus();
  await input().evaluate((element, { value, selection }) => {
    if (selection) element.setSelectionRange(...selection);
    const data = new DataTransfer();
    data.setData('text/plain', value);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, { value, selection });
}
async function copied(button, expected) {
  const index = await app.evaluate(() => globalThis.composerPasteCopies.length);
  await button.click();
  await waitForSessionFixtureSnapshot(page, () => app.evaluate((_electron, { index, expected }) => {
    if (globalThis.composerPasteCopies.length <= index) return false;
    if (globalThis.composerPasteCopies[index] !== expected) throw new Error('Clipboard payload changed');
    return true;
  }, { index, expected }), 'exact original copied');
}
async function storedIt(owner, expected, attachmentCount) {
  let saved;
  await waitForSessionFixtureSnapshot(page, async () => {
    ({ value: saved } = await page.evaluate(owner => window.desktop.composerRead(owner), owner));
    return saved.text === expected && saved.attachments.length === attachmentCount;
  }, 'shared composer write');
  return saved.attachments;
}
function pathOf(attachment, directory = staging) {
  assert.equal(attachment.kind, 'file');
  assert.equal(attachment.source, 'paste');
  assert.equal(attachment.name, fileName);
  assert.match(attachment.id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  return join(directory, attachment.id, fileName);
}
async function verifyRemoved(path) {
  await waitForSessionFixtureSnapshot(page, async () => {
    try { await readFile(path); return false; }
    catch (error) { if (error.code !== 'ENOENT') throw error; return true; }
  }, 'removed draft file to be deleted');
}
async function verifyPreview(expected) {
  const code = preview().locator('.file-preview-source code');
  await code.waitFor();
  assert.equal(await code.evaluate((element, expected) => element.textContent === expected, expected), true,
    'Preview preserves the original characters and line endings');
  await copied(preview().getByRole('button', { name: 'Copy file content', exact: true }), expected);
}

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  await writeFile(join(runtime, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'composer-paste-fixture',
    models: [{ id: 'fixture', name: 'Composer paste fixture', contextWindow: 200000, maxTokens: 2048 }],
  } } }));
  phase = 'inline paste and selection-aware UTF-16 boundary';
  await launch();
  const draft = await waitForSessionFixtureSnapshot(page, snapshot => snapshot.draftId, 'an independent draft');
  const owner = { draftId: draft.draftId };
  await input().fill('aREPLACEz');
  await paste('\u6587\r\n\u{1f9ea}', [1, 8]);
  await content('a\u6587\n\u{1f9ea}z');
  assert.equal(await staged().count(), 0);
  await mkdir(dirname(store), { recursive: true });
  await writeFile(store, 'Prevent a fixture attachment write', { flag: 'wx' });
  const prefix = 'x'.repeat(maxInline - 2);
  const maxDraft = `${prefix}\u{1f9ea}`;
  await input().fill(`${prefix}x`);
  await paste('\u{1f9ea}', [prefix.length, prefix.length + 1]);
  await content(maxDraft);
  assert.equal(await staged().count(), 0);
  assert.equal(await recovery().count(), 0);

  phase = 'a real storage error retains the overflowing paste for recovery';
  const extra = '\u{1f9ea}';
  await paste(extra, [maxInline, maxInline]);
  await recovery().getByRole('button', { name: 'Retry', exact: true }).waitFor();
  await content(maxDraft);
  assert.equal(await staged().count(), 0);
  assert.equal(await page.locator('.composer-action-button').isDisabled(), true,
    'Unresolved paste must not send just the shortened draft');
  await storedIt(owner, maxDraft, 0);
  assert.equal(requests, 0);
  await copied(recovery().getByRole('button', { name: 'Copy original', exact: true }), extra);
  await unlink(store);
  await recovery().getByRole('button', { name: 'Retry', exact: true }).click();
  await recovery().waitFor({ state: 'hidden' });
  await staged().waitFor();
  const [retried] = await storedIt(owner, maxDraft, 1);
  const retriedPath = pathOf(retried);
  assert.equal(await readFile(retriedPath, 'utf8'), extra);
  await page.locator('.attachment-card').hover();
  await page.getByRole('button', { name: 'Remove attachment', exact: true }).click();
  await staged().waitFor({ state: 'hidden' });
  await storedIt(owner, maxDraft, 0);
  await verifyRemoved(retriedPath);

  phase = 'oversized paste can be copied or discarded without replacing the draft';
  await input().fill(message);
  const oversized = '\u754c'.repeat(Math.floor(maxBytes / 3) + 1);
  await paste(oversized, [0, message.length]);
  await recovery().getByRole('button', { name: 'Discard paste', exact: true }).waitFor();
  await content(message);
  assert.equal(await staged().count(), 0);
  assert.equal(await recovery().getByRole('button', { name: 'Retry', exact: true }).count(), 0);
  await copied(recovery().getByRole('button', { name: 'Copy original', exact: true }), oversized);
  await recovery().getByRole('button', { name: 'Discard paste', exact: true }).click();
  await recovery().waitFor({ state: 'hidden' });
  await storedIt(owner, message, 0);
  assert.equal(requests, 0);

  phase = 'paste beyond the native clipboard limit can be saved losslessly';
  const huge = `\ufeff${'\u6587\u{1f9ea}\r\nx'.repeat(334000)}END`;
  assert.ok(huge.length > 2_000_000);
  await paste(huge, [0, message.length]);
  const saveOriginal = recovery().getByRole('button', { name: 'Save original', exact: true });
  await saveOriginal.waitFor();
  await content(message);
  assert.equal(await recovery().getByRole('button', { name: 'Copy original', exact: true }).count(), 0);
  const exported = join(profile, 'recovered-paste.txt');
  await app.evaluate(({ BrowserWindow }, path) => {
    globalThis.composerPasteDownload = undefined;
    const session = BrowserWindow.getAllWindows()[0].webContents.session;
    session.once('will-download', (_event, item) => {
      item.setSavePath(path);
      item.once('done', (_event, state) => { globalThis.composerPasteDownload = state; });
    });
  }, exported);
  await saveOriginal.click();
  await waitForSessionFixtureSnapshot(page, () => app.evaluate(() => {
    const state = globalThis.composerPasteDownload;
    if (state && state !== 'completed') throw new Error(`Original text download ${state}`);
    return state === 'completed';
  }), 'the original text download');
  assert.ok((await readFile(exported)).equals(Buffer.from(huge)), 'Saving the original preserves all UTF-8 bytes');
  await recovery().getByRole('button', { name: 'Discard paste', exact: true }).click();
  await recovery().waitFor({ state: 'hidden' });
  await storedIt(owner, message, 0);
  assert.equal(requests, 0);

  phase = 'long mixed-Unicode paste remains a draft after renderer reload';
  await paste(longPaste, [0, message.length]);
  await staged().waitFor();
  await content(message);
  assert.deepEqual(await input().evaluate(element => [element.selectionStart, element.selectionEnd]), [0, message.length]);
  const [attachment] = await storedIt(owner, message, 1);
  const stagedPath = pathOf(attachment);
  const sentPath = first.path = pathOf(attachment, store);
  assert.equal(attachment.size, Buffer.byteLength(longPaste));
  assert.ok((await readFile(stagedPath)).equals(Buffer.from(longPaste)), 'The saved file contains the exact UTF-8 bytes');
  await assert.rejects(readFile(sentPath), { code: 'ENOENT' });
  assert.equal(requests, 0, 'Pasting never initiates a request');
  await page.reload();
  await waitForNewSessionButton(page);
  await staged().waitFor();
  await content(message);
  await staged().click();
  await verifyPreview(longPaste);
  await page.screenshot({ path: join(output, 'draft-preview.png'), animations: 'disabled' });
  await preview().getByRole('button', { name: 'Close file preview', exact: true }).click();
  await preview().waitFor({ state: 'hidden' });

  phase = 'manual cold send and native runtime file read';
  await submitColdSessionFixture(page, () => input().press('Enter'));
  const sent = await waitForSessionFixtureSnapshot(page, snapshot => {
    if (providerFailure) throw providerFailure;
    return first.read && !snapshot.state?.isStreaming
      && snapshot.messages.some(value => value.role === 'assistant' && text(value).includes(done));
  }, 'the pinned runtime to read the attachment and complete');
  const sessionId = sent.state.sessionId;
  assert.ok(sessionId);
  assert.equal(sent.permissionPreset, 'ask');
  assert.equal(sent.messages.filter(value => value.role === 'user').length, 1);
  await assert.rejects(readFile(stagedPath), { code: 'ENOENT' });
  assert.ok((await readFile(sentPath)).equals(Buffer.from(longPaste)));

  phase = 'sent preview after application restart';
  await closeDesktopFixtureAndWait(app);
  app = undefined;
  await launch();
  const independent = page.getByRole('button', { name: 'Independent sessions', exact: true });
  if (await independent.getAttribute('aria-expanded') === 'false') await independent.click();
  const sentRow = page.locator(`[data-reorder-kind="session"][data-reorder-id="${sessionId}"]`);
  const returnToSent = async () => {
    await sentRow.locator('button').first().click();
    await sentRow.and(page.locator('.selected')).waitFor();
    await waitForNewSessionButton(page);
    await waitForSessionFixtureSnapshot(page, snapshot => snapshot.state?.sessionId === sessionId, 'the sent conversation');
  };
  await returnToSent();
  await page.locator('.sent-attachments').getByRole('button', { name: 'Preview pasted text', exact: true }).click();
  await verifyPreview(longPaste);

  phase = 'pasted text preview never follows navigation to a different draft';
  const openEmptyDraft = async () => {
    await page.locator('.new-chat').click();
    await page.locator('.new-session-project-trigger:enabled').waitFor();
    await content('');
    const { draftId } = await waitForSessionFixtureSnapshot(page, snapshot => snapshot.draftId, 'an empty draft');
    await storedIt({ draftId }, '', 0);
    return draftId;
  };
  const emptyDraftId = await openEmptyDraft();
  await page.locator('.right-tool-rail').getByRole('button', { name: 'File preview', exact: true }).click();
  await preview().locator('.file-preview-empty').waitFor();
  assert.equal(await preview().locator('.file-preview-source code').count(), 0);
  await preview().getByRole('button', { name: 'Close file preview', exact: true }).click();
  await preview().waitFor({ state: 'hidden' });

  phase = 'a shared empty draft keeps private overflow recovery across both windows switching';
  await paste(oversized, [0, 0]);
  await recovery().getByRole('button', { name: 'Copy original', exact: true }).waitFor();
  const [mini] = await Promise.all([
    app.waitForEvent('window', { timeout: 30000 }),
    page.evaluate(() => window.desktop.miniChatOpen()),
  ]);
  mini.on('pageerror', error => errors.push(error.message));
  await mini.waitForFunction(() => window.desktop?.surface === 'mini' && document.querySelector('.mini-chat-session'));
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.getTitle() === 'MiniChat');
    if (process.env.DESKTOP_ACCEPTANCE_MODE !== 'background') {
      window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive();
    }
  });
  const miniRecovery = mini.locator('.composer-paste-recovery');
  const miniPicker = mini.getByRole('button', { name: 'Switch MiniChat conversation', exact: true });
  const miniMenu = mini.getByRole('dialog', { name: 'MiniChat conversations', exact: true });
  const waitForSharedDraftInMini = async () => {
    await mini.locator('.new-session-project-trigger:enabled').waitFor();
    const { draftId } = await waitForSessionFixtureSnapshot(mini, snapshot => snapshot.draftId, 'the MiniChat draft');
    assert.equal(draftId, emptyDraftId, 'MiniChat selects the same draft');
    assert.equal(await miniRecovery.count(), 0, 'The original paste never enters the other renderer');
  };
  const miniReturnToSent = async () => {
    await miniPicker.click();
    await miniMenu.locator(`[data-mini-session="${sessionId}"]`).click();
    await mini.locator('.messages:not(.session-reading-preview) .sent-attachments').waitFor();
    await waitForSessionFixtureSnapshot(mini, snapshot => snapshot.state?.sessionId === sessionId, 'the sent conversation in MiniChat');
  };
  await waitForSharedDraftInMini();
  await returnToSent();
  assert.equal(await recovery().count(), 0, 'Another conversation never receives this original');
  await miniReturnToSent();
  await miniPicker.click();
  await miniMenu.getByRole('button', { name: 'New independent session', exact: true }).click();
  await waitForSharedDraftInMini();
  assert.equal(await openEmptyDraft(), emptyDraftId, 'The recovery alone keeps its draft recoverable');
  const takeFromMini = () => mini.evaluate(async draftId => {
    const owner = { draftId };
    const { revision } = await window.desktop.composerRead(owner);
    return window.desktop.composerTake(owner, revision);
  }, emptyDraftId);
  await assert.rejects(takeFromMini, /Resolve the pending paste/);
  await copied(recovery().getByRole('button', { name: 'Copy original', exact: true }), oversized);
  await recovery().getByRole('button', { name: 'Discard paste', exact: true }).click();
  await recovery().waitFor({ state: 'hidden' });
  // Fence the originating renderer's release before trying again from MiniChat.
  await page.evaluate(() => window.desktop.snapshot());
  await assert.rejects(takeFromMini, /already been sent or cleared/);
  await miniReturnToSent();
  await mini.evaluate(() => window.desktop.windowControl('close'));
  await returnToSent();
  assert.notEqual(await openEmptyDraft(), emptyDraftId, 'Discard no longer keeps the empty draft parked');
  await returnToSent();

  phase = 'busy-turn queue keeps the attachment through editing and FIFO delivery';
  await submitSessionFixture(page, async () => {
    await input().fill(holdMessage);
    await input().press('Enter');
  });
  await waitForSessionFixtureSnapshot(page, snapshot => {
    if (providerFailure) throw providerFailure;
    return holdObserved && snapshot.state?.isStreaming;
  }, 'the held response');
  const sessionOwner = { sessionId };
  const queuedText = longPaste.replace(contentMarker, queued.contentMarker);
  await input().fill(queuedDraft);
  await paste(queuedText, [queuedDraft.length, queuedDraft.length]);
  await staged().waitFor();
  const [queueAttachment] = await storedIt(sessionOwner, queuedDraft, 1);
  queued.path = pathOf(queueAttachment, store);
  await page.getByRole('button', { name: 'Queue message', exact: true }).click();
  const pending = await waitForSessionFixtureSnapshot(page, snapshot => {
    if (providerFailure) throw providerFailure;
    return snapshot.pendingMessages.some(item => item.message === queuedDraft);
  }, 'the queued paste');
  const [entry] = pending.pendingMessages;
  assert.equal(pending.pendingMessages.length, 1);
  assert.equal(entry.attachmentCount, 1);
  assert.equal(Boolean(entry.sending), false);
  await storedIt(sessionOwner, '', 0);
  await page.locator('.queue-trigger').hover();
  const queue = page.getByRole('dialog', { name: 'Pending messages', exact: true });
  await queue.getByRole('button', { name: 'Edit queued message', exact: true }).click();
  await queue.getByRole('textbox', { name: 'Edit queued message', exact: true }).fill(queued.message);
  await queue.getByRole('button', { name: 'Save queued edit', exact: true }).click();
  const afterEdit = await waitForSessionFixtureSnapshot(page, snapshot =>
    snapshot.pendingMessages.some(item => item.id === entry.id && item.message === queued.message), 'the edited queue entry');
  assert.equal(afterEdit.pendingMessages[0].version, entry.version + 1);
  assert.equal(afterEdit.pendingMessages[0].attachmentCount, 1);
  assert.ok((await readFile(queued.path)).equals(Buffer.from(queuedText)), 'The queued file remains intact after edit');
  assert.equal(queued.requests, 0, 'Queued edits cannot dispatch while the original turn is held');
  releaseHold();
  const delivered = await waitForSessionFixtureSnapshot(page, snapshot => {
    if (providerFailure) throw providerFailure;
    return queued.read && !snapshot.state?.isStreaming && snapshot.pendingMessages.length === 0
      && snapshot.messages.some(value => value.role === 'assistant' && text(value).includes(queued.done));
  }, 'FIFO native read of the edited queued paste');
  const userTurns = delivered.messages.filter(value => value.role === 'user' && text(value).startsWith(queued.message));
  assert.equal(userTurns.length, 1);
  assert.equal(Boolean(userTurns[0].desktopSteered), false);
  assert.equal(queued.requests, 2, 'The queued prompt is delivered once, followed by its tool result');
  assert.deepEqual(errors, []);
  assert.equal(providerFailure, undefined);
  console.log('Composer paste passed: inline boundary, storage retry, private overflow recovery across both windows switching, scoped preview, exact bytes, native tool read, reload, restart and queue edit/delivery.');
} catch (error) {
  console.error('Composer paste acceptance failed:', phase, providerFailure ?? error);
  await page?.screenshot({ path: join(output, 'failure.png'), animations: 'disabled', timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  releaseHold();
  try { if (app) await closeDesktopFixtureAndWait(app); }
  finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
