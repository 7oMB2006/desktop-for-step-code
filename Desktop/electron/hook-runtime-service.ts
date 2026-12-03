import { randomUUID } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { digest, writePrivateData } from './plugin-files.mjs';
import { hookId, hookInterventions, hookObject, hookRuntimeScope, parseHookRuntimeOutput, parseHookRuntimeScope } from './hook-runtime-schema.mjs';
import { hookArgs, hookExecutableCurrent, hookFail, hookHash, hookPost, hookUuid, type HookResource } from './hook-runtime-actions';
import { HookRunnerError, type HookRunners, type TrustedHookScript } from './hook-runner';
import { HookRuntimeStore, runtimeScopeKey, type HookTarget, type RuntimeConfig, type RuntimeGrant, type RuntimeScopeRow } from './hook-runtime-store';
import type { HookInstallation, HookProject } from '../src/hooks-contract';
import type { HookActionRequest, HookDeliveryStatus, HookLocalProposal, HookOrigin, HookRecord, HookRuntimeAction,
  HookRuntimeEnvelope, HookRuntimeEventType, HookRuntimeGrantView, HookRuntimePanelEntry, HookRuntimePayload,
  HookRuntimePluginSettings, HookRuntimeResourceView, HookRuntimeScope, HookRuntimeSettings } from '../src/hook-runtime-contract';

const visibilityAge = 10 * 60_000;
const queueAge = 15_000;
const proposalAge = 5 * 60_000;
const artifactDirectory = 'desktop-plugins/hooks/artifacts';
const executableActions = new Set(['command.runRecipe', 'http.postProfile']);
const rates = { 'command.runRecipe': 6, 'http.postProfile': 12, 'local.notify': 2, 'artifact.emit': 6, 'panel.publish': 90 };
const reservedPath = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu;

export function hookProjectPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 1024 || /[\\:\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value))
    return;
  if (value.split('/').some(part => !part || part === '.' || part === '..' || part.length > 240 || /[. ]$/u.test(part) || reservedPath.test(part))) return;
  return value;
}

async function withinProject(root: string, path: string) {
  let address = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    address = join(address, part);
    try {
      const info = await lstat(address);
      if (info.isSymbolicLink() || (index < parts.length - 1 ? !info.isDirectory() : !info.isFile())) return false;
    } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
  }
  return true;
}

export interface HookRuntimeOwner {
  projectRef: string;
  // The checkout is private to the host; handlers get only projected relative paths.
  taskWorktree?: string;
  verifyTaskWorkspace?(): Promise<boolean>;
  rawSessionId: string;
  sessionRef: string;
  runRef?: string;
  parentRunRef?: string;
  origin: HookOrigin;
  relatedOrigins?: readonly HookOrigin[];
  unattended: boolean;
  observationOnly?: true;
  signal: AbortSignal;
  next(): number;
  current(): boolean;
}
interface EventJob {
  event: HookRuntimeEnvelope;
  owner: HookRuntimeOwner;
  epoch: number;
  queued: number;
  policySignal: AbortSignal;
  signal: AbortSignal;
}
interface ActionJob { job: EventJob; grant: RuntimeGrant; action: HookRuntimeAction; params: HookRecord }
export interface HookPolicyTicket {
  epoch: number;
  grants: RuntimeGrant[];
  projectRef: string;
  taskWorktree?: string;
  path?: string;
  requireConfirmation: boolean;
  signal: AbortSignal;
}
interface Options {
  root: string;
  supported: boolean;
  projects(): Promise<HookProject[]>;
  projectRoot(ref: string): Promise<string | undefined>;
  plugins(instances?: readonly string[]): Promise<HookInstallation[]>;
  runners: Pick<HookRunners, 'inspectLocalScript' | 'validateCommunity' | 'runCommunity' | 'runLocal' | 'runRecipe' | 'drainCancelled' | 'dispose'>;
  notify(owner: HookRuntimeOwner, eventId: string): HookDeliveryStatus;
}
interface GrantAuthority {
  assertActive(): void;
  confirm(target: RuntimeScopeRow, protection: boolean, resources: HookResource[], weakening: boolean): Promise<void>;
}

function matches(row: RuntimeScopeRow, job: EventJob, unknownCategory = false) {
  const { event, owner } = job;
  const scope = row.scope;
  return row.projectRef === event.projectRef && scope.on === event.type
    && (scope.origins.includes(event.origin) || owner.relatedOrigins?.some(origin => scope.origins.includes(origin)))
    && (!scope.match.category || scope.match.category === event.payload.category || unknownCategory)
    && (!scope.match.phase || scope.match.phase === event.payload.phase);
}

