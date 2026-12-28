import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import {
  sshBridgeCommand, sshId, sshOperations, sshProtocolVersion, sshReplyLimit, sshRequestLimit,
  type SshArgs, type SshConnection, type SshForward, type SshHello, type SshHostInput, type SshOperation, type SshValue,
} from '../src/ssh-workspace';
import { SshHosts, sshExecutable, type PinnedSshHost } from './ssh-hosts';
import { deploymentPayload, parseDeployment, probeDeployment } from './ssh-deploy';
import { safePreviewText } from './ssh-preview-policy';
import type { SshLabelTarget } from '../src/session-labels';

const maxPending = 32;
const maxForwards = 4;
const maxForwardStreams = 16;
const pinName = (id: string) => `known-${id}`;
const pinAlias = 'dfsc-host';

export function sshClientArgs(host: PinnedSshHost, pin: string, forwardPort?: number) {
  return ['-T', '-F', 'none',
    '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `HostKeyAlias=${pinAlias}`,
    '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', `UserKnownHostsFile=${pin}`,
    '-o', 'GlobalKnownHostsFile=none', '-o', 'KnownHostsCommand=none', '-o', 'UpdateHostKeys=no',
    '-o', 'VerifyHostKeyDNS=no', '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no',
    '-o', 'PermitLocalCommand=no', '-o', 'ClearAllForwardings=yes',
    '-o', 'PreferredAuthentications=publickey', '-o', 'PasswordAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=no', '-o', 'NumberOfPasswordPrompts=0',
    '-o', 'ConnectTimeout=16', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2',
    ...(host.identityFile ? ['-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', '-i', host.identityFile] : ['-o', 'IdentityFile=none']),
    '-p', String(host.port), '-l', host.username,
    ...(forwardPort === undefined ? [] : ['-W', `127.0.0.1:${forwardPort}`]),
    '--', host.hostname, ...(forwardPort === undefined ? [sshBridgeCommand] : [])];
}

function failure(stderr: string) {
  if (/host key verification failed|host identification has changed|required strict checking|no matching host key/i.test(stderr))
    return 'SSH_HOST_KEY_REJECTED';
  if (/permission denied|authentication failed/i.test(stderr)) return 'SSH_AUTH_FAILED';
  if (/no such file or directory|not found/i.test(stderr) && /dfsc-ssh\/connect|ssh-host/i.test(stderr)) return 'SSH_HOST_NOT_INSTALLED';
  if (/dfsc-ssh: SSH_HOST_NOT_RUNNING/.test(stderr)) return 'SSH_HOST_NOT_RUNNING';
  if (/timed out|connection refused|could not resolve|no route to host|network is unreachable|connection reset|connection closed by|broken pipe|connection abort/i.test(stderr)) return 'SSH_UNREACHABLE';
  return 'SSH_DISCONNECTED';
}

export function sshExitReason(stderr: string, exit: number | null, opening: boolean) {
  const reason = failure(stderr);
  // A remote command that exits before hello is not an established link going offline.
  if (opening && reason === 'SSH_DISCONNECTED' && exit !== 255 && exit !== null) return 'SSH_HOST_START_FAILED';
  return reason;
}

export function parseSshHello(value: unknown): SshHello {
  if (!value || typeof value !== 'object') throw new Error('SSH_INCOMPATIBLE_HOST');
  const { version, epoch, platform, arch, root } = value as Partial<SshHello>;
  if (version !== sshProtocolVersion || typeof epoch !== 'string' || !sshId.test(epoch)
    || !(platform === 'linux' && arch === 'x64' || platform === 'darwin' && arch === 'arm64')
    || typeof root !== 'string' || !root.startsWith('/') || root.length > 4096 || /[\x00-\x1f\x7f]/.test(root))
    throw new Error('SSH_INCOMPATIBLE_HOST');
  const { managed, catalog, modelServices, organize, guardedPreview } = value as SshHello;
  return { version, epoch, platform, arch, root, managed: managed === true, catalog: catalog === true,
    // The first v1 catalog bundles shipped after host-side filtering, before the explicit flag.
    guardedPreview: guardedPreview === undefined ? catalog === true : guardedPreview === true,
    ...(organize === true ? { organize } : {}),
    ...(managed === true && modelServices === true ? { modelServices: true } : {}) };
}

