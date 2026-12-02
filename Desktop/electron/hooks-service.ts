import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { digest, optionalFile, writePrivateData } from './plugin-files.mjs';
import { hookActionParts, parseHookFile, parseHookRule } from './hooks-schema.mjs';
import {
  hookCategories, hookOutcomes, hookPhases, type HookActionOption, type HookEnable, type HookEvent, type HookInstallation,
  type HookNotificationResult, type HookPhase, type HookPluginEnable, type HookPluginSettings, type HookProgress,
  type HookProgressRow, type HookProject, type HookProjectPreview, type HookReceipt, type HookRule, type HookRuleView,
  type HookSettings, type HookSource, type HookUserSave, type HookView,
} from '../src/hooks-contract';

const configFile = 'desktop-plugins/hooks/rules.json';
const historyFile = 'desktop-plugins/hooks/history.json';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const hash = /^[a-f0-9]{64}$/u;
const ruleId = /^[a-z][a-z0-9_-]{0,63}$/u;
const packageId = /^[a-z][a-z0-9_-]{0,127}$/u;
const sources = new Set<HookSource>(['user', 'project', 'plugin']);
const outcomes = new Set<string>(hookOutcomes);
const notifyResults = new Set<HookNotificationResult>(['requested', 'suppressed', 'unsupported', 'failed', 'deduplicated']);
const historyAge = 7 * 24 * 60 * 60 * 1000;
const viewAge = 10 * 60 * 1000;
const actionDeadline = 2_000;
const maxRules = 256;
const maxToolCalls = 256;

type Target = Pick<HookInstallation, 'id' | 'instance' | 'fingerprint'>;
type StoredRule = Omit<HookRuleView, 'available' | 'approvalRevision'> & { target?: Target };
interface Store { schemaVersion: 1; rules: StoredRule[] }
interface History { schemaVersion: 1; records: HookReceipt[] }
interface ToolState {
  ref: string;
  category: HookProgressRow['category'];
  phase: HookPhase;
  lastUpdate: number;
}
interface Stream {
  projectRef: string;
  sessionId: string;
  sessionRef: string;
  runRef: string;
  seq: number;
  tools: Map<string, ToolState>;
  completed: boolean;
  partial: boolean;
}
interface Job { event: HookEvent; stream: Stream; sessionId: string; runId: string; current(): boolean; at: number }
interface ViewState { target: Target; rows: Map<string, HookProgressRow>; partial: boolean }
export type HookInput = { type: 'task.completed' }
  | ({ type: 'tool.progress'; callId: string } & Pick<HookProgressRow, 'category' | 'phase' | 'outcome'>);
export interface HookNotificationContext { sessionId: string; runId: string; isCurrent(): boolean }
interface Options {
  root: string;
  projects(): Promise<HookProject[]>;
  projectTrusted?(ref: string): Promise<boolean>;
  plugins(instances?: readonly string[]): Promise<HookInstallation[]>;
  notify(context: HookNotificationContext): HookNotificationResult;
}

function fail(code: string): never { throw new Error(`hooks:${code}`); }
function rowObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype);
}
function reference(value: unknown): value is string {
  return typeof value === 'string' && (hash.test(value) || uuid.test(value));
}
function hasId(value: unknown, expression: RegExp): value is string {
  return typeof value === 'string' && expression.test(value);
}
function targetOf(plugin: HookInstallation): Target {
  return { id: plugin.id, instance: plugin.instance, fingerprint: plugin.fingerprint };
}
function sameTarget(a: Target | undefined, b: Target) {
  return a?.id === b.id && a.instance === b.instance && a.fingerprint === b.fingerprint;
}
function keyFor(source: HookSource, projectRef: string, rule: HookRule, target?: Target) {
  return digest(JSON.stringify([source, projectRef, rule.id, source === 'plugin' ? target?.instance : undefined]));
}
function pluginRevision(projectRef: string, rule: HookRule, target: Target) {
  return digest(JSON.stringify([projectRef, rule, target.id, target.instance, target.fingerprint]));
}
function actionApproval(target: Target) { return digest(JSON.stringify([target.id, target.instance, target.fingerprint])); }
function viewKey(instance: string, projectRef: string) { return `${instance}/${projectRef}`; }
function targetFrom(value: unknown): Target {
  if (!rowObject(value) || !hasId(value.id, packageId) || !hasId(value.instance, uuid) || !hasId(value.fingerprint, hash))
    fail('invalid-store');
  return { id: value.id, instance: value.instance, fingerprint: value.fingerprint };
}

