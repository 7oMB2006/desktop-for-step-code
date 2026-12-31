import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ConnectorJsonStore, directoryIdentity, assertDirectory, type DirectoryIdentity } from './external-connector-gateway';
import { directoryModes, type DirectoryMode, workerBuiltins, workerColors, type WorkerAppearance, type WorkerBuiltin, type WorkerAccess } from '../src/worker-management';
import { WorkerJournal } from './worker-journal';
import { bindWorkerLaunch } from './worker-launch';
import { RetentionApprovals } from './worker-approval';
import { applyWorkerEdit } from './worker-edit';
import { requestWorker, serveWorkerChannel } from './worker-channel';
import { sealConnection, unsealConnection } from './worker-key';
import { workerModelLease, workerModelLimits, type WorkerAccount } from './worker-model';
import { bindWorkerProject, checkoutGone, createWorkerProject, inspectIsolation, isolationReadiness, taskIsolation, taskScratch, type WorkerProject } from './worker-projects';
import { TaskWorkspaces } from './task-workspaces';
import { startWorkerRuntime } from './worker-runtime';
import { WorkerTasks, type WorkerExecution } from './worker-tasks';
import { WorkerNativeRuntime, nativeHistory, type NativeLaunch } from './worker-native';
import { projectionSource } from './worker-projection';
import { createWorkerIdentity, type WorkerIdentity } from './worker-transport';
import { workerPresets, type WorkerAction, type WorkerAuthorization, type WorkerAuthorizationRef, type WorkerIndex,
  type WorkerManagementState, type WorkerPreset, type WorkerProposal, type WorkerTemplate } from '../src/worker-management';
import { parseWorkerOperation, sessionChunkBytes, sessionWaitMs, validProjectName, workerBatchLimit, workerProtocol, type WorkerOperation } from './worker-protocol';
import { isUltracodeInput } from '../src/ultracode-input';
import type { SessionGrant } from '../src/worker-management';
import type { SessionAuthority } from './worker-session';
import type { NativeOperation, NativeResult } from '../src/worker-management';
import { decodeImageUrl, MAX_ATTACHMENTS } from './attachment-utils';
import { imageBatchTooLarge } from '../src/attachment-limits';

import { projectAccessFor, validWorkerPolicy, workerCreationLimit, workerProjectLimit, type ExecutionSettings, type WorkerLocation, type WorkerPolicy } from '../src/worker-management';
type Client = {
  location?: WorkerLocation;
  trustedAccess?: import('../src/worker-management').WorkerProjectAccess;
  follow?: boolean;
  existing?: SessionGrant;
  createProjects?: boolean;
  policy?: WorkerPolicy;
  builtins?: WorkerBuiltin[];
  customTemplates?: string[];
  disabledProposals?: string[];
  authorizationRevision?: string;
  expireReplies?: boolean;
  cleanup?: import('../src/worker-management').WorkerCleanup;
  recordConversation?: boolean;
  requestLimit?: number;
  dailyLimit?: number;
  routes?: string[];
  poolDefault?: string;
  onDemand?: boolean;
  scratch?: boolean;
  background: boolean;
  id: string; name: string; preset: WorkerPreset; projects: WorkerProject[]; model: string;
  account: string; channel: WorkerAccount['channel']; revision: string; endpoint: string; host: WorkerIdentity; cert: string;
};
type Access = Omit<WorkerAccess, 'check'> & { revision: string; directory?: DirectoryIdentity; approvedRevision?: string };
type Template = Omit<WorkerTemplate, 'affected'> & { account: string; channel: WorkerAccount['channel'] };
type Config = { version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15; enabled: boolean; clients: Client[]; appearances?: Record<string, WorkerAppearance>; inventoryKey?: string; inhibitStartup?: boolean; summaries?: boolean; proposals?: WorkerProposal[]; access?: Access[]; templates?: Template[] };
const validCleanup = (v: Client['cleanup']) => !!v && exact(v, 'days', 'caller') && typeof v.caller === 'boolean'
  && Number.isInteger(v.days) && v.days >= 1 && v.days <= 365;
const validRoutes = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length <= 16 && new Set(v).size === v.length
  && Array.from(v).every(id => typeof id === 'string' && /^[a-f0-9]{64}$/u.test(id));
const settingsVersion = ({ clients, templates, access }: Config) => Array.isArray(access) && access.some(r => r?.mode) ? 15
  : clients.some(c => c?.existing?.attachments) ? 14
  : clients.some(c => c?.location) ? 13 : clients.some(c => c?.trustedAccess) ? 12 : clients.some(c => c?.existing) ? 11 : templates?.length || clients.some(c =>
  c?.authorizationRevision || c?.customTemplates?.length || c?.disabledProposals?.length || c?.builtins?.length === 0) ? 10
  : clients.some(c => c?.poolDefault) ? 9
  : clients.some(c => c?.routes || c?.dailyLimit) ? 8 : clients.some(c => c?.cleanup) ? 7
  : clients.some(c => c?.createProjects || c?.projects?.length > 16) ? 6
  : clients.some(c => c?.policy) ? 5 : clients.some(c => c?.recordConversation) ? 4
  : clients.some(c => c?.builtins !== undefined) ? 3
  : clients.some(c => c?.requestLimit !== undefined) ? 2 : 1;
const validBuiltins = (ids: unknown) => Array.isArray(ids) && ids.length <= workerBuiltins.length
  && new Set(ids).size === ids.length && Array.from(ids).every(id => workerBuiltins.includes(id));
type Runner = {
  route?: string;
  instructionNames?: string[];
  attemptId: string;
  caller: string; runtime: ReturnType<typeof startWorkerRuntime>; lease: Awaited<ReturnType<typeof workerModelLease>>;
  idle?: ReturnType<typeof setTimeout>;
  releasing?: Promise<void>;
};
interface Options {
  existing?(op: import('./worker-protocol').SessionOperation, authority: SessionAuthority): Promise<unknown>;
  instructions?(worker: string): Promise<{ names: string[]; prompt: string }>;
  native?: Omit<NativeLaunch, 'root'>;
  drainLocal?(taskId: string, generation: string, cwd: string): Promise<void>;
  browser?(owner: string, view: string, open: boolean): void;
  closeNativeViews?(taskId: string, generation: string): void;
  files?(ids: string[]): Promise<string[]>;
  invalidated?(task?: string): void;
  convert?(copy: import('./worker-conversion').WorkerCopy, ready: () => boolean): Promise<void>;
  converted?(): void;
  root: string;
  runtime: string;
  keyHelper: string;
  packagedResources?: string;
  account(): (WorkerAccount & { channel: 'plan' | 'api' | 'fixture' }) | undefined;
  sources?(secret: string): import('./worker-routes').WorkerSource[];
  available(): boolean;
  allowed(path: string): boolean;
  eligible?(path: string): boolean;
  projects?(): readonly string[];
  changingWorkspace?(): boolean;
  labelAllowed?(id: string): boolean;
  request(url: string, options: RequestInit): Promise<Response>;
  encrypt(text: string): Buffer;
  decrypt(value: Buffer): string;
}
const fail = (reason: string): never => { throw new Error(`worker:${reason}`); };
const exact = (value: unknown, ...keys: string[]) => value && typeof value === 'object'
  && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
const uuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f-]{36}$/u.test(value);
const alias = (value: unknown) => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(value);
const validName = (value: unknown) => typeof value === 'string' && value.trim() && value.length <= 64 && !/[\x00-\x1f]/u.test(value);
const modelAllowed = (value: unknown) => value === 'step-5' || value === 'step-3.7-flash';
const validLimit = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1000000;
const validBinding = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const validIds = (value: unknown, limit: number) => Array.isArray(value) && value.length <= limit
  && new Set(value).size === value.length && Array.from(value).every(uuid);
const validExisting = (g?: SessionGrant, follow = false) => !!g && exact(g, 'projects', 'sessions', 'send', 'history', 'results', 'control', 'native',
  ...(g.attachments === true && g.send ? ['attachments'] : []))
  && validIds(g.projects, workerProjectLimit) && (g.projects.length > 0 || follow)
  && Array.isArray(g.sessions) && g.sessions.length <= 64 && new Set(g.sessions).size === g.sessions.length
  && Array.from(g.sessions).every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id))
  && [g.send, g.history, g.results, g.control, g.native].every(v => typeof v === 'boolean')
  && (g.history || g.send) && (g.send || !(g.control || g.native || g.results));
const validTemplateName = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 48
  && value.length <= 64 && !/[\p{Cf}\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
const validInstructions = (value: unknown) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 1500) return false;
  const normalized = value.replaceAll('\r\n', '\n');
  return !/[\p{Cf}\p{Cs}\p{Zl}\p{Zp}\x00-\x09\x0b-\x1f\x7f-\x9f]/u.test(normalized)
    && !normalized.trimStart().startsWith('/') && !isUltracodeInput(normalized.trimStart());
};
const validTemplateRevisions = (a: WorkerAuthorization) => !!a.templateRevisions
  && (a.customTemplates === undefined || validIds(a.customTemplates, 16))
  && exact(a.templateRevisions, ...a.customTemplates ?? []) && Object.values(a.templateRevisions).every(uuid);
const validAuthorizationRef = (r: WorkerAuthorizationRef) => exact(r, 'id', 'revision', 'authorizationRevision')
  && uuid(r.id) && uuid(r.revision) && uuid(r.authorizationRevision);
const authorizationRevision = (c: Client) => c.authorizationRevision ?? c.revision;
function requestModes(c: Client): DirectoryMode[] {
  if (!c.onDemand) return [];
  if (c.location) return c.location.readOnly ? ['read'] : c.location.workspace === 'caller'
    ? [...directoryModes] : ['read', c.location.workspace];
  if (c.trustedAccess === 'repair') return [...directoryModes];
  return c.projects.some(p => p.repairs) ? ['read', 'isolated'] : ['read'];
}
const validLocation = (v: WorkerLocation) => typeof v?.readOnly === 'boolean' && ['direct', 'isolated', 'caller'].includes(v.workspace);
const validExecution = (v?: ExecutionSettings) => !!v && exact(v, 'workspace', 'readOnly', 'createProjects', 'preset', 'reviewer')
  && validLocation(v) && typeof v.createProjects === 'boolean' && validWorkerPolicy({ preset: v.preset, reviewer: v.reviewer });
function executionFields(v?: ExecutionSettings) {
  if (!v) return {};
  return { location: { workspace: v.workspace, readOnly: v.readOnly }, policy: { preset: v.preset, reviewer: v.reviewer },
    createProjects: v.createProjects || undefined };
}
function effectiveProject(client: Client, p: WorkerProject): WorkerProject {
  // An old isolated grant, a temporary grant or a creation right never implies source writes.
  const location = client.location;
  if (!location) return p;
  if (p.created) return { ...p, repairs: !location.readOnly };
  return { ...p, direct: location.workspace !== 'isolated',
    directRepairs: location.workspace !== 'isolated' && !location.readOnly ? true : undefined };
}
const authorizationRef = (c: Client): WorkerAuthorizationRef => ({ id: c.id, revision: c.revision, authorizationRevision: authorizationRevision(c) });
const authorizationOptions = (a: WorkerAuthorization) => [
  ...(validBuiltins(a.builtins) ? ['builtins'] : []),
  ...(validIds(a.customTemplates, 16) ? ['customTemplates'] : []),
  ...(validTemplateRevisions(a) ? ['templateRevisions'] : []),
  ...(validLimit(a.requestLimit) ? ['requestLimit'] : []),
  ...(validLimit(a.dailyLimit) ? ['dailyLimit'] : []),
  ...(validRoutes(a.routes) ? ['routes'] : []),
  ...(validRoutes(a.routes) && typeof a.poolDefault === 'string' && a.routes?.includes(a.poolDefault) ? ['poolDefault'] : []),
];
const validAuthorization = (a: WorkerAuthorization) => modelAllowed(a.model) && Array.isArray(a.projects)
  && a.projects.length <= workerProjectLimit
  && Array.from(a.projects).every(p => exact(p, 'path', 'alias', ...(typeof p?.isolated === 'boolean' ? ['isolated'] : []),
    ...(typeof p?.repairs === 'boolean' ? ['repairs'] : [])) && (!p.repairs || p.isolated)
    && typeof p.path === 'string' && p.path.length > 0 && p.path.length <= 4096 && alias(p.alias))
  && new Set(a.projects.map(p => p.alias.toLowerCase())).size === a.projects.length
  && (!a.customTemplates?.length || validTemplateRevisions(a));
const validAppearance = (a: WorkerAppearance) => exact(a, 'name', 'color', 'border', ...(a?.avatar !== undefined ? ['avatar'] : []))
  && validName(a.name) && !/[\p{Cf}\p{Cc}\p{Zl}\p{Zp}]/u.test(a.name) && workerColors.includes(a.color)
  && ['solid', 'dashed', 'stripe'].includes(a.border)
  && (a.avatar === undefined || typeof a.avatar === 'string' && a.avatar.length === 5464 && /^[A-Za-z0-9+/]{5462}==$/u.test(a.avatar));

