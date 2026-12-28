import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CapabilityService } from '../electron/capability-service';
import { bindingProjection, bindingProposal } from '../electron/plugin-binding-projection';
import { PluginHostBindingStore } from '../electron/plugin-host-contract.mjs';
import { hostService } from './fixtures/plugin-host-service';
import type { PluginHostSettingsInput } from '../src/capabilities';
import { withPluginHostAccount } from '../electron/plugin-host-account';
import { modelServicesSettings, saveModelServices } from '../electron/model-services';
import { textChoices } from '../electron/plugin-text-resources';

async function fixture(t: test.TestContext, settings = true, available = true,
  options: Pick<NonNullable<Parameters<typeof hostService>[1]>,
    'pluginId' | 'capabilities' | 'independentCapabilities' | 'independentTools' | 'profile' | 'request' | 'routing'> = {}) {
  const f = await hostService(t, { configured: false, settings, ...options });
  await f.broker.close();
  let invalidations = 0;
  const raw = { plugins: [{ id: f.descriptor.id, name: 'Example', mcpServers: ['example'], warnings: [],
    packageDescriptor: f.descriptor }], available: [], marketplaces: [], skills: [], warnings: [],
    mcp: [{ name: `${f.descriptor.id}__example`, source: 'plugin', pluginId: f.descriptor.id,
      transport: 'stdio', enabled: true, configurable: true }] };
  const service = new CapabilityService({ root: f.root, runtime: '', node: '',
    environment: () => ({}), hostAvailable: () => available, hostStatus: async (_descriptor, binding) =>
      ({ status: 'mode' in binding && binding.mode === 'paused' ? 'source-paused' : 'no-session' }),
    hostAccountChoice: () => f.provider.choice(), selectHostAccount: ticket => f.provider.select(ticket),
    textChoices: () => textChoices(f.state.auth),
    ...(options.request && { hostStep5Status: (ticket: string) => f.provider.step5Status(ticket) }),
    beforePluginMutation: () => { invalidations++; } });
  // Stub only the native catalog subprocess; receipts, files, projections and
  // the production management queue remain real.
  const internals = service as unknown as { request(type: string): Promise<unknown>; hostBindings: PluginHostBindingStore };
  internals.request = async type => { assert.ok(['catalog', 'target-catalog'].includes(type)); return raw; };
  const ref = (await service.catalog()).plugins[0].package!.ref;
  const save = (input: Omit<PluginHostSettingsInput, 'ref'>) => service.hostSettings({ ref }, { ref,
    ...(input.mode === 'account' ? { accountTicket: f.provider.choice()?.ticket } : {}), ...input });
  return { ...f, service, raw, ref, save, internals, invalidations: () => invalidations };
}
test('Catalyst SDK offers standard ASR 3 first but reopens with the saved model', async t => {
  const f = await fixture(t, false, true, { pluginId: 'catalyst', capabilities: ['model.asr', 'model.video'] });
  const read = () => f.service.hostSettings({ ref: f.ref }, undefined, true);
  const initial = await read();
  const asr = bindingProjection(initial, f.descriptor.id).capabilities.find(row => row.id === 'model.asr')!;
  assert.equal(asr.candidates[0], 'stepaudio-3-asr');
  assert.equal(asr.source, 'off');
  for (const model of [asr.candidates[0], 'stepaudio-2.5-asr']) {
    const state = await read();
    const proposal = bindingProposal(state, { mode: 'account', revision: bindingProjection(state, f.descriptor.id).revision,
      models: { 'model.asr': model, 'model.video': 'step-3.7-flash' } });
    await f.service.hostSettings({ ref: f.ref }, proposal, true);
    const saved = bindingProjection(await read(), f.descriptor.id);
    assert.equal(saved.capabilities.find(row => row.id === 'model.asr')?.model, model);
    assert.equal(saved.capabilities.find(row => row.id === 'model.video')?.model, 'step-3.7-flash');
  }
  assert.equal(f.calls.length, 0);
});
test('a different package cannot claim Catalyst ASR by proposing its model name', async t => {
  const f = await fixture(t, false, true, { capabilities: ['model.asr'] });
  const initial = await f.service.hostSettings({ ref: f.ref }, undefined, true);
  const asr = bindingProjection(initial, f.descriptor.id).capabilities[0];
  assert.ok(!asr.candidates.includes('stepaudio-3-asr'));
  await assert.rejects(f.save({ mode: 'account', revision: initial.revision, models: { 'model.asr': 'stepaudio-3-asr' } }),
    /invalid-configuration/);
  assert.equal(f.calls.length, 0);
});
test('SDK shared pool proposal saves without a Step ticket, reads back and rejects a stale pool revision', async t => {
  const f = await fixture(t, false, true, { routing: { version: 1, groups: [
    { id: 'text', required: ['model.text'], optional: [], sources: ['host'], sameAccount: true },
  ] } });
  const original = modelServicesSettings(f.state.auth);
  const ref = original.resources[0].ref;
  f.state.auth = saveModelServices(f.state.auth, { ...original, policy: { ...original.policy,
    decisionPool: { members: [ref], default: ref } } });
  const read = () => f.service.hostSettings({ ref: f.ref }, undefined, true);
  const state = await read();
  const projected = bindingProjection(state);
  const option = projected.capabilities[0].textChoices?.find(c => c.pool === 'decision' && c.selection === 'member');
  assert.ok(option);
  assert.ok(!JSON.stringify(projected).includes(original.resources[0].destination));
  const proposal = bindingProposal(state, { mode: 'account', revision: projected.revision,
    models: { 'model.text': option.selector } });
  assert.equal(proposal.accountTicket, undefined);
  await f.service.hostSettings({ ref: f.ref }, proposal, true);
  const saved = await read();
  assert.equal(saved.models['model.text'], option.selector);
  assert.equal(saved.accountMatches, true);
  assert.equal(saved.source?.channel, 'service');
  f.state.auth = saveModelServices(f.state.auth, { revision: 1, policy: original.policy });
  await assert.rejects(f.service.hostSettings({ ref: f.ref }, { ...proposal, revision: saved.revision }), /stale-configuration/);
  const after = await read();
  assert.equal(after.accountMatches, false);
  assert.equal(after.models['model.text'], option.selector);
  assert.throws(() => bindingProposal(after, { mode: 'account', revision: bindingProjection(after).revision,
    models: proposal.models }), /host-unavailable/);
  assert.equal(f.calls.length, 0);
});

