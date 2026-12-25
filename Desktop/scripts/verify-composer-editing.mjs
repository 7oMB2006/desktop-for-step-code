import { _electron as electron } from 'playwright';
import { prepareSessionFixture, waitForSessionFixtureSnapshot } from './session-fixture.mjs';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { mkdtemp } from './test-profile.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const profile = await mkdtemp(join(tmpdir(), 'step-composer-editing-'));
await writeFile(join(profile, 'preferences.json'), JSON.stringify({ language: 'en', theme: 'dark', workspaces: [] }));
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await launchDesktopAcceptance(electron, {
  ...(process.env.DESKTOP_VERIFY_EXE ? { executablePath: process.env.DESKTOP_VERIFY_EXE } : { args: [resolve('.')] }),
  env, timeout: 60000,
});
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const owner = await prepareSessionFixture(page);
  const snapshot = await waitForSessionFixtureSnapshot(page, state =>
    state.runtimeId === owner.runtimeId && state.state?.sessionId && !state.draftId, 'active composer session');
  snapshot.messages = [
    { role: 'user', content: 'First prompt' },
    { role: 'assistant', content: 'Not a prompt' },
    { role: 'user', content: 'Latest\nprompt' },
  ];
  await app.evaluate(({ ipcMain }, snapshot) => {
    globalThis.editingCommands = [];
    ipcMain.removeHandler('desktop');
    ipcMain.handle('desktop', (_event, method, ...args) => {
      if (method === 'snapshot') return snapshot;
      if (method === 'systemTheme') return { systemDark: true };
      if (method === 'sessions') return snapshot.sessions;
      if (method === 'summary') return { tasks: [], mcp: [], skillCount: 0 };
      if (method === 'command') {
        globalThis.editingCommands.push(args[0]);
        if (args[0] === 'get_commands') return { commands: [] };
        if (args[0] === 'get_available_thinking_levels') return { levels: [] };
      }
      return {};
    });
  }, snapshot);
  await page.reload();
  const input = page.locator('.composer > .composer-input');
  await input.waitFor();
  await page.waitForFunction(() =>
    document.querySelector('.composer > .composer-input')?.getAttribute('contenteditable') === 'true',
  undefined, { timeout: 60000 });
  // Wait for both the editor transaction and its controlled React value to settle.
  const value = async expected => {
    try {
      await page.waitForFunction(expected => {
        const element = document.querySelector('.composer-input');
        return element?.value === expected && element.dataset.empty === String(!expected);
      }, expected, { timeout: 5000 });
    } catch (error) {
      console.error('Composer value mismatch:', { expected, actual: await input.evaluate(element => ({
        value: element.value, empty: element.dataset.empty, focused: document.activeElement === element,
        selectionStart: element.selectionStart, selectionEnd: element.selectionEnd,
      })) });
      throw error;
    }
  };
  const caret = expected => page.waitForFunction(expected => {
    const element = document.querySelector('.composer-input');
    return element?.selectionStart === expected && element.selectionEnd === expected;
  }, expected, { timeout: 5000 });
  await input.focus();
  await input.press('ArrowUp');
  await value('Latest\nprompt');
  await input.press('ArrowUp');
  await value('First prompt');
  await input.press('ArrowUp');
  await value('First prompt');
  await input.press('ArrowDown');
  await value('Latest\nprompt');
  await input.press('ArrowDown');
  await value('');
  await caret(0);
  await input.fill('draft\nsecond');
  await input.evaluate(element => element.setSelectionRange(9, 9));
  await input.press('ArrowUp');
  await value('draft\nsecond');
  await input.evaluate(element => element.setSelectionRange(2, 2));
  await input.press('ArrowUp');
  await value('Latest\nprompt');
  await input.press('ArrowDown');
  await value('draft\nsecond');
  await caret(2);
  await input.press('Shift+ArrowUp');
  await value('draft\nsecond');
  await input.evaluate(element => element.setSelectionRange(0, 2));
  await input.press('ArrowUp');
  await value('draft\nsecond');
  const wrapped = 'line '.repeat(120);
  await input.fill(wrapped);
  await value(wrapped);
  await input.evaluate(element => element.setSelectionRange(element.value.length, element.value.length));
  await caret(wrapped.length);
  await input.press('ArrowUp');
  await page.waitForFunction(() => {
    const element = document.querySelector('.composer > .composer-input');
    return element.selectionStart < element.value.length;
  }, undefined, { timeout: 5000 });
  await value(wrapped);
  console.log('PASS: prompt recall, boundaries, draft caret, selection, multiline and wrapped lines.');
  for (let attempt = 0; attempt < 3; attempt++) {
    console.log(`Composer draft replacement: ${attempt + 1}`);
    await input.fill('Retained empty project draft');
    await value('Retained empty project draft');
    // Use the editor's selection transaction before native deletion. fill('')
    // selects the DOM directly and can race ProseMirror's selection observer.
    await input.press('ControlOrMeta+a');
    await input.press('Backspace');
    await value('');
    await input.focus();
    await caret(0);
    let typed = '';
    for (const character of 'Retained empty project draft') {
      await input.pressSequentially(character);
      typed += character;
      await value(typed);
    }
  }
  const longDraft = 'Multiline \u4e2d\u6587 draft 123\n'.repeat(100) + 'end';
  for (const key of ['Backspace', 'Delete', 'Shift+Backspace', 'ControlOrMeta+Backspace', 'ControlOrMeta+Delete']) {
    console.log(`Composer select-all deletion: ${key}`);
    await input.fill(longDraft);
    await value(longDraft);
    // Keep fixture insertion outside the editor's 500ms undo grouping window.
    await page.waitForTimeout(600);
    await input.press('ControlOrMeta+a');
    await input.press(key);
    await value('');
    assert.equal(await input.getAttribute('data-empty'), 'true', `${key} updates the controlled draft`);
    assert.equal(await page.locator('.composer-action-button').isDisabled(), true);
    await input.press('ControlOrMeta+z');
    await value(longDraft);
    await input.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y');
    await value('');
    await input.pressSequentially('next');
    await value('next');
  }
  for (const key of ['Backspace', 'Delete']) {
    await input.fill('prefix selected suffix');
    await input.evaluate(element => element.setSelectionRange(7, 15));
    await input.press(key);
    await value('prefix  suffix');
  }
  await input.fill('abc');
  await value('abc');
  await input.press('End');
  await caret(3);
  await input.press('Backspace');
  await value('ab');
  await input.press('Home');
  await caret(0);
  await input.press('Delete');
  await value('b');
  await input.press('Shift+Enter');
  await value('\nb');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('runtime-event', { type: 'agent_start' }));
  await input.fill(longDraft);
  await input.press('ControlOrMeta+a');
  await input.press('Backspace');
  await value('');
  assert.equal(await page.locator('.composer-action-button').getAttribute('data-action'), 'stop');
  const commands = await app.evaluate(() => globalThis.editingCommands);
  assert.ok(!commands.some(command => ['prompt', 'abort', 'queue_steer_first'].includes(command)), 'Editing never sends, stops or steers a response');
  assert.deepEqual(errors, []);
  console.log('Composer editing acceptance passed: select-all deletion, partial selection, undo/redo, native character deletion, newline and busy state.');
} finally {
  await closeDesktopFixtureAndWait(app);
}