function parseAction(value: unknown): WorkerAction {
  const a = value as WorkerAction;
  if (!a || typeof a !== 'object') return fail('invalid-input');
  if (a.type === 'convert' && exact(a, 'type', 'binding', 'taskId', 'attemptId', 'generation', 'selected')
    && uuid(a.taskId) && uuid(a.attemptId) && uuid(a.generation) && typeof a.binding === 'string'
    && /^[a-f0-9]{64}$/u.test(a.binding) && Array.isArray(a.selected) && a.selected.length > 0
    && a.selected.length <= 64 && Array.from(a.selected).every(uuid)) return a;
  if (a.type === 'retention-trust' && exact(a, 'type', 'id', 'revision', 'binding', 'publicKey')
    && uuid(a.id) && uuid(a.revision) && typeof a.binding === 'string' && /^[a-f0-9]{64}$/u.test(a.binding)
    && typeof a.publicKey === 'string' && (!a.publicKey || /^[a-zA-Z0-9_-]{43}$/u.test(a.publicKey))) return a;
  if (a.type === 'appearance' && exact(a, 'type', 'id', 'revision', 'binding', 'appearance')
    && uuid(a.id) && uuid(a.revision) && typeof a.binding === 'string' && /^[a-f0-9]{64}$/u.test(a.binding)
    && validAppearance(a.appearance)) return a;
  if (a.type === 'daily-notice' && exact(a, 'type', 'taskId', 'attemptId', 'binding', 'dismissed')
    && uuid(a.taskId) && uuid(a.attemptId) && typeof a.dismissed === 'boolean'
    && typeof a.binding === 'string' && /^[a-f0-9]{64}$/u.test(a.binding)) return a;
  if (a.type === 'clear-timeline' && exact(a, 'type', 'taskId', 'attemptId', 'viewAttempt', 'binding')
    && uuid(a.taskId) && uuid(a.attemptId) && uuid(a.viewAttempt)
    && typeof a.binding === 'string' && /^[a-f0-9]{64}$/u.test(a.binding)) return a;
  if (a.type === 'revoke-other-bindings' && exact(a, 'type', 'confirmation')
    && typeof a.confirmation === 'string' && /^[a-f0-9]{64}$/u.test(a.confirmation)) return a;
  if (a.type === 'worker-policy' && exact(a, 'type', 'taskId', 'attemptId', 'version', 'policy', 'binding')
    && uuid(a.taskId) && uuid(a.attemptId) && uuid(a.version) && validWorkerPolicy(a.policy)
    && typeof a.binding === 'string' && /^[a-f0-9]{64}$/u.test(a.binding)) return a;
  if (a.type === 'edit' && exact(a, 'type', 'taskId', 'attemptId', 'digest', 'approve')
    && uuid(a.taskId) && uuid(a.attemptId) && typeof a.digest === 'string' && /^[0-9a-f]{64}$/u.test(a.digest)
    && typeof a.approve === 'boolean') return a;
  if (a.type === 'access' && exact(a, 'type', 'id', 'request', 'decision') && uuid(a.id) && uuid(a.request)
    && ['inspect', 'reject', 'revoke'].includes(a.decision)) return a;
  if (a.type === 'grant' && exact(a, 'type', 'id', 'request', 'scope', 'check',
    ...(a.mode && directoryModes.includes(a.mode) ? ['mode'] : [])) && uuid(a.id) && uuid(a.request)
    && uuid(a.check) && ['task', 'session', 'persistent'].includes(a.scope)) return a;
  if (a.type === 'decide' && exact(a, 'type', 'taskId', 'attemptId', 'request', 'approve')
    && uuid(a.taskId) && uuid(a.attemptId) && typeof a.approve === 'boolean'
    && (a.request === 'retain' || a.request === 'recycle')) return a;
  if (a.type === 'summaries' && exact(a, 'type', 'enabled') && typeof a.enabled === 'boolean') return a;
  if (a.type === 'profile' && exact(a, 'type', 'id', 'proposal', 'approve')
    && uuid(a.id) && uuid(a.proposal) && typeof a.approve === 'boolean') return a;
  if (a.type === 'stop' && exact(a, 'type', 'taskId', 'attemptId') && uuid(a.taskId) && uuid(a.attemptId)) return a;
  if (a.type === 'takeover' && exact(a, 'type', 'taskId', 'attemptId', 'stop')
    && uuid(a.taskId) && uuid(a.attemptId) && typeof a.stop === 'boolean') return a;
  if ((a.type === 'handback' || a.type === 'private' || a.type === 'stop-private')
    && uuid(a.taskId) && uuid(a.attemptId) && uuid(a.generation)) {
    const keys = ['type', 'taskId', 'attemptId', 'generation'];
    if (a.type === 'stop-private' && exact(a, ...keys)) return a;
    if (a.type === 'handback' && exact(a, ...keys, 'summary') && typeof a.summary === 'string'
      && a.summary.length <= 2000 && !a.summary.includes('\0')) return a;
    if (a.type === 'private' && exact(a, ...keys, 'message') && typeof a.message === 'string'
      && a.message.trim() && a.message.length <= 4000 && !a.message.includes('\0')
      && !a.message.trimStart().startsWith('/') && !isUltracodeInput(a.message.trimStart())) return a;
  }
  if (a.type === 'label' && exact(a, 'type', 'taskId', 'attemptId', 'label') && uuid(a.taskId)
    && uuid(a.attemptId) && typeof a.label === 'string' && a.label.length <= 80) return a;
  if ((a.type === 'enable' || a.type === 'disable') && exact(a, 'type')) return a;
  if (a.type === 'protect-reply' && exact(a, 'type', 'taskId', 'attemptId') && uuid(a.taskId) && uuid(a.attemptId)) return a;
  if ((a.type === 'revoke' || a.type === 'rotate' || a.type === 'test') && exact(a, 'type', 'id') && uuid(a.id)) return a;
  if (a.type === 'project-scope' && exact(a, 'type', 'id', 'revision', 'authorizationRevision', 'binding', 'mode', 'access', 'paths', 'follow',
    ...(validExecution(a.execution) && projectAccessFor(a.execution!) === a.access ? ['execution'] : []))
    && validBinding(a.binding) && uuid(a.id) && uuid(a.revision) && uuid(a.authorizationRevision)
    && ['current', 'trusted'].includes(a.mode) && ['read', 'isolated', 'repair'].includes(a.access)
    && typeof a.follow === 'boolean' && Array.isArray(a.paths) && a.paths.length <= workerProjectLimit
    && a.paths.every(p => typeof p === 'string')) return a;
  if (a.type === 'session-grant' && exact(a, 'type', 'id', 'revision', 'authorizationRevision', 'binding',
    ...(validExisting(a.existing, a.follow) ? ['existing'] : []), ...(a.follow === true && a.existing ? ['follow'] : []))
    && validBinding(a.binding) && uuid(a.id) && uuid(a.revision) && uuid(a.authorizationRevision)) return a;
  if (a.type === 'authorization' && validAuthorization(a) && exact(a, 'type', 'id', 'revision', 'authorizationRevision',
    'binding', 'model', 'projects', ...authorizationOptions(a), ...(validExisting(a.existing) ? ['existing'] : []),
    ...(a.manual === true ? ['manual'] : []), ...(a.manual && validExecution(a.execution) ? ['execution'] : []),
    ...(validIds(a.disabledProposals, 8) ? ['disabledProposals'] : []))
    && validBinding(a.binding) && uuid(a.id) && uuid(a.revision) && uuid(a.authorizationRevision)) return a;
  if (a.type === 'template' && validBinding(a.binding) && validTemplateName(a.name) && validInstructions(a.instructions)
    && (exact(a, 'type', 'binding', 'name', 'instructions')
      || exact(a, 'type', 'binding', 'name', 'instructions', 'id', 'revision', 'affected')
        && uuid(a.id) && uuid(a.revision) && Array.isArray(a.affected) && a.affected.length <= 16
        && Array.from(a.affected).every(validAuthorizationRef) && new Set(a.affected.map(c => c.id)).size === a.affected.length)) return a;
  if (a.type === 'pair' && exact(a, 'type', 'name', 'preset', 'projects', 'model', 'background', 'binding',
    ...(a.trustedAccess && ['read', 'isolated', 'repair'].includes(a.trustedAccess) ? ['trustedAccess'] : []),
    ...(validWorkerPolicy(a.policy) ? ['policy'] : []),
    ...(a.createProjects === true && validWorkerPolicy(a.policy) ? ['createProjects'] : []),
    ...authorizationOptions(a),
    ...(typeof a.expireReplies === 'boolean' ? ['expireReplies'] : []),
    ...(validCleanup(a.cleanup) && !a.expireReplies ? ['cleanup'] : []),
    ...(typeof a.recordConversation === 'boolean' ? ['recordConversation'] : []),
    ...(typeof a.onDemand === 'boolean' ? ['onDemand'] : []),
    ...(typeof a.scratch === 'boolean' ? ['scratch'] : []))
    && typeof a.binding === 'string' && /^[a-f0-9]{64}$/u.test(a.binding)
    && typeof a.background === 'boolean' && validName(a.name)
    && workerPresets.includes(a.preset) && validAuthorization(a)
    && (a.builtins?.length !== 0 || !!a.customTemplates?.length)
    && (!a.trustedAccess || (a.trustedAccess !== 'repair' || validWorkerPolicy(a.policy))
      && a.projects.every((p: WorkerAuthorization['projects'][number]) => !!p.isolated === (a.trustedAccess !== 'read')
        && !!p.repairs === (a.trustedAccess === 'repair')))
    && (a.trustedAccess || a.projects.length || a.createProjects === true || a.scratch === true || a.onDemand === true)) return a;
  return fail('invalid-input');
}

function validateConfig(config: Config) {
  if (!config || typeof config.enabled !== 'boolean' || !Array.isArray(config.clients)
    || config.version !== settingsVersion(config)
    || config.inventoryKey !== undefined && (typeof config.inventoryKey !== 'string' || !/^[a-f0-9]{64}$/u.test(config.inventoryKey))
    || config.summaries !== undefined && typeof config.summaries !== 'boolean'
    || config.clients.length > 16 || !config.enabled && config.clients.length
    || new Set(config.clients.map(c => c.id)).size !== config.clients.length) return fail('storage');
  for (const c of config.clients) {
    if (!uuid(c.id) || !uuid(c.revision) || !validName(c.name) || !workerPresets.includes(c.preset)
      || typeof c.background !== 'boolean' || !modelAllowed(c.model) || !c.account || typeof c.account !== 'string'
      || c.channel !== undefined && !['plan', 'api', 'fixture'].includes(c.channel)
      || !/^[a-f0-9]{32}$/u.test(c.endpoint) || typeof c.host?.key !== 'string' || typeof c.host.cert !== 'string'
      || c.scratch !== undefined && typeof c.scratch !== 'boolean'
      || c.expireReplies !== undefined && typeof c.expireReplies !== 'boolean'
      || c.cleanup !== undefined && (!validCleanup(c.cleanup) || c.expireReplies)
      || c.recordConversation !== undefined && typeof c.recordConversation !== 'boolean'
      || c.requestLimit !== undefined && !validLimit(c.requestLimit)
      || c.dailyLimit !== undefined && !validLimit(c.dailyLimit)
      || c.routes !== undefined && !validRoutes(c.routes)
      || c.poolDefault !== undefined && !c.routes?.includes(c.poolDefault)
      || c.builtins !== undefined && !validBuiltins(c.builtins)
      || c.authorizationRevision !== undefined && !uuid(c.authorizationRevision)
      || c.location !== undefined && (!exact(c.location, 'workspace', 'readOnly') || !validLocation(c.location)
        || !c.authorizationRevision || !c.policy || c.trustedAccess && c.trustedAccess !== projectAccessFor(c.location))
      || c.trustedAccess !== undefined && !['read', 'isolated', 'repair'].includes(c.trustedAccess)
      || c.follow !== undefined && (c.follow !== true || !c.trustedAccess || !c.existing || c.existing.sessions.length)
      || c.existing !== undefined && !validExisting(c.existing, c.follow)
      || c.customTemplates !== undefined && !validIds(c.customTemplates, 16)
      || c.disabledProposals !== undefined && !validIds(c.disabledProposals, 8)
      || c.policy !== undefined && !validWorkerPolicy(c.policy)
      || c.onDemand !== undefined && typeof c.onDemand !== 'boolean'
      || c.createProjects !== undefined && (c.createProjects !== true || !c.policy)
      || typeof c.cert !== 'string' || !Array.isArray(c.projects)
      || !c.projects.length && !c.scratch && !c.onDemand && !c.createProjects && !c.authorizationRevision
      || c.projects.filter(p => !p.created).length > workerProjectLimit || c.projects.filter(p => p.created).length > workerCreationLimit
      || c.projects.some(p => !alias(p.alias) || !uuid(p.id) || p.access !== 'read' || typeof p.isolated !== 'boolean'
        || p.direct !== undefined || p.directRepairs !== undefined
        || p.created !== undefined && (p.created !== true || !c.createProjects && !c.location || !validProjectName(p.alias) || !p.repairs)
        || c.location && !p.created && (p.isolated !== (c.location.workspace !== 'direct')
          || !!p.repairs !== (p.isolated && !c.location.readOnly))
        || p.repairs !== undefined && (typeof p.repairs !== 'boolean' || p.repairs && !p.isolated)
        || typeof p.directory?.path !== 'string' || typeof p.directory.dev !== 'string' || typeof p.directory.ino !== 'string'))
      return fail('storage');
  }
  if (config.appearances !== undefined && (!config.appearances || typeof config.appearances !== 'object'
    || Array.isArray(config.appearances) || Object.entries(config.appearances).some(([id, appearance]) =>
      !config.clients.some(c => c.id === id) || !validAppearance(appearance)))) return fail('storage');
  if (config.access !== undefined) {
    if (!Array.isArray(config.access) || config.access.length > 64) return fail('storage');
    const ids = new Set<string>(), keys = new Set<string>();
    for (const r of config.access) {
      const key = `${r.revision}:${r.key}`;
      if (!uuid(r.id) || ids.has(r.id) || keys.has(key) || !config.clients.some(c => c.onDemand && c.revision === r.revision)
        || !['pending', 'rejected', 'revoked', 'task', 'session', 'persistent'].includes(r.state)
        || !!r.directory !== ['task', 'session', 'persistent'].includes(r.state)
        || r.directory && (r.directory.path !== r.cwd || !r.directory.dev || !r.directory.ino)) return fail('storage');
      const client = config.clients.find(c => c.revision === r.revision)!;
      if (r.mode !== undefined && r.mode !== 'isolated' && r.mode !== 'direct'
        || (r.mode && r.directory ? r.approvedRevision !== authorizationRevision(client) || !requestModes(client).includes(r.mode)
          : r.approvedRevision !== undefined)) return fail('storage');
      parseWorkerOperation({ protocol: workerProtocol, method: 'request_access', params: { key: r.key, cwd: r.cwd, reason: r.reason, mode: r.mode } });
      ids.add(r.id); keys.add(key);
    }
  }
  if (config.proposals !== undefined) {
    if (!Array.isArray(config.proposals) || config.proposals.length > 128) return fail('storage');
    const keys = new Set<string>(), ids = new Set<string>();
    for (const p of config.proposals) {
      const key = `${p.revision}:${p.key}`;
      if (!uuid(p.id) || !config.clients.some(c => c.revision === p.revision)
        || !['pending', 'approved', 'rejected'].includes(p.state) || ids.has(p.id) || keys.has(key)) return fail('storage');
      parseWorkerOperation({ protocol: workerProtocol, method: 'propose',
        params: { key: p.key, name: p.name, instructions: p.instructions } });
      keys.add(key); ids.add(p.id);
    }
  }
  if (config.templates !== undefined && (!Array.isArray(config.templates) || config.templates.length > 256
    || new Set(config.templates.map(t => t?.id)).size !== config.templates.length
    || config.templates.some(t => !exact(t, 'id', 'revision', 'name', 'instructions', 'account', 'channel')
      || !uuid(t.id) || !uuid(t.revision) || !validTemplateName(t.name) || !validInstructions(t.instructions)
      || typeof t.account !== 'string' || !t.account || !['plan', 'api', 'fixture'].includes(t.channel)))) return fail('storage');
  if (config.clients.some(c => c.customTemplates?.some(id => !config.templates?.some(t => t.id === id
    && t.account === c.account && t.channel === c.channel))
    || c.disabledProposals?.some(id => !config.proposals?.some(p => p.id === id && p.revision === c.revision && p.state === 'approved'))))
    return fail('storage');
  return config;
}

