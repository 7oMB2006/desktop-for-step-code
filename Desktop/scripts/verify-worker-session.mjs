import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { build } from 'esbuild';

const bundle = await build({ write: false, bundle: true, jsx: 'automatic', format: 'iife', outdir: 'out',
  loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl' },
  stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
    import {createRoot} from 'react-dom/client';
    import {WorkerGrants} from './src/WorkerManagement';
    import {TranscriptArticle} from './src/transcript-window';
    import {WorkerSignature} from './src/WorkerIdentity';
    import './src/style.css';
    import './src/worker-sidebar.css';
    const client = {id:'pair',name:'Codex',revision:'one',model:'step-5',proposals:[],
      projects:[{id:'p',path:'D:/test',alias:'demo',isolated:true,repairs:true}]};
    const sender = {preset:'Codex',name:'Codex',border:'stripe'};
    createRoot(document.getElementById('root')).render(<div className="worker-panel">
      <WorkerGrants client={client} state={{binding:'test',projects:[]}} zh clear={()=>{}}
        act={async action=>{window.submitted=action;return true}}/>
      <TranscriptArticle user visible sender={sender} index={0} ordinal={0}>
        <div className="message-body"><WorkerSignature {...sender}/>Test</div>
      </TranscriptArticle></div>);`,
  } });
const browser = await chromium.launch({ executablePath: process.env.WORKER_TEST_BROWSER || undefined, headless: true });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  page.on('pageerror', e => console.error(e.message));
  for (const width of [920, 360]) {
    await page.setViewportSize({ width, height: 740 });
    await page.goto('about:blank');
    await page.setContent('<div id="root"></div>');
    for (const file of bundle.outputFiles)
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
      else await page.addScriptTag({ content: file.text });
    await page.getByText('已有会话', { exact: true }).click();
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.locator('select').inputValue(), 'off');
    await dialog.locator('select').selectOption('selected');
    const attachments = dialog.getByRole('switch', { name: '发送附件、取回本轮产物' });
    assert.equal(await attachments.isChecked(), false);
    const save = dialog.getByRole('button', { name: '保存' });
    assert.ok(await save.isDisabled());
    await dialog.locator('textarea').fill('stepcode-desktop://sessions/ordinary');
    await dialog.getByText('全部允许').click();
    assert.equal(await attachments.isChecked(), true);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    await save.click();
    assert.deepEqual(await page.evaluate(() => window.submitted.existing), { projects: ['p'], sessions: ['ordinary'],
      send: true, history: true, results: true, native: true, control: true, attachments: true });
    assert.ok(await page.locator('article.worker-request[data-border="stripe"] img').evaluate(img => img.naturalWidth > 0));
    await page.getByText('项目权限', { exact: true }).click();
    await dialog.getByLabel('项目别名').fill('renamed');
    await save.click();
    const legacy = await page.evaluate(() => window.submitted);
    assert.equal(legacy.execution, undefined);
    assert.deepEqual(legacy.projects, [{ path: 'D:/test', alias: 'renamed', isolated: true, repairs: true }]);
  }
  console.log('Existing session grants and sender shell passed at both widths.');
} finally { await browser.close(); }
