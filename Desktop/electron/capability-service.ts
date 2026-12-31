import { basename, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { RpcManagementStopError, RpcProcess } from './runtime';
import { PluginLibrary, type PluginReferenceSnapshot } from './plugin-library.mjs';
import { withVerifiedPackage, type PackageReadScope } from './plugin-read-scope.mjs';
import { PluginRepositoryInfo } from './plugin-repository.mjs';
import { PluginConfigurationStore } from './plugin-configuration.mjs';
import type { ConfigurationDescriptor } from './plugin-configuration.mjs';
import { PluginHostBindingStore, parseHostIndependent, parseHostModels, usesHostBroker, validateHostGroups, type HostBinding, type PluginHostAccountBinding, type UnconfiguredHostBinding } from './plugin-host-contract.mjs';
import { inspectPluginUpdate, recoverPluginUpdate } from './plugin-update.mjs';
import { addedPluginCapabilities, verifiedPermissionUpdate, type PermissionUpdate } from './plugin-permission-update';
import { dataOnlyThemeFingerprint, digest, isAgentTeamOriginalReceipt, optionalFile, packageFingerprint, PluginFileError,
  readReceipts, scanInstalled } from './plugin-files.mjs';
import { readInstalledPluginHooks } from './plugin-hooks.mjs';
import { readFrontendPackage } from './plugin-frontend-package.mjs';
import { capabilityPolicy, type CapabilityGuard } from './capability-policy';
import semver from 'semver';
import type { PluginConfigurationInput, PluginHostRuntime, PluginHostSettings, PluginHostSettingsInput } from '../src/capabilities';
import type { PluginHostSourceChoice } from '../src/capabilities';
import { publicTextOption, serviceBinding, type TextChoice } from './plugin-text-resources';
import { STEP_5_MODEL, stepHostUnavailable, type Step5CatalogUnavailable } from '../src/step-host-catalog';
import type { CapabilityCatalog, CapabilityMutation, CapabilityPlugin, MarketplacePlugin, CapabilityResult,
  CapabilitySkillDetail, CapabilitySkillText } from '../src/capabilities';
import type { PluginRemovalRequest, PluginUpdateCompatibility, PluginUpdateRequest } from '../src/plugin-update';
import type { RemovalFrontendProgress } from './plugin-update-coordinator';
import type { PluginConfirmationBinding, PluginConfirmationSource } from '../src/plugin-confirmations';
import { parsePluginConfirmations, validPluginConfirmationBinding } from './plugin-confirmation-contract.mjs';
import type { SkillMigrationCandidate, SkillMigrationPreview, SkillMigrationResult, SkillMigrationScan, SkillMigrationSelection } from '../src/skill-migration';
import type { HookInstallation } from '../src/hooks-contract';
import { PluginWebuiServices } from './plugin-webui-service';
import { backgroundPermission, type BackgroundSource } from './plugin-background';
import { activeStepAudioConfiguration, checkStepAudioConnection, keepsStepAudioSelection, projectStepAudioSettings, stepAudioConnectionChanged,
  stepAudioSettingsProtocol, stepAudioWebuiInput, supportsStepAudioSettings } from './stepaudio-webui-settings';
import { catalystSettingsProtocol, catalystWebuiInput, projectCatalystSettings, supportsCatalystSettings } from './catalyst-webui-settings';
import type { PluginWebuiServiceAction, PluginWebuiServiceState } from '../src/capabilities';

type WebuiLaunch = { pluginId: string; instance: string; fingerprint: string; port: number; ticket: string;
  url: string; title: string; backgroundSource?: BackgroundSource;
  host?: import('../src/plugin-frontend-capabilities.mjs').FrontendCapabilities };
type TargetAction<T> = (context: { catalog: CapabilityCatalog; plugin: CapabilityPlugin | MarketplacePlugin;
  descriptor: ConfigurationDescriptor; scope: PackageReadScope }) => Promise<T>;

const passiveRequests = new Set(['catalog', 'draft-skills', 'desktop-catalog', 'host-descriptor', 'github-installation', 'target-catalog', 'skill-detail', 'skill-file',
  'skill-migration-scan', 'skill-migration-preview', 'skill-migration-file']);
const skillId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);