function parseStore(value: unknown): Store {
  if (!rowObject(value) || value.schemaVersion !== 1 || !Array.isArray(value.rules) || value.rules.length > maxRules)
    fail('invalid-store');
  const rules = value.rules.map((row: unknown): StoredRule => {
    if (!rowObject(row) || !sources.has(row.source as HookSource) || !reference(row.projectRef)
      || !reference(row.revision) || typeof row.enabled !== 'boolean') fail('invalid-store');
    const source = row.source as HookSource;
    const rule = parseHookRule(row.rule);
    const target = row.target === undefined ? undefined : targetFrom(row.target);
    const action = hookActionParts(rule.action.id);
    if (target && target.id !== action?.pluginId || action && row.enabled && !target
      || source === 'plugin' && (!target || row.revision !== pluginRevision(row.projectRef, rule, target))) fail('invalid-store');
    const key = keyFor(source, row.projectRef, rule, target);
    if (row.key !== key) fail('invalid-store');
    return { key, source, projectRef: row.projectRef, revision: row.revision, enabled: row.enabled, rule, ...(target && { target }) };
  });
  if (new Set(rules.map(row => row.key)).size !== rules.length) fail('invalid-store');
  return { schemaVersion: 1, rules };
}

function parseHistory(value: unknown): History {
  if (!rowObject(value) || value.schemaVersion !== 1 || !Array.isArray(value.records) || value.records.length > 500)
    fail('invalid-history');
  const records = value.records.flatMap((row: unknown): HookReceipt[] => {
    if (!rowObject(row)) return [];
    const { at, eventId, event, projectRef, ruleId: id, revision, actionId, status, durationMs } = row;
    const source = row.source as HookSource;
    if (!Number.isSafeInteger(at) || !hasId(eventId, uuid) || !reference(projectRef) || !hasId(id, ruleId)
      || !reference(revision) || !sources.has(source) || !Number.isSafeInteger(durationMs)
      || !((durationMs as number) >= 0 && (durationMs as number) <= actionDeadline)
      || !(status === 'updated' || status === 'expired' || notifyResults.has(status as HookNotificationResult))) return [];
    if (event !== 'task.completed' && event !== 'tool.progress') return [];
    if (event === 'task.completed' ? actionId !== 'local.notify' : !hookActionParts(actionId)) return [];
    return [{
      at: at as number, eventId, event, projectRef, ruleId: id, revision, source,
      actionId: actionId as HookReceipt['actionId'], status: status as HookReceipt['status'], durationMs: durationMs as number,
    }];
  });
  return { schemaVersion: 1, records };
}

function actionTarget(rule: HookRule, plugins: HookInstallation[]) {
  const action = hookActionParts(rule.action.id);
  if (!action) return undefined;
  const matches = plugins.filter(plugin => plugin.id === action.pluginId);
  if (matches.length !== 1) return undefined;
  return matches[0].file.actions?.some(item => item.id === action.actionId) ? matches[0] : undefined;
}

function canRun(rule: StoredRule, plugins: HookInstallation[]) {
  if (!rule.enabled) return false;
  if (rule.rule.on === 'task.completed') return true;
  const plugin = actionTarget(rule.rule, plugins);
  if (!plugin || !sameTarget(rule.target, plugin)) return false;
  return rule.source !== 'plugin' || plugin.file.rules.some(item =>
    item.id === rule.rule.id && rule.revision === pluginRevision(rule.projectRef, item, plugin));
}