test('SDK binding projections never query the catalog, reveal tickets or overwrite concurrent host edits', async t => {
  const f = await fixture(t, true, true, { request: async () => assert.fail('Unexpected catalog access') });
  const read = () => f.service.hostSettings({ ref: f.ref }, undefined, true);
  const state = await read();
  const projected = bindingProjection(state);
  assert.ok(state.account?.ticket);
  assert.ok(!JSON.stringify(projected).includes(state.account.ticket));
  assert.ok(!JSON.stringify(projected).includes(f.ref));
  const input = { mode: 'account', revision: projected.revision, models: { 'model.text': 'step-3.7-flash' } };
  for (const extra of [{ ref: 'other' }, { accountTicket: 'fake' }, { configuration: {} }, { action: 'allow' }])
    assert.throws(() => bindingProposal(state, { ...input, ...extra }));
  const proposal = bindingProposal(state, input);
  const save = () => f.service.hostSettings({ ref: f.ref }, proposal, true);
  await assert.rejects(f.service.hostSettings({ ref: f.ref }, proposal, true, () => false), /stale-configuration/);
  assert.equal(f.invalidations(), 0);
  const results = await Promise.allSettled([save(), save()]);
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected']);
  const next = await read();
  assert.throws(() => bindingProposal(next, input), /stale-configuration/);
  assert.equal(bindingProjection(next).capabilities[0].effective, false);
  assert.equal(f.calls.length, 0);
  assert.equal(f.invalidations(), 1);
});
test('settings discover and save exact step-5 only on a verified account route', async t => {
  let response = () => Response.json({ data: [{ id: 'step-5' }, { id: 'unadapted-model' }] });
  const f = await fixture(t, false, true, { request: async () => response() });
  const first = await f.service.hostSettings({ ref: f.ref });
  assert.equal(first.account?.step5Catalog, 'listed');
  const save = { revision: first.revision, mode: 'account' as const, models: { 'model.text': 'step-5' } };
  for (const [respond, reason] of [
    [() => Response.json({ data: [{ id: 'step-5-preview' }, { id: 'step/step-5' }] }), 'model-not-listed'],
    [() => new Response(null, { status: 403 }), 'account-catalog-denied'],
    [() => new Response(null, { status: 404 }), 'account-catalog-missing'],
    [() => new Response(null, { status: 503 }), 'account-catalog-failed'],
  ] as const) {
    response = respond;
    assert.equal((await f.service.hostSettings({ ref: f.ref })).account?.step5Catalog, reason);
    await assert.rejects(f.save(save), { message: `capability:${reason}` });
    assert.equal(f.invalidations(), 0);
  }
  response = () => {
    f.state.auth = withPluginHostAccount({ step: { ...f.state.auth.step, access: 'new-fixture-account' } });
    return Response.json({ data: [{ id: 'step-5' }] });
  };
  await assert.rejects(f.save(save), /stale-configuration/);
  response = () => Response.json({ data: [{ id: 'step-5' }] });
  const saved = await f.save(save);
  assert.deepEqual(saved.models, save.models);
  assert.deepEqual(saved.source, { channel: 'plan', region: 'cn' });
  assert.equal(saved.account?.step5Catalog, 'listed');
  assert.equal(f.invalidations(), 1);
  assert.ok(f.calls.every(({ url, init }) =>
    url === 'https://api.stepfun.com/step_plan/v1/models' && init?.method === 'GET'));
});