export class CapabilityService {
  private workers = new Set<RpcProcess>();
  private library: PluginLibrary;
  private repositories: PluginRepositoryInfo;
  private configurations: PluginConfigurationStore;
  private hostBindings: PluginHostBindingStore;
  private webuiServices: PluginWebuiServices;
  private mutation: Promise<unknown> = Promise.resolve();
  private startupOperations = new Set<Promise<void>>();
  private quarantined = false;
  private runtimeQuarantined = false;
  private desktopUnavailable = false;
  private desktopRead?: Promise<CapabilityCatalog>;
  private desktopRevision = 0;
  private initialized = false;
  private hookFingerprints = new Map<string, { id: string; fingerprint: string }>();
  private migration = new Map<string, { directory: string; expires: number; reviewed?: SkillMigrationPreview }>();
  get available() { return !this.quarantined; }
  get runtimeAvailable() { return !this.runtimeQuarantined; }
  constructor(private options: {
    root: string; runtime: string; node: string; environment(): NodeJS.ProcessEnv;
    validateImage?(bytes: Buffer, maxDimension?: number): boolean;
    fetchRepository?: typeof globalThis.fetch;
    beforePluginMutation?(instance?: string): void;
    beforeFrontendReplacement?(id: string, update?: { permissions?: PermissionUpdate }):
      void | Promise<void> | ((committed: boolean) => Promise<void>);
    clearPluginStorage?(pluginId: string, instance: string): Promise<void>;
    onBindingsChanged?(instance: string, guest: boolean): void;
    onWebuiExit?(instance: string, port: number, background?: BackgroundSource): void;
    beforeHookPluginChange?(pluginId?: string): void;
    afterHookPluginChange?(): void;
    hostAvailable?(): boolean;
    hostAccountChoice?(): PluginHostSourceChoice | undefined;
    textChoices?(): TextChoice[];
    hostStep5Status?(ticket: string): Promise<Step5CatalogUnavailable | undefined>;
    selectHostAccount?(ticket: unknown): PluginHostAccountBinding | undefined;
    hostStatus?(descriptor: ConfigurationDescriptor, binding: HostBinding | UnconfiguredHostBinding, localOnly?: boolean): Promise<PluginHostRuntime>;
    createWorker?(): RpcProcess;
    guardRecovery?: (id: string, recover: () => Promise<void>) => Promise<void>;
  }) {
    this.library = new PluginLibrary(options.root, options.validateImage);
    this.repositories = new PluginRepositoryInfo(options.root, { fetch: options.fetchRepository });
    this.configurations = new PluginConfigurationStore(options.root);
    this.hostBindings = new PluginHostBindingStore(options.root);
    this.webuiServices = new PluginWebuiServices(options.root, options.node, options.onWebuiExit);
  }
  private async request(type: string, args: Record<string, unknown> = {}, protectsRuntime = false) {
    this.assertHealthy();
    const { root, runtime, node } = this.options;
    const worker = this.options.createWorker?.() ?? new RpcProcess(() => {});
    this.workers.add(worker);
    let succeeded = false;
    try {
      // A dedicated, short-lived management worker keeps upstream HOME discovery
      // inside Desktop without changing the environment of any live agent.
      const env: NodeJS.ProcessEnv = { ...this.options.environment(), HOME: root, USERPROFILE: root };
      // The upstream clone runs before snapshot extraction, in a deep staging directory.
      if (process.platform === 'win32' && type === 'mutate'
        && (args.input as CapabilityMutation | undefined)?.action === 'marketplace-add') {
        const index = Number(env.GIT_CONFIG_COUNT ?? 0);
        if (Number.isSafeInteger(index) && index >= 0) {
          env.GIT_CONFIG_COUNT = String(index + 1);
          env[`GIT_CONFIG_KEY_${index}`] = 'core.longpaths';
          env[`GIT_CONFIG_VALUE_${index}`] = 'true';
        }
      }
      worker.start(node, join(runtime, 'capability-admin.mjs'), root, env);
      const result = await worker.request(type, args, passiveRequests.has(type) ? 30000 : 150000);
      succeeded = true;
      return result;
    } finally {
      try {
        await worker.stopManagement();
        this.workers.delete(worker);
      } catch {
        // Retain unknown worker ownership. Only the inert navigation reader can
        // fail independently; possible writers keep the global safety barrier.
        if (type === 'desktop-catalog') this.desktopUnavailable = true;
        else {
          this.quarantined = true;
          this.runtimeQuarantined ||= protectsRuntime;
        }
        throw new Error(passiveRequests.has(type) ? 'capability:management-unavailable'
          : succeeded ? 'capability:management-committed' : 'capability:management-uncertain');
      }
      if (protectsRuntime) {
        let pending = true;
        try {
          pending = await optionalFile(root, 'desktop-plugins/update-transaction.json', 65536) !== undefined;
        } catch { /* Unknown recovery state cannot release the runtime barrier. */ }
        if (pending) {
          this.runtimeQuarantined = true;
          if (succeeded) throw new Error('capability:update-recovery-required');
        }
      }
    }
  }
  private assertHealthy() {
    if (this.quarantined) throw new Error('capability:management-unavailable');
  }
  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    // Wait only for leases already queued. Later startups wait behind this operation.
    const startups = [...this.startupOperations];
    const operation = this.mutation.then(async () => {
      if (startups.length) await Promise.all(startups);
      return action();
    });
    this.mutation = operation.catch(() => {});
    return operation;
  }
  private enqueueStartup<T>(action: () => Promise<T>): Promise<T> {
    const operation = this.mutation.then(action);
    const settled = operation.then(() => {}, () => {});
    this.startupOperations.add(settled);
    void settled.then(() => this.startupOperations.delete(settled));
    return operation;
  }
  private async themeRemovalFingerprint(input: CapabilityMutation): Promise<string | undefined> {
    if (input.action !== 'plugin-remove') return;
    try {
      const matches = (await scanInstalled(this.options.root)).filter(plugin => plugin.id === input.id);
      if (matches.length !== 1) return;
      return await dataOnlyThemeFingerprint(join(this.options.root, 'plugins', matches[0].folder), input.id);
    } catch { return; }
  }
  private async installExpected(input: CapabilityMutation): Promise<Record<string, string> | undefined> {
    if (input.action !== 'plugin-install' || !input.ref) return;
    try {
      // Use an already issued reference: classification must not recover a pending
      // transaction or discover a different candidate before the ownership guard.
      const { descriptor } = await this.library.reference(input.ref);
      if (descriptor.kind !== 'available' || descriptor.provenance !== 'recorded'
        || descriptor.name !== input.name || descriptor.marketplace !== input.marketplace || !descriptor.source) return;
      const fingerprint = await dataOnlyThemeFingerprint(descriptor.root, descriptor.id);
      return { expectedFingerprint: descriptor.fingerprint, expectedSource: descriptor.source,
        ...(fingerprint === descriptor.fingerprint ? { themeId: descriptor.id } : {}) };
    } catch { return; }
  }
  initialize() { return this.enqueue(() => this.initializeStorage()); }
  private async initializeStorage() {
    this.assertHealthy();
    if (this.initialized) return;
    await this.request('initialize');
    this.initialized = true;
  }
  private async pendingUpdate() {
    this.assertHealthy();
    const pending = await inspectPluginUpdate(this.options.root);
    this.assertHealthy();
    return pending;
  }
  async recover(mode?: 'session-navigation') {
    if (mode !== 'session-navigation') return this.enqueue(() => this.recoverPending());
    const queued = await this.enqueueStartup(async () => {
      if (!await this.pendingUpdate()) return;
      // Reserve the exclusive slot, but release this startup lease before awaiting it.
      return { recovery: this.enqueue(() => this.recoverPending()) };
    });
    if (queued) await queued.recovery;
  }
  private async recoverPending() {
    const pending = await this.pendingUpdate();
    if (!pending) return;
    this.webuiServices.assertUnused(pending.id);
    if (!this.options.guardRecovery) throw new Error('capability:update-recovery-required');
    await this.options.guardRecovery(pending.id, async () => {
      this.desktopRevision++;
      this.invalidateHookInstallations(pending.id);
      try {
        this.options.beforePluginMutation?.();
        await this.options.beforeFrontendReplacement?.(pending.id);
        await recoverPluginUpdate(this.options.root, { expectedJournal: pending.fingerprint });
      }
      catch (error) { this.runtimeQuarantined = true; throw error; }
      finally {
        this.desktopRevision++;
        this.options.afterHookPluginChange?.();
      }
    });
  }
  private invalidateHookInstallations(pluginId?: string) {
    if (pluginId === undefined) this.hookFingerprints.clear();
    else for (const [instance, value] of this.hookFingerprints) {
      if (value.id === pluginId) this.hookFingerprints.delete(instance);
    }
    this.options.beforeHookPluginChange?.(pluginId);
  }
  hookInstallations(instances?: readonly string[]): Promise<HookInstallation[]> {
    const requested = instances && [...instances];
    return this.enqueue(async () => {
      let installations: HookInstallation[];
      try {
        this.assertHealthy();
        if (!this.runtimeAvailable) throw new Error('capability:management-unavailable');
        installations = await readInstalledPluginHooks(this.options.root, requested);
      } finally {
        if (requested) {
          for (const instance of requested) this.hookFingerprints.delete(instance);
        } else this.hookFingerprints.clear();
      }
      for (const { instance, id, fingerprint } of installations) this.hookFingerprints.set(instance, { id, fingerprint });
      return installations;
    });
  }
  // Catalog references are view-specific. Hook grants bind the stable receipt
  // and verified fingerprint, across catalog refreshes and window surfaces.
  hookPluginRef(ref: unknown): string | undefined {
    if (typeof ref !== 'string') return;
    try {
      const { descriptor } = this.library.referenceSnapshot(ref);
      if (descriptor.kind === 'installed' && descriptor.provenance === 'recorded' && descriptor.instance
        && this.hookFingerprints.get(descriptor.instance)?.fingerprint === descriptor.fingerprint) return descriptor.instance;
    } catch { /* Expired view reference. */ }
  }
  catalog(): Promise<CapabilityCatalog> { return this.enqueue(() => this.readCatalog()); }
  draftSkills(): Promise<import('../src/composer-commands').ComposerCommand[]> {
    return this.enqueue(() => this.request('draft-skills'));
  }
  githubInstallation(): Promise<string | undefined> {
    return this.enqueue(async () => {
      const result = await this.request('github-installation');
      return typeof result?.binding === 'string' && /^[a-f0-9]{64}$/u.test(result.binding) ? result.binding : undefined;
    });
  }
  skillDetail(id: unknown): Promise<CapabilitySkillDetail> {
    if (!skillId(id)) return Promise.reject(new Error('capability:invalid-input'));
    return this.enqueue(() => this.request('skill-detail', { skillId: id }));
  }
  skillFile(id: unknown, fileId: unknown): Promise<CapabilitySkillText> {
    if (!skillId(id) || !skillId(fileId)) return Promise.reject(new Error('capability:invalid-input'));
    return this.enqueue(() => this.request('skill-file', { skillId: id, fileId }));
  }
  desktopCatalog(): Promise<CapabilityCatalog> {
    if (this.desktopUnavailable) return Promise.reject(new Error('capability:management-unavailable'));
    if (this.desktopRead) return this.desktopRead;
    // Navigation may observe a transient menu during a mutation, but cannot grant
    // document or execution access. It must not hold the runtime's writer barrier.
    const operation = (async () => {
      for (;;) {
        const revision = this.desktopRevision;
        try {
          const catalog = await this.library.project(await this.request('desktop-catalog'), { partial: true });
          if (revision === this.desktopRevision) return catalog;
        } catch (error) {
          if (revision === this.desktopRevision || this.desktopUnavailable || this.quarantined) throw error;
        }
      }
    })();
    this.desktopRead = operation;
    const finished = () => { if (this.desktopRead === operation) this.desktopRead = undefined; };
    void operation.then(finished, finished);
    return operation;
  }
  // Main-only. Native discovery and the read-only management worker independently
  // identify the installed consumer without projecting the whole marketplace.
  withHostDescriptor<T>(pluginId: string, root: string, consumer: string,
    action: (descriptor: ConfigurationDescriptor) => Promise<T>, options?: { resident: boolean }): Promise<T> {
    const admit = async () => {
      const descriptor = await this.request('host-descriptor', { input: { pluginId, root, consumer } });
      this.assertHealthy();
      if (descriptor?.kind !== 'installed' || descriptor.provenance !== 'recorded' || descriptor.id !== pluginId
        || typeof descriptor.root !== 'string' || resolve(descriptor.root) !== resolve(root)
        || typeof descriptor.name !== 'string' || typeof descriptor.instance !== 'string'
        || !/^[a-f0-9-]{36}$/u.test(descriptor.instance)
        || typeof descriptor.fingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(descriptor.fingerprint))
        throw new Error('capability:host-unavailable');
      return action({ ...descriptor, ref: randomUUID() });
    };
    return options?.resident ? this.enqueueStartup(admit) : this.enqueue(admit);
  }
  private async readCatalog(): Promise<CapabilityCatalog> {
    const catalog = await this.library.project(await this.request('catalog'));
    for (const plugin of [...catalog.plugins, ...catalog.available]) {
      if (plugin.package && plugin.repository) plugin.package.stars = await this.repositories.snapshot(plugin.repository);
      if (plugin.package) {
        try {
          const { descriptor } = this.library.referenceSnapshot(plugin.package.ref);
          if (await optionalFile(descriptor.root, 'dfsc.theme.json', 32768) !== undefined
            && await dataOnlyThemeFingerprint(descriptor.root, descriptor.id) === descriptor.fingerprint)
            plugin.package.dataOnlyTheme = true;
        } catch { /* Unreadable packages receive no independent-operation affordance. */ }
      }
    }
    for (const plugin of catalog.plugins) {
      plugin.update = { status: 'unavailable', reason: 'source' };
      if (!plugin.package || plugin.package.provenance !== 'recorded') continue;
      const installed = this.library.referenceSnapshot(plugin.package.ref).descriptor;
      const matches = [];
      for (const candidate of catalog.available) {
        if (!candidate.package || candidate.name !== installed.name) continue;
        const descriptor = this.library.referenceSnapshot(candidate.package.ref).descriptor;
        if (descriptor.source === installed.source && descriptor.marketplace === installed.marketplace) matches.push(candidate);
      }
      if (matches.length !== 1) {
        if (matches.length > 1) plugin.update = { status: 'unavailable', reason: 'conflict' };
        continue;
      }
      const candidate = matches[0];
      if (candidate.blocked || candidate.id !== plugin.id || candidate.package?.provenance !== 'recorded') {
        plugin.update = { status: 'unavailable', reason: 'conflict' }; continue;
      }
      if (!semver.valid(plugin.version) || !semver.valid(candidate.version)) {
        plugin.update = { status: 'unavailable', reason: 'version' }; continue;
      }
      const localChange = candidate.localSnapshot && candidate.version === plugin.version
        && catalog.marketplaces.some(source => source.kind === 'local' && source.localType && source.name === candidate.localSource)
        && this.library.referenceSnapshot(candidate.package!.ref).descriptor.fingerprint !== installed.fingerprint;
      plugin.update = localChange || semver.gt(candidate.version!, plugin.version!)
        ? { status: 'available', version: candidate.version, ref: candidate.package!.ref } : { status: 'current' };
    }
    return { ...catalog, pluginUpdates: true };
  }
  private async withTarget<T>(ref: string, mcp: boolean, action: TargetAction<T>, writes = false): Promise<T> {
    if (typeof ref !== 'string' || ref.length > 80) throw new Error('capability:invalid-input');
    return this.withTargetIdentity(this.library.referenceSnapshot(ref).descriptor, mcp, action, writes, ref);
  }
  private async withTargetIdentity<T>(expected: PluginReferenceSnapshot['descriptor'], mcp: boolean, action: TargetAction<T>,
    writes: boolean, requiredRef?: string): Promise<T> {
    const identity = (descriptor: PluginReferenceSnapshot['descriptor']) => JSON.stringify([
      resolve(descriptor.root), descriptor.fingerprint, descriptor.kind, descriptor.provenance,
      descriptor.id, descriptor.name, descriptor.instance, descriptor.source, descriptor.marketplace,
    ]);
    const key = identity(expected);
    const read = async () => {
      const raw = await this.request('target-catalog', { input: { descriptor: expected, mcp } }) as CapabilityCatalog;
      const targets = [...raw.plugins, ...raw.available] as unknown as { packageDescriptor?: PluginReferenceSnapshot['descriptor'] }[];
      if (targets.length !== 1 || !targets[0].packageDescriptor || identity(targets[0].packageDescriptor) !== key)
        throw new Error('capability:stale');
      return raw;
    };
    let readingIdentity = true, confirmedCommitted = false, actionThrew = false, actionError: unknown;
    let ref = requiredRef;
    try {
      const raw = await read();
      return await withVerifiedPackage(expected, async scope => {
        // Upgrade only this verified target; a navigation token itself grants no file access.
        const catalog = await this.library.project(raw, { retain: true });
        const plugin = [...catalog.plugins, ...catalog.available][0];
        const projectedRef = plugin?.package?.ref;
        if (!projectedRef || requiredRef !== undefined && projectedRef !== requiredRef) throw new Error('capability:stale');
        ref = projectedRef;
        const descriptor = { ...this.library.referenceSnapshot(ref).descriptor, ref };
        readingIdentity = false;
        let result: T;
        try { result = await action({ catalog, plugin, descriptor, scope }); }
        catch (error) { actionThrew = true; actionError = error; throw error; }
        if (writes) confirmedCommitted = true;
        readingIdentity = true;
        // Never add a management subprocess after a store's commit pointer changed.
        if (!writes) await read();
        return result;
      });
    } catch (error) {
      if (confirmedCommitted || readingIdentity || actionThrew && error !== actionError
        || String(error) === 'Error: capability:stale') {
        if (ref) this.library.revoke(ref);
      }
      if (confirmedCommitted) throw new Error('capability:settings-committed-unverified');
      throw error;
    }
  }
  repositoryInfo(input: { ref: string; refresh: boolean }) { return this.enqueue(async () => {
    if (!input || typeof input.ref !== 'string' || typeof input.refresh !== 'boolean') throw new Error('capability:invalid-input');
    return this.withTarget(input.ref, false, async ({ descriptor }) => {
      const repository = this.library.referenceSnapshot(descriptor.ref).descriptor.repository;
      if (!repository) throw new Error('capability:not-found');
      return input.refresh ? this.repositories.refresh(repository) : this.repositories.snapshot(repository);
    });
  }); }
  document(input: unknown) { return this.enqueue(async () => {
    if (!input || typeof input !== 'object' || !('ref' in input) || typeof input.ref !== 'string')
      throw new Error('capability:invalid-input');
    return this.withTarget(input.ref, false, ({ scope }) => this.library.document(input, scope));
  }); }
  private assertDesktop(plugin: CapabilityPlugin | MarketplacePlugin, descriptor: ConfigurationDescriptor): asserts plugin is CapabilityPlugin {
    if (!plugin.package?.desktop || descriptor.kind !== 'installed' || descriptor.provenance !== 'recorded')
      throw new Error('capability:stale');
  }
  desktop(ref: string) { return this.enqueue(() => this.withTarget(ref, false, async ({ plugin, descriptor }) => {
    this.assertDesktop(plugin, descriptor);
    return plugin;
  })); }
  frontendOwner(ref: string) {
    const { descriptor } = this.library.referenceSnapshot(ref);
    if (descriptor.kind !== 'installed' || descriptor.provenance !== 'recorded' || !descriptor.instance)
      throw new Error('capability:stale');
    return { pluginId: descriptor.id, instance: descriptor.instance, fingerprint: descriptor.fingerprint };
  }
  withPermissionTarget<T>(ref: string, write: boolean, run: (owner: ReturnType<CapabilityService['frontendOwner']>,
    pkg: NonNullable<CapabilityPlugin['package']>, binding?: HostBinding) => Promise<T>) {
    return this.enqueue(() => this.withTarget(ref, false, async ({ plugin, descriptor, scope }) => {
      const owner = this.frontendOwner(ref);
      if (!plugin.package || await optionalFile(this.options.root, 'desktop-plugins/update-transaction.json', 65536))
        throw new Error('capability:stale');
      const binding = plugin.package.hostSettingsAvailable ? await this.hostBindings.current(descriptor, scope) : undefined;
      return run(owner, plugin.package, binding && 'mode' in binding ? binding : undefined);
    }, write));
  }
  frontendTarget(ref: string, id: string) { return this.enqueue(() => this.withTarget(ref, false, async ({ plugin, descriptor }) => {
    const owner = this.frontendOwner(ref);
    const projected = plugin.package?.frontends?.find(candidate => candidate.id === id);
    if (!projected) throw new Error('capability:not-found');
    if (await optionalFile(this.options.root, 'desktop-plugins/update-transaction.json', 65536) !== undefined)
      throw new Error('capability:update-recovery-required');
    const captured = await readFrontendPackage(descriptor.root, descriptor.fingerprint, id).catch(error => {
      if (error instanceof PluginFileError && ['invalid-presentation', 'not-found', 'stale'].includes(error.code))
        throw new Error('capability:stale');
      throw error;
    });
    if (!isDeepStrictEqual(projected, captured.entry)) throw new Error('capability:stale');
    return { ...owner, plugin: plugin.name, ...captured };
  })); }
  webuiControl(input: PluginWebuiServiceAction) {
    if (!input || typeof input.ref !== 'string') throw new Error('capability:invalid-input');
    const { action } = input;
    const withPort = action === 'save' || action === 'start' || action === 'restart';
    if ((!withPort && action !== 'status' && action !== 'stop')
      || Object.keys(input).some(key => !['ref', 'action', ...(withPort ? ['port'] : [])].includes(key))
      || (withPort && input.port !== null && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)))
      throw new Error('capability:invalid-input');
    return this.enqueue(() => this.controlWebui(input.ref, input));
  }
  webuiOpen(ref: string) { return this.enqueue(() => this.controlWebui(ref)); }
  managedTasks() { return this.webuiServices.managedTasks(); }
  assertWebuiStopped(id: string) { this.webuiServices.assertUnused(id); }
  async managedTaskAction(taskId: string, action: 'stop' | 'restart', current = () => true): Promise<void> {
    if (typeof taskId !== 'string' || !/^[0-9a-f-]{36}$/u.test(taskId) || (action !== 'stop' && action !== 'restart'))
      throw new Error('capability:invalid-input');
    return this.enqueue(async () => {
      const identity = this.webuiServices.taskIdentity(taskId);
      const catalog = await this.readCatalog();
      const matches = catalog.plugins.filter(plugin => {
        if (!plugin.package) return false;
        const descriptor = this.library.referenceSnapshot(plugin.package.ref).descriptor;
        return descriptor.kind === 'installed' && descriptor.provenance === 'recorded'
          && descriptor.id === identity.id && descriptor.instance === identity.instance
          && descriptor.fingerprint === identity.fingerprint && descriptor.root === identity.root;
      });
      if (matches.length !== 1 || !matches[0].package) throw new Error('capability:stale');
      const ref = matches[0].package.ref;
      let port: number | null = null;
      if (action === 'restart') port = (await this.controlWebui(ref, { ref, action: 'status' })).customPort;
      this.webuiServices.assertTask(taskId, identity);
      await this.controlWebui(ref, action === 'stop' ? { ref, action } : { ref, action, port }, taskId, current);
    });
  }
  private controlWebui(ref: string): Promise<WebuiLaunch>;
  private controlWebui(ref: string, input: PluginWebuiServiceAction, taskId?: string, current?: () => boolean): Promise<PluginWebuiServiceState>;
  private async controlWebui(ref: string, input?: PluginWebuiServiceAction, taskId?: string, current?: () => boolean): Promise<WebuiLaunch | PluginWebuiServiceState> {
    let started: string | undefined;
    try {
      return await this.withTarget(ref, false, async ({ plugin, descriptor }) => {
        const webui = plugin.package?.webui;
        const { id, instance, fingerprint, root } = descriptor;
        if (!webui || descriptor.kind !== 'installed' || descriptor.provenance !== 'recorded' || !instance)
          throw new Error('capability:stale');
        const mayStart = !input || input.action === 'start' || input.action === 'restart';
        if (mayStart && (!this.runtimeAvailable
          || await optionalFile(this.options.root, 'desktop-plugins/update-transaction.json', 65536) !== undefined))
          throw new Error('capability:update-recovery-required');
        const protocol = mayStart && (await supportsStepAudioSettings(descriptor, webui.managedEntry) ? stepAudioSettingsProtocol
          : await supportsCatalystSettings(descriptor, webui.managedEntry) ? catalystSettingsProtocol : undefined);
        const identity = protocol ? this.library.referenceSnapshot(ref).descriptor : undefined;
        const target = { id, instance, fingerprint, root, port: webui.port, entry: webui.managedEntry,
          icon: plugin.icon, desktopIcon: plugin.package?.desktop?.icon,
          storage: webui.storage,
          background: webui.host?.permissions.includes(backgroundPermission),
          settings: identity && protocol ? { protocol,
            request: (body: unknown, alive: () => boolean) => this.webuiSettings(identity, protocol, body, alive) } : undefined };
        if (input) {
          if (taskId) this.webuiServices.assertTask(taskId, target);
          const state = await this.webuiServices.control(target, input, taskId, current);
          if (mayStart) started = instance;
          return state;
        }
        let launched = await this.webuiServices.ticket(instance, fingerprint);
        if (!launched) {
          const state = await this.webuiServices.control(target, { ref, action: 'status' });
          await this.webuiServices.control(target, { ref, action: 'start', port: state.customPort });
          started = instance;
          launched = await this.webuiServices.ticket(instance, fingerprint);
        }
        if (!launched) throw new Error('capability:webui-offline');
        return { pluginId: id, instance, fingerprint, port: launched.port, ticket: launched.ticket, title: plugin.name,
          host: webui.host, backgroundSource: launched.backgroundSource,
          url: `http://127.0.0.1:${launched.port}${webui.path}` };
      });
    } catch (error) {
      if (started) await this.webuiServices.closeInstance(started);
      throw error;
    }
  }
  private webuiSettings(identity: PluginReferenceSnapshot['descriptor'], protocol: string, body: unknown, alive: () => boolean) {
    return this.enqueue(async () => {
      if (!alive()) throw new Error('capability:stale');
      // An owned child outlives navigation references. Reverify its exact installation, not the current plugin ID.
      return this.withTargetIdentity(identity, true, async ({ catalog, plugin, descriptor, scope }) => {
        if (!alive()) throw new Error('capability:stale');
        const catalyst = protocol === catalystSettingsProtocol;
        const supports = catalyst ? supportsCatalystSettings : supportsStepAudioSettings;
        if (!plugin.package?.hostSettingsAvailable || !await supports(descriptor, plugin.package.webui?.managedEntry))
          throw new Error('capability:read-only');
        const binding = await this.hostBindings.current(descriptor, scope);
        const current = await this.configurations.read(descriptor, scope);
        const consumer = current.schema.consumer.server;
        const servers = catalog.mcp.filter(server => server.name === `${descriptor.id}__${consumer}`);
        if (binding.declaration.consumer.server !== consumer || servers.length !== 1
          || servers[0].source !== 'plugin' || servers[0].pluginId !== descriptor.id || servers[0].transport !== 'stdio')
          throw new Error('capability:configuration-consumer-conflict');
        if (!alive()) throw new Error('capability:stale');
        if (!catalyst && body === undefined) return projectStepAudioSettings(current, binding);
        const choice = catalyst ? this.options.hostAccountChoice?.() : undefined;
        const withStep5Catalog = async (account: PluginHostSourceChoice): Promise<PluginHostSourceChoice | undefined> => {
          const step5Catalog = this.options.hostStep5Status
            ? await this.options.hostStep5Status(account.ticket) ?? 'listed' : 'account-catalog-missing';
          if (!alive()) throw new Error('capability:stale');
          if (this.options.selectHostAccount?.(account.ticket)) return { ...account, step5Catalog };
        };
        const project = (config: typeof current, selection: typeof binding, account?: PluginHostSourceChoice) => projectCatalystSettings(
          config, selection, account, Boolean(account && 'mode' in selection && selection.account
            && this.options.selectHostAccount?.(account.ticket)?.id === selection.account.id));
        const step5Choice = choice && this.options.hostAvailable?.() && binding.declaration.capabilities
          .some(id => !stepHostUnavailable(id, choice, STEP_5_MODEL)) ? choice : undefined;
        if (body === undefined) return project(current, binding, step5Choice ? await withStep5Catalog(step5Choice) : choice);
        if (!this.runtimeAvailable || await optionalFile(this.options.root, 'desktop-plugins/update-transaction.json', 65536) !== undefined)
          throw new Error('capability:update-recovery-required');
        if (catalyst) {
          const { configuration, routing } = catalystWebuiInput(current, binding, body, choice);
          if (routing) validateHostGroups(binding.declaration, 'routed', routing.models, routing.independentCapabilities);
          const currentAccount = choice && this.options.selectHostAccount?.(choice.ticket);
          if (!alive() || routing?.needsAccount && !currentAccount) throw new Error('capability:stale-configuration');
          if (routing && !this.options.hostAvailable?.()) throw new Error('capability:host-unavailable');
          let verifiedChoice = choice;
          if (step5Choice) {
            verifiedChoice = await withStep5Catalog(step5Choice);
            if (routing?.needsAccount && !verifiedChoice) throw new Error('capability:stale-configuration');
            if (routing && Object.values(routing.models).includes(STEP_5_MODEL) && verifiedChoice?.step5Catalog !== 'listed')
              throw new Error(`capability:${verifiedChoice?.step5Catalog ?? 'account-catalog-missing'}`);
          }
          if (!alive()) throw new Error('capability:stale');
          const restore = !routing && 'mode' in binding && binding.mode === 'routed' && binding.configurationCurrent ? binding : undefined;
          this.options.beforePluginMutation?.(descriptor.instance);
          const saved = await this.configurations.save(descriptor, configuration);
          if (routing?.needsAccount && (!alive() || this.options.selectHostAccount?.(choice?.ticket)?.id !== currentAccount?.id))
            throw new Error('capability:host-selection-incomplete');
          const next = routing || restore ? await this.hostBindings.select(descriptor, {
            revision: binding.revision, mode: 'routed', configurationRevision: saved.revision,
            account: routing ? routing.needsAccount ? currentAccount : undefined : restore?.account,
            models: routing?.models ?? restore?.models,
            independentCapabilities: routing?.independentCapabilities ?? restore?.independentCapabilities,
          }).catch(() => { throw new Error('capability:host-selection-incomplete'); }) : binding;
          this.options.onBindingsChanged?.(descriptor.instance!, true);
          return project(saved, next, verifiedChoice);
        }
        const input = stepAudioWebuiInput(current, binding, body);
        if (!alive()) throw new Error('capability:stale');
        const active = activeStepAudioConfiguration(binding);
        const connectionChanged = active && stepAudioConnectionChanged(current, input);
        const saved = await this.configurations.save(descriptor, input, active && !connectionChanged ? binding.revision : undefined);
        const next = connectionChanged ? await this.hostBindings.select(descriptor, {
          revision: binding.revision, mode: binding.mode, configurationRevision: saved.revision,
          ...(binding.mode === 'routed' ? { account: binding.account, models: binding.models,
            independentCapabilities: binding.independentCapabilities } : {}),
        }).catch(() => { throw new Error('capability:host-selection-incomplete'); }) : binding;
        this.options.onBindingsChanged?.(descriptor.instance!, true);
        return projectStepAudioSettings(saved, next);
      }, body !== undefined);
    });
  }
  closeWebui() { return this.enqueue(() => this.webuiServices.close()); }
  confirmationPlugins() { return this.enqueue(async () => {
    const catalog = await this.readCatalog();
    return catalog.plugins.filter(plugin => plugin.package?.provenance === 'recorded'
      && plugin.package.confirmations?.length).map(plugin => ({
      ref: plugin.package!.ref, id: plugin.id, name: plugin.package!.desktop?.title ?? plugin.name,
    }));
  }); }
  confirmationSource(input: string | PluginConfirmationBinding): Promise<PluginConfirmationSource> {
    return this.enqueue(async () => {
      if (typeof input !== 'string' && !validPluginConfirmationBinding(input)) throw new Error('capability:invalid-input');
      const catalog = await this.readCatalog();
      const candidates = catalog.plugins.filter(plugin => typeof input === 'string'
        ? plugin.package?.ref === input : plugin.id === input.id);
      if (candidates.length !== 1) throw new Error('capability:stale');
      const plugin = candidates[0], ref = plugin.package?.ref;
      if (!ref || plugin.package?.provenance !== 'recorded') throw new Error('capability:stale');
      const { descriptor } = await this.library.reference(ref);
      if (descriptor.kind !== 'installed' || !descriptor.instance || descriptor.provenance !== 'recorded')
        throw new Error('capability:stale');
      const binding = { id: plugin.id, installation: digest(JSON.stringify([
        descriptor.root, descriptor.id, descriptor.instance, descriptor.source, descriptor.marketplace,
      ])) };
      if (typeof input !== 'string' && input.installation !== binding.installation) throw new Error('capability:stale');
      // Read the declaration strictly again; broken metadata must not become "no confirmation".
      const bytes = await optionalFile(descriptor.root, 'dfsc.plugin.json', 65536);
      const metadata = bytes && JSON.parse(bytes.toString('utf8'));
      if (!metadata || metadata.schemaVersion !== 1) throw new Error('capability:invalid-confirmation');
      const confirmations = parsePluginConfirmations(metadata.confirmations);
      await this.library.reference(ref);
      return { binding, name: plugin.package?.desktop?.title ?? plugin.name,
        revision: descriptor.fingerprint, confirmations };
    });
  }
  connection(ref: string) { return this.enqueue(() => this.withTarget(ref, false, async ({ plugin, descriptor }) => {
    this.assertDesktop(plugin, descriptor);
    if (plugin.package?.desktop?.connection?.protocol !== 'agent-bridge-v1'
      || plugin.package.desktop.surface !== 'main-view') throw new Error('capability:invalid-input');
    return digest(JSON.stringify([descriptor.root, descriptor.id, descriptor.instance, descriptor.fingerprint]));
  })); }
  configuration(input: { ref: string }, save?: PluginConfigurationInput) { return this.enqueue(async () => {
    if (!input || typeof input.ref !== 'string') throw new Error('capability:invalid-input');
    return this.withTarget(input.ref, true, async ({ catalog, plugin, descriptor, scope }) => {
      if (save && plugin.package?.hostSettingsAvailable) throw new Error('capability:host-unavailable');
      const current = await this.configurations.read(descriptor, scope);
      const servers = catalog.mcp.filter(server => server.name === `${descriptor.id}__${current.schema.consumer.server}`);
      if (servers.length !== 1 || servers[0].source !== 'plugin' || servers[0].pluginId !== descriptor.id
        || servers[0].transport !== 'stdio') throw new Error('capability:configuration-consumer-conflict');
      // A generic service may require a restart to read its new snapshot.
      // Saving it must not revoke unrelated live host leases.
      return save ? this.configurations.save(descriptor, save) : current;
    }, Boolean(save));
  }); }
  customBackgroundContext(ref?: string): Promise<{ ref: string; instance: string } | undefined> {
    if (ref !== undefined && (typeof ref !== 'string' || !ref || ref.length > 128))
      return Promise.reject(new Error('capability:invalid-input'));
    return this.enqueue(async () => {
      const catalog = await this.readCatalog();
      const matches = catalog.plugins.filter(plugin => plugin.id === 'custom-background');
      const current = matches.length === 1 && matches[0].package?.hostConfiguration === 'custom-background-v1'
        ? matches[0].package.ref : undefined;
      if (!current || ref !== undefined && current !== ref) {
        if (ref !== undefined) throw new Error('capability:stale');
        return;
      }
      try { return await this.library.customBackgroundContext(current); }
      catch {
        if (ref !== undefined) throw new Error('capability:stale');
        return;
      }
    });
  }
  hostApprovalTarget(ref: string) {
    return this.enqueue(() => this.withTarget(ref, true, async ({ catalog, descriptor, scope }) => {
      if (descriptor.kind !== 'installed' || descriptor.provenance !== 'recorded')
        throw new Error('capability:host-unavailable');
      const binding = await this.hostBindings.current(descriptor, scope);
      if (!('mode' in binding) || !binding.configurationCurrent || !usesHostBroker(binding))
        throw new Error('capability:host-approval-stale');
      const servers = catalog.mcp.filter(server => server.name === `${descriptor.id}__${binding.consumer}`);
      if (servers.length !== 1 || !servers[0].enabled || servers[0].source !== 'plugin'
        || servers[0].pluginId !== descriptor.id || servers[0].transport !== 'stdio')
        throw new Error('capability:host-approval-stale');
      return { binding };
    }));
  }
  hostSettings(input: { ref: string }, save?: PluginHostSettingsInput, guest = false, current = () => true): Promise<PluginHostSettings> {
    return this.enqueue(async () => {
      const fields = ['ref', 'revision', 'mode', 'models', 'configuration', 'accountTicket', 'independentCapabilities'];
      if (!input || typeof input.ref !== 'string' || Object.keys(input).some(key =>
        !(save ? fields : ['ref']).includes(key))
        || save && (save.ref !== input.ref || Object.keys(save).some(key =>
          !fields.includes(key))))
        throw new Error('capability:invalid-input');
      return this.withTarget(input.ref, true, async ({ catalog, plugin, descriptor, scope }) => {
      if (descriptor.kind !== 'installed' || descriptor.provenance !== 'recorded')
        throw new Error('capability:host-unavailable');
      let binding: HostBinding | UnconfiguredHostBinding;
      try { binding = await this.hostBindings.current(descriptor, scope); }
      catch (error) {
        if (String(error).includes('dfsc-host:')) throw new Error('capability:invalid-host-declaration');
        throw error;
      }
      const servers = catalog.mcp.filter(server => server.name === `${descriptor.id}__${binding.declaration.consumer.server}`);
      if (servers.length !== 1 || servers[0].source !== 'plugin' || servers[0].pluginId !== descriptor.id
        || servers[0].transport !== 'stdio') throw new Error('capability:configuration-consumer-conflict');
      let step5CheckedTicket: string | undefined;
      const choices = binding.declaration.routing?.groups.some(group => group.sources.includes('host')
        && [...group.required, ...group.optional].includes('model.text') && group.required.every(id => id === 'model.text'))
        ? this.options.textChoices?.() : undefined;
      // Pin the reviewed selector destinations, not just the plugin's on-disk binding.
      const revision = () => choices?.length ? digest(JSON.stringify([binding.revision,
        choices.map(c => [c.selector, c.ref])])) : binding.revision;
      if (save) {
        this.assertHealthy();
        if (!this.runtimeAvailable
          || await optionalFile(this.options.root, 'desktop-plugins/update-transaction.json', 65536) !== undefined)
          throw new Error('capability:update-recovery-required');
        if (!this.options.hostAvailable?.()) throw new Error('capability:host-unavailable');
        if (JSON.stringify(save).length > 150000 || save.revision !== revision())
          throw new Error('capability:stale-configuration');
        const routed = save.mode === 'routed', direct = routed || save.mode === 'independent';
        const canUseAccount = save.mode === 'account' || routed;
        if (!['account', 'independent', 'paused', 'routed'].includes(save.mode)
          || save.mode === 'independent' && binding.declaration.independentTools
          || !canUseAccount && (save.models !== undefined || save.accountTicket !== undefined)
          || !routed && save.independentCapabilities !== undefined
          || (direct ? !save.configuration || save.configuration.ref !== input.ref : save.configuration !== undefined)
          || save.mode === 'paused' && !('mode' in binding))
          throw new Error('capability:invalid-configuration');
        // Validate before revocation or committing the independent configuration.
        const models = canUseAccount ? parseHostModels(save.models ?? {}, binding.declaration.capabilities) : undefined;
        const independentTools = binding.declaration.independentTools;
        const needsAccount = save.mode === 'account' || routed
          && (Object.keys(models!).length > 0 || independentTools && save.accountTicket !== undefined);
        if (!needsAccount && save.accountTicket !== undefined) throw new Error('capability:invalid-configuration');
        const service = choices?.find(c => c.selector === models?.['model.text']);
        if (!service && models?.['model.text']?.startsWith('dfsc-')) throw new Error('capability:stale-configuration');
        const serviceCurrent = () => !service || this.options.textChoices?.()
          .some(c => c.selector === service.selector && c.ref === service.ref);
        if (service && (save.accountTicket !== undefined || Object.keys(models!).length !== 1))
          throw new Error('capability:invalid-configuration');
        const account = service ? serviceBinding(service.selector)
          : needsAccount ? this.options.selectHostAccount?.(save.accountTicket) : undefined;
        if (needsAccount && !account) throw new Error('capability:stale-configuration');
        if (account && account.channel !== 'service' && models) {
          const choice = this.options.hostAccountChoice?.();
          for (const [capability, model] of Object.entries(models)) {
            const reason = stepHostUnavailable(capability as keyof typeof models, choice ?? account, model, descriptor.id);
            if (reason === 'model-not-shared') throw new Error('capability:host-unavailable');
            if (reason) throw new Error(`capability:${model === STEP_5_MODEL ? reason : 'invalid-configuration'}`);
          }
          if (Object.values(models).includes(STEP_5_MODEL)) {
            const reason = this.options.hostStep5Status
              ? await this.options.hostStep5Status(save.accountTicket!)
              : 'account-catalog-missing';
            if (!this.options.selectHostAccount?.(save.accountTicket)) throw new Error('capability:stale-configuration');
            if (reason) throw new Error(`capability:${reason}`);
            step5CheckedTicket = save.accountTicket;
          }
        }
        const independentCapabilities = routed
          ? parseHostIndependent(save.independentCapabilities, binding.declaration.independentCapabilities ?? [], models!, independentTools) : undefined;
        validateHostGroups(binding.declaration, save.mode === 'account' ? 'follow' : save.mode, models ?? {}, independentCapabilities);
        const previous = direct ? await this.configurations.read(descriptor, scope) : undefined;
        if (previous && previous.schema.consumer.server !== binding.declaration.consumer.server)
          throw new Error('capability:configuration-consumer-conflict');
        const stepAudio = previous && await supportsStepAudioSettings(descriptor, plugin.package?.webui?.managedEntry);
        if (stepAudio) checkStepAudioConnection(previous!, save.configuration!);
        if (!current() || !serviceCurrent()) throw new Error('capability:stale-configuration');
        if (stepAudio && keepsStepAudioSelection(binding, save, account?.id)
          && !stepAudioConnectionChanged(previous!, save.configuration!)) {
          const committed = await this.configurations.save(descriptor, save.configuration!, binding.revision);
          binding = { ...binding as HostBinding, configurationRevision: committed.revision };
        } else {
          this.options.beforePluginMutation?.(descriptor.instance);
          const config = direct ? await this.configurations.save(descriptor, save.configuration!) : undefined;
          try {
            if (!current() || !serviceCurrent()) throw new Error('capability:stale-configuration');
            binding = await this.hostBindings.select(descriptor, { revision: binding.revision,
              mode: save.mode === 'account' ? 'follow' : save.mode,
              ...(config ? { configurationRevision: config.revision } : {}),
              ...(canUseAccount ? { models, account } : {}),
              ...(independentCapabilities ? { independentCapabilities } : {}) });
          } catch (error) {
            // Two commit pointers are not one transaction.
            if (config) throw new Error('capability:host-selection-incomplete');
            throw error;
          }
        }
      }
      if (save) this.options.onBindingsChanged?.(descriptor.instance!, guest);
      const selected = 'mode' in binding ? binding : undefined;
      let independent, independentError;
      if (plugin.package?.configurationAvailable) {
        try {
          independent = await this.configurations.read(descriptor, scope);
          if (independent.schema.consumer.server !== binding.declaration.consumer.server)
            throw new Error('capability:configuration-consumer-conflict');
        } catch (error) {
          independent = undefined;
          independentError = /capability:[a-z-]+/u.exec(String(error))?.[0] ?? 'capability:invalid-configuration';
        }
      }
      const fallback: PluginHostRuntime = { status: save ? 'restart-required' : 'unavailable' };
      const runtime: PluginHostRuntime = !this.options.hostAvailable?.() ? { status: 'unsupported' }
        : !servers[0].enabled ? { status: 'disabled' }
          : save && save.mode !== 'paused' ? fallback
            : await this.options.hostStatus?.(descriptor, binding, guest).catch(() => fallback) ?? fallback;
      // Construct the public projection explicitly; never spread a binding, receipt or launch.
      const source = selected?.account && (selected.account.channel === 'service'
        ? { channel: 'service' as const, region: 'provider' as const }
        : { channel: selected.account.channel, region: selected.account.region });
      const legacyFollow = selected?.mode === 'follow' && !source;
      let account = this.options.hostAccountChoice?.();
      if (!guest && account && this.options.hostAvailable?.() && binding.declaration.capabilities.some(id =>
        !stepHostUnavailable(id, account!, STEP_5_MODEL))) {
        const ticket = account.ticket;
        const step5Catalog = step5CheckedTicket === ticket ? 'listed'
          : this.options.hostStep5Status ? await this.options.hostStep5Status(ticket) ?? 'listed' : 'account-catalog-missing';
        account = this.options.selectHostAccount?.(ticket) ? { ...account, step5Catalog } : undefined;
      }
      const accountMatches = selected?.account?.channel === 'service'
        ? !!choices?.some(c => c.selector === selected.models['model.text'] && serviceBinding(c.selector).id === selected.account?.id)
        : Boolean(account && selected?.account && this.options.selectHostAccount?.(account.ticket)?.id === selected.account.id);
      return { ref: input.ref, revision: revision(), consumer: binding.declaration.consumer.server,
        ...(choices && { textChoices: choices.map(c => ({ ...publicTextOption(c), label: c.label })) }),
        ...(binding.declaration.routing && { routing: binding.declaration.routing }),
        ...('previousSelection' in binding && { previousSelection: binding.previousSelection }),
        capabilities: [...binding.declaration.capabilities],
        mode: selected?.mode === 'independent' || selected?.mode === 'paused' || selected?.mode === 'routed'
          ? selected.mode : source ? 'account' : null,
        account, source, legacyFollow, accountMatches,
        models: selected ? { ...selected.models } : {}, configurationCurrent: selected?.configurationCurrent ?? false,
        independent, independentError, runtime,
        ...(binding.declaration.independentTools ? { independentTools: true } : {}),
        ...(binding.declaration.independentCapabilities
          ? { supportedIndependentCapabilities: [...binding.declaration.independentCapabilities] } : {}),
        ...(selected?.independentCapabilities ? { independentCapabilities: [...selected.independentCapabilities] } : {}) };
      }, Boolean(save));
    });
  }
  private async updateExpected(input: PluginUpdateRequest) {
    const catalog = await this.readCatalog();
    const plugin = catalog.plugins.find(item => item.id === input.id && item.package?.ref === input.ref);
    if (!plugin || plugin.update?.status !== 'available' || plugin.update.ref !== input.candidate)
      throw new Error('capability:stale');
    const installed = (await this.library.reference(input.ref)).descriptor;
    const candidate = (await this.library.reference(input.candidate)).descriptor;
    if (!installed.source || !installed.marketplace || !installed.instance) throw new Error('capability:stale');
    const revision = basename(resolve(candidate.root, '../..'));
    const community = catalog.marketplaces.some(item => item.kind === 'git'
      && /^[a-f0-9]{40}$/.test(revision) && installed.source === candidate.source
      && resolve(this.options.root, 'marketplaces', '.dfsc', item.name, installed.source!, revision, 'plugins', installed.id) === resolve(candidate.root)
      && /^https:\/\/github\.com\/7oMB2006\/dfsc-community-plugins(?:\.git)?\/?$/iu.test(item.origin ?? ''));
    return { installed, candidate, community, version: plugin.update.version!,
      expected: { name: installed.name, marketplace: installed.marketplace,
        expectedSource: installed.source, expectedInstance: installed.instance,
        expectedOldFingerprint: installed.fingerprint, expectedFingerprint: candidate.fingerprint,
        expectedVersion: plugin.update.version!, expectedOldVersion: plugin.version! } };
  }
  private async updateSelection(update: Awaited<ReturnType<CapabilityService['updateExpected']>>) {
    const { installed, candidate, community, version, expected } = update;
    if (!community || !semver.gt(version, expected.expectedOldVersion)) return {};
    const permissions = await verifiedPermissionUpdate(installed, candidate).catch(() => undefined);
    if (permissions?.retainSelection) {
      const descriptor = { ...installed, ref: '' };
      const prior = await this.hostBindings.current(descriptor).catch(() => undefined);
      if (prior && 'mode' in prior && prior.configurationCurrent && (prior.mode === 'follow' || prior.mode === 'routed'))
        return { permissions, prior, descriptor: { ...descriptor, fingerprint: candidate.fingerprint } };
    }
    return { permissions };
  }
  preflightUpdate(input: PluginUpdateRequest): Promise<PluginUpdateCompatibility & {
    stamp: string; version: string; identity: string; scope: 'theme' | 'runtime'; frontendRunning?: true;
  }> {
    if (!input || Object.keys(input).some(key => !['id', 'ref', 'candidate'].includes(key))
      || ![input.id, input.ref, input.candidate].every(value => typeof value === 'string' && value.length <= 128))
      throw new Error('capability:invalid-input');
    input = { ...input };
    return this.enqueue(async () => {
      const update = await this.updateExpected(input);
      const { expected, version, installed, candidate } = update;
      const task = this.webuiServices.maintenanceTask(installed);
      const report = await this.request('plugin-update-preflight', { input: { action: 'plugin-update', ...input, ...expected } });
      const selection = report.status === 'compatible' ? await this.updateSelection(update) : undefined;
      if (selection) {
        const changes: PluginUpdateCompatibility['changes'] = report.changes;
        const added = selection.permissions?.added ?? await addedPluginCapabilities(installed, candidate).catch(() => []);
        for (const field of added) if (!changes.some(item => item.code === 'capability-added' && item.field === field))
          changes.push({ code: 'capability-added', field });
        const setup = changes.find(item => item.code === 'host-reconfigure');
        if (setup && selection.prior) setup.code = 'host-retained';
      }
      const theme = await dataOnlyThemeFingerprint(installed.root, input.id) === installed.fingerprint
        && await dataOnlyThemeFingerprint(candidate.root, input.id) === candidate.fingerprint;
      return { ...report, version, identity: digest(JSON.stringify([expected, task, Boolean(selection?.permissions), selection?.prior?.revision])), scope: theme ? 'theme' : 'runtime',
        ...(task && { frontendRunning: true as const }) };
    });
  }
  private async removalExpected(input: PluginRemovalRequest) {
    if (await optionalFile(this.options.root, 'desktop-plugins/update-transaction.json', 65536) !== undefined)
      throw new Error('capability:update-recovery-required');
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !['id', 'ref'].includes(key))
      || typeof input.id !== 'string' || !input.id || input.id.length > 128
      || typeof input.ref !== 'string') throw new Error('capability:invalid-input');
    return this.withTarget(input.ref, false, async ({ plugin, descriptor }) => {
      if (descriptor.kind !== 'installed' || descriptor.id !== input.id) throw new Error('capability:stale');
      if (descriptor.id === 'agent-team' && (descriptor.provenance !== 'recorded'
        || isAgentTeamOriginalReceipt(descriptor.id, descriptor.fingerprint)))
        throw new Error('capability:plugin-state-preservation-required');
      const frontendRunning = this.webuiServices.maintenanceTask(descriptor) ? true as const : undefined;
      // A failed removal can leave an intact package with a revoked, removing receipt.
      const retry = descriptor.provenance === 'unknown' && (await readReceipts(this.options.root)).installations.find(item =>
        item.state === 'removing' && item.folder === descriptor.name && item.id === descriptor.id && item.fingerprint === descriptor.fingerprint);
      const instance = descriptor.instance || (retry ? retry.instance : undefined);
      const expected = { expectedFingerprint: descriptor.fingerprint, ...(instance ? { expectedInstance: instance } : {}) };
      const identity = digest(JSON.stringify([descriptor.root, descriptor.id, descriptor.name,
        instance, descriptor.source, descriptor.marketplace, descriptor.fingerprint]));
      return { status: 'compatible' as const, changes: [], stamp: identity, identity, frontendRunning, descriptor, retry: Boolean(retry),
        ...(instance && descriptor.provenance === 'recorded' && this.options.clearPluginStorage
          && { canClearStorage: true as const }),
        version: plugin.version || 'unknown',
        scope: await dataOnlyThemeFingerprint(descriptor.root, input.id) === descriptor.fingerprint
          ? 'theme' as const : 'runtime' as const, expected };
    });
  }
  preflightRemoval(input: PluginRemovalRequest) {
    const frozen = structuredClone(input);
    return this.enqueue(() => this.removalExpected(frozen));
  }
  reloadTarget(input: { id: string; ref: string }) {
    return this.enqueue(() => this.withTarget(input.ref, true, async ({ catalog, plugin, descriptor, scope }) => {
      if (descriptor.kind !== 'installed' || descriptor.id !== input.id || descriptor.provenance !== 'recorded')
        throw new Error('capability:stale');
      const services = catalog.mcp.filter(server => server.source === 'plugin' && server.pluginId === input.id);
      if (!services.length) throw new Error('capability:reload-unsupported');
      const configuration = plugin.package?.configurationAvailable
        ? (await this.configurations.read(descriptor, scope)).revision : undefined;
      const binding = plugin.package?.hostSettingsAvailable
        ? await this.hostBindings.current(descriptor, scope) : undefined;
      return { name: plugin.name, root: descriptor.root, services: services.map(item => item.name),
        stamp: digest(JSON.stringify([descriptor.root, descriptor.id, descriptor.instance, descriptor.fingerprint,
          services, configuration, binding, await optionalFile(this.options.root, 'config.toml', 1024 * 1024)])) };
    }));
  }
  remove(input: PluginRemovalRequest, guard: CapabilityGuard, checked: { stamp: string; identity: string; frontendRunning?: true; clearStorage?: true },
    frontendProgress?: RemovalFrontendProgress) {
    return this.mutate({ action: 'plugin-remove', id: input.id }, guard, { ...checked, removal: { ...input }, frontendProgress });
  }
  mutate(input: CapabilityMutation, guard?: CapabilityGuard,
    checked?: { stamp: string; identity: string; removal?: PluginRemovalRequest; frontendRunning?: true;
      frontendProgress?: RemovalFrontendProgress; clearStorage?: true }): Promise<CapabilityResult> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('capability:invalid-input');
    const request = JSON.stringify(input);
    // A 128 KiB UTF-8 document can expand to six JSON characters per byte.
    const limit = ['skill-create', 'skill-save', 'skill-file-save'].includes(input.action) ? 6 * 128 * 1024 + 8 * 1024 : 150000;
    if (request.length > limit) throw new Error('capability:invalid-input');
    // Freeze caller-owned input before the operation waits in the serial queue.
    input = JSON.parse(request);
    return this.enqueue(async () => {
      this.assertHealthy();
      if ((input.action === 'plugin-update' || input.action === 'plugin-remove') && !checked?.frontendRunning)
        this.webuiServices.assertUnused(input.id);
      capabilityPolicy(input.action);
      let expected: Record<string, string> | undefined;
      let themeId: string | undefined;
      let removal: Awaited<ReturnType<CapabilityService['removalExpected']>> | undefined;
      let updatingService: Awaited<ReturnType<CapabilityService['updateExpected']>>['installed'] | undefined;
      let permissions: PermissionUpdate | undefined;
      let restoreSelection: (() => Promise<void>) | undefined;
      const fingerprint = await this.themeRemovalFingerprint(input);
      const installation = await this.installExpected(input);
      if (fingerprint && input.action === 'plugin-remove') {
        expected = { expectedFingerprint: fingerprint }; themeId = input.id;
      }
      if (installation) {
        const { themeId: id, ...proof } = installation;
        expected = proof; themeId = id;
      }
      if (input.action === 'plugin-update') {
        const update = await this.updateExpected(input);
        if (!checked && update.expected.expectedOldVersion === update.version) throw new Error('capability:operation-denied');
        const { installed, candidate } = update;
        // A restarted service is a different process, even for the same installed version.
        const task = this.webuiServices.maintenanceTask(installed);
        if (checked && Boolean(task) !== Boolean(checked.frontendRunning)) throw new Error('capability:stale');
        if (task && checked?.frontendRunning) updatingService = installed;
        expected = { ...update.expected, ...(checked ? { expectedConfiguration: checked.stamp } : {}) };
        if (checked) {
          const selection = await this.updateSelection(update);
          permissions = selection.permissions;
          const { prior, descriptor } = selection;
          if (digest(JSON.stringify([update.expected, task, Boolean(permissions), prior?.revision])) !== checked.identity)
            throw new Error('capability:stale');
          if (prior && descriptor) restoreSelection = async () => {
            const routed = prior.mode === 'routed';
            const configuration = routed ? await this.configurations.read(descriptor) : undefined;
            await this.hostBindings.select(descriptor, { revision: 'unconfigured', mode: prior.mode,
              models: prior.models, account: prior.account, ...(routed && {
                independentCapabilities: prior.independentCapabilities, configurationRevision: configuration!.revision }) });
          };
        }
        if (await dataOnlyThemeFingerprint(installed.root, input.id) === installed.fingerprint
          && await dataOnlyThemeFingerprint(candidate.root, input.id) === candidate.fingerprint)
          themeId = input.id;
      }
      if (input.action === 'plugin-remove' && checked?.removal) {
        removal = await this.removalExpected(checked.removal);
        if (checked.clearStorage && !removal.canClearStorage) throw new Error('capability:operation-denied');
        if (checked.removal.id !== input.id || removal.identity !== checked.identity || removal.stamp !== checked.stamp)
          throw new Error('capability:stale');
        expected = removal.expected;
        themeId = removal.scope === 'theme' ? input.id : undefined;
      }
      const policy = Object.freeze({ ...capabilityPolicy(input.action, themeId),
        ...(installation && !themeId ? { scope: 'next-start' as const } : {}),
        ...(['plugin-remove', 'plugin-update'].includes(input.action) && 'id' in input ? { pluginId: input.id } : {}) });
      const recheck = checked?.removal && input.action === 'plugin-remove' ? async () => {
        const current = await this.removalExpected(checked.removal!);
        if (current.identity !== checked.identity || current.stamp !== checked.stamp) throw new Error('capability:stale');
      } : checked && input.action === 'plugin-update' ? async () => {
        const report = await this.request('plugin-update-preflight', { input: { ...input, ...expected } });
        if (report.status !== 'compatible' || report.stamp !== checked.stamp) throw new Error('capability:stale-configuration');
      } : undefined;
      const release = await guard?.(policy, recheck);
      let desktopInvalidated = false;
      let hookInstallationsChanged = false;
      let finishUpdate: ((committed: boolean) => Promise<void>) | void = undefined;
      try {
        // Recovery is a different operation, guarded by the actual journal owner.
        // Neither a mutation nor a follow-up catalog read may perform it implicitly.
        if (await optionalFile(this.options.root, 'desktop-plugins/update-transaction.json', 65536) !== undefined)
          throw new Error('capability:update-recovery-required');
        if (input.action === 'plugin-install' && input.ref) {
          const { descriptor } = await this.library.reference(input.ref);
          if (descriptor.kind !== 'available' || descriptor.name !== input.name || descriptor.marketplace !== input.marketplace || !descriptor.source)
            throw new Error('capability:stale');
          if (expected && (expected.expectedFingerprint !== descriptor.fingerprint || expected.expectedSource !== descriptor.source))
            throw new Error('capability:stale');
          expected ??= { expectedFingerprint: descriptor.fingerprint, expectedSource: descriptor.source };
        }
        await this.initializeStorage();
        const serviceOwner = removal?.descriptor ?? updatingService;
        if (serviceOwner && checked?.frontendRunning) {
          await this.webuiServices.stopForMaintenance(serviceOwner);
          checked.frontendProgress?.('stopped');
          await recheck?.();
        }
        if (input.action.startsWith('marketplace-') || ['plugin-install', 'plugin-remove', 'plugin-update', 'plugin-check-updates'].includes(input.action)) {
          if (input.action !== 'marketplace-local' || input.mode !== 'reload') this.library.invalidate();
          this.desktopRevision++;
          desktopInvalidated = true;
        }
        if (policy.scope === 'runtime') this.options.beforePluginMutation?.(expected?.expectedInstance);
        if (input.action === 'plugin-install' || input.action === 'plugin-remove' || input.action === 'plugin-update') {
          hookInstallationsChanged = true;
          if (input.action !== 'plugin-install') {
            this.invalidateHookInstallations(input.id);
            finishUpdate = await this.options.beforeFrontendReplacement?.(input.id,
              input.action === 'plugin-update' ? { permissions } : undefined);
          }
        }
        checked?.frontendProgress?.('writing');
        try {
          const result: CapabilityResult = await this.request('mutate', { input: { ...input, ...expected, preserveRuntime: policy.scope !== 'runtime' } },
            policy.scope === 'runtime');
          if (finishUpdate) {
            const finish = finishUpdate;
            finishUpdate = undefined;
            try { await finish(true); }
            catch { return { ...result, warnings: ['capability:plugin-permissions-unavailable', ...result.warnings] }; }
            try { await restoreSelection?.(); }
            catch { return { ...result, warnings: ['capability:plugin-selection-unavailable', ...result.warnings] }; }
          }
          if (removal && checked?.clearStorage) {
            // Package removal has committed. A cleanup error must not turn it into an uncertain uninstall.
            try {
              const instance = removal.expected.expectedInstance!;
              this.webuiServices.assertUnused(removal.descriptor.id);
              if ((await readReceipts(this.options.root)).installations.some(item => item.instance === instance))
                throw new Error('capability:stale');
              await this.options.clearPluginStorage!(removal.descriptor.id, instance);
            } catch { return { ...result, warnings: ['capability:plugin-storage-incomplete', ...result.warnings] }; }
          }
          return result;
        } catch (error) {
          if (removal && (checked?.frontendRunning || removal.retry) && await this.removalIntact(removal))
            checked?.frontendProgress?.('intact');
          throw error;
        }
      } finally {
        if (desktopInvalidated) this.desktopRevision++;
        try { await finishUpdate?.(false); }
        finally {
          try { release?.(); }
          finally { if (hookInstallationsChanged) this.options.afterHookPluginChange?.(); }
        }
      }
    });
  }
  private async removalIntact({ descriptor, expected }: Awaited<ReturnType<CapabilityService['removalExpected']>>) {
    if (!expected.expectedInstance || !this.available || !this.runtimeAvailable) return false;
    try {
      const matches = (await scanInstalled(this.options.root)).filter(item => item.id === descriptor.id);
      if (matches.length !== 1 || matches[0].folder !== descriptor.name
        || await packageFingerprint(descriptor.root) !== expected.expectedFingerprint) return false;
      const receipt = (await readReceipts(this.options.root)).installations.find(item => item.folder === descriptor.name);
      return receipt?.instance === expected.expectedInstance && receipt.id === descriptor.id
        && receipt.fingerprint === expected.expectedFingerprint && ['installed', 'removing'].includes(receipt.state);
    } catch { return false; }
  }
  importSkill(path: string): Promise<CapabilityResult> { return this.enqueue(async () => {
    await this.initializeStorage();
    this.options.beforePluginMutation?.();
    return this.request('import', { path }, true);
  }); }
  scanSkillMigration(path: string | string[]): Promise<SkillMigrationScan> { return this.enqueue(async () => {
    this.migration.clear();
    const raw = await this.request('skill-migration-scan', { path }) as {
      candidates: (Omit<SkillMigrationCandidate, 'id'> & { directory: string })[]; skipped: number; unreadableRoots?: number;
    };
    return { skipped: raw.skipped, unreadableRoots: raw.unreadableRoots, candidates: raw.candidates.map(({ directory, ...candidate }) => {
      const id = randomUUID();
      this.migration.set(id, { directory, expires: Date.now() + 30 * 60_000 });
      return { ...candidate, id };
    }) };
  }); }
  private skillMigrationEntry(id: unknown) {
    const entry = typeof id === 'string' ? this.migration.get(id) : undefined;
    if (!entry || entry.expires <= Date.now()) throw new Error('capability:stale');
    return entry;
  }
  previewSkillMigration(id: unknown): Promise<SkillMigrationPreview> { return this.enqueue(async () => {
    const entry = this.skillMigrationEntry(id);
    const reviewed = await this.request('skill-migration-preview', { path: entry.directory }) as SkillMigrationPreview;
    // Keep just the capability metadata in main, not a second copy of the source text.
    entry.reviewed = { ...reviewed, document: '' };
    return reviewed;
  }); }
  fileSkillMigration(id: unknown, fingerprint: unknown, file: unknown): Promise<string | null> { return this.enqueue(async () => {
    const entry = this.skillMigrationEntry(id);
    if (!entry.reviewed || fingerprint !== entry.reviewed.fingerprint || !entry.reviewed.files.some(item => item.path === file))
      throw new Error('capability:stale');
    return this.request('skill-migration-file', { path: entry.directory, fingerprint, file });
  }); }
  applySkillMigration(input: unknown): Promise<SkillMigrationResult[]> { return this.enqueue(async () => {
    if (!Array.isArray(input) || !input.length || input.length > 50) throw new Error('capability:invalid-input');
    const ids = new Set<string>();
    const items = input.map((item: SkillMigrationSelection) => {
      if (!item || typeof item.id !== 'string' || ids.has(item.id) || typeof item.name !== 'string'
        || item.name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(item.name)) throw new Error('capability:invalid-input');
      const entry = this.skillMigrationEntry(item.id);
      if (!entry.reviewed || item.fingerprint !== entry.reviewed.fingerprint) throw new Error('capability:stale');
      ids.add(item.id);
      return { id: item.id, name: item.name, fingerprint: item.fingerprint, directory: entry.directory };
    });
    await this.initializeStorage();
    this.options.beforePluginMutation?.();
    return this.request('skill-migration-apply', { items }, true);
  }); }
  async stop() {
    await this.closeWebui();
    await Promise.all([...this.workers].map(async worker => {
      try { await worker.stopManagement(); }
      catch (error) {
        // Shutdown needs confirmed exit, not write-safety proof; quarantine stays intact.
        if (!(error instanceof RpcManagementStopError) || !error.exitConfirmed) throw error;
      }
      this.workers.delete(worker);
    }));
    this.desktopUnavailable = false;
  }
}
