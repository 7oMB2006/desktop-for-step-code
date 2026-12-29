import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createNativeStepProfile, fingerprintNativeStepSource, NativeStepProfile, nativeStepProfileVariable } from '../electron/native-step-extension.ts';

const usage = `Usage from Desktop:
  pnpm native-extension init <new-profile>
  pnpm native-extension fingerprint <file.mjs-or-package-directory>
  pnpm native-extension install <profile> <saved-session.jsonl> <file.mjs-or-package-directory> <sha256>
  pnpm native-extension enable <profile> --trust-local-code
  pnpm native-extension disable <profile>
  pnpm native-extension rollback <profile>
  pnpm native-extension status <profile>
  pnpm native-extension launch <profile> [absolute-packaged-executable]`;

function status(profile: NativeStepProfile) {
  const selection = profile.status();
  console.log(JSON.stringify({ desktop: profile.desktop, runtime: profile.runtime, sessions: profile.sessions,
    state: selection?.enabled ? 'enabled' : 'disabled', selection }, null, 2));
}

async function main() {
  const [command, path, ...args] = process.argv.slice(2);
  const counts = new Map([['init', 0], ['fingerprint', 0], ['install', 3], ['enable', 1], ['disable', 0], ['rollback', 0], ['status', 0], ['launch', 0]]);
  const executable = command === 'launch' && args.length === 1 ? args[0] : undefined;
  if (!path || !executable && counts.get(command ?? '') !== args.length || command === 'enable' && args[0] !== '--trust-local-code')
    throw new Error(usage);
  if (command === 'init') return status(createNativeStepProfile(path));
  if (command === 'fingerprint') return console.log(JSON.stringify(fingerprintNativeStepSource(path), null, 2));
  const profile = new NativeStepProfile(path);
  if (command === 'status') return status(profile);
  const unlock = profile.lock();
  if (command === 'launch') {
    process.once('exit', unlock);
    process.env[nativeStepProfileVariable] = profile.root;
    status(profile);
    if (!executable) {
      await import('./dev.mjs');
      return;
    }
    if (!isAbsolute(executable) || !statSync(executable).isFile()) throw new Error('Choose an absolute packaged Desktop executable');
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|ELECTRON_NO_ASAR|NODE_OPTIONS|NODE_PATH)$/i.test(key)) delete env[key];
    const child = spawn(realpathSync.native(executable), [], { env, stdio: 'inherit', windowsHide: true });
    const interrupt = () => { child.kill(); };
    process.once('SIGINT', interrupt);
    try {
      const [code] = await once(child, 'exit');
      process.exitCode = code ?? 1;
    } finally { process.removeListener('SIGINT', interrupt); }
    return;
  }
  try {
    if (command === 'install') await profile.install(args[0]!, args[1]!, args[2]!);
    if (command === 'enable' || command === 'disable') profile.setEnabled(command === 'enable');
    if (command === 'rollback') profile.rollback();
    status(profile);
  } finally { unlock(); }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Native extension command failed');
  process.exitCode = 1;
});
