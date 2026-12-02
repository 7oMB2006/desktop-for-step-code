import { spawn } from 'node:child_process';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { commit as v018 } from '../../patches/v018/manifest.json';
import { sshReplyLimit } from '../src/ssh-workspace';
import { isolatedEnvironment } from './runtime';
import { SshWorkspaceHost } from './ssh-host-core';
import { SshHostHistory } from './ssh-host-history';
import { bridgeHostSocket, connectHostSocket, HostSocketUnavailable, listenHostSocket, privateProfile } from './ssh-host-socket';
import { SshHostWorkspaces } from './ssh-host-workspaces';
import { terminalEnvironment } from './terminal-policy';

const usage = 'Usage: node ssh-host.cjs (serve|start|bridge) --config /absolute/config.json';
class CliError extends Error {}

function absolute(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4096 || !isAbsolute(value) || /[\0\r\n]/.test(value))
    throw new CliError('SSH host paths must be absolute.');
  return value;
}

async function file(path: string) {
  const resolved = await realpath(path);
  if (!(await lstat(resolved)).isFile()) throw new CliError('A required SSH host file is missing.');
  return resolved;
}

async function privateFile(path: string, optional = false) {
  const info = await lstat(path).catch(error => {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  if (info && (!info.isFile() || info.uid !== process.getuid!() || (info.mode & 0o077) !== 0))
    throw new CliError('SSH host configuration and credential files must be private regular files (mode 0600).');
  return info;
}

async function config(path: string) {
  const info = await privateFile(path);
  if (!info || info.size > 65536) throw new CliError('SSH host config is missing or exceeds 64 KiB.');
  const value = JSON.parse(await readFile(path, 'utf8'));
  if (!value || typeof value !== 'object' || !Array.isArray(value.workspaces)
    || value.workspaces.length < 1 || value.workspaces.length > 32)
    throw new CliError('SSH host config needs an isolated profile, a staged runtime, and 1 to 32 workspaces.');
  return {
    profile: absolute(value.profile), runtime: absolute(value.runtime),
    workspaces: value.workspaces.map(absolute) as string[], node: value.node === undefined ? undefined : absolute(value.node),
    terminalHost: value.terminalHost === undefined ? undefined : absolute(value.terminalHost),
  };
}

async function start(path: string, profile: string) {
  const already = await connectHostSocket(profile).catch(() => undefined);
  if (already) { already.destroy(); throw new CliError('An SSH host is already running for this profile.'); }
  const processRef = spawn(process.execPath, [__filename, 'serve', '--config', path], { detached: true, stdio: 'ignore' });
  let failed = false;
  processRef.once('error', () => { failed = true; });
  processRef.once('exit', () => { failed = true; });
  try {
    for (let attempt = 0; attempt < 40 && !failed; attempt++) {
      const socket = await connectHostSocket(profile).catch(() => undefined);
      if (socket) {
        socket.destroy();
        process.stdout.write('DFSC SSH host started.\n');
        return;
      }
      await setTimeout(100);
    }
    if (!failed) processRef.kill('SIGTERM');
    throw new CliError('SSH host did not become ready. Run serve in the foreground to check the configuration.');
  } finally { processRef.unref(); }
}

async function serve(settings: Awaited<ReturnType<typeof config>>, profile: string,
  platform: 'darwin' | 'linux', arch: 'x64' | 'arm64') {
  const manifestPath = join(settings.runtime, 'manifest.json');
  const manifestInfo = await lstat(manifestPath).catch(() => undefined);
  const manifest = manifestInfo?.isFile() && manifestInfo.size <= 64 * 1024
    ? await readFile(manifestPath, 'utf8').then(text => JSON.parse(text)).catch(() => undefined)
    : undefined;
  if (manifest?.layout !== 'dfsc-ssh-host-v1' || manifest.commit !== v018
    || manifest.platform !== platform || manifest.arch !== arch || manifest.entry !== 'step/dist/bundle/step.js')
    throw new CliError('Stage the pinned DFSC SSH host runtime for this OS and architecture before starting it.');
  const storage = join(profile, 'step');
  for (const path of [storage, join(storage, 'agent'), join(storage, 'sessions')]) {
    await mkdir(path, { mode: 0o700, recursive: true });
    const info = await lstat(path);
    if (!info.isDirectory() || info.uid !== process.getuid!() || (info.mode & 0o077) !== 0 || await realpath(path) !== path)
      throw new CliError('Step Code storage must stay inside the private SSH host profile.');
  }
  await privateFile(join(storage, 'auth.json'), true);
  await privateFile(join(storage, 'legacy-auth.json'), true);
  const node = await file(settings.node ?? join(settings.runtime, 'node/node'));
  const entry = await file(join(settings.runtime, 'step/dist/bundle/step.js'));
  const terminalHost = await file(settings.terminalHost ?? join(settings.runtime, 'terminal-runtime/host.cjs'));
  const host = new SshWorkspaceHost({
    workspaces: await SshHostWorkspaces.create(settings.workspaces, profile),
    history: await SshHostHistory.create(profile, storage),
    node, entry, terminalHost, platform, arch,
    environment: { ...isolatedEnvironment(storage, terminalEnvironment(process.env)),
      STEP_PERMISSION_PRESET: 'ask', STEP_DISABLE_CRON: '1', STEP_DISABLE_GOAL: '1',
      STEP_DISABLE_WORKFLOW: '1', STEP_DISABLE_SUBAGENT_BACKGROUND: '1' },
  });
  const listener = await listenHostSocket(profile, request => host.invoke(request), sshReplyLimit);
  const onSignal = () => { void stop(); };
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    const results = await Promise.allSettled([listener.close(), host.shutdown()]);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (results.some(result => result.status === 'rejected')) {
      process.stderr.write('DFSC SSH host shutdown was not confirmed.\n');
      process.exitCode = 1;
    }
  }
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.stdout.write('DFSC SSH host ready.\n');
}

async function main() {
  const platform = process.platform, arch = process.arch;
  if (!(platform === 'linux' && arch === 'x64' || platform === 'darwin' && arch === 'arm64')
    || !process.getuid || process.getuid() === 0)
    throw new CliError('Run the DFSC SSH host as an ordinary user on Linux x64 or macOS ARM64.');
  process.umask(0o077);
  const [command, flag, path, ...extra] = process.argv.slice(2);
  if (!['serve', 'start', 'bridge'].includes(command) || flag !== '--config' || !path || extra.length)
    throw new CliError(usage);
  const configPath = absolute(path);
  const settings = await config(configPath);
  const profile = await privateProfile(settings.profile, command !== 'bridge');
  if (command === 'bridge') return bridgeHostSocket(profile, process.stdin, process.stdout);
  if (command === 'start') return start(configPath, profile);
  return serve(settings, profile, platform, arch);
}

void main().catch(error => {
  process.stderr.write(`${error instanceof HostSocketUnavailable ? 'dfsc-ssh: SSH_HOST_NOT_RUNNING' : error instanceof CliError ? error.message :
    'DFSC SSH host unavailable. Check the private config, profile, runtime, and supervisor on the host.'}\n`);
  process.exitCode = 1;
});
