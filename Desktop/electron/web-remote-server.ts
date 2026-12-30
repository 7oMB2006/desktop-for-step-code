import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { WebRemoteCatalog, WebRemoteCertificate, WebRemoteNetwork, WebRemoteProject, WebRemoteSnapshot } from '../src/web-remote';
import { isWebRemoteActivityStatus, type WebRemoteActivity, type WebRemoteControls, type WebRemoteInspector,
  type WebRemoteMobileCompose, type WebRemoteMobileLive, type WebRemoteMobileState, type WebRemoteModelOptions,
  type WebRemotePermissionResult, type WebRemoteSendStatus } from '../src/web-remote';
import type { CronHost, CronTask, Message, PermissionPreset, SessionReadingResult } from '../src/contracts';
import type { UsageOverview } from '../src/usage-overview';
import type { RemoteScheduleWrite } from '../src/web-remote-project-tools';
import { privateIPv4, sameWebSubnet } from './web-remote-network';
import { inspectWebRemoteTLS, type WebRemoteAssets, type WebRemoteTLS } from './web-remote-tls';
import { assertWebRoots, webDirectory, webPathKey, type WebRemoteRoot } from './web-remote-scope';
import { webTranscriptPage } from './web-remote-transcript';
import { readEmbeddedMedia, readTranscriptMedia, TranscriptMedia } from './web-remote-media';
import { webTurnChanges } from './web-remote-inspector';
import { webRemoteCsp } from './web-remote-csp';
import { androidLanOrigin } from '../src/web-remote-android';
import { mobileModelCatalog, mobileModelChoice, parseMobileCompose, validWebRemoteMessage } from './web-remote-compose';
import { isPermissionPreset } from './permission-status';
import { MobilePermissionConsent, parseMobilePermissionAnswer, type MobilePermissionInteraction } from './web-remote-permission';
import { parseScheduleWrite, remoteSchedules, type RemoteCronOverview } from './web-remote-schedules';

const cookieName = '__Host-dfsc-web';
const nonce = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const equal = (left: string, right: string) => {
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};
const text = (value: string, limit = 200) => value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '').slice(0, limit);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const workspaceProjectLimit = 500;
type Phase = { csrf: string; expiresAt: number; address: string; candidateId?: string };
type Grants = { canSend?: true; canControl?: true; canAutoApprove?: true; canSchedule?: true };
type Access = { kind: 'scoped'; roots: WebRemoteRoot[] } | { kind: 'workspace' };
type Candidate = { id: string; name: string; address: string; expiresAt: number; preauth: string; client?: 'android';
  workbench?: true; workspaceAccess?: true; authorization?: { access: Access; grants: Grants } };
type Device = { id: string; name: string; address: string; expiresAt: number; csrf: string; access: Access; grants: Grants;
  client?: 'android'; workbench?: true; scheduleRequests?: Set<string>;
  permissionEdit?: PermissionEdit; firstSend?: MobilePermissionConsent; media?: TranscriptMedia };
type WebSession = { id: string; cwd: string; name?: string; modified?: string };
type SendReceipt = { id: string; fingerprint: string; status: WebRemoteSendStatus; session?: WebSession; consent?: MobilePermissionConsent };
type PermissionEdit = { id: string; target: string; expected: PermissionPreset; preset: PermissionPreset;
  status: WebRemotePermissionResult['status']; consent: MobilePermissionConsent };
type LiveControls = WebRemoteControls & { id: string; cwd: string;
  decide(id: string, option: number, form: unknown): boolean;
  interrupt?(id: string): Promise<boolean> };
export interface WebRemoteHost {
  acceptanceHostname?: string;
  androidCertificate?(address: string): Promise<WebRemoteTLS>;
  networks(): Promise<WebRemoteNetwork[]>;
  confirmPublicNetwork(network: WebRemoteNetwork, client?: 'android'): Promise<boolean>;
  projects(): WebRemoteProject[];
  registeredProjects(): WebRemoteProject[];
  refreshSessions(signal: AbortSignal): Promise<void>;
  sessions(): WebSession[];
  activity(): Iterable<{ id: string; cwd: string; status: string }>;
  liveTranscripts(): Iterable<{ id: string; cwd: string; messages: Message[]; running?: boolean; sendReady?: boolean }>;
  mobileState?(id: string, cwd: string): WebRemoteMobileState;
  mobilePermission?(id: string, cwd: string, expected: PermissionPreset, preset: PermissionPreset, recheck: () => Promise<void>,
    valid: () => void, consent: MobilePermissionInteraction): Promise<Exclude<WebRemotePermissionResult['status'], 'pending'>>;
  mobileSpeech?(wav: Uint8Array, signal: AbortSignal, current: () => boolean): Promise<string>;
  mobileModels?(id: string | undefined, cwd: string | undefined): Promise<WebRemoteModelOptions>;
  tasks?(id: string, cwd: string, signal: AbortSignal, includeAgentActivity: boolean): Promise<WebRemoteInspector['tasks']>;
  projectUsage?(cwd: string): Promise<UsageOverview>;
  schedules?(cwd: string): Promise<RemoteCronOverview>;
  writeSchedule?(cwd: string, host: CronHost, task: CronTask | undefined, input: RemoteScheduleWrite, autoApprove: boolean,
    recheck: () => Promise<void>, valid: () => void): Promise<void>;
  controls?(matching: (id: string, cwd: string) => boolean): Iterable<LiveControls>;
  recordSend?: (id: string, status: WebRemoteSendStatus) => Promise<void>;
  sendText?: (id: string, cwd: string, message: string, recheck: () => Promise<void>, valid: () => void)
    => Promise<Exclude<WebRemoteSendStatus, 'pending'>>;
  createText?: (cwd: string, message: string, recheck: () => Promise<void>, valid: () => void)
    => Promise<{ status: Exclude<WebRemoteSendStatus, 'pending'>; session?: WebSession }>;
  // With neither a session ID nor a cwd, this is a new Desktop-owned independent chat.
  sendMobile?: (id: string | undefined, cwd: string | undefined, message: string, options: WebRemoteMobileCompose,
    recheck: () => Promise<void>, valid: () => void, consent?: MobilePermissionInteraction)
    => Promise<{ status: Exclude<WebRemoteSendStatus, 'pending'>; session?: WebSession }>;
  sessionVisible(id: string, cwd: string): boolean;
  transcript(id: string, cwd: string, signal: AbortSignal): Promise<SessionReadingResult>;
  available(): boolean;
  assets(): Promise<WebRemoteAssets>;
}

// The listener exposes scoped projections and explicit actions, never generic RPC or file routes.
export class WebRemoteServer {
  private server?: Server;
  private sockets = new Set<Socket>();
  private socketOwners = new Map<Socket, string>();
  private preauth = new Map<string, Phase>();
  private candidates = new Map<string, Candidate>();
  private devices = new Map<string, Device>();
  private receipts = new Map<string, SendReceipt>();
  private attempts = new Map<string, { at: number; count: number }>();
  private pairing?: { code: string; expiresAt: number; attempts: number; client?: 'android' };
  private epoch = '';
  private revision = 0;
  private status: WebRemoteSnapshot['status'] = 'off';
  private network?: WebRemoteNetwork;
  private networks: WebRemoteNetwork[] = [];
  private imported?: { tls: WebRemoteTLS; certificate: WebRemoteCertificate };
  private certificate?: WebRemoteCertificate;
  private androidOnly = false;
  private assets: WebRemoteAssets = new Map();
  private url?: string;
  private error?: WebRemoteSnapshot['error'];
  private timer?: ReturnType<typeof setInterval>;
  private checking?: Promise<void>;
  private checkedAt = 0;
  private reading = 0;
  private mediaReads = 0;
  private inspecting = 0;
  private scheduleReads = 0;
  private modelReads = 0;
  private scheduleWrites = new Set<string>();
  private catalogRead?: { controller: AbortController; result: Promise<void>;
    settled: boolean; retryAt: number };
  constructor(private host: WebRemoteHost, private changed: (state: WebRemoteSnapshot) => void,
    private now = Date.now) {}

