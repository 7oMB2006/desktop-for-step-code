import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, realpath, rmdir } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import type { PluginWebuiServiceAction, PluginWebuiServiceState } from '../src/capabilities';
import { optionalFile, plainFile, writePrivateData } from './plugin-files.mjs';
import { issuePluginWebuiTicket } from './plugin-webui-launch';
import { webuiDirectories } from './plugin-webui-storage';
import { capabilityFailureCode } from './capability-failure.mjs';
import type { BackgroundSource } from './plugin-background';

type Target = { id: string; instance: string; fingerprint: string; root: string; port: number; entry: string;
  icon?: import('../src/capabilities').CapabilityPluginIcon;
  desktopIcon?: import('../src/capabilities').PluginDesktop['icon'];
  background?: boolean;
  storage?: 'directories-v1';
  settings?: { protocol: string; request: (body: unknown, alive: () => boolean) => Promise<unknown> } };
type Service = { target: Target; port: number; key: Buffer; child: ChildProcess; exited: Promise<void>;
  taskId: string; startedAt: number; background?: BackgroundSource };
const fail = (code: string) => new Error(`capability:${code}`);
const validPort = (port: unknown): port is number => typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
const validInstance = (value: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value);

function occupied(port: number) {
  return new Promise<boolean>(resolve => {
    const socket = connect({ host: '127.0.0.1', port, timeout: 500 });
    const finish = (value: boolean) => { socket.destroy(); resolve(value); };
    socket.once('connect', () => finish(true));
    socket.once('error', error => finish((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED'));
    socket.once('timeout', () => finish(true));
  });
}

async function waitForExit(service: Service, timeout: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([service.exited.then(() => true),
      new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeout); })]);
  } finally { clearTimeout(timer); }
}

// CapabilityService serializes operations with verified installation reads and package mutations.
export class PluginWebuiServices {
  private readonly active = new Map<string, Service>();
  private readonly owned = new Set<Service>();
  constructor(private readonly root: string, private readonly node: string,
    private readonly onExit?: (instance: string, port: number, background?: BackgroundSource) => void) {}

  private directory(instance: string) {
    if (!validInstance(instance)) throw fail('stale');
    return `desktop-plugins/webui-managed/${instance}`;
  }

  private async saved(target: Target) {
    const path = `${this.directory(target.instance)}/port.json`;
    const bytes = await optionalFile(this.root, path, 256);
    if (!bytes) return { path, port: null, exists: false };
    let record;
    try { record = JSON.parse(bytes.toString('utf8')); } catch { throw fail('storage'); }
    if (record?.version !== 1 || record.port !== null && !validPort(record.port)) throw fail('storage');
    return { path, port: record.port as number | null, exists: true };
  }

  private current(instance: string, fingerprint: string) {
    const service = this.active.get(instance);
    if (service && service.target.fingerprint !== fingerprint) throw fail('stale');
    if (service && service.child.exitCode === null && service.child.signalCode === null) return service;
  }

  managedTasks() {
    return [...this.active.values()].filter(service =>
      service.child.exitCode === null && service.child.signalCode === null)
      .map(({ taskId, target, startedAt, port }) => ({ taskId, pluginId: target.id, startedAt, port,
        ...(target.icon && { icon: target.icon }), ...(target.desktopIcon && { desktopIcon: target.desktopIcon }) }));
  }

  taskIdentity(taskId: string) {
    const service = [...this.active.values()].find(candidate => candidate.taskId === taskId
      && candidate.child.exitCode === null && candidate.child.signalCode === null);
    if (!service) throw fail('stale');
    return { id: service.target.id, instance: service.target.instance, fingerprint: service.target.fingerprint,
      root: service.target.root };
  }

  assertTask(taskId: string, target: { id: string; instance: string; fingerprint: string; root: string }) {
    const identity = this.taskIdentity(taskId);
    if (identity.id !== target.id || identity.instance !== target.instance || identity.fingerprint !== target.fingerprint
      || identity.root !== target.root)
      throw fail('stale');
  }