function targetFor(plugin: HookInstallation): Extract<HookTarget, { source: 'plugin' }> {
  return { source: 'plugin', id: plugin.id, instance: plugin.instance, fingerprint: plugin.fingerprint };
}

function handlerRevision(plugin: HookInstallation, scope: HookRuntimeScope) {
  return digest(JSON.stringify([targetFor(plugin), scope]));
}

export class HookRuntimeService {
  private readonly store: HookRuntimeStore;
  private readonly proposals = new Map<string, { scope: HookRuntimeScope; script: TrustedHookScript; expires: number }>();
  private readonly changing = new Map<string, number>();
  private readonly departed = new Set<string>();
  private readonly projectLifetimes = new Map<string, AbortController>();
  private readonly state = new Map<string, { projectRef: string; value: HookRecord }>();
  private readonly panelRows = new Map<string, { projectRef: string; target: HookTarget; entry: HookRuntimePanelEntry }[]>();
  private readonly events: EventJob[] = [];
  private readonly actions: ActionJob[] = [];
  private readonly rates = new Map<string, { count: number; at: number }>();
  private drainingEvents?: Promise<void>;
  private drainingActions?: Promise<void>;
  private lifecycle = new AbortController();
  private closed = false;
  epoch = 0;

  constructor(private readonly options: Options) { this.store = new HookRuntimeStore(options.root); }

  private bump() {
    ++this.epoch;
    this.lifecycle.abort();
    this.lifecycle = new AbortController();
    this.projectLifetimes.clear();
    this.events.length = 0;
    this.actions.length = 0;
  }

  invalidatePlugin(id?: string) {
    this.bump();
    // A transaction must finish before the fingerprint may become usable again.
    this.changing.set(id ?? '*', this.epoch);
    this.panelRows.clear();
    this.state.clear();
  }

  async invalidatePluginAndDrain(id?: string) {
    this.invalidatePlugin(id);
    // Hook queues may themselves be awaiting the capability operation's serialization queue.
    try { await this.options.runners.drainCancelled(); }
    catch { throw new Error('capability:release-unconfirmed'); }
  }

  pluginsChanged() { this.changing.clear(); }

  async forgetProject(projectRef: string) {
    this.departed.add(projectRef);
    this.projectLifetimes.get(projectRef)?.abort();
    this.projectLifetimes.delete(projectRef);
    for (let i = this.events.length - 1; i >= 0; --i)
      if (this.events[i].owner.projectRef === projectRef) this.events.splice(i, 1);
    for (let i = this.actions.length - 1; i >= 0; --i)
      if (this.actions[i].job.owner.projectRef === projectRef) this.actions.splice(i, 1);
    for (const [key, entry] of this.state)
      if (entry.projectRef === projectRef) this.state.delete(key);
    for (const [key, rows] of this.panelRows)
      if (rows[0]?.projectRef === projectRef) this.panelRows.delete(key);
    for (const key of this.rates.keys())
      if (key.startsWith(`${projectRef}/`)) this.rates.delete(key);
    try {
      await this.store.forgetProject(projectRef);
      this.departed.delete(projectRef);
    } catch { hookFail('revocation-failed'); }
  }

  private async installed(instance: string) {
    if (!hookUuid(instance)) hookFail('invalid-input');
    const plugins = await this.options.plugins([instance]);
    const plugin = plugins.find(item => item.instance === instance && item.file.runtime);
    if (!plugin || this.changing.has('*') || this.changing.has(plugin.id)) hookFail('plugin-unavailable');
    return plugin;
  }

  private async pluginHandler(grant: Pick<RuntimeScopeRow, 'target' | 'scope'>) {
    if (grant.target.source !== 'plugin') hookFail('invalid-input');
    const plugin = await this.installed(grant.target.instance);
    if (!isDeepStrictEqual(targetFor(plugin), grant.target)) hookFail('stale');
    const handler = plugin.file.runtime?.handlers.find(item => item.id === grant.scope.id);
    if (!handler || !isDeepStrictEqual(grant.scope, hookRuntimeScope(handler))) hookFail('stale');
    const bytes = plugin.modules?.get(handler.module);
    if (!bytes) hookFail('plugin-unavailable');
    return bytes;
  }