function rowView(row: StoredRule, plugins: HookInstallation[], trusted: boolean): HookRuleView {
  const { key, source, projectRef, rule, revision } = row;
  const target = actionTarget(rule, plugins);
  return {
    key, source, projectRef, rule, revision,
    ...(source !== 'plugin' && target && { approvalRevision: actionApproval(target) }),
    available: trusted && (rule.on === 'task.completed' || Boolean(target)),
    enabled: trusted && canRun(row, plugins),
  };
}

function optionsFor(plugins: HookInstallation[]): HookActionOption[] {
  return plugins.flatMap(plugin => plugins.filter(item => item.id === plugin.id).length === 1
    ? (plugin.file.actions ?? []).map(action => ({
      id: `plugin:${plugin.id}/${action.id}`, label: `${plugin.name ?? plugin.id} · ${action.id}`,
      pluginId: plugin.id, view: action.view,
    }))
    : []);
}

/** All input comes from the trusted host bridge; only whitelist projections enter view state and history. */
export class HooksService {
  private store?: Promise<Store>;
  private history?: Promise<History>;
  private readonly discovery = new Map<string, Promise<HookInstallation[]>>();
  private historyWritable = true;
  private writes: Promise<unknown> = Promise.resolve();
  private historyWrites: Promise<unknown> = Promise.resolve();
  private historyTimer?: NodeJS.Timeout;
  private inMutation = 0;
  private generation = 0;
  private closed = false;
  private running = false;
  private readonly completion: Job[] = [];
  private readonly progressJobs: Job[] = [];
  private readonly streams = new Map<string, Stream>();
  private readonly closedRuns = new Set<string>();
  private readonly views = new Map<string, ViewState>();
  private readonly invalidProjects = new Set<string>();
  private readonly changedPlugins = new Map<string, number>();

  constructor(private readonly options: Options) {}

  get epoch() { return this.generation; }

  private readStore() {
    return this.store ??= optionalFile(this.options.root, configFile, 1024 * 1024)
      .then((bytes): Store => bytes ? parseStore(JSON.parse(bytes.toString('utf8'))) : { schemaVersion: 1, rules: [] })
      .catch(() => fail('invalid-store'));
  }

  private readHistory() {
    return this.history ??= optionalFile(this.options.root, historyFile, 512 * 1024)
      .then((bytes): History => bytes ? parseHistory(JSON.parse(bytes.toString('utf8'))) : { schemaVersion: 1, records: [] })
      .catch((): History => {
        this.historyWritable = false;
        return { schemaVersion: 1, records: [] };
      });
  }

  private async trusted(ref: string) {
    return reference(ref) && !this.invalidProjects.has(ref) && (this.options.projectTrusted
      ? this.options.projectTrusted(ref)
      : (await this.options.projects()).some(project => project.ref === ref && project.trusted));
  }

  private verifiedPlugins(instances?: readonly string[]): Promise<HookInstallation[]> {
    const scope = instances && new Set(instances);
    const key = scope ? [...scope].sort().join(',') : '*';
    const pending = this.discovery.get(key);
    if (pending) return pending;
    const operation = this.options.plugins(instances).then(input => input.flatMap(plugin => {
      try {
        if (!reference(plugin.ref) || !hasId(plugin.id, packageId) || !hasId(plugin.instance, uuid)
          || !hasId(plugin.fingerprint, hash) || scope && !scope.has(plugin.instance)) return [];
        return [{ ...plugin, file: parseHookFile(plugin.file, plugin.id) }];
      } catch { return []; }
    })).then(plugins => {
      for (const [viewKey, view] of this.views) {
        if ((!scope || scope.has(view.target.instance)) && !plugins.some(plugin => sameTarget(view.target, plugin)))
          this.views.delete(viewKey);
      }
      return plugins;
    }).finally(() => { this.discovery.delete(key); });
    this.discovery.set(key, operation);
    return operation;
  }

