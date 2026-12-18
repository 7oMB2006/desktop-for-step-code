import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { launchDesktopAcceptance } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp } from './test-profile.mjs';

const preview = { provider: 'step', id: 'step-5-preview' };
for (const profile of ['step_plan', 'step_plan_oversea', 'platform_cn', 'platform_oversea']) {
  const data = await mkdtemp(join(tmpdir(), 'dfsc-step-retirement-'));
  const root = join(data, 'step-runtime');
  await mkdir(root);
  await writeFile(join(data, 'preferences.json'), JSON.stringify({ language: 'en', workspaces: [],
    preferredModel: preview, favoriteModels: [preview] }));
  await writeFile(join(root, 'auth.json'), JSON.stringify({ step: {
    type: 'oauth', profile, access: 'isolated-retirement-fixture', expires: Date.now() + 3600000,
  } }));
  await writeFile(join(root, 'config.toml'),
    'defaultProvider = "step"\ndefaultModel = "step-5-preview"\n[telemetry]\nenabled = false\n');
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { step: {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'isolated-fixture',
    models: [preview.id, 'step-5'].map(id => ({ id, name: id, contextWindow: 32768, maxTokens: 2048 })),
  } } }));
  const env = { ...process.env, DESKTOP_TEST_USER_DATA: data, DESKTOP_TEST_NO_FOCUS: '1',
    STEP_PROVIDER_API_URL: 'http://127.0.0.1:1/v1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.DESKTOP_VERIFY_EXE;
  const app = await launchDesktopAcceptance(electron, {
    ...(executablePath ? { executablePath } : { args: [resolve('.')] }), env, timeout: 60000,
  });
  try {
    const page = await app.firstWindow();
    await page.locator('.new-session').waitFor({ timeout: 60000 });
    const snapshot = await page.evaluate(() => window.desktop.snapshot());
    const plan = profile.startsWith('step_plan');
    assert.equal(snapshot.statusAccount.mode, plan ? 'plan' : 'api');
    assert.equal(snapshot.state.model.id, plan ? 'step-5' : preview.id);
    assert.deepEqual(snapshot.preferences.favoriteModels, [preview]);
    assert.equal(snapshot.models.some(m => m.provider === 'step' && m.id === preview.id), !plan);
    assert.equal(snapshot.runtimes.length, 0);
    console.log(`${profile}: legacy default, catalog and preserved favorite passed`);
  } finally {
    await closeDesktopFixtureAndWait(app);
  }
}