  private async projectRoot(ref: string) {
    if (!hookHash(ref) || this.departed.has(ref)) return;
    return this.options.projectRoot(ref);
  }

  private view(row: RuntimeScopeRow, protection: boolean, available: boolean, grant?: RuntimeGrant): HookRuntimeGrantView {
    const { key, name, projectRef, revision, scope, target } = row;
    return { key, name, projectRef, revision, scope, source: target.source, protection, available,
      ...(grant && { bindings: Object.fromEntries(Object.entries(grant.bindings).map(([action, item]) => [action, item.id])) }),
      ...(target.source === 'local' && { script: this.scriptView(target.script, available) }) };
  }

  private scriptView(script: TrustedHookScript, available = true) {
    return { path: script.path, sha256: script.sha256, interpreter: script.interpreter.path, args: script.args, available };
  }

  async settings(only?: HookInstallation): Promise<HookRuntimeSettings> {
    const [config, projects, history, plugins] = await Promise.all([
      this.store.read(), this.options.projects(), this.store.recent(),
      only ? Promise.resolve([only]) : this.options.plugins().catch((): HookInstallation[] => []),
    ]);
    const rows = new Map(config.protections.map(row => [row.key, row]));
    for (const row of config.grants) rows.set(row.key, row);
    const trusted = new Set(projects.filter(project => project.trusted && !this.departed.has(project.ref)).map(project => project.ref));
    const grants: HookRuntimeGrantView[] = [];
    for (const row of rows.values()) {
      const { target } = row;
      if (only && (target.source !== 'plugin' || target.id !== only.id)) continue;
      const protection = config.protections.some(item => item.key === row.key);
      const grant = config.grants.find(item => item.key === row.key);
      let available = !!grant && this.options.supported && trusted.has(row.projectRef);
      if (available && target.source === 'local') {
        try { available = isDeepStrictEqual(await this.options.runners.inspectLocalScript(target.script.path, target.script.args), target.script); }
        catch { available = false; }
      }
      if (available && target.source === 'plugin') available = !this.changing.has('*') && !this.changing.has(target.id)
        && plugins.some(plugin => isDeepStrictEqual(targetFor(plugin), target));
      grants.push(this.view(row, protection, available, grant));
    }
    // The local administrator can remove stale resources without making them available to a plugin.
    const resources: HookRuntimeResourceView[] = config.resources.filter(resource => !only || trusted.has(resource.projectRef)).map(resource => {
      const { kind, id, revision, projectRef, name } = resource;
      return { id, revision, projectRef, name, kind, detail: kind === 'http.postProfile' ? resource.url : resource.executable,
        ...(kind === 'http.postProfile' && { fields: resource.fields }),
        ...(kind === 'command.runRecipe' && { args: resource.args }) };
    });
    return { supported: this.options.supported, projects, grants, resources,
      history: history.filter(row => !only || grants.some(grant => grant.revision === row.revision)).slice().reverse() };
  }

  async pluginSettings(instance: string): Promise<HookRuntimePluginSettings> {
    const plugin = await this.installed(instance);
    const handlers = (plugin.file.runtime?.handlers ?? []).map(handler => {
      const scope = hookRuntimeScope(handler);
      return { scope, revision: handlerRevision(plugin, scope) };
    });
    return { ...await this.settings(plugin), handlers };
  }

  private bindingRows(ids: unknown, scope: HookRuntimeScope, projectRef: string, config: RuntimeConfig) {
    if (!hookObject(ids)) hookFail('invalid-bindings');
    const declared = scope.actions.filter(action => executableActions.has(action.kind));
    if (Object.keys(ids).length !== declared.length) hookFail('invalid-bindings');
    return declared.map(action => {
      const resource = config.resources.find(item => item.id === ids[action.id] && item.kind === action.kind && item.projectRef === projectRef);
      if (!resource || resource.kind === 'http.postProfile' && action.fields.some(field => !resource.fields.includes(field)))
        hookFail('invalid-bindings');
      return { action, resource };
    });
  }