// A host can supply a flow identifier, never an arbitrary browser destination.
export function stepLoginUrl(region: unknown, flowId: unknown) {
  if ((region !== 'step_plan' && region !== 'step_plan_oversea') || typeof flowId !== 'string'
    || !/^[A-Za-z0-9._-]{1,128}$/.test(flowId)) throw new Error('SSH_INVALID_REQUEST');
  const domain = region === 'step_plan' ? 'platform.stepfun.com' : 'platform.stepfun.ai';
  return `https://${domain}/cli-login-remote?flow_id=${flowId}`;
}

class RpcConnection {
  private pending = new Map<string, {
    timer: NodeJS.Timeout; resolve: (value: unknown) => void; reject: (error: Error) => void;
  }>();
  private line = '';
  private opening = true;
  private closed = false;
  private stderr = '';
  constructor(private child: ChildProcessWithoutNullStreams, private onClose: (code: string) => void) {
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => this.receive(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4096);
    });
    child.once('error', (error: NodeJS.ErrnoException) => this.close(error.code === 'ENOENT' ? 'SSH_OPENSSH_MISSING' : 'SSH_UNREACHABLE'));
    child.once('close', code => this.close(sshExitReason(this.stderr, code, this.opening)));
    child.stdin.on('error', () => {
      // Exit classification comes from close, not from a write racing with it.
    });
  }
  get alive() { return !this.closed; }

  private receive(chunk: string) {
    if (this.closed) return;
    const lines = chunk.split('\n');
    lines[0] = this.line + lines[0];
    this.line = lines.pop()!;
    if (Buffer.byteLength(this.line) > sshReplyLimit) return this.close('SSH_INVALID_REPLY');
    for (const line of lines) {
      if (Buffer.byteLength(line) > sshReplyLimit) return this.close('SSH_INVALID_REPLY');
      try {
        const reply = JSON.parse(line);
        if (!reply || typeof reply.id !== 'string' || !sshId.test(reply.id) || typeof reply.ok !== 'boolean'
          || reply.ok && !Object.hasOwn(reply, 'value')) throw new Error();
        const wait = this.pending.get(reply.id);
        if (!wait) continue;
        if (!reply.ok && (!reply.error || typeof reply.error.code !== 'string' || !/^[a-z][a-z0-9-]{1,63}$/.test(reply.error.code)))
          throw new Error();
        this.pending.delete(reply.id);
        clearTimeout(wait.timer);
        this.opening = false;
        if (reply.ok) wait.resolve(reply.value);
        else wait.reject(new Error(reply.error.code));
      } catch { return this.close('SSH_INVALID_REPLY'); }
    }
  }

  request(op: SshOperation, args: unknown) {
    if (this.closed) return Promise.reject(new Error('SSH_DISCONNECTED'));
    if (this.pending.size >= maxPending || this.child.stdin.writableLength > sshRequestLimit * 2)
      return Promise.reject(new Error('SSH_REQUEST_BUSY'));
    const id = randomUUID();
    const line = JSON.stringify({ id, op, args });
    if (Buffer.byteLength(line) > sshRequestLimit) return Promise.reject(new Error('SSH_REQUEST_TOO_LARGE'));
    const compact = op === 'session.configure' && (args as SshArgs<'session.configure'>)?.setting?.type === 'compact';
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('SSH_REQUEST_TIMEOUT'));
      }, compact ? 610_000 : op === 'session.open' ? 90_000 : 25_000);
      timer.unref();
      this.pending.set(id, { timer, resolve, reject });
      this.child.stdin.write(`${line}\n`);
    });
  }

  close(code = 'SSH_DISCONNECTED') {
    if (this.closed) return;
    this.closed = true;
    this.child.stdin.destroy();
    this.child.kill();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(code));
    }
    this.pending.clear();
    this.onClose(code);
  }
}

type ForwardStream = { socket: Socket; child: ChildProcessWithoutNullStreams };
type ForwardListener = { server: Server; streams: Set<ForwardStream>; info?: SshForward };
type Attachment = {
  info: SshConnection; host: PinnedSshHost; rpc: RpcConnection; forwards: Map<string, ForwardListener>;
};