export class WorkerHost {
  private launchRoot?: string;
  private readonly approvals = new RetentionApprovals();
  private inspections = new Map<string, { token: string; directory: DirectoryIdentity; expires: number }>();
  private bindingKey = randomBytes(32);
  private binding(account: WorkerAccount | undefined) {
    return account && createHmac('sha256', this.bindingKey).update(JSON.stringify([account.id, account.channel])).digest('hex');
  }
  private otherBindings(account: WorkerAccount | undefined) {
    if (!account || !this.config.clients.some(c => !this.matchesAccount(c, account))) return;
    // Do not send identifiers, project details or names for other logins to the renderer.
    return createHmac('sha256', this.bindingKey).update(JSON.stringify([
      this.binding(account), this.config.clients.map(c => c.revision),
    ])).digest('hex');
  }
  private ownerTag(account: Pick<WorkerAccount, 'id' | 'channel'>, caller: string, revision: string) {
    const key = this.config.inventoryKey;
    if (!key) return fail('storage');
    return createHmac('sha256', key).update(JSON.stringify([account.id, account.channel, caller, revision])).digest('hex');
  }
  private config: Config = { version: 1, enabled: false, clients: [] };
  private tasks?: WorkerTasks;
  private journal?: WorkerJournal;
  private store: ConnectorJsonStore;
  private listeners = new Map<string, Awaited<ReturnType<typeof serveWorkerChannel>>>();
  private runners = new Map<string, Runner>();
  private starting = new Set<Promise<unknown>>();
  private transfers = new Set<Promise<unknown>>();
  private connected = new Set<string>();
  private dispatched = new Set<string>();
  private stopped = false;
  private expiryTimer?: NodeJS.Timeout;
  private expiryFailure?: string;
  private upgrading = false;
  private lastActive = Date.now();
  private requests = 0;
  private tail = Promise.resolve();
  private testing?: Client;
  constructor(private options: Options) {
    this.store = new ConnectorJsonStore(options.root, 'settings.json');
  }

  private serialize<T>(fn: () => Promise<T>) {
    const operation = this.tail.then(fn);
    this.tail = operation.then(() => {}, () => {});
    return operation;
  }

  private async readConfig() {
    const stored = await this.store.load();
    if (stored === undefined) return;
    if (!stored || typeof stored !== 'object' || !('sealed' in stored) || typeof stored.sealed !== 'string')
      return fail('storage');
    return validateConfig(JSON.parse(this.options.decrypt(Buffer.from(stored.sealed, 'base64'))));
  }
  async canStart(endpoint: string) {
    const config = await this.readConfig();
    return config?.enabled && !config.inhibitStartup && config.clients.some(c => c.channel && c.background && c.endpoint === endpoint);
  }
  idle(ms: number) {
    if (this.busy() || this.runners.size || this.stopped || this.upgrading) return false;
    const now = Date.now();
    for (const inspection of this.inspections.values()) if (inspection.expires > now) return false;
    // Proposals are durable, not permission callbacks holding a live runtime.
    // Allow time to attach a window without letting a caller pin the host forever.
    const pending = this.config.access?.some(r => r.state === 'pending')
      || this.config.proposals?.some(p => p.state === 'pending');
    return now - this.lastActive >= (pending ? Math.max(ms, 300000) : ms);
  }
  busy() { return !!(this.requests || this.inspectingCheckout || this.starting.size || this.transfers.size || this.tasks?.busy()); }

  prepareUpdate() {
    return this.serialize(async () => {
      if (this.stopped || this.busy()) return fail('busy');
      this.upgrading = true;
      if (this.config.clients.some(c => c.background)) await this.save({ ...this.config, inhibitStartup: true });
      await this.disconnectAll();
      await this.tasks?.flush();
    });
  }

  resumeAfterUpdateFailure() {
    return this.serialize(async () => {
      if (!this.upgrading || this.stopped) return;
      if (this.config.inhibitStartup) await this.save({ ...this.config, inhibitStartup: false });
      this.upgrading = false;
      for (const c of this.config.clients) if (!this.listeners.has(c.id)) await this.listen(c);
    });
  }
  initialize(backgroundEndpoint?: string) {
    return this.serialize(async () => {
      if (process.platform !== 'win32' || this.stopped || this.upgrading) return;
      if (this.tasks) {
        for (const client of this.config.clients) if (!this.listeners.has(client.id)) await this.listen(client);
        return;
      }
      this.config = await this.readConfig() ?? this.config;
      if (backgroundEndpoint && (this.config.inhibitStartup || !this.config.clients.some(c =>
        c.background && c.endpoint === backgroundEndpoint && this.matchesAccount(c)))) return fail('revoked');
      if (this.config.inhibitStartup) await this.save({ ...this.config, inhibitStartup: false });
      if (this.config.clients.length && !this.config.inventoryKey) await this.save({ ...this.config });
      this.journal ??= await WorkerJournal.open(this.options.root, this.options);
      const isolated = new TaskWorkspaces(this.options.root);
      this.tasks = await WorkerTasks.open(this.journal, id => {
        const client = this.config.clients.find(c => c.id === id);
        if (!client || !this.current(client)) return;
        const profiles = new Map([
          ['default', { name: 'Default', instructions: '' }],
          ['explorer', { name: 'Explorer', instructions: 'Trace the relevant code paths. dfsc_search_file also accepts . or a directory ending in / for bounded recursive search (64 entries). Narrow the directory if truncated. Return file references, findings, and open questions.' }],
          ['reviewer', { name: 'Reviewer', instructions: 'Review for correctness and regressions. Order findings by severity, cite evidence, and identify missing tests.' }],
          ['validator', { name: 'Validator', instructions: 'Use dfsc_check_syntax for JavaScript. In isolated checkouts use dfsc_run_cases for standalone .mjs with adjacent .mjs.cases.json. Report failures and untested behavior. Neither verifies the project suite.' }],
        ]);
        for (const id of workerBuiltins) if (client.builtins && !client.builtins.includes(id)) profiles.delete(id);
        const projects = this.grants(client);
        if (projects.some(p => p.directRepairs || p.isolated && p.repairs)) profiles.set('repair', {
          name: 'Repair', instructions: (projects.some(p => p.directRepairs) ? 'Inspect the assigned workspace.' : 'Inspect the isolated checkout.')
            + ' Use dfsc_propose_edit once per file, up to 8 distinct small files in one review. Report rejected calls. Never claim a proposal was applied or that tests passed without evidence.',
        });
        for (const p of this.proposals(client)) if (p.state === 'approved' && !client.disabledProposals?.includes(p.id))
          profiles.set(p.id, { name: p.name, instructions: p.instructions });
        for (const t of this.templates({ id: client.account, channel: client.channel })) if (client.customTemplates?.includes(t.id))
          profiles.set(t.id, { name: t.name, instructions: t.instructions });
        return { revision: client.revision, authorizationRevision: authorizationRevision(client),
          projects, scratch: !!client.scratch, current: () => this.current(client),
          ownerTag: this.ownerTag({ id: client.account, channel: client.channel }, client.id, client.revision),
          ownsReservation: (revision, tag) => tag === this.ownerTag(
            { id: client.account, channel: client.channel }, client.id, revision),
          expireReplies: client.expireReplies,
          cleanup: client.cleanup,
          recordConversation: client.recordConversation,
          policy: client.policy,
          identity: { preset: client.preset, name: client.name, color: workerColors[0], border: 'solid',
            ...this.config.appearances?.[client.id] },
          requestLimit: client.requestLimit,
          dailyLimit: client.dailyLimit,
          applyEdit: (directory, edit, current) => applyWorkerEdit(join(this.options.runtime, 'windows-worker-edit.exe'),
            directory, edit, () => current() && this.options.available()),
          prepareScratch: (task, previous) => taskScratch(this.options.root, task, previous),
          projectRevision: path => isolated.projectRevision(path,
            projects.some(p => p.directory.path === path && p.approvedRepair === 'direct')
              ? client.projects.map(p => p.directory.path) : []),
          isolationReadiness,
          hasWriter: task => this.runners.has(task),
          releaseExpired: task => this.release(task),
          releaseWriter: task => this.release(task),
          prepareIsolation: (task, source, current, previous, record) => taskIsolation(isolated, task, source, current, previous, record),
          projection: (task, source, binding, current, signal) => projectionSource(isolated,
            join(this.options.runtime, 'windows-worker-read.exe'), task, source, binding, current, signal),
          checkoutGone: (task, source, binding, current) => checkoutGone(isolated, task, source, binding, current),
          poolDefault: client.poolDefault,
          routes: client.routes && [...(client.poolDefault ? [] : [{ id: 'default', provider: client.channel, model: client.model, efforts: [] }]),
            ...this.sources(client).map(s => ({ ...s.route, preferred: client.poolDefault === s.route.id || undefined }))],
          model: client.poolDefault ? this.sources(client).find(s => s.route.id === client.poolDefault)?.route.model : client.model,
          privateModel: client.model,
          profiles, workers: new Map([...profiles.keys()].map(key => [key, 'read' as const])) };
      }, execution => this.execute(execution), (caller, taskId, continuation) => {
        const runner = this.runners.get(taskId);
        if (continuation && (!runner || runner.caller !== caller || runner.releasing)) return fail('stale');
        if (!runner && this.runners.size + this.starting.size >= 8) return fail('limit');
        if (runner) { clearTimeout(runner.idle); runner.idle = undefined; }
        return () => {
          if (runner && !runner.releasing && !runner.idle) this.scheduleRelease(taskId, runner);
        };
      });
      try {
        for (const client of this.config.clients) if (!backgroundEndpoint || client.background) await this.listen(client);
        if (backgroundEndpoint && !this.listeners.size) return fail('unavailable');
        if (!this.stopped) {
          this.expiryTimer = setInterval(() => void this.serialize(() => this.sweep()), 3600000);
          this.expiryTimer.unref();
          await this.sweep();
        }
        this.lastActive = Date.now();
      } catch (error) { await this.disconnectAll(); throw error; }
    });
  }
  private async sweep() {
    if (this.stopped || this.upgrading || !this.config.clients.some(c => c.expireReplies || c.cleanup)) return;
    const binding = this.binding(this.options.account());
    if (!binding) return;
    try {
      if (await this.tasks?.expireReplies()) this.options.invalidated?.();
      if (this.expiryFailure === binding) this.expiryFailure = undefined;
    } catch { this.expiryFailure = binding; }
  }
  private matchesAccount(client: Client, account: WorkerAccount | undefined = this.options.account()) {
    return !!account && account.id === client.account && account.channel === client.channel;
  }
  private projectAllowed(client: Client, project: WorkerProject) {
    return project.created ? validProjectName(project.alias)
      && project.directory.path === join(this.options.root, 'projects', client.id, project.alias)
      : this.options.allowed(project.directory.path);
  }
  private current(client: Client) {
    return !this.stopped && !this.upgrading && this.config.enabled && this.config.clients.includes(client)
      && this.listeners.has(client.id) && this.matchesAccount(client)
      && client.projects.every(project => this.projectAllowed(client, project));
  }
  private async save(config: Config) {
    // Older Worker hosts ignore unfamiliar client fields. Refuse downgrade
    // while any active pairing depends on a ceiling or template restriction.
    // Keep ownership verifiable after disconnect, even when disabling deletes
    // every credential. This secret is never part of a connection descriptor.
    config.inventoryKey ??= this.config.inventoryKey ?? randomBytes(32).toString('hex');
    if (config.appearances) config.appearances = Object.fromEntries(Object.entries(config.appearances)
      .filter(([id]) => config.clients.some(c => c.id === id)));
    if (config.access) config.access = config.access.filter(r => config.clients.some(c => c.revision === r.revision)).map(r => {
      const client = config.clients.find(c => c.revision === r.revision)!;
      return r.mode && r.directory && (r.approvedRevision !== authorizationRevision(client)
        || !requestModes(client).includes(r.mode) || client.projects.some(p => p.directory.path.toLowerCase() === r.cwd.toLowerCase()))
        ? { ...r, state: 'revoked', directory: undefined, approvedRevision: undefined } : r;
    });
    config.version = settingsVersion(config);
    if (config.proposals) config.proposals = config.proposals.filter(p => config.clients.some(c => c.revision === p.revision));
    const sealed = this.options.encrypt(JSON.stringify(validateConfig(config))).toString('base64');
    await this.store.save({ sealed });
    this.config = config;
    for (const id of this.inspections.keys()) if (!config.access?.some(r => r.id === id && r.state === 'pending')) this.inspections.delete(id);
  }
  private file(client: Client) { return `clients/${client.revision}.json`; }

