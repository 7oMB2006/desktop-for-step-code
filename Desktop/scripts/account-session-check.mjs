import { _electron as electron } from 'playwright';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchDesktopAcceptance, requireVisibleDesktop } from './desktop-acceptance.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
import { mkdtemp, retainTestProfile } from './test-profile.mjs';

const args = process.argv.slice(2);
const live = args.length === 1 && args[0] === '--live-cn';
if (args.length && !live) throw new Error('Expected no arguments or --live-cn');
const reason = 'Manual Step Plan authorization, session renewal and restart in an isolated account test';
if (live && requireVisibleDesktop(reason) !== 'foreground') throw new Error('Manual authorization required');
if (process.env.DESKTOP_KEEP_TEST_PROFILES === '1') throw new Error('Account tests require ephemeral profiles');
const profile = await mkdtemp(join(tmpdir(), 'dfsc-account-check-'));
const root = join(profile, 'step-runtime');
await mkdir(root);
await writeFile(join(root, 'config.toml'), '[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
// In foreground mode the splash otherwise becomes Playwright's first window.
const env = { ...process.env, DESKTOP_TEST_USER_DATA: profile, DESKTOP_TEST_NO_FOCUS: '1' };
delete env.DESKTOP_TEST_STARTUP_WINDOW;
delete env.DESKTOP_TEST_ACCOUNT_RENEWAL;
env.DESKTOP_TEST_OFFLINE_STEP_CATALOG = '1';
for (const name of Object.keys(env)) {
  if (/^(STEP|PI_|AI_AGENT|DESKTOP_DEV_URL|DESKTOP_VERIFY_|DFSC_)/i.test(name)) delete env[name];
}
let phase = 'launch';
let client;
async function launch(renewal = false) {
  client = await launchDesktopAcceptance(electron, { args: [resolve('.')], env: renewal
    ? { ...env, DESKTOP_TEST_ACCOUNT_RENEWAL: '1' } : env, timeout: 60000 },
    renewal ? { visibleReason: reason } : { controller: { DESKTOP_ACCEPTANCE_MODE: 'background' } });
  const page = await client.firstWindow();
  await page.locator('.connection .online').waitFor({ timeout: 60000 });
  return page;
}
async function close() {
  const current = client;
  client = undefined;
  try { await closeDesktopFixtureAndWait(current); }
  catch {
    retainTestProfile(profile);
    throw new Error('Could not verify isolated app shutdown');
  }
}
try {
  const page = await launch(live);
  phase = 'isolated profile check';
  const ready = await page.evaluate(async () => {
    const settings = await window.desktop.settings();
    return !settings.account.loggedIn && settings.account.sessionStatus === 'missing'
      && settings.profiles.some(p => p.id === 'step_plan' && p.credentialSource === 'browser')
      && typeof window.desktop.accountAllowance === 'function';
  });
  if (!ready) throw new Error();
  console.log('Isolated signed-out profile and Step Plan browser login available.');
  if (live) {
    phase = 'renewal probe readiness';
    if (!await client.evaluate(({ app }) => typeof app[Symbol.for('dfsc-account-renewal-check')] === 'function'))
      throw new Error();
    phase = 'browser authorization';
    await page.evaluate(async () => {
      await window.desktop.login('step_plan');
    });
    phase = 'account capability check';
    const result = await page.evaluate(async () => {
      const { account } = await window.desktop.settings();
      if (!account.loggedIn || account.profile !== 'step_plan') throw new Error();
      const allowance = await window.desktop.accountAllowance(false);
      return {
        accountSession: account.sessionStatus === 'present',
        userIdAvailable: !!account.userId,
        planKnown: allowance.plan?.state === 'known',
        quotaAvailable: !!allowance.quota || !!allowance.meters?.length,
        allowanceReady: allowance.status === 'ready',
      };
    });
    for (const name of ['auth.json', 'step-login.json']) {
      if (await stat(join(root, name)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      })) throw new Error();
    }
    if (!(await stat(join(root, 'auth.dpapi'))).size) throw new Error();
    console.log(JSON.stringify(result));
    if (!result.accountSession) throw new Error();
    phase = 'session renewal';
    const renewed = await client.evaluate(({ app }) => app[Symbol.for('dfsc-account-renewal-check')]());
    console.log(JSON.stringify({ renewed: renewed === true }));
    if (!renewed) process.exitCode = 1;
  }
  phase = 'isolated restart';
  await close();
  const restarted = await launch();
  const restored = await restarted.evaluate(async expected => {
    const { account } = await window.desktop.settings();
    return expected ? account.loggedIn && account.profile === 'step_plan' && account.sessionStatus === 'present'
      : !account.loggedIn && account.sessionStatus === 'missing';
  }, live);
  if (!restored) throw new Error();
  console.log(live ? 'Encrypted session restored after restart.' : 'Signed-out restart rehearsal passed.');
} catch {
  console.error(`Account check stopped: ${phase}.`);
  process.exitCode = 1;
} finally {
  if (client) {
    try { await close(); }
    catch {
      console.error('Could not verify isolated app shutdown.');
      process.exitCode = 1;
    }
  }
}