  private async plugin(ref: string) {
    if (!reference(ref)) fail('invalid-input');
    const all = await this.verifiedPlugins([ref]);
    const matches = all.filter(plugin => plugin.ref === ref);
    if (matches.length !== 1 || all.filter(plugin => plugin.id === matches[0].id).length !== 1)
      fail('plugin-unavailable');
    return matches[0];
  }

  private pluginRow(plugin: HookInstallation, projectRef: string, rule: HookRule): StoredRule {
    const target = targetOf(plugin);
    return {
      key: keyFor('plugin', projectRef, rule, target), projectRef, source: 'plugin', rule, target,
      revision: pluginRevision(projectRef, rule, target), enabled: false,
    };
  }

  private async recent() {
    return (await this.readHistory()).records.filter(row => row.at > Date.now() - historyAge).slice().reverse();
  }

  async settings(): Promise<HookSettings> {
    const [store, projects, plugins, history] = await Promise.all([
      this.readStore(), this.options.projects(), this.verifiedPlugins().catch(() => []), this.recent(),
    ]);
    const trusted = new Set(projects.filter(project => project.trusted && !this.invalidProjects.has(project.ref)).map(project => project.ref));
    return {
      projects, rules: store.rules.filter(row => row.source !== 'plugin').map(row => rowView(row, plugins, trusted.has(row.projectRef))),
      actions: optionsFor(plugins), history,
    };
  }

  async pluginSettings(ref: string): Promise<HookPluginSettings> {
    const [plugin, store, projects, history] = await Promise.all([
      this.plugin(ref), this.readStore(), this.options.projects(), this.recent(),
    ]);
    const rules = projects.flatMap(project => {
      const trusted = project.trusted && !this.invalidProjects.has(project.ref);
      const declared = plugin.file.rules.map(rule => {
        const candidate = this.pluginRow(plugin, project.ref, rule);
        const saved = store.rules.find(row => row.key === candidate.key && row.revision === candidate.revision);
        return rowView(saved ?? candidate, [plugin], trusted);
      });
      const references = store.rules.filter(row => row.source !== 'plugin' && row.projectRef === project.ref
        && actionTarget(row.rule, [plugin])).map(row => rowView(row, [plugin], trusted));
      return [...declared, ...references];
    });
    const revisions = new Set(rules.filter(rule => rule.enabled).map(rule => rule.revision));
    return { ref, projects, rules, actions: optionsFor([plugin]), history: history.filter(row => revisions.has(row.revision)) };
  }

  private mutate(change: (current: StoredRule[]) => Promise<StoredRule[]>, clear?: (before: StoredRule[], after: StoredRule[]) => void) {
    if (this.closed) return Promise.reject(new Error('hooks:closed'));
    ++this.generation;
    ++this.inMutation;
    this.completion.length = 0;
    this.progressJobs.length = 0;
    const result = this.writes.then(async () => {
      const store = await this.readStore();
      const rules = await change(store.rules);
      if (rules === store.rules) return;
      if (rules.length > maxRules) fail('too-many-rules');
      clear?.(store.rules, rules);
      await writePrivateData(this.options.root, configFile, { schemaVersion: 1, rules });
      store.rules = rules;
    }).finally(() => { --this.inMutation; });
    this.writes = result.catch(() => {});
    return result;
  }

  private clearRule(row?: StoredRule) {
    if (row?.target) this.views.delete(viewKey(row.target.instance, row.projectRef));
  }