  private templates(account: Pick<WorkerAccount, 'id' | 'channel'>) {
    return (this.config.templates ?? []).filter(t => t.account === account.id && t.channel === account.channel);
  }
  private affected(template: Template) {
    return this.config.clients.filter(c => c.account === template.account && c.channel === template.channel
      && c.customTemplates?.includes(template.id));
  }
  private validateTemplates(a: WorkerAuthorization, account: WorkerAccount) {
    const templates = this.templates(account);
    if (a.customTemplates?.some(id => !templates.some(t => t.id === id && t.revision === a.templateRevisions?.[id])))
      return fail('stale');
  }

  private async bindProjects(requests: WorkerAuthorization['projects'], client?: Client) {
    const fixed = await Promise.all(requests.map(async p => {
      if (!this.options.allowed(p.path)) return fail('scope');
      const project = await bindWorkerProject(p.path, { alias: p.alias, id: randomUUID(), access: 'read',
        isolated: !!p.isolated, repairs: !!p.repairs }).catch(() => fail('scope'));
      if (!this.options.allowed(project.directory.path)) return fail('scope');
      const samePath = (x: WorkerProject) => x.directory.path.toLowerCase() === project.directory.path.toLowerCase();
      const sameIdentity = (x: WorkerProject) => x.directory.dev === project.directory.dev && x.directory.ino === project.directory.ino;
      const old = client?.projects.find(samePath);
      if (old?.created || old && !sameIdentity(old)) return fail('stale');
      const known = old ?? this.config.clients.flatMap(c => c.projects).find(x => !x.created && samePath(x) && sameIdentity(x));
      if (known) project.id = known.id;
      return project;
    }));
    const projects = [...fixed, ...client?.projects.filter(p => p.created) ?? []];
    if (new Set(projects.map(p => p.directory.path.toLowerCase())).size !== projects.length
      || new Set(projects.map(p => `${p.directory.dev}:${p.directory.ino}`)).size !== projects.length
      || new Set(projects.map(p => p.alias?.toLowerCase())).size !== projects.length) return fail('scope');
    return projects;
  }

  private async replaceAuthorization(affected: Client[], config: Config, ready: () => boolean,
    validate: () => void | Promise<void> = () => {}) {
    const affectedIds = new Set(affected.map(c => c.id));
    const current = () => ready() && !this.stopped && !this.upgrading;
    try {
      await Promise.all(affected.map(c => this.disconnect(c, true)));
      if (!current()) return fail('stale');
      await validate();
      if (!current()) return fail('stale');
      await this.save(config);
    } catch (error) {
      // A failed save keeps the old authorization, not its closed listener's closures.
      this.config = { ...this.config, clients: this.config.clients.map(c => affected.includes(c) ? { ...c } : c) };
      throw error;
    } finally {
      this.cachedIndex = undefined;
      for (const c of this.config.clients) {
        if (!this.upgrading && !this.listeners.has(c.id) && affectedIds.has(c.id)) await this.listen(c).catch(() => {});
      }
      this.options.invalidated?.();
    }
  }

  private workspacePaths() {
    return (this.options.projects?.() ?? []).filter(path => this.options.allowed(path));
  }

  private async workspaceScope(client: Pick<Client, 'projects' | 'existing'>, access: NonNullable<Client['trustedAccess']>,
    follow: boolean, initial?: WorkerAuthorization['projects']) {
    const paths = this.workspacePaths();
    if (paths.length > workerProjectLimit) return fail('limit');
    const used = new Set(client.projects.map(p => p.alias!.toLowerCase()));
    const projects: WorkerProject[] = [];
    let serial = 1;
    for (const path of paths) {
      const project = await bindWorkerProject(path, { id: randomUUID(), access: 'read',
        isolated: access !== 'read', repairs: access === 'repair' }).catch(() => undefined);
      if (!project || !this.options.allowed(project.directory.path)) continue;
      const { dev, ino } = project.directory;
      const samePath = (p: WorkerProject) => p.directory.path.toLowerCase() === project.directory.path.toLowerCase();
      const sameFile = (p: WorkerProject) => p.directory.dev === dev && p.directory.ino === ino;
      if (projects.some(sameFile) || client.projects.some(p => p.created && (samePath(p) || sameFile(p)))) continue;
      const old = client.projects.find(samePath);
      const known = old && sameFile(old) ? old : this.config.clients.flatMap(c => c.projects)
        .find(p => !p.created && sameFile(p) && samePath(p));
      if (known) project.id = known.id;
      while (used.has(`project-${serial}`)) serial++;
      project.alias = initial?.find(p => p.path === path)?.alias ?? old?.alias ?? `project-${serial++}`;
      projects.push(project);
    }
    if (!isDeepStrictEqual(paths, this.workspacePaths())) return fail('stale');
    const ids = projects.map(p => p.id);
    const selected = follow ? ids : client.existing?.projects.filter(id => ids.includes(id));
    const existing = client.existing && selected && (follow || selected.length)
      ? { ...client.existing, projects: selected } : undefined;
    return { projects: [...projects, ...client.projects.filter(p => p.created)], existing };
  }

  // Resolve membership at admission, including after an offline re-clone. Keep
  // the listener object stable and publish changes only after durable storage.
  private async syncWorkspace(client: Client) {
    if (!client.trustedAccess || !this.config.clients.includes(client) || !this.matchesAccount(client)
      || this.stopped || this.upgrading || this.options.changingWorkspace?.()) return;
    const scope = await this.workspaceScope(client, client.trustedAccess, !!client.follow);
    if (isDeepStrictEqual(scope.projects, client.projects) && isDeepStrictEqual(scope.existing, client.existing)) return;
    if (!this.matchesAccount(client) || this.stopped || this.upgrading || this.options.changingWorkspace?.()) return fail('revoked');
    const next = { ...client, ...scope };
    await this.save({ ...this.config, clients: this.config.clients.map(c => c === client ? next : c) });
    Object.assign(client, scope);
    this.config.clients = this.config.clients.map(c => c === next ? client : c);
    this.cachedIndex = undefined;
    this.options.invalidated?.();
  }
  managementState() {
    return this.serialize(async () => {
      if (this.workspacePaths().length <= workerProjectLimit)
        for (const c of this.config.clients) if (c.trustedAccess) await this.syncWorkspace(c);
      return this.snapshot();
    });
  }

  private async editAuthorization(a: Extract<WorkerAction, { type: 'authorization' | 'session-grant' | 'project-scope' }>, ready: () => boolean) {
    const account = this.options.account();
    const client = this.config.clients.find(c => c.id === a.id);
    if (!account || !client || !this.matchesAccount(client, account) || a.binding !== this.binding(account)
      || client.revision !== a.revision || authorizationRevision(client) !== a.authorizationRevision) return fail('stale');
    if (a.type === 'project-scope') {
      if (client.location && !a.execution) return fail('invalid-input');
      const current = () => ready() && a.binding === this.binding(this.options.account())
        && isDeepStrictEqual(a.paths, this.workspacePaths());
      if (!current() || a.follow && (!client.existing || client.existing.sessions.length)) return fail('stale');
      const scope = await this.workspaceScope(client, a.access, a.follow);
      const next = { ...client, ...scope, ...executionFields(a.execution), authorizationRevision: randomUUID(),
        trustedAccess: a.mode === 'trusted' ? a.access : undefined, follow: a.mode === 'trusted' && a.follow || undefined };
      if (!current()) return fail('stale');
      if (client.trustedAccess === next.trustedAccess && client.follow === next.follow
        && isDeepStrictEqual(client.location, next.location) && isDeepStrictEqual(client.policy, next.policy) && client.createProjects === next.createProjects
        && isDeepStrictEqual(client.projects, next.projects) && isDeepStrictEqual(client.existing, next.existing)) return;
      return this.replaceAuthorization([client], { ...this.config,
        clients: this.config.clients.map(c => c === client ? next : c) }, current, async () => {
        for (const p of scope.projects) if (!p.created) await assertDirectory(p.directory).catch(() => fail('scope'));
      });
    }
    if (a.type === 'session-grant') {
      if (a.follow && (!client.trustedAccess || !a.existing || a.existing.sessions.length
        || !isDeepStrictEqual(a.existing.projects, client.projects.filter(p => !p.created).map(p => p.id)))) return fail('scope');
      // A session grant references pinned projects. Never rebind a replaced directory by path.
      const current = () => ready() && a.binding === this.binding(this.options.account());
      const check = async () => {
        if (!current()) return fail('stale');
        const issues = await Promise.all((a.existing?.projects ?? []).map(async (id, index) => {
          const project = client.projects.find(p => !p.created && p.id === id);
          if (!project) return fail('stale');
          if (!this.projectAllowed(client, project)) return `project-removed-${index}`;
          return assertDirectory(project.directory).catch(() => `project-changed-${index}`);
        }));
        if (!current()) return fail('stale');
        const issue = issues.find(Boolean);
        if (issue) return fail(issue);
      };
      await check();
      if (a.follow === client.follow && isDeepStrictEqual(a.existing, client.existing)) return;
      const next = { ...client, existing: a.existing, follow: a.follow, authorizationRevision: randomUUID() };
      return this.replaceAuthorization([client], { ...this.config,
        clients: this.config.clients.map(c => c === client ? next : c) }, current, check);
    }
    const validate = () => {
      if (a.binding !== this.binding(this.options.account()) || !ready()) return fail('stale');
      const routes = this.sources();
      if (a.routes?.some(id => !client.routes?.includes(id) && !routes.some(s => s.route.id === id))
        || a.poolDefault && a.poolDefault !== client.poolDefault && !routes.some(s => s.route.id === a.poolDefault)) return fail('stale');
      this.validateTemplates(a, account);
      if (a.disabledProposals?.some(id => !this.proposals(client).some(p => p.id === id && p.state === 'approved'))) return fail('stale');
    };
    validate();
    if (client.location && a.manual && !a.execution) return fail('invalid-input');
    const projects = await this.bindProjects(a.projects, client);
    if (client.location && !a.manual && !client.trustedAccess && !isDeepStrictEqual(projects, client.projects)) return fail('stale');
    if (a.execution && projects.some(p => !p.created && (p.isolated !== (a.execution!.workspace !== 'direct')
      || !!p.repairs !== (p.isolated && !a.execution!.readOnly)))) return fail('invalid-input');
    validate();
    if (projects.some(p => !this.projectAllowed(client, p))) return fail('scope');
    const builtins = a.builtins && workerBuiltins.filter(id => a.builtins!.includes(id));
    if (a.existing?.projects.some(id => !projects.some(p => !p.created && p.id === id))) return fail('scope');
    const authFields = (value: Pick<Client, 'existing' | 'model' | 'routes' | 'poolDefault' | 'builtins' | 'customTemplates'
      | 'disabledProposals' | 'requestLimit' | 'dailyLimit' | 'projects'>) => ({
      model: value.model, routes: value.routes, poolDefault: value.poolDefault, builtins: value.builtins ?? workerBuiltins,
      customTemplates: [...value.customTemplates ?? []].sort(), disabledProposals: [...value.disabledProposals ?? []].sort(),
      requestLimit: value.requestLimit, dailyLimit: value.dailyLimit, existing: value.existing,
      projects: value.projects.map(p => ({ ...p, repairs: !!p.repairs })).sort((a, b) => a.id.localeCompare(b.id)),
    });
    const next: Client = { ...client, ...executionFields(a.execution), existing: a.existing, model: a.model, routes: a.routes, poolDefault: a.poolDefault, builtins,
      customTemplates: a.customTemplates?.length ? a.customTemplates : undefined,
      disabledProposals: a.disabledProposals?.length ? a.disabledProposals : undefined,
      requestLimit: a.requestLimit, dailyLimit: a.dailyLimit, projects };
    if (a.manual) { next.trustedAccess = undefined; next.follow = undefined; }
    else if (client.trustedAccess) {
      next.projects = client.projects;
      next.existing = client.existing;
    }
    if (next.trustedAccess === client.trustedAccess && isDeepStrictEqual(authFields(next), authFields(client))
      && isDeepStrictEqual(client.location, next.location) && isDeepStrictEqual(client.policy, next.policy) && client.createProjects === next.createProjects) return;
    next.authorizationRevision = randomUUID();
    const config = { ...this.config, clients: this.config.clients.map(c => c === client ? next : c) };
    await this.replaceAuthorization([client], config, ready, async () => {
      for (const p of projects) await assertDirectory(p.directory).catch(() => fail('scope'));
      validate();
      if (projects.some(p => !this.projectAllowed(next, p))) return fail('scope');
    });
  }

