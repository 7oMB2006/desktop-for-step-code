import type { TestContext } from 'node:test';
import { cp, mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PluginHostBroker } from '../../electron/plugin-host-broker';
import { PluginPermissions } from '../../electron/plugin-permissions';
import { StepPluginHostProvider, type ImageFailureDiagnostic } from '../../electron/plugin-host-step';
import { PluginHostBindingStore } from '../../electron/plugin-host-contract.mjs';
import { installationReceipt, packageFingerprint, writeReceipts } from '../../electron/plugin-files.mjs';
import type { SessionRuntime, SessionRuntimes } from '../../electron/session-runtimes';
import type { Capability, HostRouting } from '../../../examples/plugins/host-client/protocol.mjs';
import { pluginHostAccount, withPluginHostAccount } from '../../electron/plugin-host-account';
import { STEP_ASR_MODEL, STEP_TTS_MODEL } from '../../src/step-host-catalog';
import type { PluginHostModels } from '../../src/capabilities';

export const fixtureAccount = { id: '1'.repeat(64), channel: 'plan', region: 'cn' } as const;
export const fixtureAccountChoice = { channel: fixtureAccount.channel, region: fixtureAccount.region, ticket: 'fixture-choice' };
export const selectFixtureAccount = (ticket: unknown) => ticket === fixtureAccountChoice.ticket ? fixtureAccount : undefined;

export async function hostService(t: Pick<TestContext, 'after'>, options: {
  pluginId?: string; asrModel?: string;
  capabilities?: Capability[]; independentCapabilities?: Capability[]; model?: string;
  routing?: HostRouting;
  independentTools?: true;
  policies?: boolean; background?: () => boolean;
  profile?: string; configured?: boolean; settings?: boolean; request?: typeof fetch;
  recordImageFailure?: (details: ImageFailureDiagnostic) => void | Promise<void>;
  packageDirectory?: string;
  command?: string;
  serverWrapper?: string;
  budgets?: { lease?: number; queue?: number; confirmation?: number; provider?: number };
} = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-host-service-')));
  let broker: PluginHostBroker | undefined;
  t.after(async () => {
    try { await broker?.close(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });
  const directory = join(root, 'plugins', 'example');
  await mkdir(directory, { recursive: true });
  if (options.packageDirectory) await cp(options.packageDirectory, directory, { recursive: true });
  const manifest = { id: options.pluginId ?? 'dfsc-host-example', mcpServers: { example: { command: options.command ?? 'node',
    args: options.serverWrapper ? [options.serverWrapper, 'dist/server.mjs'] : ['dist/server.mjs'],
    ...(options.settings ? { env: { STEPFUN_API_KEY: 'DFSC_INDEPENDENT_PLUGIN' } } : {}) } } };
  await writeFile(join(directory, 'step.plugin.json'), JSON.stringify(manifest));
  await writeFile(join(directory, 'dfsc.host.json'), JSON.stringify({ schemaVersion: 1, hostApiVersion: 1,
    consumer: { kind: 'mcp-stdio', server: 'example' }, capabilities: options.capabilities ?? ['model.text'],
    independentCapabilities: options.independentCapabilities, independentTools: options.independentTools, routing: options.routing }));
  if (options.settings) await writeFile(join(directory, 'dfsc.settings.json'), JSON.stringify({
    schemaVersion: 1, consumer: { kind: 'json-file-v1', server: 'example' },
    groups: [{ id: 'connection', title: 'Connection', fields: [
      { id: 'key', label: 'Independent key', type: 'secret', required: true },
    ] }],
  }));
  const fingerprint = await packageFingerprint(directory);
  const receipt = installationReceipt({ name: 'example' }, { name: 'fixture', kind: 'local', path: root }, manifest, fingerprint);
  receipt.state = 'installed';
  await writeReceipts(root, { version: 1, installations: [receipt] });
  const descriptor = { root: directory, kind: 'installed', name: 'example', id: receipt.id,
    fingerprint, instance: receipt.instance, provenance: 'recorded', ref: 'fixture' };
  const state = { auth: withPluginHostAccount({ step: { type: 'oauth', access: 'fixture-main-private-key',
    profile: options.profile ?? 'step_plan', expires: Date.now() + 3600000 } }) as Record<string, any>,
    changing: false, transportAllowed: true, approved: true, confirmations: [] as string[],
    confirm: undefined as ((signal?: AbortSignal) => Promise<boolean>) | undefined };
  const worker = { id: randomUUID(), cwd: root, status: 'connected', state: { sessionId: randomUUID(),
    model: { provider: 'step', id: options.model ?? 'step-3.7-flash', input: ['text', 'image'] } },
    rpc: { request: async () => worker.state } } as unknown as SessionRuntime;
  const pool = { workers: new Map([[worker.id, worker]]), activeId: worker.id,
    confirm: async (_worker: SessionRuntime, _title: string, message: string, signal?: AbortSignal) => {
      state.confirmations.push(message);
      return state.confirm ? state.confirm(signal) : state.approved;
    } } as unknown as SessionRuntimes;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const provider = new StepPluginHostProvider(pool, () => state.auth, () => state.changing, async (url, init) => {
    calls.push({ url: String(url), init });
    return options.request ? options.request(url, init) : Response.json({ choices: [{ message: { content: 'host result' } }] });
  }, options.recordImageFailure);
  const store = new PluginHostBindingStore(root);
  const account = pluginHostAccount(state.auth)!.binding;
  const models: PluginHostModels = Object.fromEntries((options.capabilities ?? ['model.text']).map(id =>
    [id, id === 'model.asr' ? options.asrModel ?? STEP_ASR_MODEL : id === 'model.tts' ? STEP_TTS_MODEL : options.model ?? 'step-3.7-flash']));
  if (options.configured !== false) await store.select(descriptor, { revision: 'unconfigured', mode: 'follow', account, models });
  const policies = new PluginPermissions(root);
  if (options.policies) await policies.load();
  broker = new PluginHostBroker({ root, pool, provider, language: () => 'zh',
    policies: options.policies ? policies : undefined, background: options.background,
    validateConsumer: async () => state.transportAllowed, budgets: options.budgets });
  await broker.start();
  return { root, directory, descriptor, receipt, state, worker, pool, provider, store, broker, calls, account, models, policies };
}