  async saveUser(input: HookUserSave): Promise<HookSettings> {
    if (!rowObject(input) || !reference(input.projectRef) || input.revision !== undefined && !reference(input.revision)) fail('invalid-input');
    const { projectRef, revision } = input;
    const rule = parseHookRule(input.rule);
    const key = keyFor('user', projectRef, rule);
    await this.mutate(async rows => {
      if (!await this.trusted(projectRef)) fail('project-unavailable');
      const prior = rows.find(row => row.key === key);
      if (prior?.revision !== revision) fail('stale');
      if (prior && JSON.stringify(prior.rule) === JSON.stringify(rule)) return rows;
      return [...rows.filter(row => row.key !== key),
        { key, projectRef, rule, source: 'user', revision: randomUUID(), enabled: false }];
    }, rows => this.clearRule(rows.find(row => row.key === key)));
    return this.settings();
  }

  async previewProject(projectRef: string, file: unknown): Promise<HookProjectPreview> {
    if (!await this.trusted(projectRef)) fail('project-unavailable');
    const parsed = parseHookFile(file);
    return { projectRef, revision: digest(JSON.stringify(parsed)), rules: parsed.rules };
  }

  async importProject(projectRef: string, file: unknown, revision: string): Promise<HookSettings> {
    const parsed = await this.previewProject(projectRef, file);
    if (revision !== parsed.revision) fail('stale');
    await this.mutate(async rows => {
      if (!await this.trusted(projectRef)) fail('project-unavailable');
      const prior = rows.filter(row => row.projectRef === projectRef && row.source === 'project');
      return [
        ...rows.filter(row => row.projectRef !== projectRef || row.source !== 'project'),
        ...parsed.rules.map((rule): StoredRule => {
          const key = keyFor('project', projectRef, rule);
          return prior.find(row => row.key === key && JSON.stringify(row.rule) === JSON.stringify(rule))
            ?? { key, projectRef, rule, source: 'project', revision: randomUUID(), enabled: false };
        }),
      ];
    }, (before, after) => {
      for (const prior of before) if (prior.source === 'project' && prior.projectRef === projectRef && !after.includes(prior))
        this.clearRule(prior);
    });
    return this.settings();
  }

  async setEnabled(input: HookEnable): Promise<HookSettings> {
    if (!rowObject(input) || !hasId(input.key, hash) || !reference(input.revision) || typeof input.enabled !== 'boolean')
      fail('invalid-input');
    if (input.approvalRevision !== undefined && !hasId(input.approvalRevision, hash)) fail('invalid-input');
    await this.mutate(async rows => {
      const prior = rows.find(row => row.key === input.key && row.source !== 'plugin');
      if (!prior || prior.revision !== input.revision) fail('stale');
      let target: Target | undefined;
      if (input.enabled) {
        if (!await this.trusted(prior.projectRef)) fail('project-unavailable');
        if (prior.rule.on === 'tool.progress') {
          const plugin = actionTarget(prior.rule, await this.verifiedPlugins());
          if (!plugin) fail('plugin-unavailable');
          if (input.approvalRevision !== actionApproval(plugin)) fail('stale');
          target = targetOf(plugin);
        }
      }
      if (prior.enabled === input.enabled && (!target || sameTarget(prior.target, target))) return rows;
      return rows.map(row => row === prior ? { ...row, enabled: input.enabled, target, revision: randomUUID() } : row);
    }, rows => this.clearRule(rows.find(row => row.key === input.key)));
    return this.settings();
  }

  async setPluginEnabled(input: HookPluginEnable): Promise<HookPluginSettings> {
    if (!rowObject(input) || !reference(input.ref) || !reference(input.projectRef) || !hasId(input.ruleId, ruleId)
      || !reference(input.revision) || typeof input.enabled !== 'boolean') fail('invalid-input');
    await this.mutate(async rows => {
      const plugin = await this.plugin(input.ref);
      const rule = plugin.file.rules.find(item => item.id === input.ruleId);
      if (!rule) fail('stale');
      const row = this.pluginRow(plugin, input.projectRef, rule);
      if (row.revision !== input.revision) fail('stale');
      if (input.enabled && !await this.trusted(input.projectRef)) fail('project-unavailable');
      const remaining = rows.filter(item => item.key !== row.key);
      return input.enabled ? [...remaining, { ...row, enabled: true }] : remaining;
    }, rows => {
      if (!input.enabled) this.clearRule(rows.find(row => row.source === 'plugin' && row.revision === input.revision));
    });
    return this.pluginSettings(input.ref);
  }