  private async editTemplate(a: Extract<WorkerAction, { type: 'template' }>, ready: () => boolean) {
    const account = this.options.account();
    if (!account || a.binding !== this.binding(account)) return fail('stale');
    const own = this.templates(account);
    const old = a.id ? own.find(t => t.id === a.id) : undefined;
    if (a.id && (!old || old.revision !== a.revision)) return fail('stale');
    const affected = old ? this.affected(old) : [];
    if (old && (affected.length !== a.affected?.length || affected.some(c =>
      !a.affected?.some(r => isDeepStrictEqual(r, authorizationRef(c)))))) return fail('stale');
    if (!old && (own.length >= 32 || (this.config.templates?.length ?? 0) >= 256)) return fail('limit');
    const name = a.name.trim(), instructions = a.instructions.replaceAll('\r\n', '\n').trim();
    if (own.some(t => t !== old && t.name.toLowerCase() === name.toLowerCase())) return fail('scope');
    if (old?.name === name && old.instructions === instructions) return;
    const template: Template = { id: old?.id ?? randomUUID(), revision: randomUUID(), name, instructions,
      account: account.id, channel: account.channel };
    const config = { ...this.config, templates: [...(this.config.templates ?? []).filter(t => t !== old), template],
      clients: this.config.clients.map(c => affected.includes(c) ? { ...c, authorizationRevision: randomUUID() } : c) };
    await this.replaceAuthorization(affected, config, ready, () => {
      if (a.binding !== this.binding(this.options.account())) return fail('stale');
    });
  }

  private proposals(client: Client) {
    return (this.config.proposals ?? []).filter(p => p.revision === client.revision);
  }
  private requestsFor(client: Client) {
    return (this.config.access ?? []).filter(r => r.revision === client.revision);
  }
  private grants(client: Client): WorkerProject[] {
    const projects = client.projects.map(p => effectiveProject(client, p));
    for (const r of this.requestsFor(client)) {
      if (r.directory && this.options.eligible?.(r.cwd)
        && !client.projects.some(p => p.directory.path.toLowerCase() === r.cwd.toLowerCase())
        && (r.state === 'task' || r.state === 'session' || r.state === 'persistent'))
        projects.push({ id: r.id, directory: r.directory, access: 'read', isolated: r.mode === 'isolated', scope: r.state,
          ...(r.mode === 'isolated' && { approvedRepair: 'isolated', direct: false, repairs: true }),
          ...(r.mode === 'direct' && { approvedRepair: 'direct', directRepairs: true }) });
    }
    return projects;
  }
  private createProject(client: Client, name: string, signal: AbortSignal) {
    return this.serialize(async () => {
      const current = () => !signal.aborted && this.current(client) && !!client.createProjects;
      if (!current() || !validProjectName(name)) return fail('scope');
      const existing = client.projects.find(p => p.alias?.toLowerCase() === name.toLowerCase() || p.id === name);
      if (existing) {
        if (!existing.created || existing.alias !== name) return fail('key-conflict');
        await assertDirectory(existing.directory);
        return { id: existing.id, alias: name, cwd: existing.directory.path };
      }
      if (client.projects.filter(p => p.created).length >= workerCreationLimit) return fail('limit');
      const project = await createWorkerProject(new TaskWorkspaces(this.options.root), this.options.root, client.id, name, current);
      if (!current() || !this.projectAllowed(client, project)) return fail('revoked');
      const next = { ...client, projects: [...client.projects, project] };
      await this.save({ ...this.config, clients: this.config.clients.map(c => c === client ? next : c) });
      // Existing authenticated listeners and running grants hold the client identity.
      client.projects = next.projects;
      this.config.clients = this.config.clients.map(c => c === next ? client : c);
      return { id: project.id, alias: name, cwd: project.directory.path };
    });
  }
  private requestAccess(client: Client, op: Extract<WorkerOperation, { method: 'request_access' }>) {
    return this.serialize(async () => {
      if (!this.current(client) || !client.onDemand) return fail('scope');
      const requests = this.requestsFor(client);
      const old = requests.find(r => r.key === op.key);
      if (old) {
        if (old.cwd !== op.cwd || old.reason !== op.reason || (old.mode ?? 'read') !== (op.mode ?? 'read')) return fail('key-conflict');
        return { id: old.id, state: old.state };
      }
      if (requests.length >= 16 || (this.config.access?.length ?? 0) >= 64) return fail('limit');
      if (!requestModes(client).includes(op.mode ?? 'read')) return fail('scope');
      const access: Access = { id: randomUUID(), revision: client.revision, key: op.key,
        ...(op.mode && op.mode !== 'read' && { mode: op.mode }),
        cwd: op.cwd, reason: op.reason, state: 'pending' };
      await this.save({ ...this.config, access: [...this.config.access ?? [], access] });
      return { id: access.id, state: access.state };
    });
  }
  private async decideAccess(a: Extract<WorkerAction, { type: 'access' | 'grant' }>, ready: () => boolean) {
    const client = this.config.clients.find(c => c.id === a.id);
    if (!client?.onDemand || !this.current(client)) return fail('scope');
    const row = this.requestsFor(client).find(r => r.id === a.request);
    if (!row) return fail('stale');
    const update = (next: Access) => this.save({ ...this.config, access: this.config.access?.map(r => r === row ? next : r) });
    if (a.type === 'access' && a.decision === 'revoke') {
      if (!row.directory) return fail('stale');
      await this.disconnect(client);
      // Invalidate closures holding the old listener even when the same
      // credential reconnects to its remaining grants.
      const next = { ...client };
      await this.save({ ...this.config, clients: this.config.clients.map(c => c === client ? next : c),
        access: this.config.access?.map(r => r === row ? { ...r, state: 'revoked', directory: undefined, approvedRevision: undefined } : r) });
      await this.listen(next);
      return;
    }
    if (row.state !== 'pending') return fail('stale');
    if (a.type === 'access' && a.decision === 'reject') return update({ ...row, state: 'rejected' });
    if (!requestModes(client).includes(row.mode ?? 'read') || !this.options.eligible?.(row.cwd)
      || this.grants(client).some(p => p.directory.path.toLowerCase() === row.cwd.toLowerCase())) return fail('scope');
    if (a.type === 'access') {
      const directory = await directoryIdentity(row.cwd).catch(() => fail('scope'));
      if (row.mode === 'isolated' && await isolationReadiness(directory) !== 'candidate') return fail('isolation-unavailable');
      if (row.mode === 'direct') await new TaskWorkspaces(this.options.root)
        .projectRevision(row.cwd, client.projects.map(p => p.directory.path)).catch(() => fail('directory-baseline'));
      if (directory.path !== row.cwd || directory.ino === '0' || !ready() || !this.current(client)) return fail('scope');
      this.inspections.set(row.id, { token: randomUUID(), directory, expires: Date.now() + 120000 });
      return;
    }
    if ((a.mode ?? 'read') !== (row.mode ?? 'read')) return fail('scope');
    const verified = this.inspections.get(row.id);
    if (!verified || verified.token !== a.check || Date.now() >= verified.expires) return fail('stale');
    this.inspections.delete(row.id);
    await assertDirectory(verified.directory).catch(() => fail('scope'));
    if (!ready() || !this.current(client) || !this.options.eligible(row.cwd)) return fail('revoked');
    await update({ ...row, directory: verified.directory, state: a.scope,
      ...(row.mode && { approvedRevision: authorizationRevision(client) }) });
  }
  private propose(client: Client, op: Extract<WorkerOperation, { method: 'propose' }>) {
    return this.serialize(async () => {
      if (!this.current(client)) return fail('revoked');
      const existing = this.proposals(client);
      const old = existing.find(p => p.key === op.key);
      if (old) {
        if (old.name !== op.name || old.instructions !== op.instructions) return fail('key-conflict');
        return { id: old.id, state: old.state };
      }
      if (existing.length >= 8) return fail('limit');
      const proposal: WorkerProposal = { id: randomUUID(), key: op.key, name: op.name,
        instructions: op.instructions, revision: client.revision, state: 'pending' };
      await this.save({ ...this.config, proposals: [...this.config.proposals ?? [], proposal] });
      return { id: proposal.id, state: proposal.state };
    });
  }

  private cachedIndex?: { key: string; value: WorkerIndex & { version: string } };
  index() {
    const clients = new Map(this.config.clients.filter(c => this.current(c)).map(c => [c.id, c]));
    const grants = new Map([...clients.values()].map(c => [c.id, this.grants(c)]));
    const pendingAccess = [...clients.values()].reduce((n, c) => n + this.requestsFor(c).filter(r => r.state === 'pending').length, 0);
    const pendingProfiles = [...clients.values()].reduce((n, c) => n + this.proposals(c).filter(p => p.state === 'pending').length, 0);
    const accountBinding = this.binding(this.options.account());
    const storageBinding = this.config.inventoryKey ? accountBinding : undefined;
    const key = JSON.stringify([accountBinding, storageBinding, this.config.enabled, this.config.summaries, this.tasks?.version, pendingProfiles,
      [...clients.values()].map(c => [c.revision, authorizationRevision(c), grants.get(c.id)?.map(p => p.id)]), pendingAccess]);
    if (this.cachedIndex?.key === key) return this.cachedIndex.value;
    // Share one avatar per visible pairing, not one pixel buffer per task.
    const avatars: Record<string, string> = {};
    const rows = clients.size ? this.tasks?.localRows(a => {
      const c = clients.get(a.caller);
      if (!c || c.revision !== a.revision) return;
      const avatar = this.config.appearances?.[c.id]?.avatar;
      if (avatar) avatars[c.id] = avatar;
      const caller = { connectionId: c.id, caller: c.name, preset: c.preset, model: c.model, avatarKey: avatar ? c.id : undefined };
      if (a.workspace.mode === 'scratch' && c.scratch) return { ...caller,
        project: 'scratch', cwd: join(this.options.root, 'scratch', a.taskId) };
      const project = grants.get(c.id)?.find(p => p.id === a.projectId);
      if (!project || a.workspace.mode === 'isolated' && !project.isolated) {
        if ((a.authorizationRevision ?? a.revision) === authorizationRevision(c)) return;
        return { ...caller, project: a.projectId ?? 'scratch', cwd: 'cwd' in a.workspace ? a.workspace.cwd : '' };
      }
      const cwd = a.workspace.mode === 'isolated' ? join(this.options.root, 'task-worktrees', a.taskId) : project.directory.path;
      return { ...caller, project: project.alias ?? cwd.split('\\').pop() ?? project.id, cwd };
    }) : undefined;
    const value = { version: randomUUID(), enabled: this.config.enabled, accountBinding, storageBinding, pendingProfiles, pendingAccess, summaries: this.config.summaries !== false, avatars, rows: rows ?? [] };
    this.cachedIndex = { key, value };
    return value;
  }

  detail(taskId: unknown, attemptId: unknown, viewAttempt?: unknown) {
    if (!uuid(taskId) || !uuid(attemptId) || viewAttempt !== undefined && !uuid(viewAttempt)) return fail('invalid-input');
    const row = this.index().rows.find(r => r.taskId === taskId && r.attemptId === attemptId);
    if (!this.tasks || !row) return fail('stale');
    return this.tasks.localDetail(row, viewAttempt as string | undefined);
  }

  private localNative(binding: string, taskId: string, attemptId: string, generation: string) {
    if (!this.tasks || this.stopped || this.upgrading || !this.options.native || !this.options.available())
      return fail('unavailable');
    const index = this.index();
    if (!binding || index.accountBinding !== binding || !index.rows.some(row => row.taskId === taskId
      && row.attemptId === attemptId && row.control === 'local' && row.generation === generation && row.branch))
      return fail('stale');
    return { tasks: this.tasks, launch: this.options.native };
  }