  private async grant(projectRef: unknown, protection: unknown, ids: unknown, scope: HookRuntimeScope, target: HookTarget,
    name: string, validate: () => Promise<void>, authority: GrantAuthority) {
    if (this.closed || !this.options.supported || !hookHash(projectRef) || typeof protection !== 'boolean'
      || protection && !hookInterventions.includes(scope.on as never)) hookFail('invalid-input');
    const key = runtimeScopeKey(projectRef, scope, target);
    const row = { projectRef, key, name, scope, target, revision: randomUUID() };
    const epoch = this.epoch, project = this.projectSignal(projectRef);
    const assertCurrent = () => {
      authority.assertActive();
      if (this.closed || this.epoch !== epoch) hookFail('stale');
      if (project.aborted) hookFail('untrusted-project');
    };
    const protectionRevision = (config: RuntimeConfig) => config.protections.find(item => item.key === key)?.revision;
    assertCurrent();
    if (!await this.projectRoot(projectRef)) hookFail('untrusted-project');
    const config = await this.store.read();
    const bindings = this.bindingRows(ids, scope, projectRef, config);
    const previousProtection = protectionRevision(config);
    await validate();
    assertCurrent();
    await authority.confirm(row, protection, bindings.map(item => item.resource), !protection && previousProtection !== undefined);
    assertCurrent();
    await this.store.change(async config => {
      assertCurrent();
      if (!await this.projectRoot(projectRef)) hookFail('untrusted-project');
      await validate();
      const current = this.bindingRows(ids, scope, projectRef, config);
      assertCurrent();
      if (protectionRevision(config) !== previousProtection || !isDeepStrictEqual(current, bindings)) hookFail('stale');
      const grant = { ...row, bindings: Object.fromEntries(bindings.map(({ action, resource }) => [action.id,
        { id: resource.id, revision: resource.revision }])) };
      if (target.source === 'local' && config.grants.filter(item => item.target.source === 'local' && item.key !== key).length >= 12)
        hookFail('store-limit');
      return { ...config, grants: [...config.grants.filter(item => item.key !== key), grant],
        protections: [...config.protections.filter(item => item.key !== key), ...(protection ? [row] : [])] };
    }, {
      beforeCommit: assertCurrent,
      afterCommit: () => {
        this.bump();
        this.state.delete(key);
        this.panelRows.delete(key);
      },
    });
    return this.settings();
  }

  async authorizePlugin(input: unknown, instance: string, authority: GrantAuthority) {
    if (!hookObject(input) || !hookId(input.handlerId) || !hookHash(input.revision)) hookFail('invalid-input');
    const plugin = await this.installed(instance);
    const handler = plugin.file.runtime?.handlers.find(item => item.id === input.handlerId);
    if (!handler) hookFail('stale');
    const scope = hookRuntimeScope(handler), target = targetFor(plugin);
    if (handlerRevision(plugin, scope) !== input.revision) hookFail('stale');
    const displayName = plugin.name || plugin.id;
    return this.grant(input.projectRef, input.protection, input.bindings, scope, target, displayName, async () => {
      const current = await this.pluginHandler({ scope, target });
      await this.options.runners.validateCommunity(current, this.lifecycle.signal);
    }, authority);
  }

  async chooseLocal(path: string, input: unknown): Promise<HookLocalProposal> {
    if (this.closed || !this.options.supported || !hookObject(input)) hookFail('invalid-input');
    const scope = parseHookRuntimeScope(input.scope);
    if (scope.actions.some(action => action.kind === 'panel.publish')) hookFail('invalid-input');
    const script = await this.options.runners.inspectLocalScript(path, hookArgs(input.args));
    const ticket = randomUUID();
    this.proposals.set(ticket, { scope, script, expires: Date.now() + proposalAge });
    while (this.proposals.size > 16) this.proposals.delete(this.proposals.keys().next().value!);
    return { ticket, scope, script: this.scriptView(script) };
  }

  async authorizeLocal(input: unknown, authority: GrantAuthority) {
    if (!hookObject(input) || !hookUuid(input.ticket)) hookFail('invalid-input');
    const proposal = this.proposals.get(input.ticket);
    if (!proposal || proposal.expires < Date.now()) hookFail('stale');
    const { scope, script } = proposal;
    const chosen = await this.grant(input.projectRef, input.protection, input.bindings, scope, { source: 'local', script },
      basename(script.path), async () => {
        if (!isDeepStrictEqual(await this.options.runners.inspectLocalScript(script.path, script.args, this.lifecycle.signal), script)) hookFail('stale');
      }, authority);
    this.proposals.delete(input.ticket);
    return chosen;
  }