  async progress(ref: string, view: HookView, projectRef: string): Promise<HookProgress> {
    if (!reference(ref) || view !== 'progress' || !reference(projectRef)) fail('invalid-input');
    const empty = { rows: [], partial: false };
    const generation = this.generation;
    const [plugin, store, trusted] = await Promise.all([this.plugin(ref), this.readStore(), this.trusted(projectRef)]);
    const key = viewKey(plugin.instance, projectRef);
    const allowed = trusted && store.rules.some(row => row.projectRef === projectRef
      && row.rule.on === 'tool.progress' && canRun(row, [plugin]));
    if (generation !== this.generation || this.inMutation) return empty;
    if (!allowed) {
      this.views.delete(key);
      return empty;
    }
    const state = this.views.get(key);
    if (!state) return empty;
    const cutoff = Date.now() - viewAge;
    for (const [id, row] of state.rows) if (row.at < cutoff) state.rows.delete(id);
    if (!state.rows.size) this.views.delete(key);
    return { rows: [...state.rows.values()].reverse(), partial: state.partial };
  }

  /** Clear outstanding deliveries and views before a package transaction. */
  invalidatePlugin(pluginId?: string) {
    ++this.generation;
    this.completion.length = 0;
    this.progressJobs.length = 0;
    if (pluginId) this.changedPlugins.set(pluginId, this.generation);
    for (const [key, view] of this.views) if (!pluginId || view.target.id === pluginId) this.views.delete(key);
  }

  async refreshPlugins() {
    // Refresh can be used by the catalog reference resolver. Revoke stored
    // grants only for package IDs whose management transaction changed.
    const changed = new Map(this.changedPlugins);
    const plugins = await this.verifiedPlugins();
    if (!changed.size || this.closed) return;
    const outdated = (row: StoredRule) => row.enabled && row.target && changed.has(row.target.id)
      && changed.get(row.target.id) === this.changedPlugins.get(row.target.id) && !canRun(row, plugins);
    const { rules } = await this.readStore();
    if (rules.some(outdated)) await this.mutate(async rows => rows.flatMap(row => {
      if (!outdated(row)) return [row];
      return row.source === 'plugin' ? [] : [{ ...row, target: undefined, enabled: false, revision: randomUUID() }];
    }));
    for (const [id, generation] of changed) {
      if (this.changedPlugins.get(id) === generation) this.changedPlugins.delete(id);
    }
  }

  /** Revoke durable grants before moving or removing a registered project. */
  async forgetProject(projectRef: string) {
    if (!reference(projectRef)) return;
    this.invalidProjects.add(projectRef);
    for (const key of this.views.keys()) if (key.endsWith(`/${projectRef}`)) this.views.delete(key);
    try {
      await this.mutate(async rows => rows.some(row => row.projectRef === projectRef && row.enabled)
        ? rows.flatMap(row => {
          if (!row.enabled || row.projectRef !== projectRef) return [row];
          return row.source === 'plugin' ? [] : [{ ...row, enabled: false, target: undefined, revision: randomUUID() }];
        }) : rows);
      this.invalidProjects.delete(projectRef);
    } catch (error) {
      // A config this build cannot read never activates a grant. Keep the
      // original bytes and let the ordinary workspace mutation continue.
      if (error instanceof Error && error.message === 'hooks:invalid-store') return;
      // Keep this identity unavailable for the life of the process if writing the revocation failed.
      fail('revocation-failed');
    }
  }