  async ticket(instance: string, fingerprint: string) {
    const service = this.current(instance, fingerprint);
    if (!service) return;
    return { port: service.port, ticket: await issuePluginWebuiTicket(instance, service.port, service.key),
      backgroundSource: service.background };
  }

  assertUnused(id: string) {
    if ([...this.owned].some(service => service.target.id === id)) throw fail('webui-in-use');
  }

  maintenanceTask(target: { id: string; instance?: string; fingerprint: string; root: string }) {
    const matches = [...this.owned].filter(service => service.target.id === target.id);
    if (matches.length > 1 || matches.some(({ target: owner }) => owner.instance !== target.instance
      || owner.fingerprint !== target.fingerprint || owner.root !== target.root))
      throw fail('webui-in-use');
    return matches[0]?.taskId;
  }

  async stopForMaintenance(target: { id: string; instance?: string; fingerprint: string; root: string }) {
    if (!this.maintenanceTask(target)) return;
    try {
      await this.closeInstance(target.instance!);
      this.assertUnused(target.id);
    } catch {
      throw fail('webui-stop-failed');
    }
  }

  private async spawn(target: Target, port: number) {
    await plainFile(target.root, target.entry, 16 * 1024 * 1024);
    const profile = join(this.root, this.directory(target.instance), 'profile');
    await mkdir(profile, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const info = await lstat(profile);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(profile) !== profile) throw fail('invalid-path');
    const storage = target.storage === 'directories-v1' ? await webuiDirectories(this.root, target.instance) : undefined;
    const allowed = /^(?:systemroot|windir|path|tmp|temp|tmpdir|lang|lc_all|lc_ctype)$/iu;
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.test(name)));
    const key = randomBytes(32);
    const directory = target.background ? await mkdtemp(join(profile, 'background-offers-')) : undefined;
    const identity = directory ? await lstat(directory) : undefined;
    const child = spawn(this.node, [join(target.root, target.entry), '--dfsc-managed', '--port', String(port), '--profile', profile], {
      cwd: target.root, windowsHide: true, env: { ...env, HOME: this.root, USERPROFILE: this.root },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const exited = new Promise<void>(resolve => {
      child.once('exit', () => resolve());
      child.on('error', () => { if (child.pid === undefined) resolve(); });
    });
    const service: Service = { child, target, port, key, exited, taskId: randomUUID(), startedAt: Date.now() };
    if (directory && identity) {
      const seen = new Set<string>();
      const current = () => this.active.get(target.instance) === service
        && child.connected && child.exitCode === null && child.signalCode === null;
      service.background = { pluginId: target.id, instance: target.instance, current, claim: offer => {
        if (!current() || seen.has(offer)) throw fail('stale');
        if (seen.size >= 512) throw fail('busy');
        seen.add(offer);
        return { directory, identity };
      } };
    }
    this.owned.add(service);
    child.on('error', () => {});
    if (target.settings) {
      let pending = false;
      const alive = () => child.connected && child.exitCode === null && child.signalCode === null
        && this.active.get(target.instance) === service;
      child.on('message', value => {
        const message = value as { type?: string; id?: number; body?: unknown } | null;
        if (message?.type !== 'dfsc-webui-settings' || !Number.isSafeInteger(message.id)
          || Object.keys(message).some(key => !['type', 'id', 'body'].includes(key))) return;
        const send = (result: { data: unknown } | { error: string }) => {
          if (child.connected) child.send({ type: 'dfsc-webui-settings-result', id: message.id, ...result }, () => {});
        };
        if (pending || !alive()) { send({ error: pending ? 'busy' : 'stale' }); return; }
        pending = true;
        void target.settings!.request(message.body, alive).then(data => send({ data }), error =>
          send({ error: capabilityFailureCode(error) })).finally(() => { pending = false; });
      });
    }
    void exited.then(() => {
      this.owned.delete(service);
      if (directory) void rmdir(directory).catch(() => {});
      if (this.active.get(target.instance) === service) {
        this.active.delete(target.instance);
        this.onExit?.(target.instance, port, service.background);
      }
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const startupError = () => finish('webui-start-failed');
        const timeout = setTimeout(startupError, 10000);
        const finish = (error?: string) => {
          clearTimeout(timeout);
          child.off('message', reply);
          if (error) reject(fail(error)); else resolve();
        };
        const reply = (value: unknown) => {
          const message = value as { type?: string; port?: number } | null;
          if (message?.type === 'dfsc-webui-ready' && message.port === port) finish();
          else if (message?.type === 'dfsc-webui-port-in-use') finish('webui-port-in-use');
          else startupError();
        };
        child.on('message', reply);
        void exited.then(startupError);
        child.send({ type: 'dfsc-webui-init', instance: target.instance, fingerprint: target.fingerprint, ...storage,
          key: key.toString('base64url'), ...(target.settings ? { settings: target.settings.protocol } : {}),
          ...(directory && { backgroundOffers: directory }) },
        error => { if (error) startupError(); });
      });
      // Verify the actual HTTP listener, not just a claim on the child channel.
      await issuePluginWebuiTicket(target.instance, port, key).catch(() => { throw fail('webui-start-failed'); });
      return service;
    } catch (error) { await this.stop(service); throw error; }
  }

  private async stop(service: Service) {
    if (service.child.connected) service.child.disconnect();
    if (await waitForExit(service, 1200)) return;
    if (service.child.exitCode === null && service.child.signalCode === null) service.child.kill('SIGKILL');
    if (!await waitForExit(service, 3000)) throw fail('webui-stop-failed');
  }

  close() { return Promise.all([...this.owned].map(service => this.stop(service))); }
  closeInstance(instance: string) {
    return Promise.all([...this.owned].filter(service => service.target.instance === instance).map(service => this.stop(service)));
  }

  async control(target: Target, input: PluginWebuiServiceAction, taskId?: string, current = () => true): Promise<PluginWebuiServiceState> {
    const { instance, fingerprint } = target;
    if (!current()) throw fail('stale');
    if (taskId) this.assertTask(taskId, target);
    let running = this.current(instance, fingerprint);
    if (input.action === 'stop' && running) {
      await this.stop(running);
      running = undefined;
    }
    const saved = await this.saved(target);
    if (taskId && input.action !== 'stop') this.assertTask(taskId, target);
    const persist = (port: number | null) => writePrivateData(this.root, saved.path, { version: 1, port });
    let customPort = saved.port;
    if ('port' in input) {
      if (input.port !== null && !validPort(input.port)) throw fail('invalid-input');
      const port = input.port ?? target.port;
      if (input.action === 'save') {
        if (running) throw fail('busy');
        await persist(input.port);
      } else {
        if (input.action === 'start' && running) throw fail('busy');
        if (input.action === 'restart' && !running) throw fail('webui-offline');
        if (!saved.exists) await persist(saved.port);
        if (!current()) throw fail('stale');
        if (taskId) this.assertTask(taskId, target);
        if (running?.port === port) {
          await this.stop(running);
          running = undefined;
        }
        const candidate = await this.spawn(target, port);
        try {
          if (input.port !== saved.port) await persist(input.port);
          if (running) await this.stop(running);
        } catch (error) {
          await this.stop(candidate);
          if (input.port !== saved.port) await persist(saved.port);
          throw error;
        }
        this.active.set(instance, candidate);
        running = this.current(instance, fingerprint);
        if (!running) {
          this.active.delete(instance);
          throw fail('webui-start-failed');
        }
      }
      customPort = input.port;
    }
    if (running) return { customPort, state: 'running', activePort: running.port };
    const selected = customPort ?? target.port;
    return { customPort, state: await occupied(selected) ? 'occupied' : 'stopped' };
  }
}