test('settings allow listed Step 5 on all four routes and retain Preview only on API', async t => {
  for (const profile of ['step_plan', 'step_plan_oversea', 'platform_cn', 'platform_oversea']) {
    const f = await fixture(t, false, true, { profile, capabilities: ['model.image', 'model.video'],
      request: async () => Response.json({ data: [{ id: 'step-5' }, { id: 'step-5-preview' }] }) });
    const first = await f.service.hostSettings({ ref: f.ref });
    assert.equal(first.account?.step5Catalog, 'listed');
    const selection = { revision: first.revision, mode: 'account' as const };
    const preview = { 'model.image': 'step-5-preview' };
    if (profile.startsWith('step_plan')) await assert.rejects(f.save({ ...selection, models: preview }), /invalid-configuration/);
    else selection.revision = (await f.save({ ...selection, models: preview })).revision;
    const models = { 'model.image': 'step-5', 'model.video': 'step-5' };
    assert.deepEqual((await f.save({ ...selection, models })).models, models);
  }
});

test('settings do not use account catalog to widen Step 5 audio capabilities', async t => {
  for (const [profile, capability, reason] of [
    ['step_plan', 'model.asr', 'model-not-adapted'],
    ['step_plan', 'model.tts', 'model-not-adapted'],
  ] as const) {
    const f = await fixture(t, false, true, { profile, capabilities: [capability],
      request: async () => { assert.fail('Unsupported selections must not query models'); } });
    assert.equal((await f.service.hostSettings({ ref: f.ref })).account?.step5Catalog, undefined);
    await assert.rejects(f.save({ revision: 'unconfigured', mode: 'account', models: { [capability]: 'step-5' } }),
      { message: `capability:${reason}` });
    assert.equal(f.calls.length + f.invalidations(), 0);
  }
});
test('independent tools retain their configuration with every model row unassigned', async t => {
  const f = await fixture(t, true, true, { independentTools: true });
  const first = await f.service.hostSettings({ ref: f.ref });
  assert.equal(first.independentTools, true);
  assert.equal(first.supportedIndependentCapabilities, undefined, 'Tools do not imply support for any model row');
  const selection = { revision: first.revision, mode: 'routed' as const, independentCapabilities: [],
    configuration: { ref: f.ref, revision: first.independent!.revision, values: {},
      secrets: { key: { action: 'replace' as const, value: 'fixture-tools-key' } } } };
  await assert.rejects(f.save({ ...selection, accountTicket: 'stale' }), /stale-configuration/);
  await assert.rejects(f.save({ ...selection, independentCapabilities: ['model.text'] }), /invalid-configuration/);
  await assert.rejects(f.save({ revision: first.revision, mode: 'independent',
    configuration: selection.configuration }), /invalid-configuration/);
  assert.equal(f.invalidations(), 0);
  const both = await f.save({ ...selection, accountTicket: first.account!.ticket });
  assert.deepEqual(both.source, { channel: 'plan', region: 'cn' });
  assert.deepEqual(both.independentCapabilities, []);
  assert.deepEqual(both.models, {});
  f.state.auth = {};
  const onlyTools = await f.save({ ...selection, revision: both.revision,
    configuration: { ...selection.configuration, revision: both.independent!.revision, secrets: { key: { action: 'keep' } } } });
  assert.equal(onlyTools.source, undefined);
  assert.equal(onlyTools.configurationCurrent, true);
  assert.equal(onlyTools.independent!.hasSecret.key, true);
  assert.doesNotMatch(JSON.stringify([both, onlyTools]), /fixture-tools-key/);
});
test('host settings expose only a safe projection and never select a mode or call a provider on read', async t => {
  const f = await fixture(t);
  const first = await f.service.hostSettings({ ref: f.ref });
  assert.equal(first.mode, null);
  assert.equal(first.revision, 'unconfigured');
  assert.equal(first.independent?.configured, false);
  assert.equal(first.runtime.status, 'no-session');
  assert.equal(f.invalidations(), 0);
  const saved = await f.save({ revision: first.revision, mode: 'account' });
  assert.equal(saved.mode, 'account');
  assert.equal(saved.configurationCurrent, true);
  assert.equal(saved.independent?.configured, false, 'Follow does not save placeholder keys');
  assert.equal(saved.runtime.status, 'restart-required');
  assert.equal(f.invalidations(), 1);
  assert.equal(f.calls.length, 0);
  const json = JSON.stringify([first, saved]);
  assert.doesNotMatch(json, /receipt|fingerprint|declarationHash|broker|token|launchId|fixture-main-private-key/);
  assert.ok(!json.includes(f.root) && !json.includes(f.receipt.instance));
});
test('mode writes share the management queue and stale concurrent saves cannot revoke or overwrite the winner', async t => {
  const f = await fixture(t, false);
  const result = await Promise.allSettled([
    f.save({ revision: 'unconfigured', mode: 'account' }),
    f.save({ revision: 'unconfigured', mode: 'account' }),
  ]);
  assert.equal(result.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(result.filter(item => item.status === 'rejected').length, 1);
  assert.equal(f.invalidations(), 1);
  const selected = await f.service.hostSettings({ ref: f.ref });
  assert.equal(selected.mode, 'account');
  assert.equal(selected.independent, undefined);
});
test('a stale account choice cannot bind a different account on the same billing channel', async t => {
  const f = await fixture(t);
  const first = await f.service.hostSettings({ ref: f.ref });
  f.state.auth = withPluginHostAccount({ step: { ...f.state.auth.step, access: 'replacement' } });
  await assert.rejects(f.save({ revision: first.revision, mode: 'account', accountTicket: first.account!.ticket }),
    /stale-configuration/);
  assert.equal(f.invalidations(), 0);
  assert.equal((await f.store.current(f.descriptor)).revision, 'unconfigured');
  assert.equal((await f.save({ revision: first.revision, mode: 'account' })).accountMatches, true);
});
test('pausing never accepts a renderer binding, retains saved models and cannot launch', async t => {
  const f = await fixture(t);
  const saved = await f.save({ revision: 'unconfigured', mode: 'account', models: { 'model.text': 'step-3.7-flash' } });
  const oldTicket = f.provider.choice()!.ticket;
  await assert.rejects(f.save({ revision: saved.revision, mode: 'paused', accountTicket: oldTicket }), /invalid-configuration/);
  assert.equal(f.invalidations(), 1, 'An invalid pause must not revoke a valid binding');

  f.state.auth = withPluginHostAccount({ step: { ...f.state.auth.step, access: 'replacement' } });
  const paused = await f.save({ revision: saved.revision, mode: 'paused' });
  assert.equal(paused.mode, 'paused');
  assert.equal(paused.runtime.status, 'source-paused');
  assert.equal(paused.configurationCurrent, false);
  assert.deepEqual(paused.models, saved.models);
  assert.equal(paused.accountMatches, false);
  assert.equal(f.invalidations(), 2);
  const binding = await f.store.current(f.descriptor);
  assert.ok('mode' in binding && binding.mode === 'paused' && !binding.configurationCurrent);
  const pointer = JSON.parse(await readFile(join(f.root, 'desktop-plugins/host/bindings', `${f.receipt.instance}.json`), 'utf8'));
  assert.equal(pointer.version, 3, 'An older reader must not restore the previous active mode');
  await assert.rejects(f.save({ revision: paused.revision, mode: 'account', accountTicket: oldTicket, models: paused.models }),
    /stale-configuration/);
  const resumed = await f.save({ revision: paused.revision, mode: 'account', models: paused.models });
  assert.equal(resumed.accountMatches, true);
  assert.deepEqual(resumed.models, saved.models);
  assert.equal(f.calls.length, 0);
});
test('independent mode commits a validated configuration and returns no stored secrets', async t => {
  const f = await fixture(t);
  const first = await f.service.hostSettings({ ref: f.ref });
  await assert.rejects(f.save({ revision: first.revision, mode: 'independent',
    configuration: { ref: f.ref, revision: 'unconfigured', values: {}, secrets: { key: { action: 'keep' } } } }), /invalid-configuration/);
  assert.equal((await f.service.hostSettings({ ref: f.ref })).mode, null);
  const saved = await f.save({ revision: first.revision, mode: 'independent',
    configuration: { ref: f.ref, revision: 'unconfigured', values: {}, secrets: { key: { action: 'replace', value: 'private-independent-key' } } } });
  assert.equal(saved.mode, 'independent');
  assert.equal(saved.configurationCurrent, true);
  assert.equal(saved.independent?.hasSecret.key, true);
  assert.doesNotMatch(JSON.stringify(saved), /private-independent-key|fixture-main-private-key/);
  const binding = await f.store.current(f.descriptor);
  assert.ok('mode' in binding);
  assert.equal(binding.configurationRevision, saved.independent?.revision);
  const followed = await f.save({ revision: saved.revision, mode: 'account' });
  assert.equal(followed.independent?.hasSecret.key, true, 'Switching source never deletes saved independent settings');
  assert.equal(f.calls.length, 0);
});
test('routed settings reject unsupported, overlapping and stale routes before any configuration write', async t => {
  const capabilities = ['model.text', 'model.asr'] as const;
  for (const optIn of [false, true]) {
    const f = await fixture(t, true, true, {
      capabilities: [...capabilities], independentCapabilities: optIn ? ['model.asr'] : undefined,
    });
    const first = await f.service.hostSettings({ ref: f.ref });
    assert.deepEqual(first.supportedIndependentCapabilities, optIn ? ['model.asr'] : undefined);
    const input = { revision: first.revision, mode: 'routed' as const,
      models: { 'model.text': 'step-3.7-flash' }, accountTicket: first.account!.ticket,
      independentCapabilities: ['model.asr'] as ['model.asr'],
      configuration: { ref: f.ref, revision: first.independent!.revision, values: {},
        secrets: { key: { action: 'replace' as const, value: 'private-direct-key' } } } };
    if (!optIn) await assert.rejects(f.save(input), /invalid-configuration/);
    else {
      await assert.rejects(f.save({ ...input, independentCapabilities: ['model.text'] }), /invalid-configuration/);
      await assert.rejects(f.save({ ...input, independentCapabilities: ['model.asr', 'model.asr'] }), /invalid-configuration/);
      await assert.rejects(f.save({ ...input, models: { ...input.models, 'model.asr': 'stepaudio-2.5-asr' } }), /invalid-configuration/);
      await assert.rejects(f.save({ ...input, accountTicket: 'old-ticket' }), /stale-configuration/);
      await assert.rejects(f.save({ ...input, models: {} }), /invalid-configuration/);
    }
    assert.equal(f.invalidations(), 0);
    assert.equal((await f.service.hostSettings({ ref: f.ref })).independent?.configured, false);
    if (optIn) {
      const saved = await f.save(input);
      assert.equal(saved.mode, 'routed');
      assert.equal(saved.runtime.status, 'restart-required');
      assert.deepEqual(saved.independentCapabilities, ['model.asr']);
      assert.deepEqual(saved.models, input.models);
      assert.equal(saved.independent?.hasSecret.key, true);
      assert.doesNotMatch(JSON.stringify(saved), /private-direct-key|fixture-main-private-key/);
      assert.deepEqual((await f.service.hostSettings({ ref: f.ref })).independentCapabilities, ['model.asr']);
      const direct = await f.save({ revision: saved.revision, mode: 'routed', independentCapabilities: ['model.asr'],
        configuration: { ...input.configuration, revision: saved.independent!.revision, secrets: { key: { action: 'keep' } } } });
      assert.deepEqual(direct.models, {});
      assert.equal(direct.source, undefined);
    }
    assert.equal(f.calls.length, 0);
  }
});
test('generic configuration save cannot bypass the protected host-settings route', async t => {
  const f = await fixture(t);
  const configuration = await f.service.configuration({ ref: f.ref });
  await assert.rejects(f.service.configuration({ ref: f.ref }, {
    ref: f.ref, revision: configuration.revision, values: {},
    secrets: { key: { action: 'replace', value: 'must-not-commit' } },
  }), /host-unavailable/);
  assert.equal((await f.service.configuration({ ref: f.ref })).revision, configuration.revision);
  assert.equal((await f.service.hostSettings({ ref: f.ref })).mode, null);
  assert.equal(f.invalidations(), 0);
});
test('a failed second pointer commit is explicit and cannot leave the old independent binding usable', async t => {
  const f = await fixture(t);
  const first = await f.save({ revision: 'unconfigured', mode: 'independent',
    configuration: { ref: f.ref, revision: 'unconfigured', values: {}, secrets: { key: { action: 'replace', value: 'original-private-key' } } } });
  const select = f.internals.hostBindings.select;
  f.internals.hostBindings.select = async () => { throw new Error('simulated pointer failure'); };
  await assert.rejects(f.save({ revision: first.revision, mode: 'independent',
    configuration: { ref: f.ref, revision: first.independent!.revision, values: {}, secrets: { key: { action: 'replace', value: 'replacement-private-key' } } } }),
  /host-selection-incomplete/);
  f.internals.hostBindings.select = select;
  const current = await f.service.hostSettings({ ref: f.ref });
  assert.equal(current.mode, 'independent');
  assert.equal(current.revision, first.revision);
  assert.equal(current.configurationCurrent, false);
  const recovered = await f.save({ revision: current.revision, mode: 'account' });
  assert.equal(recovered.configurationCurrent, true);
  assert.doesNotMatch(JSON.stringify(current), /replacement-private-key/);
});
test('global overrides, duplicate discovery and renderer-chosen identities are rejected without a mode write', async t => {
  for (const conflict of ['global', 'duplicate', 'transport']) {
    const f = await fixture(t);
    if (conflict === 'global') f.raw.mcp[0].source = 'user';
    if (conflict === 'duplicate') f.raw.mcp.push({ ...f.raw.mcp[0] });
    if (conflict === 'transport') f.raw.mcp[0].transport = 'http';
    await assert.rejects(f.save({ revision: 'unconfigured', mode: 'account' }), /configuration-consumer-conflict/);
    assert.equal(f.invalidations(), 0);
  }
  const f = await fixture(t);
  await assert.rejects(f.service.hostSettings({ ref: f.ref, workerId: f.worker.id } as never), /invalid-input/);
  await assert.rejects(f.service.hostSettings({ ref: f.ref }, {
    ref: f.ref, revision: 'unconfigured', mode: 'account', workerId: f.worker.id,
  } as never), /invalid-input/);
  await assert.rejects(f.save({ revision: 'unconfigured', mode: 'account', models: { 'model.text': 'forged-model' } } as never));
  assert.equal(f.invalidations(), 0);
});
test('old hosts can inspect declarations but cannot save or silently enable host access', async t => {
  const f = await fixture(t, false, false);
  assert.equal((await f.service.hostSettings({ ref: f.ref })).runtime.status, 'unsupported');
  await assert.rejects(f.save({ revision: 'unconfigured', mode: 'account' }), /host-unavailable/);
  assert.equal(f.invalidations(), 0);
});

test('pending recovery blocks both host mode writes without revocation or changing recovery evidence', async t => {
  const f = await fixture(t);
  const directory = join(f.root, 'desktop-plugins');
  await mkdir(directory, { recursive: true });
  const journal = join(directory, 'update-transaction.json'), bytes = '{"unfinished":"preserve"}';
  await writeFile(journal, bytes);
  for (const input of [
    { revision: 'unconfigured', mode: 'account' as const },
    { revision: 'unconfigured', mode: 'independent' as const,
      configuration: { ref: f.ref, revision: 'unconfigured', values: {},
        secrets: { key: { action: 'replace' as const, value: 'never-saved-key' } } } },
  ]) await assert.rejects(f.save(input), /update-recovery-required/);
  assert.equal(f.invalidations(), 0);
  assert.equal(await readFile(journal, 'utf8'), bytes);
  assert.equal((await f.store.current(f.descriptor)).revision, 'unconfigured');
  assert.equal((await f.service.hostSettings({ ref: f.ref })).independent?.configured, false);
});

test('quarantined management or runtime cannot commit host mode pointers or revoke a launch', async t => {
  for (const property of ['quarantined', 'runtimeQuarantined'] as const) {
    const f = await fixture(t);
    const internals = f.service as unknown as { quarantined: boolean; runtimeQuarantined: boolean };
    internals[property] = true;
    await assert.rejects(f.save({ revision: 'unconfigured', mode: 'account' }),
      property === 'quarantined' ? /management-unavailable/ : /update-recovery-required/);
    assert.equal(f.invalidations(), 0);
    assert.equal((await f.store.current(f.descriptor)).revision, 'unconfigured');
  }
});

test('service disablement does not hide saved mode, but source changes invalidate opaque references', async t => {
  const f = await fixture(t);
  f.raw.mcp[0].enabled = false;
  const selected = await f.save({ revision: 'unconfigured', mode: 'account' });
  assert.equal(selected.mode, 'account');
  assert.equal(selected.runtime.status, 'disabled');
  const bytes = await readFile(join(f.directory, 'dfsc.host.json'));
  await writeFile(join(f.directory, 'dfsc.host.json'), Buffer.concat([bytes, Buffer.from('\n')]));
  await assert.rejects(f.service.hostSettings({ ref: f.ref }), /stale/);
});