  clearRun(projectRef: string, sessionId: string, runId: string) {
    const stream = this.streams.get(runId);
    if (stream && (stream.projectRef !== projectRef || stream.sessionId !== sessionId)) return;
    this.closedRuns.add(runId);
    if (this.closedRuns.size > 512) this.closedRuns.delete(this.closedRuns.values().next().value!);
    if (!stream) return;
    for (const state of this.views.values()) {
      for (const [key, row] of state.rows) if (row.runRef === stream.runRef) state.rows.delete(key);
    }
    this.streams.delete(runId);
  }

  publish(projectRef: string, sessionId: string, runId: string, input: HookInput, current = () => true) {
    if (this.closed || this.inMutation || !reference(projectRef) || this.invalidProjects.has(projectRef)
      || !sessionId || sessionId.length > 256 || !runId || runId.length > 256 || this.closedRuns.has(runId) || !current()) return;
    let stream = this.streams.get(runId);
    if (stream && (stream.projectRef !== projectRef || stream.sessionId !== sessionId || stream.completed)) return;
    if (!stream) {
      if (this.streams.size >= 128) this.streams.delete(this.streams.keys().next().value!);
      stream = { projectRef, sessionId, sessionRef: randomUUID(), runRef: randomUUID(), seq: 0,
        tools: new Map(), completed: false, partial: false };
      this.streams.set(runId, stream);
    }
    const at = Date.now();
    const envelope = {
      v: 1 as const, at, eventId: randomUUID(), projectRef, sessionRef: stream.sessionRef, runRef: stream.runRef, seq: ++stream.seq,
    };
    let event: HookEvent;
    if (input.type === 'task.completed') {
      stream.completed = true;
      event = { ...envelope, type: 'task.completed', payload: {} };
    } else {
      if (input.type !== 'tool.progress' || typeof input.callId !== 'string' || !input.callId || input.callId.length > 256
        || !hookCategories.includes(input.category) || !hookPhases.includes(input.phase)) return;
      let tool = stream.tools.get(input.callId);
      if (!tool) {
        if (stream.tools.size >= maxToolCalls) { stream.partial = true; return; }
        if (input.phase !== 'announced') stream.partial = true;
        tool = { ref: randomUUID(), category: input.category, phase: input.phase, lastUpdate: 0 };
        stream.tools.set(input.callId, tool);
      } else if (input.phase === 'announced' || tool.phase === 'ended') return;
      if (input.phase === 'updated') {
        if (at - tool.lastUpdate < 250) return;
        tool.lastUpdate = at;
      }
      tool.phase = input.phase;
      event = {
        ...envelope, type: 'tool.progress', payload: {
          toolRef: tool.ref, category: tool.category, phase: tool.phase,
          ...(tool.phase === 'ended' && { outcome: input.outcome && outcomes.has(input.outcome) ? input.outcome : 'unknown' }),
        },
      };
    }
    const generation = this.generation;
    const job: Job = { event, stream, sessionId, runId, at: performance.now(),
      current: () => !this.closed && this.generation === generation && this.streams.get(runId) === stream && current() };
    const pending = event.type === 'task.completed' ? this.completion : this.progressJobs;
    const capacity = 32;
    if (pending.length >= capacity) { stream.partial = true; return; }
    pending.push(job);
    if (this.running) return;
    this.running = true;
    // A side effect must never escape the accepted JSONL callback.
    queueMicrotask(() => { void this.drain(); });
  }

  private async drain() {
    try {
      let job: Job | undefined;
      while ((job = this.completion.shift() ?? this.progressJobs.shift())) {
        try { await this.dispatch(job); } catch { /* Invalid or expired inputs must not reach the runtime. */ }
      }
    } finally { this.running = false; }
  }

