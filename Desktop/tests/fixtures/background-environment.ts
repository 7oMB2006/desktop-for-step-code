import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isolatedEnvironment } from '../../electron/runtime';

export const expectNotices = process.env.DFSC_TEST_BACKGROUND_NOTICES === '1';
export const backgroundJobVerifier = () => process.env.DFSC_TEST_BACKGROUND_JOB_VERIFIER;

export function completionNotice(last: string, receipt: string, slot: number, seen: Set<number>) {
  if (!expectNotices || !last.includes('<background-command-notice')) return false;
  const pid = receipt.match(/Started background command \(pid (\d+)\)/)?.[1];
  const log = receipt.match(/step-run-bg-\d+-[a-f0-9]+\.log/)?.[0];
  assert.ok(pid && log, 'Completion requires the original tool receipt');
  assert.ok(last.includes(`<background-command-notice pid="${pid}">`) && last.includes(log),
    'Completion belongs to another command');
  assert.ok(last.includes('</background-command-notice>') && last.includes('Exit status:'));
  assert.ok(!seen.has(slot), 'Duplicate completion');
  seen.add(slot);
  return true;
}

export async function backgroundEnvironment(profile: string, model: string) {
  await mkdir(join(profile, 'plugins'), { recursive: true });
  await writeFile(join(profile, 'plugins/.stepcode-preinstalled'), '["steppage"]');
  const guard = `const send = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input.url ?? input);
      if (url.origin !== ${JSON.stringify(new URL(model).origin)}) throw new Error('Only the local model fixture is available');
      return send(input, init);
    };`;
  const env = isolatedEnvironment(profile);
  env.NODE_OPTIONS = `--import=data:text/javascript;base64,${Buffer.from(guard).toString('base64')}`;
  env.STEPCODE_DISABLE_TELEMETRY = '1';
  return env;
}