  // Called by the local desktop only, never by a connector or a background endpoint.
  async startNative(binding: string, taskId: string, attemptId: string, generation: string, ready: () => boolean, resume = false) {
    const { tasks, launch } = this.localNative(binding, taskId, attemptId, generation);
    const current = () => !this.stopped && !this.upgrading && this.tasks === tasks
      && this.binding(this.options.account()) === binding;
    const opening = tasks.startNative(taskId, attemptId, generation, () => ready() && current(),
      (ticket, authorized) => new WorkerNativeRuntime(ticket, { ...launch, root: this.options.root },
        () => authorized() && current(), () => {}, () => this.options.closeNativeViews?.(taskId, ticket.generation)), resume,
      () => this.options.invalidated?.(taskId));
    this.transfers.add(opening);
    try { return await opening; }
    finally {
      this.transfers.delete(opening);
      this.options.invalidated?.(taskId);
    }
  }

  nativeRuntime(binding: string, taskId: string, attemptId: string, generation: string) {
    const { tasks } = this.localNative(binding, taskId, attemptId, generation);
    return tasks.nativeRuntime(taskId, attemptId, generation);
  }

  async nativeOperation(input: unknown, ready: () => boolean): Promise<NativeResult> {
    const a = input as NativeOperation;
    const shape = (...fields: string[]) => exact(a, 'type', 'binding', 'taskId', 'attemptId', 'generation', ...fields);
    if (a?.type === 'intervene' || a?.type === 'takePrivate') {
      if (!shape('stop') || !uuid(a.taskId) || !uuid(a.attemptId) || typeof a.stop !== 'boolean'
        || a.generation !== null && !uuid(a.generation) || typeof a.binding !== 'string' || !a.binding) return fail('invalid-input');
      const tasks = this.tasks;
      const valid = () => ready() && !this.stopped && !this.upgrading && this.tasks === tasks
        && this.binding(this.options.account()) === a.binding && this.options.available();
      const row = this.index().rows.find(r => r.taskId === a.taskId && r.attemptId === a.attemptId);
      if (!tasks || !valid() || !row || (a.type === 'intervene' ? !this.options.native || !row.branch : !!row.branch)
        || row.nativePhase || row.accepted || row.disposition
        || row.phase === 'unconfirmed' || row.edit?.state === 'pending' || row.edit?.state === 'applying' || row.edit?.state === 'unknown'
        || (a.generation === null ? row.control : row.control !== 'local' || row.generation !== a.generation)) return fail('stale');
      const take = async () => {
        const local = a.generation ?? await tasks.transfer(a.taskId, a.attemptId, { stop: a.stop }, valid);
        if (!valid()) return fail('stale');
        if (a.type === 'takePrivate') return { type: 'private' as const, generation: local };
        const generation = await this.startNative(a.binding, a.taskId, a.attemptId, local, valid);
        if (!valid()) return fail('stale');
        const value = tasks.nativeRuntime(a.taskId, a.attemptId, generation).read(generation);
        return { type: 'active' as const, generation, model: value.model };
      };
      const transfer = take();
      this.transfers.add(transfer);
      try { return await transfer; }
      finally { this.transfers.delete(transfer); this.options.invalidated?.(a.taskId); }
    }
    if (!a || !uuid(a.taskId) || !uuid(a.attemptId) || typeof a.generation !== 'string' || !uuid(a.generation)
      || typeof a.binding !== 'string' || !/^[a-f0-9]{64}$/u.test(a.binding)) return fail('invalid-input');
    const { binding, taskId, attemptId, generation } = a;
    const { tasks } = this.localNative(binding, taskId, attemptId, generation);
    const current = () => ready() && !this.stopped && !this.upgrading && this.tasks === tasks
      && this.binding(this.options.account()) === binding;
    if (!current()) return fail('busy');
    const runtime = () => tasks.nativeRuntime(taskId, attemptId, generation);
    const ref = [taskId, attemptId, generation] as const;
    if (a.type === 'read' && shape()) return { type: 'read', value: runtime().read(generation) };
    if (a.type === 'panel' && shape('request')) {
      const local = runtime();
      const value = await local.panel(generation, a.request, () => current() && runtime() === local);
      if (!current() || runtime() !== local) return fail('stale');
      return { type: 'panel', value };
    }
    if (a.type === 'terminal_list' && shape()) return { type: 'terminals', value: runtime().terminal(generation).list() };
    if (a.type === 'terminal_create' && shape()) {
      const created = await runtime().createTerminal(generation, current);
      if (!current()) return fail('stale');
      return { type: 'terminals', value: [created] };
    }
    if (a.type === 'terminal_write' && shape('id', 'data') && uuid(a.id)) runtime().terminal(generation).write(a.id, a.data);
    else if (a.type === 'terminal_ack' && shape('id', 'seq') && uuid(a.id)) runtime().terminal(generation).ack(a.id, a.seq);
    else if (a.type === 'terminal_resize' && shape('id', 'cols', 'rows') && uuid(a.id))
      runtime().terminal(generation).resize(a.id, a.cols, a.rows);
    else if (a.type === 'terminal_close' && shape('id') && uuid(a.id)) await runtime().terminal(generation).close(a.id);
    else if (a.type === 'browser' && shape('open', 'view') && uuid(a.view) && typeof a.open === 'boolean' && this.options.browser) {
      runtime();
      this.options.browser(`worker:${taskId}:${generation}`, a.view, a.open);
    } else if ((a.type === 'start' || a.type === 'resume') && shape()) await this.startNative(binding, ...ref, current, a.type === 'resume');
    else if (a.type === 'prompt' && shape('message', 'model', 'files', 'images') && typeof a.message === 'string'
      && typeof a.model === 'string' && Array.isArray(a.files) && Array.isArray(a.images)
      && a.files.length + a.images.length <= MAX_ATTACHMENTS && new Set(a.files).size === a.files.length
      && Array.from(a.files).every(uuid)) {
      const local = runtime();
      const images = Array.from(a.images, image => {
        if (image?.type !== 'image' || typeof image.mimeType !== 'string' || typeof image.data !== 'string')
          return fail('invalid-input');
        const { mimeType } = decodeImageUrl(`data:${image.mimeType};base64,${image.data}`);
        return { type: 'image' as const, mimeType, data: image.data };
      });
      if (imageBatchTooLarge(images)) return fail('limit');
      const files = a.files.length ? await this.options.files?.(a.files) : [];
      if (!files || files.length !== a.files.length) return fail('stale');
      await local.prompt(generation, a.message, a.model, current, files, images);
    }
    else if (a.type === 'configure' && shape('field', 'value') && typeof a.value === 'string')
      await runtime().configure(generation, a.field, a.value, current);
    else if (a.type === 'answer' && shape('id', 'response') && typeof a.id === 'string')
      runtime().answer(generation, a.id, a.response);
    else if (a.type === 'stop' && shape()) await runtime().interrupt(generation);
    else if ((a.type === 'queue_steer_first' || a.type === 'queue_recover') && shape())
      await runtime().pending(generation, a.type);
    else if ((a.type === 'queue_edit' || a.type === 'queue_remove' || a.type === 'queue_steer')
      && shape('id', 'version', 'text') && uuid(a.id) && Number.isSafeInteger(a.version) && typeof a.text === 'string')
      await runtime().pending(generation, a.type, a.id, a.version, a.text);
    else if (a.type === 'review' && shape()) {
      const value = await tasks.reviewNative(...ref, current, AbortSignal.timeout(60000));
      this.localNative(binding, ...ref);
      if (!current()) return fail('stale');
      return { type: 'review', value };
    } else {
      let transfer: Promise<void>;
      if (a.type === 'drain' && shape() && this.options.drainLocal) {
        const reading = runtime().read(generation);
        if (reading.busy || reading.queue.length) return fail('busy');
        const cwd = runtime().require(generation).cwd;
        transfer = tasks.drainNative(...ref, current, () => this.options.drainLocal!(taskId, generation, cwd));
      } else if (a.type === 'return' && shape('digest', 'paths', 'summary') && typeof a.summary === 'string'
        && typeof a.digest === 'string' && /^[a-f0-9]{64}$/u.test(a.digest) && Array.isArray(a.paths)
        && a.paths.length <= 128 && Array.from(a.paths).every(path => typeof path === 'string' && path.length <= 4096)) {
        transfer = tasks.returnNative(...ref, a.digest, a.paths, a.summary, current, AbortSignal.timeout(60000));
      } else return fail('invalid-input');
      this.transfers.add(transfer);
      try { await transfer; }
      finally { this.transfers.delete(transfer); this.options.invalidated?.(taskId); }
    }
    return { type: 'done' };
  }

  async localArchive(binding: unknown, taskId: unknown, attemptId: unknown, view: unknown, ready: () => boolean) {
    if (!uuid(taskId) || !uuid(attemptId) || !uuid(view)) return fail('invalid-input');
    const tasks = this.tasks;
    const read = () => {
      const index = this.index();
      const row = index.rows.find(r => r.taskId === taskId && r.attemptId === attemptId);
      if (!ready() || !tasks || tasks !== this.tasks || !row || !index.accountBinding || binding !== index.accountBinding
        || this.stopped || this.upgrading) return fail('stale');
      return tasks.localArchive(row, view as string);
    };
    const { turns, archive } = read();
    const messages = archive ? await nativeHistory(this.options.root, archive.id, archive.saved) : [];
    const current = read();
    if (archive?.id !== current.archive?.id || archive?.saved.digest !== current.archive?.saved.digest) return fail('stale');
    return { turns, messages };
  }

  timeline(binding: unknown, taskId: unknown, attemptId: unknown, view: unknown, cursor: unknown) {
    if (!uuid(taskId) || !uuid(attemptId) || !uuid(view) || typeof cursor !== 'number'
      || !Number.isSafeInteger(cursor) || cursor < 0) return fail('invalid-input');
    const index = this.index();
    const row = index.rows.find(r => r.taskId === taskId && r.attemptId === attemptId);
    if (!this.tasks || !row || !index.accountBinding || binding !== index.accountBinding
      || this.stopped || this.upgrading) return fail('stale');
    return this.tasks.localTimeline(row, view as string, cursor);
  }

  private inspectingCheckout = false;
  async checkout(taskId: unknown, attemptId: unknown) {
    if (this.inspectingCheckout || !this.tasks) return fail('busy');
    const row = this.detail(taskId, attemptId);
    const target = this.tasks.checkoutTarget(row.taskId, row.attemptId);
    this.inspectingCheckout = true;
    try {
      const report = await inspectIsolation(new TaskWorkspaces(this.options.root), row.taskId,
        target.source, target.binding, target.current);
      if (!target.current()) return fail('stale');
      return report;
    } finally { this.inspectingCheckout = false; }
  }

  inventory(binding: unknown, before: unknown, filter?: import('../src/worker-management').WorkerInventoryFilter) {
    const account = this.options.account();
    if (!account || !this.tasks || this.stopped || this.upgrading || binding !== this.binding(account)) return fail('stale');
    if (before !== undefined && !uuid(before)) return fail('invalid-input');
    if (filter !== undefined && (!filter || !exact(filter, ...(uuid(filter.caller) ? ['caller'] : []),
      ...(typeof filter.trash === 'boolean' ? ['trash'] : [])))) return fail('invalid-input');
    const clients = new Map(this.config.clients.filter(c => this.matchesAccount(c)).map(c => [c.id, {
      revision: c.revision, name: c.name, current: this.current(c), scratch: c.scratch, projects: this.grants(c),
    }]));
    const tags = new Map<string, string>();
    return this.tasks.inventory(a => {
      const paired = clients.get(a.caller);
      const client = paired?.revision === a.revision ? paired : undefined;
      if (a.ownerTag) {
        const key = `${a.caller}:${a.revision}`;
        if (!tags.has(key)) tags.set(key, this.ownerTag(account, a.caller, a.revision));
        if (a.ownerTag !== tags.get(key)) return;
      } else if (!client) return; // No inferred owner for disconnected legacy rows.
      if (!client?.current || !(a.workspace.mode === 'scratch' ? client.scratch
        : client.projects.some(p => p.id === a.projectId && (a.workspace.mode !== 'isolated' || p.isolated))))
        return { connected: false };
      return { connected: true, name: client.name };
    }, before as string | undefined, filter);
  }

