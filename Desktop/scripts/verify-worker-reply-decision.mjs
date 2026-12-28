import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { build } from 'esbuild';

const bundle = await build({ write: false, bundle: true, jsx: 'automatic', format: 'iife', treeShaking: true, outdir: 'out',
  loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl' },
  stdin: { resolveDir: process.cwd(), contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
      import './src/style.css';
      import './src/layout.css';
      import {ReplyDecision, WorkerNotice} from './src/WorkerConversation';
      import {WorkerInspector} from './src/WorkerSidebar';
      import {AppTooltip} from './src/AppTooltip';
      const root = createRoot(document.getElementById('root'));
      window.usage = (language, evidence) => {
        const row = {caller:'WB', taskId:'fixture', attemptId:'attempt', phase:'end_turn', accepted:true, createdAt:1,
          worker:'default', model:'fixture', history:{total:1}, tools:[], resources:[], summary:'OK',
          evidence:{elapsedMs:100, reads:0, lists:0, failedTools:0, ...evidence}};
        const bridge = {workerDetail: async () => row};
        root.render(React.createElement(React.Fragment,null,React.createElement(AppTooltip),
          React.createElement(WorkerInspector,{key:JSON.stringify(evidence),row,bridge,language,inline:true,close(){}})));
      };
      window.notice = dailyNotice => {
        const row = {taskId:'test',attemptId:'interrupted',phase:'unconfirmed',dailyNotice};
        const bridge = {workerAction: async action => {
          if(action.type !== 'daily-notice' || action.taskId !== row.taskId || action.attemptId !== row.attemptId
            || action.binding !== 'account') throw Error('wrong action');
          window.notice(action.dismissed ? 'dismissed' : 'shown');
        }};
        root.render(React.createElement(WorkerNotice,{row,binding:'account',bridge,zh:true,inspect:()=>{window.inspected=true}}));
      };
      window.show = (release) => {
        const row = {caller:'WB', taskId:'test', attemptId:release, phase:'end_turn', disposition:'retain', release};
        const detail = {...row, summary:'Public reply'};
        const bridge = {workerDetail: async () => ({...detail}), workerAction: async action => {
          if(action.taskId !== row.taskId || action.attemptId !== row.attemptId || action.request !== 'retain') throw Error('wrong target');
          detail.decision = action.approve ? 'approved' : 'rejected';
        }};
        root.render(React.createElement(ReplyDecision,{key:release,row,bridge,zh:true}));
      }; window.show('confirmed');` } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.WORKER_TEST_BROWSER || undefined, headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  await page.setContent('<div id="root"></div>');
  for (const file of bundle.outputFiles)
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
  await page.getByRole('button', { name: '允许长期保留' }).click();
  await page.getByRole('status').filter({ hasText: '已允许长期保留' }).waitFor();
  await page.evaluate(() => window.show('unknown'));
  await page.getByText('运行资源尚未确认释放。').waitFor();
  assert.equal(await page.getByRole('button', { name: '允许长期保留' }).isDisabled(), true);
  await page.getByRole('button', { name: '拒绝' }).click();
  await page.getByRole('status').filter({ hasText: '申请已拒绝' }).waitFor();
  console.log('Inline retention approval, blocked reason and decline passed.');
  await page.evaluate(() => window.notice('shown'));
  await page.getByRole('button', { name: '查看未确认的执行记录' }).click();
  assert.equal(await page.evaluate(() => window.inspected), true);
  const hide = page.getByRole('button', { name: '从日常会话收起' });
  await hide.click();
  await page.getByRole('button', { name: '恢复到日常会话' }).click();
  await hide.waitFor();
  console.log('Unconfirmed execution inspection, dismissal and restore passed.');
  await page.setViewportSize({ width: 360, height: 660 });
  await page.evaluate(() => window.usage('zh', { requests: 3, reported: 1, inputTokens: 23, outputTokens: 4,
    usageGaps: { missing: 1, zero: 1 } }));
  const usage = page.getByRole('button', { name: '用量回报详情' });
  await usage.waitFor();
  await page.getByRole('button', { name: '关闭任务详情' }).press('Tab');
  const tip = page.getByRole('tooltip');
  assert.match(await tip.innerText(), /未返回用量 × 1\n仅返回全零 × 1\n已回报部分：输入 23 · 输出 4 tokens/);
  assert.equal(await usage.getAttribute('aria-description'), await tip.innerText());
  assert.ok(await usage.evaluate(el => {
    const label = document.createRange();
    label.selectNodeContents(el.closest('p'));
    label.setEndBefore(el);
    const style = getComputedStyle(el);
    const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    const icon = el.getBoundingClientRect();
    return ring > 0 && [...label.getClientRects()].every(line =>
      line.bottom <= icon.top - ring || line.right < icon.left - ring);
  }), 'Keyboard focus on the usage icon must leave the adjacent text clear');
  assert.ok(await tip.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
  }));
  await page.getByText('用量回报 1/3 · 总量未知').waitFor();
  await page.keyboard.press('Escape');
  await tip.waitFor({ state: 'detached' });
  await page.evaluate(() => window.usage('en', { requests: 3, reported: 0,
    usageGaps: { invalid: 1, ambiguous: 1, unsettled: 1 } }));
  await page.getByRole('button', { name: 'Usage report details' }).hover();
  assert.match(await tip.innerText(), /Invalid format × 1\nDuplicate or conflicting reports × 1\nUnsettled × 1/);
  await page.evaluate(() => window.usage('zh', { requests: 1, reported: 0 }));
  await page.getByText('用量回报 0/1 · 总量未知').waitFor();
  assert.equal(await usage.getAttribute('aria-description'), '缺少用量回报不代表免费。');
  await page.evaluate(() => window.usage('zh', { requests: 1, reported: 1, inputTokens: 23, outputTokens: 4 }));
  await page.getByText('用量回报 1/1 · 输入 23 · 输出 4 tokens').waitFor();
  assert.equal(await usage.count(), 0);
  assert.deepEqual(errors, []);
  console.log('Host usage gaps, partial numbers, old receipts and complete totals passed.');
} finally {
  await browser?.close();
}