  private async dispatch(job: Job) {
    const { event } = job;
    if (!job.current()) return;
    const store = await this.readStore();
    const candidates = store.rules.filter(row => row.enabled && row.projectRef === event.projectRef
      && row.rule.on === event.type && (event.type !== 'tool.progress' || row.rule.on !== 'tool.progress'
        || (!row.rule.match.category || row.rule.match.category === event.payload.category)
          && (!row.rule.match.phase || row.rule.match.phase === event.payload.phase)));
    if (!candidates.length || !job.current()) return;
    let timer: NodeJS.Timeout | undefined;
    let expired = false;
    try {
      if (performance.now() - job.at >= actionDeadline) {
        for (const row of candidates) this.record(job, row, 'expired');
        return;
      }
      const instances = [...new Set(candidates.flatMap(row => row.target ? [row.target.instance] : []))];
      const validation = Promise.all([
        this.trusted(event.projectRef),
        instances.length ? this.verifiedPlugins(instances) : Promise.resolve([]),
      ]);
      const validated = await Promise.race([validation, new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), Math.max(0, actionDeadline - (performance.now() - job.at)));
      })]);
      expired = !validated || performance.now() - job.at > actionDeadline;
      if (!job.current()) return;
      if (expired) {
        for (const row of candidates) this.record(job, row, 'expired');
        return;
      }
      if (!validated?.[0]) return;
      let notified = false;
      for (const row of candidates) {
        if (!job.current() || !store.rules.includes(row)) return;
        if (event.type === 'task.completed') {
          const existing = notified;
          notified = true;
          let status: HookNotificationResult = 'deduplicated';
          if (!existing) {
            try {
              const result = this.options.notify({ sessionId: job.sessionId, runId: job.runId, isCurrent: job.current });
              status = notifyResults.has(result) ? result : 'failed';
            } catch { status = 'failed'; }
          }
          this.record(job, row, status);
        } else {
          const plugin = actionTarget(row.rule, validated[1]);
          if (!plugin || !canRun(row, validated[1])) {
            if (row.target) this.views.delete(viewKey(row.target.instance, event.projectRef));
            continue;
          }
          const key = viewKey(plugin.instance, event.projectRef);
          const state = this.views.get(key) ?? { target: targetOf(plugin), rows: new Map(), partial: false };
          const { toolRef, category, phase, outcome } = event.payload;
          state.rows.delete(toolRef);
          state.rows.set(toolRef, {
            at: event.at, sessionRef: event.sessionRef, runRef: event.runRef, toolRef, category, phase, ...(outcome && { outcome }),
          });
          if (state.rows.size > 32) state.rows.delete(state.rows.keys().next().value!);
          state.partial ||= job.stream.partial;
          this.views.set(key, state);
          if (this.views.size > 128) this.views.delete(this.views.keys().next().value!);
          this.record(job, row, 'updated');
        }
      }
    } finally { clearTimeout(timer); }
  }

  private record(job: Job, row: StoredRule, status: HookReceipt['status']) {
    const { at, eventId, type: event, projectRef } = job.event;
    const record: HookReceipt = {
      at, eventId, event, projectRef, source: row.source, ruleId: row.rule.id, revision: row.revision,
      actionId: row.rule.action.id, status, durationMs: Math.min(actionDeadline, Math.floor(performance.now() - job.at)),
    };
    // Record in order, then persist a bounded snapshot in batches.
    void this.readHistory().then(history => {
      history.records = [...history.records.filter(item => item.at > Date.now() - historyAge), record].slice(-500);
      if (this.historyTimer || !this.historyWritable) return;
      this.historyTimer = setTimeout(() => this.flushHistory(), 120);
      this.historyTimer.unref();
    });
  }

  private flushHistory() {
    clearTimeout(this.historyTimer);
    this.historyTimer = undefined;
    this.historyWrites = this.historyWrites.catch(() => {}).then(async () => {
      const { records } = await this.readHistory();
      await writePrivateData(this.options.root, historyFile, { schemaVersion: 1, records });
    }).catch(() => {});
    return this.historyWrites;
  }

  async dispose() {
    this.closed = true;
    this.invalidatePlugin();
    this.streams.clear();
    await this.writes;
    await this.history;
    if (this.historyTimer) await this.flushHistory();
    else await this.historyWrites;
  }
}