  private sources(client?: Client) {
    if (!this.config.inventoryKey || client && !client.routes) return [];
    const items = this.options.sources?.(this.config.inventoryKey) ?? [];
    return client ? items.filter(s => client.routes!.includes(s.route.id)) : items;
  }
  snapshot(): WorkerManagementState {
    const account = this.options.account();
    const routes = account ? this.sources().map(s => s.route) : [];
    return { enabled: this.config.enabled, firstUse: !this.config.enabled && !this.config.inventoryKey,
      summaries: this.config.summaries !== false,
      available: !!this.tasks && !this.stopped && !this.upgrading && this.options.available(),
      channel: account?.channel, binding: this.binding(account),
      routes,
      templates: account && this.templates(account).map(t =>
        ({ id: t.id, revision: t.revision, name: t.name, instructions: t.instructions, affected: this.affected(t).map(authorizationRef) })),
      otherBindings: this.otherBindings(account),
      expiryFailure: !!account && this.expiryFailure === this.binding(account),
      projects: (this.options.projects?.() ?? []).filter(path => this.options.allowed(path)),
      command: join(this.launchRoot ? join(this.launchRoot, 'runtime') : this.options.runtime, 'node', 'node.exe'),
      entry: join(this.launchRoot ? join(this.launchRoot, 'workers') : dirname(this.options.keyHelper), 'dfsc.cjs'),
      launchFallback: !!this.options.packagedResources && !!this.config.clients.length && !this.launchRoot,
      clients: this.config.clients.filter(c => account && this.matchesAccount(c, account)).map(c => ({
        proposals: this.proposals(c),
        routes: c.routes && routes.filter(r => c.routes!.includes(r.id)),
        routeIds: c.routes,
        poolDefault: c.poolDefault,
        builtins: c.builtins,
        customTemplates: c.customTemplates,
        disabledProposals: c.disabledProposals,
        policy: c.policy,
        execution: c.location && { ...c.location, ...c.policy!, createProjects: !!c.createProjects },
        createProjects: c.createProjects,
        onDemand: !!c.onDemand,
        directoryModes: requestModes(c),
        requests: this.requestsFor(c).map(({ id, key, cwd, reason, state, mode }) => {
          const check = this.inspections.get(id);
          return { id, key, cwd, reason, state, mode, check: check && check.expires > Date.now() ? check.token : undefined };
        }),
        scratch: !!c.scratch,
        expireReplies: !!c.expireReplies,
        cleanup: c.cleanup,
        recordConversation: !!c.recordConversation,
        ...authorizationRef(c), appearance: this.config.appearances?.[c.id], existing: c.existing,
        trustedAccess: c.trustedAccess, follow: c.follow,
        retentionKey: this.approvals.trusted(c.id, c.revision),
        ...(c.requestLimit && { requestLimit: c.requestLimit, remainingRequests: this.remainingRequests(c) }),
        ...(c.dailyLimit && { dailyLimit: c.dailyLimit, dailyRemaining: this.journal?.dailyRemaining(c.id, c.dailyLimit) }),
        model: c.model, preset: c.preset, name: c.name, connection: join(this.options.root, this.file(c)),
        projects: c.projects.map(p => effectiveProject(c, p)).map(p => ({ id: p.id, alias: p.alias, path: p.directory.path,
          isolated: p.isolated, repairs: p.repairs, directRepairs: p.directRepairs, created: p.created })),
        background: c.background, listening: this.current(c), connected: this.connected.has(c.revision), dispatched: this.dispatched.has(c.revision),
      })) };
  }
  private remainingRequests(client: Client) {
    try { return client.requestLimit && this.journal?.remaining(client.id, client.requestLimit); }
    catch { return undefined; }
  }
  private async listen(client: Client) {
    if (client.trustedAccess && this.workspacePaths().length <= workerProjectLimit) await this.syncWorkspace(client);
    if (this.options.packagedResources && !this.launchRoot) {
      this.launchRoot = await bindWorkerLaunch(dirname(this.options.root), this.options.packagedResources)
        .catch(() => undefined);
    }
    if (this.stopped || !this.options.available() || !this.matchesAccount(client)
      || !client.projects.every(project => this.projectAllowed(client, project))) return;
    const server = await serveWorkerChannel(client.endpoint, client.host, new Map([[client.id, client.cert]]),
      async (caller, op, signal) => {
        if (client.trustedAccess && this.options.changingWorkspace?.()) return fail('busy');
        // Discover/admit against current membership. Chunk transfers and status
        // reads only use an existing grant and revalidate the exact directory.
        if (client.trustedAccess && caller === client.id && !(this.testing === client && op.method === 'discover')
          && (op.method === 'discover' || op.method === 'dispatch' || op.method === 'session'
            && ['inspect', 'send', 'model', 'history'].includes(op.action)))
          await this.serialize(() => this.syncWorkspace(client));
        if (!this.current(client) || caller !== client.id || !this.tasks) return fail('revoked');
        // Authenticate without discovering projects or recording a first connection.
        if (op.method === 'probe') return { active: true };
        this.requests++;
        try {
          const existing = async (request: Extract<WorkerOperation, { method: 'session' }>) => {
            const grant = client.existing;
            if (!grant || !this.options.existing) return fail('scope');
            const revision = authorizationRevision(client);
            const authorized = () => this.current(client) && client.existing === grant && authorizationRevision(client) === revision;
            const current = () => !signal.aborted && authorized();
            const result = await this.options.existing(request, {
              caller, revision, grant, current, authorized, signal,
              projects: client.projects.filter(p => !p.created && grant.projects.includes(p.id)),
              signature: { name: client.name, preset: client.preset, ...this.config.appearances?.[caller] },
            });
            if (!current()) return fail('revoked');
            return result;
          };
          if (op.method === 'session') return await existing(op);
          if (op.method === 'batch_status') {
            const tasks = this.tasks;
            const items = await Promise.all(op.items.map(async ref => {
              try {
                if ('session' in ref) return { ...ref, ...await existing({ method: 'session', action: 'wait', ...ref, timeoutMs: 0 }) as object };
                const s = await tasks.handle(caller, { method: 'status', taskId: ref.taskId }, signal) as Record<string, unknown>;
                return { ...ref, attemptId: s.attemptId, phase: s.phase, accepted: s.accepted, resultAvailable: s.resultAvailable,
                  ...(typeof s.control === 'string' && { control: s.control }), ...(!!s.review && { reviewPending: true }),
                  ...(typeof s.approval === 'string' && { approval: s.approval }) };
              } catch { return { ...ref, phase: 'unavailable' }; }
            }));
            if (signal.aborted || !this.current(client) || tasks !== this.tasks) return fail('revoked');
            return { items };
          }
          if (op.method === 'retention_challenge' || op.method === 'retention_response') {
            const tasks = this.tasks;
            const target = tasks.retentionTarget(caller, op.taskId, op.attemptId);
            if (op.method === 'retention_challenge') return this.approvals.challenge(target);
            const valid = this.approvals.consume(target, op.nonce, op.approve, op.signature);
            const ready = () => !signal.aborted && this.tasks === tasks && this.current(client) && valid()
              && tasks.retentionTarget(caller, op.taskId, op.attemptId).version === target.version;
            await tasks.decide({ type: 'decide', taskId: op.taskId, attemptId: op.attemptId,
              request: 'retain', approve: op.approve }, ready);
            this.options.invalidated?.(op.taskId);
            if (!this.current(client)) return fail('revoked');
            return { taskId: op.taskId, attemptId: op.attemptId, approval: op.approve ? 'approved' : 'rejected' };
          }
          const result = op.method === 'create_project' ? await this.createProject(client, op.name, signal)
            : op.method === 'request_access' ? await this.requestAccess(client, op)
            : op.method === 'propose' ? await this.propose(client, op) : await this.tasks.handle(caller, op, signal);
          if (!this.current(client)) return fail('revoked');
          this.connected.add(client.revision);
          if (op.method === 'discover') return { ...result as object,
            batchStatus: workerBatchLimit,
            ...(client.existing && this.options.existing && { existing: { ...client.existing, billing: 'native-session',
              versionRequired: true, ...(client.existing.results && { waitMs: sessionWaitMs, recent: 8 }),
              ...(client.existing.attachments && { chunkBytes: sessionChunkBytes }) } }),
            ...(client.dailyLimit && { dailyLimit: client.dailyLimit, dailyRemaining: this.journal?.dailyRemaining(client.id, client.dailyLimit) }),
            ...(client.requestLimit && { requestLimit: client.requestLimit, remainingRequests: this.remainingRequests(client) }),
            ...(this.approvals.trusted(caller, client.revision) && { retentionApproval: 1 }),
            onDemand: !!client.onDemand,
            ...(client.onDemand && { directoryRequest: { defaultMode: 'read', modes: requestModes(client), repairReview: 'local',
              durations: ['task', 'session', 'persistent'], approvedBy: 'local' } }),
            projectScope: client.trustedAccess ? 'dfsc-projects' : 'selected',
            ...(client.createProjects && { createProjects: true }),
            ...(op.view !== 'brief' && { requests: this.requestsFor(client).map(({ id, state, mode }) => ({ id, state, mode })),
              proposals: this.proposals(client).map(({ id, name, state }) => ({ id, name, state })) }) };
          if (op.method === 'accept' || op.method === 'dispose' && result && typeof result === 'object' && 'release' in result
            && result.release === 'pending') {
            await this.release(op.taskId, op.attemptId);
            if (!this.current(client)) return fail('revoked');
            const status = await this.tasks.handle(caller, { method: 'status', taskId: op.taskId }, signal);
            if (!status || typeof status !== 'object' || !('attemptId' in status) || status.attemptId !== op.attemptId)
              return fail('stale');
            return status;
          }
          return result;
        } finally { this.requests--; this.lastActive = Date.now(); }
      });
    this.listeners.set(client.id, server);
  }
  private scheduleRelease(taskId: string, entry: Runner) {
    entry.idle = setTimeout(() => {
      if (this.runners.get(taskId) === entry) void this.release(taskId).catch(() => {});
    }, 300000);
  }
  private async release(taskId: string, expectedAttempt?: string) {
    const entry = this.runners.get(taskId);
    if (!entry) return;
    if (expectedAttempt && entry.attemptId !== expectedAttempt) return fail('stale');
    if (!entry.releasing) {
      clearTimeout(entry.idle);
      const attemptId = entry.attemptId;
      entry.releasing = Promise.all([entry.runtime.dispose(), entry.lease.close()]).then(async () => {
        if (this.runners.get(taskId) !== entry) return;
        this.runners.delete(taskId);
        await this.tasks?.recordExit(entry.caller, taskId, attemptId);
      });
    }
    await entry.releasing;
  }
  private async disconnect(client: Client, keepCredential = false) {
    if (keepCredential) this.approvals.invalidate(client.id);
    else this.approvals.clear(client.id);
    for (const r of this.requestsFor(client)) this.inspections.delete(r.id);
    const server = this.listeners.get(client.id);
    this.listeners.delete(client.id);
    this.options.invalidated?.();
    const settled = this.tasks?.revoke(client.id);
    if (!keepCredential) {
      this.connected.delete(client.revision);
      this.dispatched.delete(client.revision);
    }
    await Promise.all([settled, server?.close(), ...[...this.runners].filter(([, r]) => r.caller === client.id)
      .map(([id]) => this.release(id))]);
  }
  private async disconnectAll() {
    await Promise.all(this.config.clients.map(c => this.disconnect(c)));
  }
  async action(value: unknown, ready = () => true) {
    const a = parseAction(value);
    if (a.type === 'edit' || a.type === 'takeover' || a.type === 'handback' || a.type === 'private' || a.type === 'stop-private') {
      if (!ready() || this.stopped || this.upgrading || !this.tasks) return fail('busy');
      const transfer = a.type === 'edit' ? this.tasks.decideEdit(a, ready) : a.type === 'private' || a.type === 'stop-private'
        ? this.tasks.privateTurn(a.taskId, a.attemptId, a.generation, a.type === 'private' ? a.message : undefined, ready)
        : this.tasks.transfer(a.taskId, a.attemptId, a, ready);
      this.transfers.add(transfer);
      try { await transfer; return this.snapshot(); }
      finally { this.transfers.delete(transfer); }
    }
    return this.serialize(async () => {
      if (!ready()) return fail('busy');
      if (this.stopped || this.upgrading || !this.tasks) return fail('unavailable');
      if (a.type === 'worker-policy') {
        await this.tasks.setPolicy(a, () => ready() && a.binding === this.binding(this.options.account()));
        this.options.invalidated?.(a.taskId);
      } else if (a.type === 'convert') {
        const row = this.index().rows.find(r => r.taskId === a.taskId && r.attemptId === a.attemptId);
        if (!row || !this.options.convert) return fail('stale');
        await this.tasks.convert(row, a, this.options.convert, () => ready() && !this.stopped && !this.upgrading
          && a.binding === this.binding(this.options.account()));
        this.options.converted?.();
      } else if (a.type === 'retention-trust') {
        const client = this.config.clients.find(c => c.id === a.id && c.revision === a.revision);
        if (!client || !this.current(client) || a.binding !== this.binding(this.options.account())) return fail('stale');
        this.approvals.pin(client.id, client.revision, a.publicKey);
      } else if (a.type === 'appearance') {
        const client = this.config.clients.find(c => c.id === a.id && c.revision === a.revision);
        if (!client || !this.matchesAccount(client) || a.binding !== this.binding(this.options.account())) return fail('stale');
        // Keep listener-bound client objects intact. Only future intents snapshot this presentation.
        await this.save({ ...this.config, appearances: { ...this.config.appearances, [client.id]: a.appearance } });
        this.cachedIndex = undefined;
        this.options.invalidated?.();
      } else if (a.type === 'access' || a.type === 'grant') {
        await this.decideAccess(a, ready);
      } else if (a.type === 'decide') {
        await this.tasks.decide(a, ready);
        if (a.request === 'recycle' && a.approve) this.options.invalidated?.(a.taskId);
      } else if (a.type === 'protect-reply') {
        await this.tasks.protectReply(a.taskId, a.attemptId, ready);
      } else if (a.type === 'daily-notice') {
        const row = this.index().rows.find(r => r.taskId === a.taskId && r.attemptId === a.attemptId);
        if (!row?.dailyNotice) return fail('stale');
        await this.tasks.setDailyNotice(row, a.dismissed, () => ready() && !this.stopped && !this.upgrading
          && a.binding === this.binding(this.options.account()));
        this.options.invalidated?.(a.taskId);
      } else if (a.type === 'clear-timeline') {
        const row = this.index().rows.find(r => r.taskId === a.taskId && r.attemptId === a.attemptId);
        if (!row) return fail('stale');
        await this.tasks.clearTimeline(row, a.viewAttempt, () => ready() && !this.stopped && !this.upgrading
          && a.binding === this.binding(this.options.account()));
        this.options.invalidated?.(a.taskId);
      } else if (a.type === 'authorization' || a.type === 'session-grant' || a.type === 'project-scope') {
        await this.editAuthorization(a, ready);
      } else if (a.type === 'template') {
        await this.editTemplate(a, ready);
      } else if (a.type === 'summaries') {
        await this.save({ ...this.config, summaries: a.enabled });
      } else if (a.type === 'profile') {
        const client = this.config.clients.find(c => c.id === a.id);
        if (!client || !this.current(client)) return fail('scope');
        const proposal = this.proposals(client).find(p => p.id === a.proposal);
        if (!proposal || proposal.state !== 'pending') return fail('stale');
        await this.save({ ...this.config, proposals: this.config.proposals?.map(p => p === proposal
          ? { ...p, state: a.approve ? 'approved' : 'rejected' } : p) });
      } else if (a.type === 'label') {
        await this.tasks.labelLocal(a.taskId, a.attemptId, a.label,
          () => ready() && (!a.label || !!this.options.labelAllowed?.(a.label)));
      } else if (a.type === 'stop') {
        this.detail(a.taskId, a.attemptId);
        await this.tasks.stopLocal(a.taskId, a.attemptId, ready);
      } else if (a.type === 'revoke-other-bindings') {
        const account = this.options.account();
        if (!account || a.confirmation !== this.otherBindings(account)) return fail('stale');
        const others = this.config.clients.filter(c => !this.matchesAccount(c, account));
        await Promise.all(others.map(c => this.disconnect(c)));
        if (!ready() || this.stopped || a.confirmation !== this.otherBindings(this.options.account())) return fail('stale');
        await this.save({ ...this.config, clients: this.config.clients.filter(c => !others.includes(c)) });
      } else if (a.type === 'disable') {
        await this.disconnectAll();
        await this.save({ version: 1, enabled: false, clients: [], summaries: this.config.summaries, templates: this.config.templates });
      } else if (a.type === 'revoke') {
        const client = this.config.clients.find(c => c.id === a.id);
        if (!client || !this.matchesAccount(client)) return fail('scope');
        await this.disconnect(client);
        await this.save({ ...this.config, clients: this.config.clients.filter(c => c !== client) });
      } else if (!this.options.available()) return fail('unavailable');
      else if (a.type === 'enable') await this.save({ ...this.config, enabled: true });
      else if (a.type === 'test') {
        const client = this.config.clients.find(c => c.id === a.id);
        if (!client || !this.current(client)) return fail('scope');
        this.connected.delete(client.revision);
        const file = await new ConnectorJsonStore(this.options.root, this.file(client)).load().catch(() => fail('test-file'));
        const connection = await unsealConnection(this.options.keyHelper, file).catch(() => fail('test-credentials'));
        if (connection?.endpoint !== client.endpoint || connection.hostCert !== client.host.cert
          || connection.identity?.cert !== client.cert || !this.current(client)) return fail('revoked');
        // The loopback discovery is already inside the management queue.
        await this.syncWorkspace(client);
        this.testing = client;
        try { await requestWorker(connection, { method: 'discover' }).catch(() => fail('test-discover')); }
        finally { this.testing = undefined; }
        if (!this.current(client)) return fail('revoked');
      } else if (a.type === 'pair' || a.type === 'rotate') {
        const account = this.options.account();
        if (!this.config.enabled || !account) return fail('unavailable');
        if (a.type === 'pair' && a.binding !== this.binding(account)) return fail('stale');
        if (a.type === 'pair' && a.routes?.some(id => !this.sources().some(s => s.route.id === id))) return fail('stale');
        if (a.type === 'pair') this.validateTemplates(a, account);
        const old = a.type === 'rotate' ? this.config.clients.find(c => c.id === a.id) : undefined;
        if (a.type === 'rotate' && (!old || !this.matchesAccount(old))) return fail('scope');
        if (!old && this.config.clients.length >= 16) return fail('limit');
        const scopeCurrent = () => a.type !== 'pair' || !a.trustedAccess || !this.options.changingWorkspace?.()
          && isDeepStrictEqual(a.projects.map(p => p.path), this.workspacePaths());
        if (!scopeCurrent()) return fail('stale');
        const projects = a.type !== 'pair' ? old!.projects : a.trustedAccess
          ? (await this.workspaceScope({ projects: [] }, a.trustedAccess, false, a.projects)).projects
          : await this.bindProjects(a.projects);
        const [host, identity] = await Promise.all([createWorkerIdentity('host'), createWorkerIdentity('client')]);
        const client: Client = { id: old?.id ?? randomUUID(), revision: randomUUID(), account: account.id, channel: account.channel, projects,
          scratch: a.type === 'pair' ? !!a.scratch : !!old!.scratch,
          expireReplies: a.type === 'pair' ? !!a.expireReplies : !!old!.expireReplies,
          cleanup: a.type === 'pair' ? a.cleanup : old!.cleanup,
          recordConversation: a.type === 'pair' ? !!a.recordConversation : !!old!.recordConversation,
          policy: a.type === 'pair' ? a.policy : old!.policy,
          location: old?.location,
          createProjects: a.type === 'pair' ? a.createProjects : old!.createProjects,
          requestLimit: a.type === 'pair' ? a.requestLimit : old!.requestLimit,
          dailyLimit: a.type === 'pair' ? a.dailyLimit : old!.dailyLimit,
          routes: a.type === 'pair' ? a.routes : old!.routes,
          poolDefault: a.type === 'pair' ? a.poolDefault : old!.poolDefault,
          builtins: a.type === 'pair' ? a.builtins && workerBuiltins.filter(id => a.builtins!.includes(id)) : old!.builtins,
          customTemplates: a.type === 'pair' ? a.customTemplates?.length ? a.customTemplates : undefined : old!.customTemplates,
          authorizationRevision: old?.authorizationRevision || a.type === 'pair' && a.trustedAccess ? randomUUID() : undefined,
          existing: old?.existing,
          trustedAccess: a.type === 'pair' ? a.trustedAccess : old?.trustedAccess, follow: old?.follow,
          onDemand: a.type === 'pair' ? !!a.onDemand : !!old!.onDemand,
          endpoint: randomBytes(16).toString('hex'), host, cert: identity.cert,
          name: a.type === 'pair' ? a.name : old!.name, preset: a.type === 'pair' ? a.preset : old!.preset,
          background: a.type === 'pair' ? a.background : old!.background, model: a.type === 'pair' ? a.model : old!.model };
        const descriptor = await sealConnection(this.options.keyHelper, {
          endpoint: client.endpoint, hostCert: host.cert, identity, background: client.background,
        });
        if (!scopeCurrent()) return fail('stale');
        await new ConnectorJsonStore(this.options.root, this.file(client)).save(descriptor);
        if (this.stopped || this.binding(this.options.account()) !== this.binding(account)
          || !scopeCurrent() || projects.some(p => !this.projectAllowed(client, p))) return fail('revoked');
        if (old) await this.disconnect(old);
        else if (client.requestLimit) {
          if (!this.journal) return fail('storage');
          this.journal.createLimit(client.id, client.requestLimit);
        }
        await this.save({ ...this.config, clients: [...this.config.clients.filter(c => c !== old), client] });
        await this.listen(client);
      }
      return this.snapshot();
    });
  }
  loadedInstructions(taskId: string) { return this.runners.get(taskId)?.instructionNames; }
  private async execute(execution: WorkerExecution) {
    const client = this.config.clients.find(c => c.id === execution.caller);
    if (!client || !this.current(client) || !execution.project.directory
      || execution.project.mode === 'scratch' && !client.scratch
      || execution.project.mode === 'direct' && !this.grants(client).some(p => p.id === execution.project.projectId
        && p.direct !== false && (!execution.directRepair || p.directRepairs))
      || execution.project.mode === 'isolated' && !this.grants(client).some(p => p.id === execution.project.projectId && p.isolated))
      return fail('scope');
    const taskId = execution.taskId;
    let entry = this.runners.get(taskId);
    const selected = execution.selection;
    const route = selected?.route ?? 'default';
    if (route !== 'default') {
      const source = this.sources(client).find(s => s.route.id === route);
      if (!source || source.route.model !== selected?.model) return fail('revoked');
      if (selected.effort) {
        if (!source.route.efforts.includes(selected.effort)) return fail('scope');
        execution.wireEffort = source.mapping[selected.effort];
      }
    }
    if (entry && entry.route !== route) {
      if (execution.continuation || entry.releasing) return fail('stale');
      await this.release(taskId, entry.attemptId);
      entry = undefined;
    }
    if (!entry) {
      if (execution.continuation || this.runners.size + this.starting.size >= 8) return fail('unavailable');
      const start = this.start(client, execution);
      this.starting.add(start);
      try { entry = await start; } finally { this.starting.delete(start); }
    }
    // The runner owns its system prompt until release. A settings save is not a cancellation.
    if (entry.releasing) return fail('stale');
    entry.attemptId = execution.attemptId;
    clearTimeout(entry.idle);
    entry.idle = undefined;
    const end = entry.lease.begin(execution);
    try {
      const result = await entry.runtime.execute(execution);
      if (result === 'end_turn' && this.current(client)) this.dispatched.add(client.revision);
      return result;
    } finally {
      end();
      if (this.runners.get(taskId) === entry && !entry.releasing) this.scheduleRelease(taskId, entry);
    }
  }
  private async start(client: Client, execution: WorkerExecution): Promise<Runner> {
    const home = join(this.options.root, 'sessions', execution.attemptId);
    await directoryIdentity(this.options.root);
    const sessions = join(this.options.root, 'sessions');
    await mkdir(sessions, { recursive: true, mode: 0o700 });
    await directoryIdentity(sessions);
    await mkdir(home, { mode: 0o700 });
    await directoryIdentity(home);
    const route = execution.selection?.route ?? 'default';
    const model = execution.selection?.model ?? client.model;
    const resolveAccount = () => route === 'default' ? this.options.account()
      : this.sources(client).find(s => s.route.id === route && s.route.model === model)?.account;
    const account = resolveAccount();
    if (!account || !this.current(client) || !execution.current()) return fail('revoked');
    const limits = await workerModelLimits(model, account, this.options.request, execution.signal);
    if (!execution.current() || execution.signal.aborted || !this.current(client)) return fail('revoked');
    if (limits.contextWindow < 8192 || limits.maxTokens < 2) {
      execution.modelLimits?.(limits);
      execution.limit?.(limits.contextWindow < 8192 ? 'context' : 'output');
      return fail('unavailable');
    }
    const lease = await workerModelLease(model, () => this.current(client) ? resolveAccount() : undefined,
      this.options.request);
    try {
      if (!execution.current() || execution.signal.aborted || !this.options.available()) return fail('revoked');
      const instructions = await this.options.instructions?.(execution.worker);
      if (!execution.current() || execution.signal.aborted) return fail('revoked');
      const runtime = startWorkerRuntime(this.options.runtime, home, lease.model, execution.taskId, execution.worker, instructions?.prompt, limits);
      const entry = { caller: client.id, route, runtime, lease, attemptId: execution.attemptId, instructionNames: instructions?.names };
      this.runners.set(execution.taskId, entry);
      void runtime.exited.then(() => {
        if (this.runners.get(execution.taskId) === entry) return this.release(execution.taskId);
      }).catch(() => {});
      return entry;
    } catch (error) { await lease.close(); throw error; }
  }
  invalidate() {
    return this.serialize(() => this.disconnectAll());
  }
  resumeAccount() {
    return this.serialize(async () => {
      if (!this.tasks || this.stopped || this.upgrading || !this.config.enabled) return;
      for (const client of this.config.clients) {
        if (!this.listeners.has(client.id) && this.matchesAccount(client)) await this.listen(client);
      }
    });
  }
  retireProject(paths: string[]) {
    return this.serialize(async () => {
      const removed = new Set(paths.map(p => p.toLowerCase()));
      const affected = this.config.clients.filter(c => this.grants(c).some(p => removed.has(p.directory.path.toLowerCase())));
      if (!affected.length) return;
      for (const client of affected) await this.disconnect(client);
      const clients = this.config.clients.map(c => !affected.includes(c) ? c : {
        ...c, existing: c.follow && c.existing ? { ...c.existing, projects: c.existing.projects.filter(id =>
          !c.projects.some(p => p.id === id && removed.has(p.directory.path.toLowerCase()))) }
          : c.existing?.projects.some(id => c.projects.some(p => p.id === id && removed.has(p.directory.path.toLowerCase())))
            ? undefined : c.existing, projects: c.projects.filter(p => !removed.has(p.directory.path.toLowerCase())),
      }).filter(c => c.projects.length || c.scratch || c.onDemand || c.createProjects || c.authorizationRevision);
      await this.save({ ...this.config, clients, access: this.config.access?.map(r => r.directory && removed.has(r.cwd.toLowerCase())
        ? { ...r, state: 'revoked', directory: undefined, approvedRevision: undefined } : r) });
      for (const client of clients) if (!this.listeners.has(client.id)) await this.listen(client);
    });
  }
  shutdown(explicit = false) {
    this.stopped = true;
    clearInterval(this.expiryTimer);
    return this.serialize(async () => {
      await this.disconnectAll();
      await Promise.allSettled([...this.starting]);
      await Promise.allSettled([...this.transfers]);
      await this.tasks?.flush();
      this.journal?.close();
      this.journal = undefined;
      if (explicit && this.config.clients.some(c => c.background))
        await this.save({ ...this.config, inhibitStartup: true });
    });
  }
}
