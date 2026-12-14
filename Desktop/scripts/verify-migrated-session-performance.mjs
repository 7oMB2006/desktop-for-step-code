import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { chromium } from 'playwright';
import { mkdtemp } from './test-profile.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const baseline = process.env.DESKTOP_MIGRATED_BASELINE === '1';
const source = process.env.DESKTOP_MIGRATED_SOURCE;
const output = resolve(root, 'test-results/migrated-session-performance');
await mkdir(output, { recursive: true });
const outDir = await mkdtemp(resolve(output, 'site-'));
await build({ root, base: './', logLevel: 'warn',
  build: { outDir, rolldownOptions: { input: resolve(root, 'tests/fixtures/long-session-interaction.html') } } });
const server = await preview({ root, configFile: false, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
let browser;
const reports = [];

// Tool-heavy active branch followed by recent native turns, with no real text or paths.
function migratedHistory() {
  return Array.from({ length: 35 }, (_, turn) => {
    const imported = turn < 30;
    const count = turn === 12 ? 210 : imported ? 33 : 43;
    const mark = imported ? { desktopImported: true } : {};
    const history = [{ role: 'user', content: `Fixture request ${turn}`, entryId: `fixture-user-${turn}`, ...mark }];
    for (let step = 0; step < count; step++) {
      const id = `fixture-tool-${turn}-${step}`;
      const name = ['read_file', 'run_command', 'search_files'][step % 3];
      const block = { type: 'toolCall', name, id, arguments: { path: `fixture-${step}.ts` }, historical: imported || undefined };
      const content = step % 13 ? [block] : [{ type: 'thinking', thinking: 'Saved reasoning.' }, block];
      if (step === 8 && turn % 4 === 0) content.unshift({ type: 'text', text: 'Preserved progress narration.' });
      if (turn === 0 && step === 17) block.name = 'clarify_user';
      history.push({ role: 'assistant', content, stopReason: 'toolUse', entryId: `fixture-call-${turn}-${step}`, ...mark });
      if (turn === 0 && step === 24) continue;
      history.push({ role: 'toolResult', toolName: block.name, toolCallId: id, ...mark,
        isError: turn === 0 && step === 4, content: `Saved output ${turn}/${step}\n` + 'Fixture output.\n'.repeat(imported ? 10 : 420) });
    }
    history.push({ role: 'assistant', entryId: turn === 0 ? 'assistant-40' : `fixture-answer-${turn}`, stopReason: 'stop', ...mark,
      content: `## Saved answer ${turn}\n\nA completed reply remains selectable and searchable while the panel changes width.\n\n` +
        '- First finding\n- Second finding\n\n```ts\nconst example = 42;\n```\n' });
    return history;
  }).flat();
}

async function readMigratedFixture() {
  if (!source) return { history: migratedHistory() };
  const bytes = await readFile(source);
  const values = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim().split('\n').map(line => JSON.parse(line));
  const header = values.shift();
  assert.ok(header?.type === 'session' && values.some(entry => entry.imported?.source === 'step-cli'), 'Expected a saved Step Code import');
  const { sessionTranscript } = await import('../electron/session-transcript.ts');
  const { conversationEntries, responsePresentation } = await import('../src/conversation-presentation.ts');
  const { groupHistoricalTools } = await import('../src/tool-groups.ts');
  const history = sessionTranscript(values, values.at(-1)?.id ?? null);
  let largestGroup;
  for (const entry of conversationEntries(history)) {
    if (entry.type !== 'response') continue;
    for (const group of groupHistoricalTools(responsePresentation(entry.items).content)) {
      if (group.type !== 'historical-tool-group' || group.items.length <= (largestGroup?.size ?? 0)) continue;
      largestGroup = { article: entry.index, index: group.index, size: group.items.length };
    }
  }
  return { history, largestGroup,
    hash: createHash('sha256').update(bytes).digest('hex') };
}

function largeGroups() {
  const round = (imported, count) => [
    { role: 'user', content: imported ? 'Imported batch' : 'Native batch', desktopImported: imported },
    ...Array.from({ length: count }, (_, step) => {
      const id = `batch-${imported}-${step}`;
      return [
        { role: 'assistant', entryId: `call-${id}`, desktopImported: imported, content: [
          { type: 'toolCall', name: 'read_file', id, arguments: { path: `record-${step}.ts` }, historical: imported },
        ] },
        { role: 'toolResult', toolName: 'read_file', toolCallId: id, desktopImported: imported,
          content: `Batch output ${step}` },
      ];
    }).flat(),
    { role: 'assistant', content: imported ? 'Imported answer' : 'Native answer', desktopImported: imported },
  ];
  return [...round(true, 101), ...round(false, 103)];
}

try {
  browser = await chromium.launch({ headless: true,
    ...(process.env.DESKTOP_BROWSER_CHANNEL ? { channel: process.env.DESKTOP_BROWSER_CHANNEL } : {}) });
  const page = await browser.newPage({ viewport: { width: 1480, height: 880 }, serviceWorkers: 'block' });
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  if (source) await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(item => [item.name, item.value]));
  const sample = async (name, action) => {
    const before = await metrics();
    await page.evaluate(() => {
      window.stopSample = undefined;
      const frames = [], longTasks = [];
      const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries().map(entry => entry.duration)));
      observer.observe({ type: 'longtask' });
      window.measureAction = () => {
        let previous = performance.now();
        const frame = () => {
          const now = performance.now();
          frames.push(now - previous); previous = now;
          if (window.stopSample) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      };
      window.stopSample = () => {
        observer.disconnect(); window.stopSample = undefined;
        return { frames, longTasks };
      };
    });
    await action();
    await page.waitForTimeout(400);
    const { frames, longTasks } = await page.evaluate(() => window.stopSample());
    const after = await metrics();
    const report = { name, firstFrameMs: frames[0], maxFrameMs: Math.max(0, ...frames), longTasks,
      scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000,
      layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
      styleMs: (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000 };
    reports.push(report);
    console.log(JSON.stringify(report));
  };
  const { history, hash, largestGroup } = await readMigratedFixture();
  const lastProse = history.findLastIndex(message => message.display !== false && message.role === 'assistant'
    && (typeof message.content === 'string' ? message.content.trim() : message.content?.some(block => block.type === 'text' && block.text?.trim())));
  const url = `${origin}/tests/fixtures/long-session-interaction.html?size=short`;
  const transcript = page.locator('#conversation-scroll');
  const context = page.locator('.right-tool-rail [aria-controls="context-panel"]');
  for (const preset of source ? ['standard', 'detailed'] : ['simple', 'standard', 'detailed']) {
    await page.setViewportSize({ width: 1480, height: 880 });
    await page.goto(`${url}&preset=${preset}`);
    await page.locator('.response-text').last().waitFor();
    const summary = page.locator('.right-tool-rail [aria-controls="summary-board"]');
    if (await summary.getAttribute('aria-pressed') === 'true') await summary.click();
    await page.waitForTimeout(400);
    await sample(`${preset}: first render`, () => page.evaluate(history => {
      window.interactionFixture.setContextHistory(history.slice(-427));
      window.interactionFixture.setReadingHistory(history);
      window.measureAction();
      window.interactionFixture.setHistory(history);
    }, history));
    await transcript.locator(`.response-text[data-message-index="${lastProse}"]`).first().waitFor();
    const counts = await transcript.evaluate(element => ({ nodes: element.querySelectorAll('*').length,
      tools: element.querySelectorAll('details.process-tool').length,
      historicalTools: [...element.querySelectorAll('details.process-tool > summary')]
        .filter(summary => summary.textContent.includes('Historical tool \u00b7 ')).length,
      prose: element.querySelectorAll('.response-text').length,
      placeholders: element.querySelectorAll('[data-history-placeholder]').length }));
    reports.push({ preset, ...counts });
    console.log(JSON.stringify({ preset, ...counts }));
    await transcript.hover();
    await sample(`${preset}: scroll`, async () => {
      await page.evaluate(() => window.measureAction());
      for (let index = 0; index < 6; index++) await page.mouse.wheel(0, -250);
    });

    const toggleContext = () => context.evaluate(button => { window.measureAction(); button.click(); });
    for (let cycle = 0; cycle < 2; cycle++) {
      if (cycle === 1) {
        await page.setViewportSize({ width: 1200, height: 880 });
        await page.waitForTimeout(400);
      }
      await sample(`${preset}: context open ${cycle + 1}`, toggleContext);
      await page.locator('#context-panel .context-message').first().waitFor();
      assert.equal(await page.locator('.summary-track').evaluate(element => element.classList.contains('is-docked')), cycle === 0);
      if (cycle === 0 && preset === 'simple') {
        await page.locator('#context-tab-toolResult').click();
        await page.locator('.context-role-toolResult > summary').first().click();
        await page.getByRole('region', { name: 'Message JSON' }).waitFor();
        await page.waitForTimeout(250);
      }
      await sample(`${preset}: context close ${cycle + 1}`, toggleContext);
      await page.locator('#context-panel').waitFor({ state: 'detached' });
    }

    if (source && !baseline) {
      assert.ok(largestGroup?.size > 24, 'The replay must include a paginated historical group');
      const article = transcript.locator(`article[data-message-index="${largestGroup.article}"]`);
      await article.scrollIntoViewIfNeeded();
      const group = article.locator(`.historical-tool-group[data-message-index="${largestGroup.index}"]`);
      const trigger = group.locator('.tool-group-trigger');
      const rows = group.locator('details.process-tool');
      await trigger.waitFor();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      assert.equal(await rows.count(), 0);
      await sample(`${preset}: historical group open`, async () => {
        await trigger.scrollIntoViewIfNeeded();
        await trigger.evaluate(button => { window.measureAction(); button.click(); });
      });
      assert.equal(await rows.count(), 24);
      await group.getByRole('button', { name: 'Next records' }).click();
      assert.equal(await rows.count(), 24);
      await sample(`${preset}: context open in history`, toggleContext);
      await page.locator('#context-panel .context-message').first().waitFor();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
      await context.click();
      await page.locator('#context-panel').waitFor({ state: 'detached' });
      await trigger.click();
      await rows.first().waitFor({ state: 'detached' });
      reports.push({ preset, largestGroup: largestGroup.size, mountedPerPage: 24 });
    }

    if (!baseline && !source) {
      assert.ok(counts.historicalTools < 15, 'Collapsed groups should not mount their tool rows');
      assert.ok(counts.prose < 20 && counts.placeholders > 45, `Long history should render around the viewport: ${JSON.stringify(counts)}`);
      const visitTop = () => transcript.evaluate(element => element.scrollTo({ top: 0, behavior: 'instant' }));
      const visitTail = () => transcript.evaluate(element => element.scrollTo({ top: element.scrollHeight, behavior: 'instant' }));
      await visitTop();
      await transcript.getByText('Saved answer 0', { exact: true }).waitFor({ state: 'attached' });
      const early = transcript.locator('article.assistant').first();
      const trigger = early.locator('.historical-tool-group > button').first();
      assert.match(await trigger.innerText(), /^Historical tools \u00b7 \d+ records$/);
      await trigger.click();
      const tool = early.locator('.historical-tool-group details.process-tool').first();
      await tool.locator('summary').first().click();
      await tool.getByText(/Saved output 0\/0/).waitFor();
      assert.match(await tool.locator('summary').first().innerText(), /Outcome unknown/);
      await trigger.click();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      await tool.waitFor({ state: 'detached' });
      await trigger.click();
      assert.equal(await tool.getAttribute('data-expanded'), 'true', 'Child disclosure survives reopening the group');
      assert.ok(await early.locator('.process-tool.failed').count(), 'An explicit failure remains visible');
      for (const id of ['fixture-call-0-17', 'fixture-call-0-24']) {
        const index = history.findIndex(message => message.entryId === id);
        assert.equal(await early.locator(`details.process-tool.missing[data-message-index="${index}"]`).count(), 1,
          'A missing result and a dedicated historical question remain standalone');
      }
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
      await settings.getByRole('button', { name: 'Interface complexity', exact: true }).click();
      const modes = settings.getByRole('region', { name: 'Interface complexity' });
      await modes.getByRole('button', { name: 'Detailed', exact: true }).click();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true', 'Changing presets retains manual imported disclosure');
      await modes.getByRole('switch', { name: 'Group consecutive ordinary tool records' }).click();
      await modes.getByRole('switch', { name: 'Expand ordinary tool details by default' }).click();
      await settings.getByRole('button', { name: 'Close', exact: true }).click();
      await settings.waitFor({ state: 'hidden' });
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true', 'Custom cannot split or open archived groups');
      assert.equal(await early.locator('.historical-tool-group > button').last().getAttribute('aria-expanded'), 'false');
      await page.locator('button.window-sidebar-toggle').focus();
      await visitTail();
      await early.locator('.response-text').first().waitFor({ state: 'detached' });
      await visitTop();
      await trigger.waitFor();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true', 'Windowing retains a manual group choice');
      assert.equal(await tool.getAttribute('data-expanded'), 'true', 'Windowing retains a manual child choice');

      if (preset === 'simple') {
        await page.setViewportSize({ width: 1480, height: 880 });
        await page.waitForTimeout(400);
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        await page.getByRole('textbox', { name: 'Search sessions', exact: true }).fill('selectable');
        await page.getByRole('button', { name: 'Search chat history', exact: true }).click();
        await page.locator('.fulltext-hit').click();
        await page.locator('.fulltext-history [data-message-entry-id="assistant-40"][data-search-match]').waitFor();
        await page.getByRole('button', { name: 'Open and locate', exact: true }).click();
        await page.getByText('Search message located', { exact: true }).waitFor();
        const match = transcript.locator('[data-message-entry-id="assistant-40"][data-search-match]');
        assert.ok(await match.evaluate(element => {
          const rect = element.getBoundingClientRect();
          const viewport = element.closest('#conversation-scroll').getBoundingClientRect();
          return element === document.activeElement && rect.bottom > viewport.top && rect.top < viewport.bottom;
        }), 'The historical prose match remains visible and focused');
        const visible = () => match.evaluate(element => {
          const rect = element.getBoundingClientRect(), viewport = element.closest('#conversation-scroll').getBoundingClientRect();
          return rect.bottom > viewport.top && rect.top < viewport.bottom;
        });
        for (let index = 0; index < 2; index++) {
          await context.click();
          await page.locator('#context-panel .context-message').first().waitFor();
          await page.waitForTimeout(350);
          assert.ok(await visible(), 'Docking Context must not lose the historical reading position');
          await context.click();
          await page.locator('#context-panel').waitFor({ state: 'detached' });
          await page.waitForTimeout(350);
          assert.ok(await visible(), 'Closing Context must not jump to the tail');
        }
      }
    }
  }
  if (!baseline && !source) {
    for (const preset of ['standard', 'detailed']) {
      await page.goto(`${url}&preset=${preset}`);
      await page.locator('.response-text').last().waitFor();
      await page.evaluate(history => window.interactionFixture.setHistory(history), largeGroups());
      await transcript.getByText('Native answer', { exact: true }).waitFor({ state: 'attached' });
      for (const group of [transcript.locator('.historical-tool-group'), transcript.locator('.process-tool-group:not(.historical-tool-group)')]) {
        const trigger = group.locator('.tool-group-trigger');
        const rows = group.locator('details.process-tool');
        assert.equal(await rows.count(), 0);
        await trigger.click();
        assert.equal(await rows.count(), 24);
        const next = group.getByRole('button', { name: 'Next records' });
        await next.click();
        await rows.first().locator('summary').click();
        await group.getByText('Batch output 24', { exact: true }).waitFor();
        assert.equal(await rows.count(), 24);
        await trigger.click();
        await rows.first().waitFor({ state: 'detached' });
        await trigger.click();
        await group.getByText('Batch output 24', { exact: true }).waitFor();
        assert.equal(await rows.count(), 24);
      }
    }
  }
  assert.deepEqual(errors, []);
  if (hash) assert.equal(createHash('sha256').update(await readFile(source)).digest('hex'), hash, 'The replay must not write saved history');
  await writeFile(resolve(output, `${source ? 'local-import' : baseline ? 'baseline' : 'current'}.json`),
    JSON.stringify({ browser: browser.version(), messages: history.length, reports }, null, 2));
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
}