export class SshWorkspaceClient {
  private hostsStore: SshHosts;
  // Keep only IDs seen in the sidebar catalog, including after a disconnect.
  private labelTargets = new Map<string, Map<string, Set<string>>>();
  private attached = new Map<string, Attachment>();
  private opening = new Map<string, { rpc?: RpcConnection }>();
  private editing = new Set<string>();
  private transfers = new Set<ChildProcessWithoutNullStreams>();
  private testing = false;
  private generation = 0;
  constructor(private directory: string, private onDisconnected: (id: string, code: string) => void = () => {}) {
    this.hostsStore = new SshHosts(directory);
  }

  hosts() { return this.hostsStore.hosts(); }
  hasLabelTarget({ hostId, projectId, sessionId }: SshLabelTarget) {
    return this.labelTargets.get(hostId)?.get(projectId)?.has(sessionId) ?? false;
  }
  inspectHost(input: SshHostInput) { return this.hostsStore.inspectHost(input); }
  async testHost(probeId: string, expectedFingerprint: string) {
    if (this.testing) throw new Error('SSH_HOST_PROBE_BUSY');
    const host = this.hostsStore.verifiedProbe(probeId, expectedFingerprint);
    this.testing = true;
    try {
      const result = await this.runPinned(host, this.generation, probeDeployment);
      return parseDeployment(result);
    } finally { this.testing = false; }
  }
  async saveHost(probeId: string, expectedFingerprint: string, replaceId?: string) {
    if (!replaceId) return this.hostsStore.saveHost(probeId, expectedFingerprint, replaceId);
    const saved = await this.edit(replaceId, () => this.hostsStore.saveHost(probeId, expectedFingerprint, replaceId));
    if (saved.id !== replaceId) this.labelTargets.delete(replaceId);
    return saved;
  }

  async removeHost(hostId: string) {
    await this.edit(hostId, () => this.hostsStore.removeHost(hostId));
    this.labelTargets.delete(hostId);
  }

  private async edit<T>(id: string, operation: () => Promise<T>) {
    if (this.opening.has(id) || this.attached.has(id) || this.editing.has(id)) throw new Error('SSH_CONNECT_BUSY');
    this.editing.add(id);
    try { return await operation(); } finally { this.editing.delete(id); }
  }