  snapshot(): WebRemoteSnapshot {
    const certificate = this.androidOnly ? this.certificate : this.imported?.certificate;
    return { revision: this.revision, status: this.status, networks: this.networks,
      ...(this.network ? { network: this.network } : {}),
      ...(certificate ? { certificate } : {}),
      ...(this.androidOnly ? { androidOnly: true as const } : {}),
      ...(this.url ? { url: this.url } : {}),
      ...(this.pairing && this.pairing.expiresAt > this.now() ? { pairing: { code: this.pairing.code, expiresAt: this.pairing.expiresAt,
        ...(this.pairing.client ? { client: this.pairing.client } : {}) } } : {}),
      candidates: [...this.candidates.values()].filter(item => item.expiresAt > this.now())
        .map(({ id, name, address, expiresAt, authorization, client, workbench, workspaceAccess }) => ({ id, name, address, expiresAt,
          ...(authorization ? { approved: true as const } : {}), ...(client ? { client } : {}), ...(workbench ? { workbench } : {}),
          ...(workspaceAccess ? { workspaceAccess } : {}),
          ...(workbench && this.host.projectUsage && this.host.schedules && this.host.writeSchedule ? { scheduleGrantAvailable: true as const } : {}) })),
      devices: [...this.devices.values()].filter(item => item.expiresAt > this.now())
        .map(({ id, name, address, expiresAt, access, grants }) => ({ id, name, address, expiresAt, ...grants,
          ...(access.kind === 'workspace' ? { workspaceAccess: true as const, workspaces: [] } : { workspaces: access.roots.map(root => root.path) }) })),
      projects: this.host.projects(), ...(this.error ? { error: this.error } : {}) };
  }
  private emit() { this.revision++; this.changed(this.snapshot()); }
  async refresh() {
    try { this.networks = await this.host.networks(); }
    catch { this.networks = []; }
    return this.snapshot();
  }
  setCertificate(tls: WebRemoteTLS) {
    if (this.status !== 'off') throw new Error('web-remote:busy');
    const certificate = inspectWebRemoteTLS(tls, undefined, this.now());
    this.imported = { certificate, tls: { cert: Buffer.from(tls.cert), key: Buffer.from(tls.key) } };
    this.emit();
  }
  async start(networkId: string, networkSignature: string, client?: 'android') {
    if (this.status !== 'off' || !this.host.available()) throw new Error('web-remote:busy');
    const imported = this.imported?.tls;
    const androidCertificate = this.host.androidCertificate;
    if (client === 'android') {
      if (!androidCertificate || this.host.acceptanceHostname !== undefined) throw new Error('web-remote:unavailable');
    } else if (!imported) throw new Error('web-remote:certificate-required');
    this.androidOnly = client === 'android';
    this.status = 'starting'; this.error = undefined; this.epoch = nonce();
    const epoch = this.epoch;
    this.emit();
    try {
      let initialNetworks: WebRemoteNetwork[];
      try { initialNetworks = await this.host.networks(); } catch { initialNetworks = []; }
      if (this.epoch !== epoch || !this.host.available()) throw new Error('web-remote:busy');
      this.networks = initialNetworks;
      const network = this.networks.find(item => item.id === networkId);
      if (!network || !privateIPv4(network.address)) throw new Error('web-remote:network-unavailable');
      if (network.signature !== networkSignature) throw new Error('web-remote:network-changed');
      const identity = this.host.acceptanceHostname ?? network.address;
      if (this.host.acceptanceHostname !== undefined && (identity.length > 253
        || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(identity)))
        throw new Error('web-remote:invalid-certificate');
      if (!client && imported) inspectWebRemoteTLS(imported, identity, this.now());
      if (network.category === 'Public') {
        const approved = await this.host.confirmPublicNetwork({ ...network }, client);
        if (this.epoch !== epoch || !this.host.available()) throw new Error('web-remote:busy');
        if (!approved) { await this.stop(); return this.snapshot(); }
      }
      const assets: WebRemoteAssets = client === 'android' ? new Map() : await this.host.assets();
      const matches = (networks: WebRemoteNetwork[]) =>
        networks.some(item => item.id === network.id && item.signature === network.signature);
      const recheck = async () => {
        if (this.epoch !== epoch || !this.host.available()) throw new Error('web-remote:busy');
        const networks = await this.host.networks();
        if (this.epoch !== epoch || !this.host.available()) throw new Error('web-remote:busy');
        if (!matches(networks)) throw new Error('web-remote:network-changed');
        return networks;
      };
      await recheck();
      const tls = client === 'android' ? await androidCertificate!.call(this.host, network.address) : imported!;
      if (client === 'android') await recheck();
      inspectWebRemoteTLS(tls, identity, this.now());
      this.network = network; this.assets = assets;
      const server = createServer({ ...tls, minVersion: 'TLSv1.2', handshakeTimeout: 5000,
        maxHeaderSize: 8192 }, (request, response) => {
        void this.request(request, response, epoch).catch(() => {
          if (!response.headersSent && !response.destroyed) this.reply(response, 503, { error: 'unavailable' });
          else response.destroy();
        });
      });
      this.server = server;
      server.headersTimeout = 5000; server.requestTimeout = 10000; server.keepAliveTimeout = 3000;
      server.maxConnections = 32; server.maxRequestsPerSocket = 40;
      server.on('connection', connection => {
        const socket = connection as Socket;
        const address = socket.remoteAddress ?? '';
        const count = [...this.sockets].filter(peer => peer.remoteAddress === address).length;
        if (!this.sourceAllowed(address) || this.sockets.size >= 32 || count >= 8) { socket.destroy(); return; }
        this.sockets.add(socket);
        socket.on('close', () => { this.sockets.delete(socket); this.socketOwners.delete(socket); });
        socket.setTimeout(15000, () => socket.destroy());
      });
      // Keep both raw and TLS sockets so stop also closes unfinished handshakes.
      server.on('secureConnection', socket => {
        this.sockets.add(socket);
        socket.on('close', () => { this.sockets.delete(socket); this.socketOwners.delete(socket); });
      });
      server.on('clientError', (_error, socket) => socket.destroy());
      server.on('error', () => { if (this.status === 'listening') void this.stop('network-unavailable'); });
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => { server.removeListener('error', failed); server.removeListener('close', closed);
          server.removeListener('listening', ready); };
        const failed = (error: Error) => { cleanup(); reject(error); };
        const closed = () => failed(new Error('web-remote:unavailable'));
        const ready = () => { cleanup(); resolve(); };
        server.once('error', failed); server.once('close', closed);
        try { server.listen({ host: network.address, port: 0, exclusive: true }, ready); }
        catch (error) { cleanup(); reject(error); }
      });
      const networks = await recheck();
      this.certificate = inspectWebRemoteTLS(tls, identity, this.now());
      this.networks = networks; this.checkedAt = this.now();
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('web-remote:network-unavailable');
      this.url = `https://${identity}:${address.port}`;
      this.status = 'listening';
      this.timer = setInterval(() => { void this.checkNetwork(epoch).catch(() => {}); this.expire(); }, 3000);
      this.timer.unref();
      if (client === 'android') this.armPairing(client); else this.emit();
    } catch (error) {
      if (this.epoch === epoch) await this.stop();
      throw error instanceof Error && error.message.startsWith('web-remote:') ? error : new Error('web-remote:unavailable');
    }
    return this.snapshot();
  }
  async stop(error?: WebRemoteSnapshot['error']) {
    this.epoch = ''; this.status = 'off'; this.error = error; this.url = undefined;
    this.androidOnly = false; this.certificate = undefined;
    for (const device of this.devices.values()) this.cancelPermissions(device);
    this.pairing = undefined; this.preauth.clear(); this.candidates.clear(); this.devices.clear(); this.attempts.clear(); this.receipts.clear();
    this.catalogRead?.controller.abort(); this.catalogRead = undefined;
    this.network = undefined; this.assets = new Map();
    this.checkedAt = 0; this.checking = undefined;
    clearInterval(this.timer); this.timer = undefined;
    const server = this.server; this.server = undefined;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear(); this.socketOwners.clear();
    this.emit();
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    return this.snapshot();
  }
  armPairing(client?: 'android') {
    if (this.status !== 'listening' || !this.host.available() || this.androidOnly && client !== 'android'
      || client === 'android' && (!this.url || !androidLanOrigin(this.url)))
      throw new Error('web-remote:unavailable');
    for (const candidate of this.candidates.values()) this.preauth.delete(candidate.preauth);
    this.candidates.clear();
    this.pairing = { code: String(randomInt(100000, 1000000)), expiresAt: this.now() + 120000, attempts: 0, client };
    this.emit(); return this.snapshot();
  }
  async approve(candidateId: string, workspaces: string[], canSend = false, canControl = false, canAutoApprove = false, canSchedule = false) {
    const epoch = this.epoch, candidate = this.candidates.get(candidateId);
    if (!candidate || candidate.authorization || candidate.workspaceAccess || candidate.expiresAt <= this.now() || !workspaces.length
      || candidate.client === 'android' && !candidate.workbench && (canSend || canControl)
      || canAutoApprove && (!canSend || !candidate.workbench) || canSchedule && !candidate.workbench
      || workspaces.length > 20 || new Set(workspaces.map(webPathKey)).size !== workspaces.length)
      throw new Error('web-remote:invalid-scope');
    await this.checkNetwork(epoch);
    this.assertLive(epoch);
    if (!this.host.available()) throw new Error('web-remote:busy');
    const projects = this.host.projects(), roots: WebRemoteRoot[] = [];
    for (const workspace of workspaces) {
      const project = projects.find(project => webPathKey(project.workspace) === webPathKey(workspace));
      if (!project) throw new Error('web-remote:invalid-scope');
      roots.push({ ...await webDirectory(project.workspace), id: randomUUID(), name: text(project.name) });
    }
    await assertWebRoots(roots, this.host.projects());
    this.assertPendingCandidate(candidate, epoch);
    if (canSend && (!(candidate.workbench ? this.host.sendMobile : this.host.sendText) || !this.host.recordSend))
      throw new Error('web-remote:unavailable');
    if (canControl && !this.host.controls) throw new Error('web-remote:unavailable');
    if (canSchedule && (!this.host.projectUsage || !this.host.schedules || !this.host.writeSchedule)) throw new Error('web-remote:unavailable');
    candidate.authorization = { access: { kind: 'scoped', roots },
      grants: { ...(canSend ? { canSend: true } : {}), ...(canControl ? { canControl: true } : {}),
        ...(canAutoApprove ? { canAutoApprove: true } : {}), ...(canSchedule ? { canSchedule: true } : {}) } };
    this.emit(); return this.snapshot();
  }
  approveAndroidWorkspace(candidateId: string) { return this.approveWorkspace(candidateId, 'android'); }
  approveBrowserWorkspace(candidateId: string) { return this.approveWorkspace(candidateId); }
  private async approveWorkspace(candidateId: string, client?: 'android') {
    const epoch = this.epoch, candidate = this.candidates.get(candidateId);
    if (!candidate?.workspaceAccess || candidate.client !== client || client === 'android' && !candidate.workbench)
      throw new Error('web-remote:invalid-scope');
    await this.checkNetwork(epoch);
    this.assertPendingCandidate(candidate, epoch);
    const android = client === 'android';
    const canSend = this.host.recordSend && (android ? this.host.sendMobile : this.host.sendText);
    candidate.authorization = { access: { kind: 'workspace' }, grants: {
      ...(canSend ? { canSend: true, ...(android ? { canAutoApprove: true } : {}) } : {}),
      ...(this.host.controls ? { canControl: true } : {}),
      ...(android && this.host.projectUsage && this.host.schedules && this.host.writeSchedule ? { canSchedule: true } : {}),
    } };
    this.emit(); return this.snapshot();
  }
  private assertPendingCandidate(candidate: Candidate, epoch: string) {
    this.assertLive(epoch);
    if (!this.host.available()) throw new Error('web-remote:busy');
    if (candidate.authorization || this.candidates.get(candidate.id) !== candidate
      || candidate.expiresAt <= this.now() || !this.preauth.has(candidate.preauth)) throw new Error('web-remote:expired');
  }
  private async assertScopedAccess(device: Device, key: string, epoch: string) {
    if (device.access.kind !== 'scoped') return;
    try { await assertWebRoots(device.access.roots, this.host.projects()); }
    catch (error) {
      if (this.epoch === epoch && this.devices.get(key) === device) this.revoke(device.id);
      throw error;
    }
  }
  reject(id: string) {
    return this.revoke(id);
  }
  revoke(id: string) {
    const candidate = this.candidates.get(id);
    if (candidate) { this.preauth.delete(candidate.preauth); this.candidates.delete(id); }
    for (const [key, device] of this.devices) if (device.id === id) {
      this.devices.delete(key);
      this.cancelPermissions(device);
      for (const [socket, owner] of this.socketOwners) if (owner === key) socket.destroy();
    }
    this.emit(); return this.snapshot();
  }
  private cancelPermissions(device: Device) {
    device.permissionEdit?.consent.cancel();
    device.firstSend?.cancel();
  }
  private assertLive(epoch: string) {
    if (!epoch || this.epoch !== epoch || this.status !== 'listening') throw new Error('web-remote:unavailable');
    if (this.certificate && Date.parse(this.certificate.validUntil) <= this.now()) {
      void this.stop('certificate-expired'); throw new Error('web-remote:unavailable');
    }
    if (this.now() - this.checkedAt > 8000) {
      void this.stop('network-changed'); throw new Error('web-remote:unavailable');
    }
  }
  private sourceAllowed(address: string) {
    return !!this.network && privateIPv4(address) && sameWebSubnet(address, this.network);
  }
  private checkNetwork(epoch: string): Promise<void> {
    if (this.checking) return this.checking;
    const operation = (async () => {
      this.assertLive(epoch);
      let networks: WebRemoteNetwork[];
      try { networks = await this.host.networks(); } catch { networks = []; }
      if (this.epoch !== epoch) throw new Error('web-remote:unavailable');
      if (!networks.some(network => network.id === this.network?.id && network.signature === this.network.signature)) {
        await this.stop('network-changed'); throw new Error('web-remote:network-changed');
      }
      this.checkedAt = this.now(); this.networks = networks; this.assertLive(epoch);
    })();
    this.checking = operation;
    void operation.finally(() => { if (this.checking === operation) this.checking = undefined; }).catch(() => {});
    return operation;
  }
  private expire() {
    let changed = false;
    for (const [key, value] of this.preauth) if (value.expiresAt <= this.now()) {
      this.preauth.delete(key); if (value.candidateId) this.candidates.delete(value.candidateId); changed = true;
    }
    for (const [key, value] of this.devices) if (value.expiresAt <= this.now()) { this.revoke(value.id); changed = true; }
    for (const [key, value] of this.attempts) if (this.now() - value.at > 60000) this.attempts.delete(key);
    if (this.pairing && this.pairing.expiresAt <= this.now()) { this.pairing = undefined; changed = true; }
    if (changed) this.emit();
  }
  private rate(address: string) {
    let bucket = this.attempts.get(address);
    if (!bucket || this.now() - bucket.at > 60000) {
      if (this.attempts.size >= 128) return false;
      bucket = { at: this.now(), count: 0 }; this.attempts.set(address, bucket);
    }
    return ++bucket.count <= 100;
  }
  private refreshCatalog() {
    const previous = this.catalogRead;
    if (previous && (!previous.settled || this.now() < previous.retryAt)) return previous.result;
    const controller = new AbortController();
    let abort!: () => void;
    const deadline = new Promise<never>((_resolve, reject) => {
      abort = () => reject(new Error('web-remote:catalog-timeout'));
      controller.signal.addEventListener('abort', abort, { once: true });
    });
    const timer = setTimeout(() => controller.abort(), 5000); timer.unref();
    const operation = Promise.resolve().then(() => this.host.refreshSessions(controller.signal));
    const read = { controller, result: Promise.race([operation, deadline]), settled: false, retryAt: this.now() + 3000 };
    this.catalogRead = read;
    // Keep a timed-out physical lookup occupied until the Host actually settles.
    void operation.finally(() => {
      read.settled = true; clearTimeout(timer); controller.signal.removeEventListener('abort', abort);
    }).catch(() => {});
    return read.result;
  }
  private reply(response: ServerResponse, status: number, value: unknown) {
    if (response.destroyed) return;
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(value));
  }
  private cookie(response: ServerResponse, token: string, seconds: number) {
    response.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${seconds}`);
  }
  private controlView(current: LiveControls | undefined, token: (kind: string, id: string) => string): WebRemoteControls {
    return { decisions: current?.decisions.map(decision => ({ ...decision, id: token('decision', decision.id) })) ?? [],
      localOnly: current?.localOnly ?? false, ...(current?.stop ? { stop: token('interrupt', current.stop) } : {}) };
  }
  private async body(request: IncomingMessage, limit = 2048) {
    if (request.headers['content-type'] !== 'application/json'
      || request.headers['transfer-encoding'] || !/^\d{1,5}$/.test(request.headers['content-length'] ?? '')
      || Number(request.headers['content-length']) > limit) throw new Error('body');
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of request) {
      size += chunk.length; if (size > limit) throw new Error('body'); chunks.push(chunk);
    }
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (!object(value)) throw new Error('body');
    return value;
  }
  private async request(request: IncomingMessage, response: ServerResponse, epoch: string) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', webRemoteCsp);
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    this.expire();
    const raw = request.rawHeaders.filter((_value, index) => index % 2 === 0).map(key => key.toLowerCase());
    const sensitive = ['host', 'origin', 'cookie', 'content-type', 'content-length', 'transfer-encoding', 'x-dfsc-csrf', 'x-dfsc-android-media'];
    const origin = this.url, source = request.socket.remoteAddress ?? '';
    if (sensitive.some(name => raw.filter(key => key === name).length > 1)
      || !origin || request.headers.host !== origin.slice(8) || !this.sourceAllowed(source)
      || request.headers.origin !== undefined && request.headers.origin !== origin) return this.reply(response, 403, { error: 'forbidden' });
    if (!this.rate(source)) return this.reply(response, 429, { error: 'rate-limit' });
    this.assertLive(epoch);
    if (this.now() - this.checkedAt > 8000) { await this.stop('network-changed'); return; }
    const path = request.url ?? '';
    if (!path.startsWith('/') || path.includes('?') || path.includes('#')) return this.reply(response, 404, { error: 'not-found' });
    if (path.startsWith('/api/') && request.headers['sec-fetch-site'] === 'cross-site') return this.reply(response, 403, { error: 'forbidden' });
    const cookies = (request.headers.cookie ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(`${cookieName}=`));
    if (cookies.length > 1) return this.reply(response, 403, { error: 'forbidden' });
    const token = cookies[0]?.slice(cookieName.length + 1) ?? '';
    const key = /^[\w-]{43}$/.test(token) ? digest(token) : '';
    const preauth = this.preauth.get(key), device = this.devices.get(key);
    const projectTools = (target: Device) => target.workbench && this.host.projectUsage && this.host.schedules
      ? { projectTools: 1 } : {};
    const modelPicker = (target: Device) => target.workbench && target.access.kind === 'workspace'
      && target.grants.canSend && this.host.mobileModels && this.host.sendMobile;
    const permissionPicker = (target: Device) => target.client === 'android' && target.workbench && target.access.kind === 'workspace'
      && target.grants.canSend && target.grants.canAutoApprove && this.host.mobilePermission && this.host.sendMobile;
    const dictation = (target: Device) => target.client === 'android' && target.workbench && target.access.kind === 'workspace'
      && target.grants.canSend && this.host.sendMobile && this.host.mobileSpeech;
    const mobileCapabilities = (target: Device) => ({
      ...(dictation(target) ? { dictation: 1 } : {}),
      ...projectTools(target), ...(modelPicker(target) ? { modelPicker: 1 } : {}),
      ...(permissionPicker(target) ? { permissionPicker: 1 } : {}),
    });
    if (request.method === 'GET' && path === '/api/bootstrap') {
      if (device) return this.reply(response, 200, { phase: 'ready', csrf: device.csrf, ...device.grants, ...mobileCapabilities(device) });
      const pairingCapabilities = { androidWorkspace: 1, ...(!this.androidOnly ? { browserWorkspace: 1 } : {}) };
      if (preauth) return this.reply(response, 200, { phase: preauth.candidateId ? 'pending' : 'pair', csrf: preauth.csrf,
        ...(!preauth.candidateId ? pairingCapabilities : {}) });
      if (this.preauth.size >= 32 || [...this.preauth.values()].filter(phase => phase.address === source).length >= 4)
        return this.reply(response, 429, { error: 'limit' });
      const token = nonce(), phase = { csrf: nonce(), address: source, expiresAt: this.now() + 300000 };
      this.preauth.set(digest(token), phase); this.cookie(response, token, 300);
      return this.reply(response, 200, { phase: 'pair', csrf: phase.csrf, ...pairingCapabilities });
    }
    const transcript = /^\/api\/transcript\/([\w-]{43})(?:\/([1-9]\d{0,7})\.([\w-]{43}))?$/u.exec(path);
    const live = /^\/api\/transcript\/([\w-]{43})\/live$/u.exec(path);
    const inspector = /^\/api\/transcript\/([\w-]{43})\/(tasks|changes)$/u.exec(path);
    const media = /^\/api\/transcript\/([\w-]{43})\/media\/([\w-]{43})$/u.exec(path);
    const create = /^\/api\/project\/([\da-f-]{36})\/(send|send-status|send-permission)$/u.exec(path);
    const send = create ?? /^\/api\/transcript\/([\w-]{43})\/(send|send-status)$/u.exec(path);
    const sign = (fields: string[]) => createHmac('sha256', epoch).update(JSON.stringify(fields)).digest('base64url');
    const opaque = (session: { id: string; cwd: string }) => sign([session.id, webPathKey(session.cwd)]);
    const visible = (session: { id: string; cwd: string }) => !!device
      && (device.access.kind === 'workspace' || device.access.roots.some(root => webPathKey(root.path) === webPathKey(session.cwd)))
      && this.host.sessionVisible(session.id, session.cwd);
    const liveControls = (id: string) => {
      const matching = (sessionId: string, cwd: string) => opaque({ id: sessionId, cwd }) === id && visible({ id: sessionId, cwd });
      for (const item of this.host.controls?.(matching) ?? []) if (matching(item.id, item.cwd)) return item;
    };
    const controlToken = (id: string) => (kind: string, value: string) => sign([key, id, kind, value]);
    const entryFor = (session: WebSession, projectId: string) => ({ id: opaque(session), projectId,
      name: text(session.name || 'Step Code'), ...(session.modified && Number.isFinite(Date.parse(session.modified))
        ? { modified: new Date(session.modified).toISOString() } : {}) });
    const canCreateProjectChat = !!(device?.workbench ? this.host.sendMobile : this.host.createText);
    const canCreate = (cwd: string) => canCreateProjectChat
      && (device?.access.kind === 'workspace' ? this.host.registeredProjects() : this.host.projects())
      .some(project => project.canCreate && webPathKey(project.workspace) === webPathKey(cwd));
    const isRegistered = (path: string) => this.host.registeredProjects()
      .some(project => webPathKey(project.workspace) === webPathKey(path));
    const projectId = (...fields: string[]) => {
      const hex = Buffer.from(sign([key, 'project', ...fields]), 'base64url').subarray(0, 16).toString('hex');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    };
    const findProject = (id: string) => {
      if (device?.access.kind === 'scoped') return device.access.roots.find(root => root.id === id);
      if (device?.access.kind !== 'workspace') return;
      const project = this.host.registeredProjects().find(item => projectId('workspace', webPathKey(item.workspace)) === id);
      if (project) return { id, path: project.workspace };
    };
    const canCreateIndependent = device?.client === 'android' && device.workbench && device.access.kind === 'workspace'
      && device.grants.canSend && !!this.host.sendMobile;
    const findProposal = (id: string): { id: string; path?: string } | undefined => {
      if (canCreateIndependent && id === projectId('independent')) return { id };
      const project = findProject(id);
      if (project && canCreate(project.path)) return project;
    };
    // A workspace grant tracks current membership. For an in-flight action,
    // keep the original directory identity and recheck only its own target.
    const guardDirectory = (cwd: string, current: () => boolean) => {
      let original: Awaited<ReturnType<typeof webDirectory>> | undefined;
      return {
        valid: () => { if (!current()) throw new Error('web-remote:scope-changed'); },
        recheck: async () => {
          if (!current()) throw new Error('web-remote:scope-changed');
          const directory = await webDirectory(cwd);
          if (!current() || original && (original.dev !== directory.dev || original.ino !== directory.ino))
            throw new Error('web-remote:scope-changed');
          original ??= directory;
        },
      };
    };
    const editing = /^\/api\/transcript\/([\w-]{43})\/(permission|permission-status|permission-answer)$/u.exec(path);
    if (request.method === 'POST' && editing) {
      if (!device) return this.reply(response, 401, { error: 'unauthorized' });
      if (!permissionPicker(device) || request.headers.origin !== origin
        || typeof request.headers['x-dfsc-csrf'] !== 'string' || !equal(request.headers['x-dfsc-csrf'], device.csrf))
        return this.reply(response, 403, { error: 'forbidden' });
      this.socketOwners.set(request.socket, key);
      let body: Record<string, unknown>;
      try { body = await this.body(request); }
      catch { return this.reply(response, 400, { error: 'invalid-input' }); }
      const { id, preset, expected } = body;
      const [_, targetId, action] = editing;
      const choice = action === 'permission-answer' ? parseMobilePermissionAnswer(body) : undefined;
      if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(id)
        || (action === 'permission' ? Object.keys(body).length !== 3 || !isPermissionPreset(preset) || !isPermissionPreset(expected)
          : action === 'permission-answer' ? !choice : Object.keys(body).length !== 1))
        return this.reply(response, 400, { error: 'invalid-input' });
      const active = () => this.epoch === epoch && this.devices.get(key) === device && device.expiresAt > this.now();
      const checkAuth = () => {
        this.assertLive(epoch);
        if (!active()) throw new Error('revoked');
      };
      const report = (edit: PermissionEdit) => {
        const confirmation = edit.status === 'pending' ? edit.consent.confirmation : undefined;
        return this.reply(response, 200, { status: edit.status, ...(confirmation ? { confirmation } : {}) });
      };
      try {
        await this.checkNetwork(epoch); checkAuth();
        const session = this.host.sessions().find(item => opaque(item) === targetId && visible(item));
        if (!session) return this.reply(response, 404, { error: 'not-found' });
        const previous = device.permissionEdit;
        const same = previous?.id === id && previous.target === targetId;
        if (action === 'permission-status') return same ? report(previous)
          : this.reply(response, 404, { error: 'not-found' });
        if (choice) {
          if (!same || previous.status !== 'pending' || !previous.consent.answer(choice))
            return this.reply(response, 409, { error: 'stale' });
          return this.reply(response, 200, { status: 'submitted' });
        }
        if (previous?.id === id) return same && previous.preset === preset && previous.expected === expected ? report(previous)
          : this.reply(response, 409, { error: 'permission-conflict' });
        if (previous?.status === 'pending' || !this.host.available() || response.destroyed)
          return this.reply(response, 200, { status: 'not-ready' });
        if (!isPermissionPreset(expected) || !isPermissionPreset(preset)) return this.reply(response, 400, { error: 'invalid-input' });
        const directory = guardDirectory(session.cwd, () => visible(session));
        const edit: PermissionEdit = { id, target: targetId, expected, preset, status: 'pending', consent: new MobilePermissionConsent(this.now) };
        device.permissionEdit = edit;
        const valid = () => { checkAuth(); directory.valid(); edit.consent.signal.throwIfAborted(); };
        const recheck = async () => {
          await this.checkNetwork(epoch); valid();
          await directory.recheck(); valid();
        };
        const work = (async () => {
          try {
            await recheck();
            edit.status = await this.host.mobilePermission!(session.id, session.cwd, expected, preset, recheck, valid, edit.consent);
          } catch { edit.status = edit.consent.signal.aborted ? 'cancelled' : 'not-ready'; }
          finally { edit.consent.cancel(); }
        })();
        await edit.consent.untilPromptOrSettled(work);
        checkAuth();
        return report(edit);
      } catch {
        return this.reply(response, active() ? 503 : 401, { error: active() ? 'unavailable' : 'authorization-changed' });
      }
    }
    if (request.method === 'POST' && path === '/api/speech/transcribe') {
      if (!device) return this.reply(response, 401, { error: 'unauthorized' });
      const transcribe = dictation(device);
      if (!transcribe || request.headers.origin !== origin || typeof request.headers['x-dfsc-csrf'] !== 'string'
        || !equal(request.headers['x-dfsc-csrf'], device.csrf)) return this.reply(response, 403, { error: 'forbidden' });
      this.socketOwners.set(request.socket, key);
      const abort = new AbortController();
      const current = () => !abort.signal.aborted && !response.destroyed && this.epoch === epoch
        && this.devices.get(key) === device && device.expiresAt > this.now() && this.host.available();
      response.once('close', () => abort.abort());
      let wav: Buffer;
      try {
        // Android JSON may escape every slash in the base64-encoded WAV.
        const maxEncoded = Math.ceil((44 + 60 * 32000) / 3) * 4;
        const body = await this.body(request, 2 * maxEncoded + 32);
        if (Object.keys(body).length !== 1 || typeof body.audio !== 'string' || !body.audio.length
          || body.audio.length > maxEncoded) throw new Error('invalid');
        wav = Buffer.from(body.audio, 'base64');
        if (wav.toString('base64') !== body.audio) throw new Error('invalid');
      } catch { return this.reply(response, 400, { error: 'invalid-input' }); }
      try {
        await this.checkNetwork(epoch);
        if (!current()) throw new Error('expired');
        request.socket.setTimeout(70000);
        const text = await transcribe(wav, abort.signal, current);
        await this.checkNetwork(epoch);
        if (!current()) throw new Error('expired');
        return this.reply(response, 200, { text });
      } catch {
        return this.reply(response, current() ? 503 : 401, { error: 'unavailable' });
      } finally {
        if (!request.socket.destroyed) request.socket.setTimeout(15000);
      }
    }
    const modelProject = /^\/api\/project\/([\da-f-]{36})\/models$/u.exec(path);
    const modelSession = /^\/api\/transcript\/([\w-]{43})\/models$/u.exec(path);
    if (request.method === 'GET' && (modelProject || modelSession)) {
      if (!device) return this.reply(response, 401, { error: 'unauthorized' });
      if (!modelPicker(device)) return this.reply(response, 403, { error: 'forbidden' });
      const project = modelProject ? findProposal(modelProject[1]) : undefined;
      const session = modelSession ? this.host.sessions().find(item => opaque(item) === modelSession[1] && visible(item)) : undefined;
      if (!project && !session) return this.reply(response, 404, { error: 'not-found' });
      const cwd = project?.path;
      const directory = cwd !== undefined ? guardDirectory(cwd, () => canCreate(cwd))
        : session ? guardDirectory(session.cwd, () => visible(session)) : undefined;
      if (!this.host.available() || this.modelReads >= 2) return this.reply(response, 503, { error: 'busy' });
      this.socketOwners.set(request.socket, key); this.modelReads++;
      const active = () => this.epoch === epoch && this.devices.get(key) === device && device.expiresAt > this.now();
      const recheck = async () => {
        await this.checkNetwork(epoch);
        if (!active() || response.destroyed || !this.host.available()) throw new Error('unavailable');
        await directory?.recheck();
        if (!active() || response.destroyed || !this.host.available()) throw new Error('unavailable');
      };
      try {
        await recheck();
        const result = await this.host.mobileModels!(session?.id, cwd ?? session?.cwd);
        await recheck();
        const current = mobileModelChoice(result.current, result.current?.thinkingLevel);
        return this.reply(response, 200, { models: mobileModelCatalog(result.models), ...(current ? { current } : {}) });
      } catch {
        return this.reply(response, active() ? 503 : 401, { error: active() ? 'unavailable' : 'authorization-changed' });
      } finally { this.modelReads--; }
    }
    const projectTool = /^\/api\/project\/([\da-f-]{36})\/(usage|schedules|schedule-write)$/u.exec(path);
    if (projectTool && request.method === (projectTool[2] === 'schedule-write' ? 'POST' : 'GET')) {
      if (!device) return this.reply(response, 401, { error: 'unauthorized' });
      const kind = projectTool[2], writing = kind === 'schedule-write';
      if (!device.workbench || writing && (!device.grants.canSchedule || request.headers.origin !== origin
        || typeof request.headers['x-dfsc-csrf'] !== 'string' || !equal(request.headers['x-dfsc-csrf'], device.csrf)))
        return this.reply(response, 403, { error: 'forbidden' });
      const root = findProject(projectTool[1]);
      if (!root || (kind === 'usage' ? !this.host.projectUsage : !this.host.schedules || writing && !this.host.writeSchedule))
        return this.reply(response, 404, { error: 'not-found' });
      this.socketOwners.set(request.socket, key);
      const directory = device.access.kind === 'workspace'
        ? guardDirectory(root.path, () => isRegistered(root.path)) : undefined;
      const valid = () => {
        this.assertLive(epoch);
        if (this.devices.get(key) !== device || device.expiresAt <= this.now()) throw new Error('revoked');
        if (!this.host.available() || response.destroyed) throw new Error('unavailable');
        directory?.valid();
      };
      const recheck = async () => {
        await this.checkNetwork(epoch);
        await this.assertScopedAccess(device, key, epoch);
        if (directory) await directory.recheck();
        valid();
      };
      let input: RemoteScheduleWrite | undefined, reserved = false, querying = false;
      const workspace = webPathKey(root.path);
      try {
        if (writing) {
          try { input = parseScheduleWrite(await this.body(request, 28000)); } catch { /* Invalid input. */ }
          if (!input) return this.reply(response, 400, { error: 'invalid-input' });
        }
        await recheck();
        // A bounded scan or scheduler RPC can exceed the normal idle socket limit.
        request.socket.setTimeout(45000);
        if (kind === 'usage') {
          const usage = await this.host.projectUsage!(root.path);
          await recheck();
          return this.reply(response, 200, usage);
        }
        if (this.scheduleWrites.has(workspace) || this.scheduleReads >= 2) return this.reply(response, 503, { error: 'busy' });
        if (input) {
          const ids = device.scheduleRequests ??= new Set();
          if (ids.has(input.requestId)) return this.reply(response, 409, { error: 'already-submitted' });
          if (ids.size >= 256) return this.reply(response, 429, { error: 'limit' });
          ids.add(input.requestId); this.scheduleWrites.add(workspace); reserved = true;
        }
        this.scheduleReads++; querying = true;
        const overview = await this.host.schedules!(root.path);
        this.scheduleReads--; querying = false;
        await recheck();
        const sessions = new Map(this.host.sessions().filter(session => webPathKey(session.cwd) === workspace).map(session => [session.id, session]));
        const projected = remoteSchedules(overview, root.path, !!device.grants.canSchedule, !!device.grants.canAutoApprove,
          fields => sign([key, root.id, 'schedule', ...fields]), id => {
            const session = sessions.get(id);
            return session && visible(session) ? entryFor(session, root.id) : undefined;
          }, text);
        if (!input) return this.reply(response, 200, projected.view);
        const target = projected.select(input);
        if (!target) return this.reply(response, 409, { error: 'stale' });
        await this.host.writeSchedule!(root.path, target.host, target.task, input, !!device.grants.canAutoApprove, recheck, valid);
        await recheck();
        return this.reply(response, 200, { status: 'saved' });
      } catch {
        if (this.epoch !== epoch || this.devices.get(key) !== device || device.expiresAt <= this.now())
          return this.reply(response, 401, { error: 'authorization-changed' });
        return this.reply(response, 503, { error: 'unavailable' });
      } finally {
        if (querying) this.scheduleReads--;
        if (reserved) this.scheduleWrites.delete(workspace);
        if (!request.socket.destroyed) request.socket.setTimeout(15000);
      }
    }
    if (request.method === 'POST' && send) {
      if (!device) return this.reply(response, 401, { error: 'unauthorized' });
      if (!device.grants.canSend || !(device.workbench ? this.host.sendMobile : create ? this.host.createText : this.host.sendText)
        || !this.host.recordSend || request.headers.origin !== origin
        || typeof request.headers['x-dfsc-csrf'] !== 'string' || !equal(request.headers['x-dfsc-csrf'], device.csrf))
        return this.reply(response, 403, { error: 'forbidden' });
      this.socketOwners.set(request.socket, key);
      const lookup = send[2] === 'send-status';
      const answering = send[2] === 'send-permission';
      const submitting = !lookup && !answering;
      if (answering && !permissionPicker(device)) return this.reply(response, 403, { error: 'forbidden' });
      let body: Record<string, unknown>;
      try { body = await this.body(request, !submitting ? 2048 : device.workbench ? 32768 : 9000); }
      catch { return this.reply(response, 400, { error: 'invalid-input' }); }
      const id = body.id, message = body.message;
      const options = submitting && device.workbench ? parseMobileCompose(body.options) : undefined;
      const answer = answering ? parseMobilePermissionAnswer(body) : undefined;
      if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(id)
        || (answering ? !answer : Object.keys(body).length !== (lookup ? 1 : device.workbench ? 3 : 2))
        || submitting && (!validWebRemoteMessage(message, device.workbench)
          || device.workbench && (!options || create && options.expectedPlan)))
        return this.reply(response, 400, { error: 'invalid-input' });
      const fullAccess = options?.permission === 'full-access';
      if (options?.permission === 'approve-for-me' && !device.grants.canAutoApprove || fullAccess && !permissionPicker(device)
        || options?.model && !modelPicker(device))
        return this.reply(response, 403, { error: 'forbidden' });
      let consent: MobilePermissionConsent | undefined;
      const authorized = () => {
        this.assertLive(epoch);
        if (!consent && response.destroyed || this.devices.get(key) !== device || device.expiresAt <= this.now()) throw new Error('revoked');
      };
      const valid = () => { authorized(); consent?.signal.throwIfAborted(); };
      let directory: ReturnType<typeof guardDirectory> | undefined;
      const recheck = async () => {
        await this.checkNetwork(epoch); valid();
        await this.assertScopedAccess(device, key, epoch);
        if (directory) await directory.recheck();
        valid();
      };
      try {
        await recheck();
        const proposal = create ? findProposal(create[1]) : undefined;
        const cwd = proposal?.path;
        if (!create) {
          await this.refreshCatalog();
          await recheck();
        }
        const target = !create ? this.host.sessions().find(session => opaque(session) === send[1] && visible(session)) : undefined;
        if (!proposal && !target) return this.reply(response, 404, { error: 'not-found' });
        const report = (receipt: SendReceipt) => {
          const confirmation = receipt.status === 'pending' ? receipt.consent?.confirmation : undefined;
          const session = receipt.status === 'accepted' && proposal && receipt.session;
          return this.reply(response, 200, { status: receipt.status, ...(confirmation ? { confirmation } : {}),
            ...(session && proposal && visible(session)
              && (cwd === undefined ? !isRegistered(session.cwd) : webPathKey(session.cwd) === webPathKey(cwd))
              ? { session: entryFor(session, proposal.id) } : {}) });
        };
        const receiptKey = JSON.stringify([key, send[1], id]);
        const previous = this.receipts.get(receiptKey);
        if (answer) {
          if (previous?.status !== 'pending' || !previous.consent?.answer(answer))
            return this.reply(response, 409, { error: 'stale' });
          return this.reply(response, 200, { status: 'submitted' });
        }
        if (lookup) return previous ? report(previous)
          : this.reply(response, 404, { error: 'receipt-not-found' });
        const fingerprint = digest(options ? JSON.stringify([message, options]) : message as string);
        if (previous) return previous.fingerprint === fingerprint ? report(previous)
          : this.reply(response, 409, { error: 'send-conflict' });
        if (!this.host.available()) return options ? this.reply(response, 200, { status: 'not-ready' })
          : this.reply(response, 503, { error: 'not-ready' });
        if (this.receipts.size >= 128) return this.reply(response, 429, { error: 'limit' });
        if (device.access.kind === 'workspace') {
          directory = cwd !== undefined ? guardDirectory(cwd, () => canCreate(cwd))
            : target ? guardDirectory(target.cwd, () => visible(target)) : undefined;
          await directory?.recheck(); valid();
          // Another same-ID send can reserve the receipt while the directory is checked.
          const concurrent = this.receipts.get(receiptKey);
          if (concurrent) return concurrent.fingerprint === fingerprint ? report(concurrent)
            : this.reply(response, 409, { error: 'send-conflict' });
          if (!this.host.available()) return this.reply(response, 200, { status: 'not-ready' });
          if (this.receipts.size >= 128) return this.reply(response, 429, { error: 'limit' });
        }
        if (proposal && fullAccess) {
          if (device.firstSend) return this.reply(response, 200, { status: 'not-ready' });
          consent = device.firstSend = new MobilePermissionConsent(this.now);
        }
        const receipt: SendReceipt = { id: randomUUID(), fingerprint, status: 'pending', consent };
        this.receipts.set(receiptKey, receipt);
        const work = (async () => {
          try {
            try { await this.host.recordSend!(receipt.id, 'pending'); }
            catch { receipt.status = 'not-ready'; return; }
            let status: Exclude<WebRemoteSendStatus, 'pending'> = 'not-ready';
            try {
              valid();
              status = 'unknown';
              if (options) {
                const checkTarget = () => {
                  valid();
                  if (directory) directory.valid();
                  else if (cwd !== undefined && !canCreate(cwd) || target && !visible(target)) throw new Error('revoked');
                };
                checkTarget();
                const result = await this.host.sendMobile!(target?.id, cwd ?? target?.cwd, message as string, options, recheck, checkTarget, consent);
                status = result.status;
                if (proposal) receipt.session = result.session;
              } else if (cwd !== undefined) {
                const checkProject = () => { valid(); if (!canCreate(cwd)) throw new Error('revoked'); };
                checkProject();
                const result = await this.host.createText!(cwd, message as string, recheck, checkProject);
                status = result.status;
                receipt.session = result.session;
              } else {
                status = await this.host.sendText!(target!.id, target!.cwd, message as string, recheck, valid);
              }
            } catch { /* A host failure after handoff cannot establish that no dispatch occurred. */ }
            try { await this.host.recordSend!(receipt.id, status); }
            catch { if (status === 'accepted') status = 'unknown'; }
            receipt.status = status;
          } finally {
            if (consent && device.firstSend === consent) device.firstSend = undefined;
            consent?.cancel();
            receipt.consent = undefined;
          }
        })();
        if (consent) { await consent.untilPromptOrSettled(work); authorized(); }
        else { await work; await recheck(); }
        return report(receipt);
      } catch {
        return this.epoch !== epoch || this.devices.get(key) !== device || device.expiresAt <= this.now()
          ? this.reply(response, 401, { error: 'authorization-changed' })
          : this.reply(response, 503, { error: 'unavailable' });
      }
    }
    const control = /^\/api\/transcript\/([\w-]{43})\/(controls|decision|interrupt)$/u.exec(path);
    if (control && request.method === (control[2] === 'controls' ? 'GET' : 'POST')) {
      if (!device) return this.reply(response, 401, { error: 'unauthorized' });
      const reading = control[2] === 'controls';
      if (!device.grants.canControl || !this.host.controls || !reading && (request.headers.origin !== origin
        || typeof request.headers['x-dfsc-csrf'] !== 'string' || !equal(request.headers['x-dfsc-csrf'], device.csrf)))
        return this.reply(response, 403, { error: 'forbidden' });
      this.socketOwners.set(request.socket, key);
      let body: Record<string, unknown> | undefined;
      if (!reading) {
        try { body = await this.body(request, 48000); }
        catch { return this.reply(response, 400, { error: 'invalid-input' }); }
        if (typeof body.id !== 'string' || !/^[\w-]{43}$/u.test(body.id)
          || (control[2] === 'decision'
            ? Object.keys(body).some(field => !['id', 'option', 'form'].includes(field)) || !Number.isSafeInteger(body.option)
            : Object.keys(body).length !== 1))
          return this.reply(response, 400, { error: 'invalid-input' });
      }
      try {
        await this.checkNetwork(epoch);
        await this.assertScopedAccess(device, key, epoch);
        this.assertLive(epoch);
        if (this.devices.get(key) !== device || device.expiresAt <= this.now())
          return this.reply(response, 401, { error: 'authorization-changed' });
        if (!this.host.available() || response.destroyed) return this.reply(response, 503, { error: 'busy' });
        const current = liveControls(control[1]), token = controlToken(control[1]);
        if (reading) return this.reply(response, 200, this.controlView(current, token));
        if (body && current) {
          if (control[2] === 'decision') {
            const decision = current.decisions.find(item => token('decision', item.id) === body?.id);
            if (decision && current.decide(decision.id, body.option as number, body.form))
              return this.reply(response, 200, { status: 'submitted' });
          } else if (current.stop && current.interrupt && token('interrupt', current.stop) === body.id) {
            const stopped = await current.interrupt(current.stop);
            this.assertLive(epoch);
            if (this.devices.get(key) !== device || device.expiresAt <= this.now())
              return this.reply(response, 401, { error: 'authorization-changed' });
            if (stopped) return this.reply(response, 200, { status: 'stopped' });
          }
        }
        return this.reply(response, 409, { error: 'stale' });
      } catch {
        return this.epoch !== epoch || this.devices.get(key) !== device || device.expiresAt <= this.now()
          ? this.reply(response, 401, { error: 'authorization-changed' })
          : this.reply(response, 503, { error: 'unavailable' });
      }
    }
    if (request.method === 'GET' && (path === '/api/catalog' || path === '/api/activity' || transcript || live || inspector || media)
      || request.method === 'HEAD' && media) {
      if (!device) return this.reply(response, 401, { error: 'unauthorized' });
      if (device.client === 'android' && !device.workbench && (live || inspector)) return this.reply(response, 403, { error: 'forbidden' });
      const rich = device.client === 'android' && device.workbench && request.headers['x-dfsc-android-media'] === '1';
      if (media && !rich) return this.reply(response, 403, { error: 'forbidden' });
      const registerMedia = (id: string) => rich ? (device.media ??= new TranscriptMedia()).register(id) : undefined;
      this.socketOwners.set(request.socket, key);
      const valid = () => { this.assertLive(epoch); if (this.devices.get(key) !== device || device.expiresAt <= this.now()) throw new Error('revoked'); };
      const scope = async () => {
        await this.assertScopedAccess(device, key, epoch);
        valid();
      };
      try {
        await this.checkNetwork(epoch); valid();
        if (!this.host.available()) return this.reply(response, 503, { error: 'busy' });
        await scope();
        if (media) {
          const [, id, asset] = media;
          const session = this.host.sessions().find(session => opaque(session) === id && visible(session));
          const entry = session && device.media?.find(id, asset);
          const metadataOnly = request.method === 'HEAD';
          if (!session || !entry || metadataOnly && entry.source.kind !== 'output')
            return this.reply(response, 404, { error: 'not-found' });
          if (this.mediaReads >= 2 || response.destroyed) return this.reply(response, 503, { error: 'busy' });
          const controller = new AbortController();
          const abort = () => controller.abort();
          const timer = setTimeout(() => { abort(); if (response.headersSent) response.destroy(); }, 8000); timer.unref();
          response.once('close', abort);
          this.mediaReads++;
          try {
            const { position, source } = entry;
            const embedded = async () => {
              if (source.kind !== 'embedded') return undefined;
              const resident = [...this.host.liveTranscripts()].find(item => opaque(item) === id && visible(item));
              const image = readEmbeddedMedia(resident?.messages[position], source);
              if (image) return image;
              const history = await this.host.transcript(session.id, session.cwd, controller.signal);
              return history?.sessionId === session.id && !('unavailable' in history)
                ? readEmbeddedMedia(history.messages[position], source) : undefined;
            };
            const result = source.kind === 'embedded' ? await embedded()
              : await readTranscriptMedia(session.cwd, source, controller.signal, metadataOnly);
            await scope();
            if (response.destroyed || controller.signal.aborted) return this.reply(response, 503, { error: 'busy' });
            if (!result || !visible(session)) return this.reply(response, 404, { error: 'not-found' });
            if (!this.host.available()) return this.reply(response, 503, { error: 'busy' });
            response.writeHead(200, { 'Content-Type': result.mime ?? 'application/octet-stream',
              'Content-Length': result.size, 'Content-Disposition': 'attachment' });
            await new Promise<void>(resolve => {
              const done = () => { response.off('close', done); resolve(); };
              response.once('close', done);
              response.end(result.bytes, done);
            });
          } finally { clearTimeout(timer); response.off('close', abort); this.mediaReads--; }
          return;
        }
        if (live) {
          if (!this.host.available()) return this.reply(response, 503, { error: 'busy' });
          if (device.workbench) {
            const entry = this.host.sessions().find(session => opaque(session) === live[1] && visible(session));
            if (!entry) return this.reply(response, 404, { error: 'not-found' });
            const resident = [...this.host.liveTranscripts()].find(session => opaque(session) === live[1] && visible(session));
            const { model: observed, permissionReady, ...state } = this.host.mobileState?.(entry.id, entry.cwd) ?? { ready: false, running: false, plan: false };
            const model = modelPicker(device) ? mobileModelChoice(observed, observed?.thinkingLevel) : undefined;
            const result: WebRemoteMobileLive = { ...state, ready: state.ready && !!device.grants.canSend
              && (state.permission !== 'approve-for-me' || !!device.grants.canAutoApprove)
              && (state.permission !== 'full-access' || !!permissionPicker(device)),
              ...(permissionReady && permissionPicker(device) ? { permissionReady } : {}),
              ...(model ? { model } : {}),
              ...(resident ? { transcript: webTranscriptPage(resident.messages, resident.messages.length, undefined,
                resident.running, true, registerMedia(live[1])) } : {}),
              ...(device.grants.canControl ? { controls: this.controlView(liveControls(live[1]), controlToken(live[1])) } : {}) };
            valid();
            return this.reply(response, 200, result);
          }
          for (const session of this.host.liveTranscripts()) {
            if (opaque(session) !== live[1] || !visible(session)) continue;
            const page = webTranscriptPage(session.messages, session.messages.length, undefined, session.running);
            if (device.grants.canSend && session.sendReady !== undefined) page.sendReady = session.sendReady;
            valid();
            return this.reply(response, 200, page);
          }
          valid();
          return this.reply(response, 200, null);
        }
        if (path === '/api/activity') {
          if (!this.host.available()) return this.reply(response, 503, { error: 'busy' });
          const activity: WebRemoteActivity = { sessions: [] };
          const seen = new Set<string>();
          for (const session of this.host.activity()) {
            if (!isWebRemoteActivityStatus(session.status) || !visible(session)) continue;
            const id = opaque(session);
            if (seen.has(id)) continue;
            seen.add(id);
            activity.sessions.push({ id, status: session.status });
            if (activity.sessions.length === 250) break;
          }
          valid();
          return this.reply(response, 200, activity);
        }
        await this.refreshCatalog(); valid();
        await scope();
        // Coalesce saved-directory scans without freezing metadata for newly resident sessions.
        const sessions = this.host.sessions();
        if (inspector) {
          const session = sessions.find(session => opaque(session) === inspector[1] && visible(session));
          if (!session) return this.reply(response, 404, { error: 'not-found' });
          if (!this.host.available() || this.inspecting >= 2 || response.destroyed) return this.reply(response, 503, { error: 'busy' });
          const controller = new AbortController();
          const abort = () => controller.abort();
          const timer = setTimeout(abort, 6500); timer.unref();
          response.once('close', abort);
          this.inspecting++;
          let data: WebRemoteInspector['tasks'] | WebRemoteInspector['changes'] = null;
          try {
            if (inspector[2] === 'tasks') {
              data = await this.host.tasks?.(session.id, session.cwd, controller.signal, !!device.workbench) ?? null;
            } else {
              const live = [...this.host.liveTranscripts()].find(item => item.id === session.id && visible(item)
                && webPathKey(item.cwd) === webPathKey(session.cwd));
              const history = live ? undefined : await this.host.transcript(session.id, session.cwd, controller.signal);
              const messages = live?.messages ?? (history?.sessionId === session.id && !('unavailable' in history) ? history.messages : undefined);
              if (messages) data = await webTurnChanges(messages, session.cwd, controller.signal);
            }
          } finally { clearTimeout(timer); response.off('close', abort); this.inspecting--; }
          valid(); await scope();
          if (!visible(session)) return this.reply(response, 404, { error: 'not-found' });
          if (controller.signal.aborted || !this.host.available()) return this.reply(response, 503, { error: 'busy' });
          return this.reply(response, 200, data);
        }
        if (transcript) {
          const [, id, offset, signature] = transcript;
          const session = sessions.find(session => opaque(session) === id && visible(session));
          if (!session) return this.reply(response, 404, { error: 'not-found' });
          if (!this.host.available() || this.reading >= 2 || response.destroyed)
            return this.reply(response, 503, { error: 'busy' });
          const controller = new AbortController();
          const abort = () => controller.abort();
          const timer = setTimeout(abort, 6000); timer.unref();
          response.once('close', abort);
          this.reading++;
          let history: SessionReadingResult;
          try { history = await this.host.transcript(session.id, session.cwd, controller.signal); }
          finally { this.reading--; clearTimeout(timer); response.off('close', abort); }
          valid();
          await scope();
          if (!visible(session)) return this.reply(response, 404, { error: 'not-found' });
          if (controller.signal.aborted || !this.host.available()) return this.reply(response, 503, { error: 'busy' });
          if (!history || history.sessionId !== session.id) return this.reply(response, 404, { error: 'not-found' });
          if ('unavailable' in history) return this.reply(response, history.unavailable === 'changed' ? 409 : 503,
            { error: history.unavailable === 'changed' ? 'transcript-changed' : 'transcript-unavailable' });
          if (!history.version) return this.reply(response, 503, { error: 'transcript-unavailable' });
          const sign = (end: number) => createHmac('sha256', epoch)
            .update(JSON.stringify([key, id, history.version, end])).digest('base64url');
          const end = offset ? Number(offset) : history.messages.length;
          if (offset && (end > history.messages.length || !equal(signature, sign(end))))
            return this.reply(response, 409, { error: 'transcript-changed' });
          const resident = rich && end === history.messages.length
            && [...this.host.liveTranscripts()].find(item => opaque(item) === id && visible(item));
          return this.reply(response, 200, webTranscriptPage(history.messages, end, next => `${next}.${sign(next)}`,
            Boolean(resident && resident.running), device.workbench, registerMedia(id)));
        }
        const catalog: WebRemoteCatalog = { projects: [], sessions: [], truncated: false };
        const projects = new Map<string, string>();
        let independent: string | undefined, registered: Set<string> | undefined;
        if (device.access.kind === 'workspace') {
          const rows = new Map(this.host.registeredProjects().map(item => [webPathKey(item.workspace), item]));
          if (canCreateIndependent || sessions.some(session => !rows.has(webPathKey(session.cwd)) && visible(session))) {
            independent = projectId('independent');
            catalog.projects.push({ id: independent, name: '', independent: true,
              ...(canCreateIndependent ? { canCreate: true as const } : {}) });
          }
          registered = new Set(rows.keys());
          const limit = workspaceProjectLimit - catalog.projects.length;
          catalog.truncated = rows.size > limit;
          for (const [path, project] of rows) {
            if (projects.size === limit) break;
            const id = projectId('workspace', path);
            projects.set(path, id);
            catalog.projects.push({ id, name: text(project.name),
              ...(device.grants.canSend && canCreateProjectChat && project.canCreate ? { canCreate: true as const } : {}) });
          }
        } else {
          for (const root of device.access.roots) {
            projects.set(webPathKey(root.path), root.id);
            catalog.projects.push({ id: root.id, name: root.name,
              ...(device.grants.canSend && canCreate(root.path) ? { canCreate: true as const } : {}) });
          }
        }
        let bytes = Buffer.byteLength(JSON.stringify(catalog));
        for (const session of sessions) {
          const path = webPathKey(session.cwd);
          const project = projects.get(path) ?? (!registered?.has(path) ? independent : undefined);
          if (!project || !this.host.sessionVisible(session.id, session.cwd)) continue;
          if (catalog.sessions.length >= 250) { catalog.truncated = true; break; }
          const entry = entryFor(session, project);
          bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
          if (bytes > (registered ? 512 : 128) * 1024) { catalog.truncated = true; break; }
          catalog.sessions.push(entry);
        }
        valid();
        if (!this.host.available()) return this.reply(response, 503, { error: 'busy' });
        return this.reply(response, 200, catalog);
      } catch {
        if (this.epoch !== epoch || this.devices.get(key) !== device || device.expiresAt <= this.now())
          return this.reply(response, 401, { error: 'authorization-changed' });
        return this.reply(response, 503, { error: 'unavailable' });
      }
    }
    if (request.method === 'POST' && ['/api/pair', '/api/claim', '/api/disconnect'].includes(path)) {
      const auth = device ?? preauth;
      if (!auth || request.headers.origin !== origin || typeof request.headers['x-dfsc-csrf'] !== 'string'
        || !equal(request.headers['x-dfsc-csrf'], auth.csrf)) return this.reply(response, 403, { error: 'forbidden' });
      let body: Record<string, unknown>;
      try { body = await this.body(request); } catch { return this.reply(response, 400, { error: 'invalid-input' }); }
      this.assertLive(epoch);
      if ((device ? this.devices.get(key) : this.preauth.get(key)) !== auth || auth.expiresAt <= this.now())
        return this.reply(response, 401, { error: 'unauthorized' });
      await this.checkNetwork(epoch);
      this.assertLive(epoch);
      if ((device ? this.devices.get(key) : this.preauth.get(key)) !== auth || auth.expiresAt <= this.now())
        return this.reply(response, 401, { error: 'unauthorized' });
      if (path === '/api/pair') {
        if (!preauth || preauth.candidateId || device
          || Object.keys(body).some(key => !['code', 'name', 'client', 'workbench', 'androidWorkspace', 'browserWorkspace'].includes(key))
          || body.client !== undefined && body.client !== 'android'
          || body.workbench !== undefined && (body.client !== 'android' || body.workbench !== 1)
          || body.androidWorkspace !== undefined && (body.client !== 'android' || body.workbench !== 1 || body.androidWorkspace !== 1)
          || body.browserWorkspace !== undefined && (body.client !== undefined || body.browserWorkspace !== 1)
          || typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)
          || typeof body.name !== 'string' || !body.name.trim() || body.name.length > 60)
          return this.reply(response, 400, { error: 'invalid-input' });
        const pairing = this.pairing;
        if (!pairing || pairing.expiresAt <= this.now() || ++pairing.attempts > 8
          || pairing.client !== body.client || !equal(pairing.code, body.code)) {
          if (pairing && pairing.attempts >= 8) { this.pairing = undefined; this.emit(); }
          return this.reply(response, 403, { error: 'invalid-code' });
        }
        if (this.candidates.size >= 4 || this.devices.size >= 4) return this.reply(response, 429, { error: 'limit' });
        const id = randomUUID();
        this.candidates.set(id, { id, name: text(body.name.trim(), 60), address: source, expiresAt: preauth.expiresAt,
          preauth: key, client: pairing.client, ...(body.workbench === 1 ? { workbench: true } : {}),
          ...(body.androidWorkspace === 1 || body.browserWorkspace === 1 ? { workspaceAccess: true } : {}) });
        preauth.candidateId = id; this.pairing = undefined; this.emit();
        return this.reply(response, 200, { phase: 'pending' });
      }
      if (Object.keys(body).length) return this.reply(response, 400, { error: 'invalid-input' });
      if (path === '/api/claim') {
        const candidate = preauth?.candidateId ? this.candidates.get(preauth.candidateId) : undefined;
        if (!candidate || candidate.preauth !== key || candidate.expiresAt <= this.now()) return this.reply(response, 401, { error: 'expired' });
        if (!candidate.authorization) return this.reply(response, 200, { phase: 'pending' });
        const { access, grants } = candidate.authorization;
        if (access.kind === 'scoped') {
          try { await assertWebRoots(access.roots, this.host.projects()); } catch {
            this.reject(candidate.id); return this.reply(response, 401, { error: 'authorization-changed' });
          }
        }
        this.assertLive(epoch);
        if (this.candidates.get(candidate.id) !== candidate || this.preauth.get(key) !== preauth
          || candidate.expiresAt <= this.now() || this.devices.size >= 4) return this.reply(response, 401, { error: 'expired' });
        const token = nonce(), expiresAt = this.now() + 8 * 60 * 60 * 1000, csrf = nonce();
        this.preauth.delete(key); this.candidates.delete(candidate.id);
        const device: Device = { id: candidate.id, name: candidate.name, address: source, access,
          csrf, expiresAt, grants, client: candidate.client, workbench: candidate.workbench };
        this.devices.set(digest(token), device);
        this.cookie(response, token, 8 * 60 * 60); this.emit();
        return this.reply(response, 200, { phase: 'ready', csrf, ...grants, ...mobileCapabilities(device),
          ...(candidate.workbench ? { workbench: 1 } : {}) });
      }
      // The browser can only revoke itself, never another device or a local session.
      if (device) { this.devices.delete(key); this.cancelPermissions(device); }
      if (preauth?.candidateId) this.candidates.delete(preauth.candidateId);
      this.preauth.delete(key); this.cookie(response, '', 0); this.emit();
      return this.reply(response, 200, { phase: 'pair' });
    }
    const asset = this.assets.get(path);
    if (request.method === 'GET' && asset) {
      response.writeHead(200, { 'Content-Type': asset.type }); response.end(asset.body); return;
    }
    this.reply(response, 404, { error: 'not-found' });
  }
}