  async disable(key: unknown, revision: unknown, assertActive: () => void) {
    if (!hookHash(key) || !hookUuid(revision)) hookFail('invalid-input');
    await this.store.change(async config => {
      const row = config.grants.find(item => item.key === key) ?? config.protections.find(item => item.key === key);
      if (!row || row.revision !== revision) hookFail('stale');
      assertActive();
      return { ...config, grants: config.grants.filter(item => item.key !== key),
        protections: config.protections.filter(item => item.key !== key) };
    }, {
      beforeCommit: assertActive,
      afterCommit: () => {
        this.bump();
        this.state.delete(key);
        this.panelRows.delete(key);
      },
    });
    return this.settings();
  }

  async addResource(resource: HookResource, expected: number) {
    if (!this.options.supported || this.epoch !== expected || !await this.projectRoot(resource.projectRef)) hookFail('stale');
    if (this.epoch !== expected) hookFail('stale');
    this.bump();
    const epoch = this.epoch;
    await this.store.change(async config => {
      if (!await this.projectRoot(resource.projectRef) || epoch !== this.epoch) hookFail('stale');
      if (resource.kind === 'command.runRecipe' && !await hookExecutableCurrent(resource, this.lifecycle.signal)) hookFail('stale');
      if (epoch !== this.epoch) hookFail('stale');
      return { ...config, resources: [...config.resources, resource] };
    });
    return this.settings();
  }

  async removeResource(id: unknown, revision: unknown) {
    if (!hookUuid(id) || !hookUuid(revision)) hookFail('invalid-input');
    this.bump();
    await this.store.change(async config => {
      if (!config.resources.some(item => item.id === id && item.revision === revision)) hookFail('stale');
      return { ...config, resources: config.resources.filter(item => item.id !== id) };
    });
    return this.settings();
  }

  async panel(instance: string, projectRef: string) {
    const epoch = this.epoch;
    const [plugin, config, root] = await Promise.all([this.installed(instance), this.store.read(), this.projectRoot(projectRef)]);
    if (!root || this.epoch !== epoch || this.store.pending || this.departed.has(projectRef)) return [];
    const target = targetFor(plugin);
    return config.grants.filter(row => row.projectRef === projectRef && isDeepStrictEqual(row.target, target))
      .flatMap(row => (this.panelRows.get(row.key) ?? []).filter(item => item.projectRef === projectRef
        && isDeepStrictEqual(item.target, target) && item.entry.at > Date.now() - visibilityAge).map(item => item.entry))
      .sort((a, b) => b.at - a.at).slice(0, 48);
  }

  private projectSignal(projectRef: string) {
    if (this.departed.has(projectRef)) return AbortSignal.abort();
    let lifetime = this.projectLifetimes.get(projectRef);
    if (!lifetime) {
      lifetime = new AbortController();
      this.projectLifetimes.set(projectRef, lifetime);
    }
    return lifetime.signal;
  }

  private job(owner: HookRuntimeOwner, type: HookRuntimeEventType, payload: HookRuntimePayload): EventJob {
    const { projectRef, sessionRef, runRef, parentRunRef, origin, unattended } = owner;
    const event: HookRuntimeEnvelope = { v: 1, at: Date.now(), eventId: randomUUID(), type, projectRef, sessionRef,
      ...(runRef && { runRef }), ...(parentRunRef && { parentRunRef }), origin, unattended, seq: owner.next(), payload };
    const policySignal = AbortSignal.any([this.lifecycle.signal, this.projectSignal(projectRef)]);
    return { event, owner, epoch: this.epoch, queued: performance.now(), policySignal,
      signal: AbortSignal.any([owner.signal, policySignal]) };
  }

  private current(job: EventJob) {
    return !this.closed && !this.store.pending && job.epoch === this.epoch && job.owner.current()
      && !job.signal.aborted && !this.departed.has(job.owner.projectRef);
  }

  private checkTaskWorkspace(job: EventJob) {
    if (!this.current(job)) return false;
    if (job.owner.taskWorktree === undefined) return true;
    return job.owner.verifyTaskWorkspace?.().then(valid => valid && this.current(job)) ?? false;
  }

  get signal() { return this.lifecycle.signal; }

  private record(job: EventJob, status: HookDeliveryStatus, row?: RuntimeScopeRow, action?: HookRuntimeAction) {
    const { at, eventId, type, projectRef, origin } = job.event;
    this.store.log({ at, eventId, type, projectRef, origin, status,
      ...(row && { handlerId: row.scope.id, revision: row.revision }), ...(action && { actionId: action.id }),
      durationMs: Math.max(0, Math.min(60_000, Math.floor(performance.now() - job.queued))) });
  }