  private spawn(host: PinnedSshHost, id: string, forwardPort?: number, attachOnly = false) {
    const args = sshClientArgs(host, pinName(id), forwardPort);
    if (attachOnly) args[args.length - 1] = 'exec "$HOME/.local/share/dfsc-ssh/connect" attach';
    return spawn(sshExecutable('ssh'), args,
      { cwd: this.directory, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  }

  private async runPinned(host: PinnedSshHost, generation: number, command: string, payload?: { header: string; archive: Buffer }) {
    const id = randomUUID(), pin = join(this.directory, pinName(id));
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeFile(pin, `${pinAlias} ssh-ed25519 ${host.publicKey}\n`, { flag: 'wx', mode: 0o600 });
    try {
      if (generation !== this.generation) throw new Error('SSH_DISCONNECTED');
      const args = sshClientArgs(host, pinName(id));
      args[args.length - 1] = `exec /bin/sh -c '${command.replaceAll("'", "'\\''")}'`;
      const child = spawn(sshExecutable('ssh'), args, { cwd: this.directory, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      this.transfers.add(child);
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, payload ? 300000 : 20000);
      try {
        return await new Promise<string>((resolve, reject) => {
          let text = '', stderr = '';
          child.stdout.setEncoding('utf8').on('data', chunk => {
            if (text.length > 4096) return;
            text += chunk;
            if (text.length > 4096) child.kill();
          });
          child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
          child.once('error', () => reject(new Error('SSH_OPENSSH_MISSING')));
          child.once('close', code => {
            if (generation !== this.generation) return reject(new Error('SSH_DISCONNECTED'));
            if (timedOut && !payload) return reject(new Error('SSH_REQUEST_TIMEOUT'));
            if (text.length > 4096) return reject(new Error(payload ? 'SSH_DEPLOY_FAILED' : 'SSH_HOST_CHECK_OUTPUT'));
            if (code === 0) return resolve(text);
            const reason = failure(stderr);
            reject(new Error(reason !== 'SSH_DISCONNECTED' ? reason : code === 70 ? 'SSH_DEPLOY_UNSUPPORTED'
              : payload ? 'SSH_DEPLOY_FAILED' : 'SSH_HOST_CHECK_FAILED'));
          });
          child.stdin.on('error', () => {});
          if (payload) child.stdin.write(payload.header);
          child.stdin.end(payload?.archive);
        });
      } finally { this.transfers.delete(child); clearTimeout(timer); }
    } finally { await unlink(pin).catch(() => {}); }
  }

  deployment(hostId: string) {
    return this.edit(hostId, async () => {
      const generation = this.generation;
      return parseDeployment(await this.runPinned(await this.hostsStore.require(hostId), generation, probeDeployment));
    });
  }

  install(hostId: string, digest: string, previous: string | undefined, path: string) {
    return this.edit(hostId, async () => {
      const generation = this.generation;
      const host = await this.hostsStore.require(hostId);
      const info = parseDeployment(await this.runPinned(host, generation, probeDeployment));
      const data = await deploymentPayload(info, digest, previous, path);
      await this.runPinned(host, generation, data.command, data);
    });
  }

  async connect(hostId: string, attachOnly = false): Promise<SshConnection> {
    if (this.opening.has(hostId) || this.editing.has(hostId)) throw new Error('SSH_CONNECT_BUSY');
    const existing = this.attached.get(hostId);
    if (existing?.rpc.alive) return existing.info;
    if (this.attached.size + this.opening.size >= 8) throw new Error('SSH_CONNECTION_LIMIT');
    const id = randomUUID();
    const opening: { rpc?: RpcConnection } = {};
    this.opening.set(hostId, opening);
    const pin = join(this.directory, pinName(id));
    try {
      const host = await this.hostsStore.require(hostId);
      if (this.opening.get(hostId) !== opening) throw new Error('SSH_DISCONNECTED');
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await writeFile(pin, `${pinAlias} ssh-ed25519 ${host.publicKey}\n`, { flag: 'wx', mode: 0o600 });
      if (this.opening.get(hostId) !== opening) throw new Error('SSH_DISCONNECTED');
      const rpc = opening.rpc = new RpcConnection(this.spawn(host, id, undefined, attachOnly), reason => {
        const attached = this.attached.get(hostId);
        if (attached?.info.id === id) {
          this.attached.delete(hostId);
          for (const forward of attached.forwards.values()) this.closeForward(forward);
          this.onDisconnected(id, reason);
        }
        void unlink(pin).catch(() => {});
      });
      const info = { ...parseSshHello(await rpc.request('hello', {})), id, hostId };
      if (attachOnly && !info.managed) throw new Error('SSH_INCOMPATIBLE_HOST');
      if (!rpc.alive || this.opening.get(hostId) !== opening) throw new Error('SSH_DISCONNECTED');
      this.attached.set(hostId, { info, host, rpc, forwards: new Map() });
      return info;
    } catch (error) {
      opening.rpc?.close();
      await unlink(pin).catch(() => {});
      throw error;
    } finally {
      if (this.opening.get(hostId) === opening) this.opening.delete(hostId);
    }
  }

  private require(connectionId: string) {
    for (const value of this.attached.values()) if (value.info.id === connectionId && value.rpc.alive) return value;
    throw new Error('SSH_DISCONNECTED');
  }
  attachmentScope(connectionId: string, args: SshArgs<'session.state'>) {
    const { info } = this.require(connectionId);
    if (args.epoch !== info.epoch || !args.projectId || !args.sessionId) throw new Error('SSH_INVALID_REQUEST');
    return JSON.stringify([info.hostId, args.projectId, args.sessionId]);
  }
  disconnect(connectionId: string) {
    this.require(connectionId).rpc.close();
  }
  detachAll() {
    this.generation++;
    this.labelTargets.clear();
    for (const transfer of this.transfers) transfer.kill();
    for (const opening of this.opening.values()) opening.rpc?.close();
    this.opening.clear();
    for (const connection of this.attached.values()) connection.rpc.close();
  }

  async call<Op extends Exclude<SshOperation, 'hello'>>(connectionId: string, op: Op, args: SshArgs<Op>): Promise<SshValue<Op>> {
    const connection = this.require(connectionId);
    if (typeof op !== 'string' || String(op) === 'hello' || !Object.hasOwn(sshOperations, op)
      || !args || typeof args !== 'object' || Array.isArray(args) || args.epoch !== connection.info.epoch)
      throw new Error('SSH_INVALID_REQUEST');
    if (op === 'file.read' && !connection.info.guardedPreview) throw new Error('SSH_PREVIEW_UPGRADE');
    const value = await connection.rpc.request(op, args);
    if (this.attached.get(connection.host.id) !== connection) throw new Error('SSH_DISCONNECTED');
    if (op === 'file.read' && !safePreviewText((value as { text?: unknown } | null)?.text))
      throw new Error('SSH_INVALID_REPLY');
    if (op === 'project.catalog' || op === 'session.list') {
      const hostId = connection.info.hostId;
      const projects = op === 'project.catalog' ? new Map<string, Set<string>>() : this.labelTargets.get(hostId) ?? new Map<string, Set<string>>();
      const catalog = op === 'project.catalog' ? value as SshValue<'project.catalog'>
        : [{ id: (args as SshArgs<'session.list'>).projectId, sessions: value as SshValue<'session.list'> }];
      for (const project of catalog) projects.set(project.id, new Set(project.sessions.map(item => item.id)));
      this.labelTargets.set(hostId, projects);
    }
    return value as SshValue<Op>;
  }

  forwards(connectionId: string) {
    return [...this.require(connectionId).forwards.values()].flatMap(forward => forward.info ? [forward.info] : []);
  }

  async forward(connectionId: string, remotePort: number) {
    const connection = this.require(connectionId);
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) throw new Error('SSH_INVALID_PORT');
    const existing = this.forwards(connectionId).find(forward => forward.remotePort === remotePort);
    if (existing) return existing;
    if (connection.forwards.size >= maxForwards) throw new Error('SSH_FORWARD_LIMIT');
    const id = randomUUID();
    const listener: ForwardListener = { server: createServer(), streams: new Set() };
    const { server, streams } = listener;
    connection.forwards.set(id, listener);
    server.on('connection', socket => {
      if (this.attached.get(connection.host.id) !== connection || !connection.forwards.has(id) || streams.size >= maxForwardStreams) {
        socket.destroy();
        return;
      }
      const child = this.spawn(connection.host, connection.info.id, remotePort);
      const stream = { socket, child };
      streams.add(stream);
      const close = () => {
        if (!streams.delete(stream)) return;
        child.stdin.destroy();
        child.kill();
        socket.destroy();
      };
      socket.once('error', close).once('close', close);
      child.once('error', close).once('close', close);
      child.stdin.once('error', close);
      child.stdout.once('error', close);
      child.stderr.resume();
      socket.pipe(child.stdin);
      child.stdout.pipe(socket);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, resolve);
      });
      const address = server.address();
      if (this.attached.get(connection.host.id) !== connection || !address || typeof address === 'string') throw new Error();
      server.on('error', () => {
        this.closeForward(listener);
        connection.forwards.delete(id);
      });
      return listener.info = { id, remotePort, localPort: address.port, url: `http://127.0.0.1:${address.port}/` };
    } catch {
      connection.forwards.delete(id);
      this.closeForward(listener);
      throw new Error('SSH_FORWARD_UNAVAILABLE');
    }
  }

  previewUrl(connectionId: string, forwardId: string) {
    const forward = this.require(connectionId).forwards.get(forwardId)?.info;
    if (!forward) throw new Error('SSH_FORWARD_UNAVAILABLE');
    return forward.url;
  }

  unforward(connectionId: string, forwardId: string) {
    const connection = this.require(connectionId);
    const listener = connection.forwards.get(forwardId);
    if (!listener) throw new Error('SSH_FORWARD_UNAVAILABLE');
    connection.forwards.delete(forwardId);
    this.closeForward(listener);
  }

  private closeForward(forward: ForwardListener) {
    forward.server.close();
    for (const { socket, child } of forward.streams) {
      socket.destroy();
      child.stdin.destroy();
      child.kill();
    }
    forward.streams.clear();
  }
}
