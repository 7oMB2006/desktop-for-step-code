import { spawn } from 'node:child_process';
import { lstat, mkdir, readFile, readlink, realpath, rename, rmdir, symlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { dirname, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import { commit as v018 } from '../../patches/v018/manifest.json';
import { sshReplyLimit } from '../src/ssh-workspace';
import { isolatedEnvironment } from './runtime';
import { SshWorkspaceHost } from './ssh-host-core';
import { SshHostHistory } from './ssh-host-history';
import { bridgeHostSocket, connectHostSocket, HostSocketUnavailable, listenHostSocket, privateProfile } from './ssh-host-socket';
import { managedPath, SshHostWorkspaces } from './ssh-host-workspaces';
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
    managed: value.managed === true, config: path,
    profile: absolute(value.profile), runtime: absolute(value.runtime),
    workspaces: value.workspaces.map(absolute) as string[], node: value.node === undefined ? undefined : absolute(value.node),
    terminalHost: value.terminalHost === undefined ? undefined : absolute(value.terminalHost),
  };
}

async function start(path: string, profile: string, reuse = false) {
  const already = await connectHostSocket(profile).catch(() => undefined);
  if (already) { already.destroy(); if (reuse) return; throw new CliError('An SSH host is already running for this profile.'); }
  const runtime = reuse ? (await config(path)).runtime : undefined;
  const processRef = spawn(runtime ? join(runtime, 'node/node') : process.execPath,
    [runtime ? join(runtime, 'ssh-host.cjs') : __filename, 'serve', '--config', path], { detached: true, stdio: 'ignore' });
  let failed = false;
  processRef.once('error', () => { failed = true; });
  processRef.once('exit', () => { failed = true; });
  try {
    for (let attempt = 0; attempt < 40 && !failed; attempt++) {
      const socket = await connectHostSocket(profile).catch(() => undefined);
      if (socket) {
        socket.destroy();
        if (!reuse) process.stdout.write('DFSC SSH host started.\n');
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
  await privateFile(join(storage, 'step-login.json'), true);
  const node = await file(settings.node ?? join(settings.runtime, 'node/node'));
  const entry = await file(join(settings.runtime, 'step/dist/bundle/step.js'));
  const terminalHost = await file(settings.terminalHost ?? join(settings.runtime, 'terminal-runtime/host.cjs'));
  const host = new SshWorkspaceHost({
    onIdleStop: () => void stop(),
    workspaces: await SshHostWorkspaces.create(settings.workspaces, profile, settings.managed ? {
      home: await realpath(homedir()), profile, config: settings.config, runtime: settings.runtime,
    } : undefined),
    history: await SshHostHistory.create(profile, storage),
    node, entry, terminalHost, platform, arch,
    goalInput: await file(join(settings.runtime, 'ssh-goal-input.mjs')),
    projectRules: await file(join(settings.runtime, 'project-instructions.mjs')),
    modelAdmin: settings.managed ? await file(join(settings.runtime, 'ssh-model-admin.mjs')) : undefined,
    environment: { ...isolatedEnvironment(storage, terminalEnvironment(process.env)),
      STEP_PERMISSION_PRESET: 'ask', STEP_DISABLE_CRON: '1', STEP_DISABLE_SUBAGENT_BACKGROUND: '1' },
  });
  const listener = await listenHostSocket(profile, (request, lifetime) => host.invoke(request, lifetime), sshReplyLimit);
  const onSignal = () => { void stop(); };
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    // The socket is the barrier for an installer sharing this profile.
    const results = await Promise.allSettled([host.shutdown()]);
    await listener.close();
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

async function withInstallLock<T>(base: string, run: () => Promise<T>) {
  const lock = `${base}.lock`;
  for (let i = 0; ; i++) {
    try { await mkdir(lock, { mode: 0o700 }); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || i >= 60) throw error;
      await setTimeout(100);
    }
  }
  try { return await run(); } finally { await rmdir(lock); }
}

async function exists(path: string) {
  try { await lstat(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return false; }
}

async function drainForUpgrade(profile: string) {
  if (!await exists(join(profile, 'dfsc.sock'))) return;
  const socket = await connectHostSocket(profile);
  const reader = createInterface({ input: socket });
  const lines = reader[Symbol.asyncIterator]();
  const timer = globalThis.setTimeout(() => socket.destroy(), 10000);
  try {
    const call = async (op: string, args: object) => {
      const id = randomUUID();
      socket.write(`${JSON.stringify({ id, op, args })}\n`);
      const line = await lines.next();
      if (line.done) throw new CliError('Host closed before acknowledging the request');
      const reply = JSON.parse(line.value);
      if (reply.id !== id || !reply.ok) throw new CliError('SSH host is busy or unavailable');
      return reply.value;
    };
    const hello = await call('hello', {});
    if (!hello.managed) throw new CliError('Not a managed host');
    await call('host.stop', { epoch: hello.epoch });
    for (let i = 0; i < 100; i++) {
      if (!await exists(join(profile, 'dfsc.sock'))) return;
      await setTimeout(100);
    }
    throw new CliError('SSH host did not drain');
  } finally { clearTimeout(timer); reader.close(); socket.destroy(); }
}

async function provision() {
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += chunk;
    if (input.length > 32768) throw new CliError('Invalid deployment request');
  }
  const { digest, previous, path } = JSON.parse(input);
  const valid = (id: unknown) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
  if (!valid(digest) || (previous !== undefined && !valid(previous))) throw new CliError('Invalid release');
  const home = await realpath(homedir());
  const base = join(home, '.local/share/dfsc-ssh');
  if (await realpath(dirname(base)) !== dirname(base)) throw new CliError('Unsafe installation path');
  const candidate = dirname(__filename);
  const manifest = JSON.parse(await readFile(join(candidate, 'manifest.json'), 'utf8'));
  if (manifest.commit !== v018 || manifest.layout !== 'dfsc-ssh-host-v1' || manifest.platform !== process.platform
    || manifest.node !== process.version || manifest.arch !== process.arch) throw new CliError('Incompatible bundle');
  require(join(candidate, 'terminal-runtime/node_modules/node-pty'));
  const profile = join(base, 'profile'), runtime = join(base, 'current'), configPath = join(base, 'host.json');
  const release = `release-${digest}`;
  await withInstallLock(base, async () => {
    const activate = async (name: string) => {
      const link = join(base, `.switch-${randomUUID()}`);
      await symlink(name, link);
      await rename(link, runtime);
    };
    const target = join(base, release);
    if (await exists(target)) throw new CliError('Release directory already exists');
    if (previous) {
      await privateProfile(base);
      await privateFile(join(base, '.dfsc-managed-v1'));
      const settings = await config(configPath);
      if (!settings.managed || settings.profile !== profile || settings.runtime !== runtime
        || await readlink(runtime) !== `release-${previous}`) throw new CliError('Managed host changed');
      await drainForUpgrade(profile);
    } else {
      const project = await managedPath(home, absolute(path));
      const prepared = join(dirname(candidate), 'prepared');
      await mkdir(prepared, { mode: 0o700 });
      await writeFile(join(prepared, 'host.json'), JSON.stringify({ managed: true, runtime, profile, workspaces: [project] }), { flag: 'wx', mode: 0o600 });
      await writeFile(join(prepared, '.dfsc-managed-v1'), '1\n', { flag: 'wx', mode: 0o600 });
      const wrapper = '#!/bin/sh\nset -eu\nbase="$HOME/.local/share/dfsc-ssh"\n' +
        'mode=bridge\nif [ "${1:-}" = attach ]; then mode=attach; fi\n' +
        'exec "$base/current/node/node" "$base/current/ssh-host.cjs" "$mode" --config "$base/host.json"\n';
      await writeFile(join(prepared, 'connect'), wrapper, { flag: 'wx', mode: 0o700 });
      await rename(candidate, join(prepared, release));
      await symlink(release, join(prepared, 'current'));
      if (await exists(base)) throw new CliError('Existing installation');
      await rename(prepared, base);
    }
    try {
      if (previous) {
        await rename(candidate, target);
        await activate(release);
      }
      await start(configPath, await privateProfile(profile, true), true);
    } catch (error) {
      if (previous) {
        await activate(`release-${previous}`);
        if (await exists(target)) await rename(target, candidate);
        await start(configPath, profile, true);
      } else await rename(base, join(dirname(candidate), 'failed-install'));
      throw error;
    }
  });
}

async function main() {
  const platform = process.platform, arch = process.arch;
  if (!(platform === 'linux' && arch === 'x64' || platform === 'darwin' && arch === 'arm64')
    || !process.getuid || process.getuid() === 0)
    throw new CliError('Run the DFSC SSH host as an ordinary user on Linux x64 or macOS ARM64.');
  process.umask(0o077);
  const [command, flag, path, ...extra] = process.argv.slice(2);
  if (command === 'provision' && !flag) return provision();
  if (!['serve', 'start', 'bridge', 'attach'].includes(command) || flag !== '--config' || !path || extra.length)
    throw new CliError(usage);
  const configPath = absolute(path);
  const settings = await config(configPath);
  const profile = await privateProfile(settings.profile, command !== 'attach' && (command !== 'bridge' || settings.managed));
  if (command === 'attach') return bridgeHostSocket(profile, process.stdin, process.stdout);
  if (command === 'bridge') {
    if (settings.managed) await withInstallLock(dirname(configPath), () => start(configPath, profile, true));
    return bridgeHostSocket(profile, process.stdin, process.stdout);
  }
  if (command === 'start') return start(configPath, profile);
  return serve(settings, profile, platform, arch);
}

void main().catch(error => {
  process.stderr.write(`${error instanceof HostSocketUnavailable ? 'dfsc-ssh: SSH_HOST_NOT_RUNNING' : error instanceof CliError ? error.message :
    'DFSC SSH host unavailable. Check the private config, profile, runtime, and supervisor on the host.'}\n`);
  process.exitCode = 1;
});