  private failure(error: unknown, job: EventJob): HookDeliveryStatus {
    if (job.signal.aborted || !job.owner.current() || error instanceof Error && error.message === 'hooks:cancelled') return 'cancelled';
    if (error instanceof HookRunnerError && error.code === 'timed-out') return 'expired';
    if (error instanceof HookRunnerError && ['unavailable', 'stale-script', 'busy'].includes(error.code)
      || error instanceof Error && ['hooks:stale', 'hooks:plugin-unavailable', 'hooks:untrusted-project'].includes(error.message)) return 'unavailable';
    return 'failed';
  }

  private async run(job: EventJob, grant: RuntimeGrant, root: string, sync: boolean, path?: string) {
    const { toolName, projectPath, ...base } = job.event.payload;
    const payload: HookRuntimePayload = base;
    const scopedPath = path ?? projectPath;
    if (grant.scope.fields.includes('tool.name') && toolName) payload.toolName = toolName;
    if (grant.scope.fields.includes('tool.projectPath') && scopedPath && await withinProject(job.owner.taskWorktree ?? root, scopedPath))
      payload.projectPath = scopedPath;
    const input = { event: { ...job.event, payload }, state: sync ? {} : this.state.get(grant.key)?.value ?? {} };
    if (!this.current(job)) hookFail('cancelled');
    const target = grant.target, lane = sync ? 'sync' : 'async';
    const handler = target.source === 'plugin' ? { module: await this.pluginHandler(grant) } : { script: target.script };
    const recheck = !sync || target.source === 'local' && job.owner.taskWorktree !== undefined;
    if (recheck ? !await this.checkTaskWorkspace(job) : !this.current(job)) hookFail('cancelled');
    const output = handler.module
      ? await this.options.runners.runCommunity(handler.module, input, job.signal, lane)
      : await this.options.runners.runLocal(handler.script, input, job.signal, lane);
    try { return parseHookRuntimeOutput(output, grant.scope); }
    catch { return hookFail('invalid-output'); }
  }

  async before(owner: HookRuntimeOwner, type: 'prompt.beforeSubmit' | 'tool.beforeExecute', payload: HookRuntimePayload,
    supported = this.options.supported, rejected?: () => void): Promise<HookPolicyTicket | undefined> {
    const job = this.job(owner, type, payload);
    const config = await this.store.read().catch(() => undefined);
    if (!config || !this.current(job)) { this.record(job, 'unavailable'); return; }
    const protections = config.protections.filter(row => matches(row, job, !supported && !payload.category));
    const grants = config.grants.filter(row => matches(row, job)).sort((a, b) => a.key < b.key ? -1 : 1);
    const taskWorktree = owner.taskWorktree;
    const taskProject = taskWorktree !== undefined ? await this.projectRoot(owner.projectRef).catch(() => undefined) : undefined;
    if (taskWorktree !== undefined && (!taskProject || !this.current(job))) { this.record(job, 'unavailable'); return; }
    // A ticket can survive the evaluation request's deadline while awaiting native approval.
    const ticket: HookPolicyTicket = { epoch: job.epoch, grants: [], projectRef: owner.projectRef,
      ...(taskWorktree !== undefined && { taskWorktree }), requireConfirmation: false, signal: job.policySignal };
    if (!supported) {
      for (const row of [...protections, ...grants.filter(grant => !protections.some(item => item.key === grant.key))])
        this.record(job, 'unsupported', row);
      return protections.length ? undefined : ticket;
    }
    for (const protection of protections) if (!grants.some(grant => grant.key === protection.key && grant.revision === protection.revision)) {
      this.record(job, 'unavailable', protection);
      return;
    }
    if (!grants.length) return ticket;
    const root = taskProject ?? await this.projectRoot(owner.projectRef).catch(() => undefined);
    if (!root || !this.current(job)) {
      for (const row of grants) this.record(job, 'unavailable', row);
      return protections.length || !this.current(job) ? undefined : ticket;
    }
    let amended = false;
    for (const grant of grants) {
      const required = protections.some(row => row.key === grant.key);
      let decision;
      try { decision = (await this.run(job, grant, root, true, ticket.path)).decision; }
      catch (error) {
        this.record(job, this.failure(error, job), grant);
        if (required || !this.current(job) || error instanceof Error && error.message === 'hooks:invalid-output'
          || error instanceof HookRunnerError && error.code === 'invalid-output') return;
        continue;
      }
      if (!decision || !this.current(job)) { this.record(job, 'cancelled', grant); return; }
      ticket.grants.push(grant);
      if (decision.kind === 'block') { this.record(job, 'blocked', grant); rejected?.(); return; }
      if (decision.kind === 'require-confirmation') {
        if (owner.unattended) { this.record(job, 'blocked', grant); rejected?.(); return; }
        ticket.requireConfirmation = true;
        this.record(job, 'confirmation', grant);
      } else if (decision.kind === 'amend') {
        const path = hookProjectPath(decision.changes.path);
        if (amended || !payload.projectPath || !path || !await withinProject(taskWorktree ?? root, path) || !this.current(job)) {
          this.record(job, 'blocked', grant); return;
        }
        amended = true;
        ticket.path = path;
        this.record(job, 'amended', grant);
      } else this.record(job, 'ran', grant);
    }
    return this.current(job) ? ticket : undefined;
  }

  async revalidate(owner: HookRuntimeOwner, ticket: HookPolicyTicket) {
    const current = () => !this.closed && !this.store.pending && ticket.epoch === this.epoch && owner.current()
      && !owner.signal.aborted && !ticket.signal.aborted && owner.projectRef === ticket.projectRef
      && owner.taskWorktree === ticket.taskWorktree && !this.departed.has(owner.projectRef);
    if (!current()) return false;
    const config = await this.store.read();
    if (!ticket.grants.length) return current() && (owner.taskWorktree === undefined
      || !!await this.projectRoot(owner.projectRef) && current());
    if (!await this.projectRoot(owner.projectRef)) return false;
    for (const grant of ticket.grants) {
      if (!current() || !config.grants.includes(grant)) return false;
      if (grant.target.source === 'plugin') {
        if (!await this.pluginHandler(grant).catch(() => undefined)) return false;
      } else {
        const { script } = grant.target;
        const actual = await this.options.runners.inspectLocalScript(script.path, script.args,
          AbortSignal.any([owner.signal, ticket.signal])).catch(() => undefined);
        if (!isDeepStrictEqual(actual, script)) return false;
      }
    }
    if (!current()) return false;
    const root = await this.projectRoot(owner.projectRef);
    return !!root && current() && (!ticket.path || await withinProject(owner.taskWorktree ?? root, ticket.path)) && current();
  }

  observe(owner: HookRuntimeOwner, type: HookRuntimeEventType, payload: HookRuntimePayload) {
    if (!this.options.supported || hookInterventions.includes(type as never) || this.closed) return;
    const job = this.job(owner, type, payload);
    if (!this.current(job)) return;
    if (type === 'tool.progress' && payload.phase === 'updated') {
      const previous = this.events.findIndex(item => item.event.type === type && item.event.payload.phase === 'updated'
        && item.event.runRef === job.event.runRef && item.event.payload.toolRef === payload.toolRef);
      if (previous !== -1) this.events.splice(previous, 1);
    }
    if (this.events.length >= 64) { this.record(job, 'suppressed'); return; }
    this.events.push(job);
    this.drainingEvents ??= Promise.resolve().then(async () => {
      while (this.events.length) await this.deliver(this.events.shift()!).catch(() => {});
    }).finally(() => { this.drainingEvents = undefined; });
  }

  private async deliver(job: EventJob) {
    if (!this.current(job)) return;
    const config = await this.store.read();
    const grants = config.grants.filter(row => matches(row, job));
    if (!grants.length) return;
    const root = await this.projectRoot(job.owner.projectRef);
    if (!root) return;
    for (const grant of grants) {
      if (!this.current(job)) return;
      // A stopped run may still report its terminal state without launching user code.
      if (job.owner.observationOnly && grant.target.source === 'local') { this.record(job, 'suppressed', grant); continue; }
      if (performance.now() - job.queued > queueAge) { this.record(job, 'expired', grant); continue; }
      try {
        const output = await this.run(job, grant, root, false);
        if (!await this.checkTaskWorkspace(job)) continue;
        if (output.state) this.state.set(grant.key, { projectRef: grant.projectRef, value: output.state });
        for (const requested of output.actions ?? []) this.enqueueAction(job, grant, requested);
        this.record(job, 'ran', grant);
      } catch (error) { this.record(job, this.failure(error, job), grant); }
    }
  }

  private enqueueAction(job: EventJob, grant: RuntimeGrant, request: HookActionRequest) {
    const action = grant.scope.actions.find(item => item.id === request.id);
    if (!action || !this.current(job)) return;
    if (job.owner.observationOnly && action.kind !== 'panel.publish' || this.actions.length >= 48) {
      this.record(job, 'suppressed', grant, action); return;
    }
    this.actions.push({ job, grant, action, params: request.params });
    this.drainingActions ??= Promise.resolve().then(async () => {
      while (this.actions.length) await this.dispatch(this.actions.shift()!).catch(() => {});
    }).finally(() => { this.drainingActions = undefined; });
  }

  private budget(job: EventJob, action: HookRuntimeAction) {
    const key = `${job.owner.projectRef}/${action.kind}`, time = Date.now();
    const window = this.rates.get(key);
    if (window && window.at > time - 60_000) {
      if (window.count >= rates[action.kind]) return false;
      ++window.count;
    } else {
      this.rates.delete(key);
      this.rates.set(key, { at: time, count: 1 });
    }
    while (this.rates.size > 256) this.rates.delete(this.rates.keys().next().value!);
    return true;
  }

  private async dispatch({ job, grant, action, params }: ActionJob) {
    if (!this.current(job)) return;
    const config = await this.store.read();
    let status: HookDeliveryStatus = 'unavailable';
    try {
      if (performance.now() - job.queued > queueAge) { status = 'expired'; return; }
      if (!config.grants.includes(grant)) return;
      const root = await this.projectRoot(grant.projectRef);
      if (!root) return;
      if (grant.target.source === 'plugin') await this.pluginHandler(grant);
      else {
        const script = grant.target.script;
        if (!isDeepStrictEqual(await this.options.runners.inspectLocalScript(script.path, script.args, job.signal), script)) return;
      }
      if (!await this.checkTaskWorkspace(job)) { status = 'cancelled'; return; }
      const binding = grant.bindings[action.id];
      const resource = binding && config.resources.find(item => item.id === binding.id && item.revision === binding.revision
        && item.projectRef === grant.projectRef && item.kind === action.kind);
      if (executableActions.has(action.kind) && !resource) return;
      if (!this.budget(job, action)) { status = 'suppressed'; return; }
      if (action.kind === 'panel.publish') {
        const entries = this.panelRows.get(grant.key) ?? [];
        const entry = { id: randomUUID(), at: Date.now(), handlerId: grant.scope.id, actionId: action.id, fields: params };
        this.panelRows.set(grant.key, [...entries.slice(-23), { projectRef: grant.projectRef, target: grant.target, entry }]);
        status = 'published';
      } else if (action.kind === 'local.notify') status = this.options.notify(job.owner, job.event.eventId);
      else if (action.kind === 'artifact.emit') {
        const file = `${grant.key}-${action.id}.json`;
        let entries: string[] = [];
        try { entries = await readdir(join(this.options.root, artifactDirectory)); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        if (entries.length >= 128 && !entries.includes(file) || !this.current(job)
          || !await this.projectRoot(grant.projectRef) || !await this.checkTaskWorkspace(job)) return;
        await writePrivateData(this.options.root, `${artifactDirectory}/${file}`, { v: 1, at: job.event.at,
          projectRef: grant.projectRef, handlerId: grant.scope.id, fields: params });
        status = 'emitted';
      } else if (resource?.kind === 'http.postProfile') {
        if (!await this.projectRoot(grant.projectRef) || !await this.checkTaskWorkspace(job)) return;
        await hookPost(resource, params, AbortSignal.any([job.signal, AbortSignal.timeout(3_000)]), () => this.current(job));
        status = 'requested';
      } else if (resource?.kind === 'command.runRecipe') {
        try {
          await this.options.runners.runRecipe(resource, root, job.signal, async () => this.current(job)
            && await this.projectRoot(grant.projectRef) === root && await this.checkTaskWorkspace(job));
        } catch (error) {
          if (!(error instanceof HookRunnerError) || error.code !== 'aborted') throw error;
          status = 'cancelled';
          return;
        }
        status = 'ran';
      }
    } catch (error) { status = this.failure(error, job); }
    finally { this.record(job, status, grant, action); }
  }

  async dispose() {
    this.closed = true;
    this.bump();
    this.proposals.clear();
    await Promise.all([this.options.runners.dispose(), this.drainingEvents, this.drainingActions]);
    await this.store.close();
  }
}
