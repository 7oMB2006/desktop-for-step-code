import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthVault } from '../electron/auth-vault';
import { AccountVault, SESSION_FIELD } from '../electron/account-session';
import { PLUGIN_HOST_ACCOUNT_FIELD, pluginHostAccount, withPluginHostAccount } from '../electron/plugin-host-account';
import { StepPluginHostProvider } from '../electron/plugin-host-step';
import type { SessionRuntime } from '../electron/session-runtimes';
import { runtimeAuth } from '../electron/custom-providers';

// Plain node has no Electron safeStorage backend; a deterministic byte-wise
// stand-in keeps the ciphertext free of any readable credential text. These
// cases cover vault conflict and migration policy, while the real DPAPI round
// trip is exercised by scripts/verify-auth-vault.mjs.
const MASK = 0x5a;
const mask = (buffer: Buffer) => {
  const bytes = Buffer.from(buffer);
  for (let index = 0; index < bytes.length; index++) bytes[index] ^= MASK;
  return bytes;
};
const safeStorageMock = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => mask(Buffer.from(plain, 'utf8')),
  decryptString: (buffer: Buffer) => mask(buffer).toString('utf8'),
};
const vault = (root: string) => new AuthVault(root, safeStorageMock);
const envelopeOf = (record: Record<string, unknown>) =>
  (record[PLUGIN_HOST_ACCOUNT_FIELD] as Record<string, unknown> | undefined)?.[SESSION_FIELD];

const marker = 'fixture-only-vault-key';
const credentials = { step: { type: 'oauth', access: marker, refresh: 'fixture', expires: Number.MAX_SAFE_INTEGER, profile: 'platform_cn' } };

test('background worker reads only an existing vault and never migrates or removes legacy files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-worker-'));
  const store = vault(root);
  await assert.rejects(store.loadExisting(), /No saved/);
  await store.save(credentials);
  assert.deepEqual(await store.loadExisting(), credentials);
  const before = await readFile(join(root, 'auth.dpapi'));
  const legacy = join(root, 'auth.json');
  await writeFile(legacy, '{}');
  await assert.rejects(store.loadExisting(), /review credentials/);
  assert.equal(await readFile(legacy, 'utf8'), '{}');
  assert.deepEqual(await readFile(join(root, 'auth.dpapi')), before);
});

const plan = { step: { ...credentials.step, uid: 'A', profile: 'step_plan' } };
const session = { version: 1, profile: 'step_plan', accessToken: 'session-only', refreshToken: 'refresh-only',
  appId: 'app', deviceId: 'device', accessExpiresAt: 1 };

test('worker startup strips saved channels and session material without migrating the vault', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-session-'));
  const store = vault(root);
  const active = withPluginHostAccount(plan);
  await store.save({ ...active, [PLUGIN_HOST_ACCOUNT_FIELD]: { ...active[PLUGIN_HOST_ACCOUNT_FIELD] as object,
    [SESSION_FIELD]: { spare: credentials.step, state: session } } });
  const accounts = new AccountVault(store, async () => null);
  const before = await readFile(join(root, 'auth.dpapi'));
  assert.deepEqual(await accounts.loadExisting(), active);
  await writeFile(join(root, 'auth.json'), '{}');
  await assert.rejects(accounts.loadExisting(), /review credentials/);
  assert.deepEqual(await readFile(join(root, 'auth.dpapi')), before);
  assert.equal(await readFile(join(root, 'auth.json'), 'utf8'), '{}');
});

test('account session is encrypted, never projected or migrated from plaintext, and independent of model credentials', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-vault-'));
  const store = vault(root);
  const accounts = new AccountVault(store, async () => null);
  await accounts.save(plan, { session });
  const saved = await store.load();
  assert.ok(envelopeOf(saved));
  assert.equal(saved[SESSION_FIELD], undefined);
  assert.deepEqual(runtimeAuth(saved), plan);
  assert.doesNotMatch((await readFile(join(root, 'auth.dpapi'))).toString(), /session-only|refresh-only/);
  await writeFile(join(root, 'auth.json'), JSON.stringify(plan));
  const restored = new AccountVault(store, async () => null);
  assert.deepEqual(await restored.load(), plan);
  assert.equal(restored.status(), 'needs-refresh');
  await restored.renew();
  assert.deepEqual(await store.load(), plan);
  const legacy = await mkdtemp(join(tmpdir(), 'session-legacy-'));
  await writeFile(join(legacy, 'auth.json'), JSON.stringify(saved));
  assert.deepEqual(await vault(legacy).load(), plan);
});

test('late renewal cannot restore a previous account after switch, logout, or same-user re-login without a session', async () => {
  for (const next of [{}, credentials, plan, { step: { ...plan.step, uid: 'B' } }]) {
    const store = vault(await mkdtemp(join(tmpdir(), 'session-switch-')));
    let finish!: () => void;
    let calls = 0;
    const accounts = new AccountVault(store, async state => {
      calls++;
      await new Promise<void>(resolve => { finish = resolve; });
      return { ...state, accessToken: 'late' };
    });
    await accounts.save(plan, { session });
    const pending = Promise.all([accounts.renew(), accounts.renew()]);
    await accounts.save(next, { session: undefined });
    finish();
    assert.deepEqual(await pending, [false, false]);
    assert.equal(calls, 1);
    assert.deepEqual(await store.load(), next);
  }
});

test('spare channel and Plan renewal remain private, explicit and atomic across restarts', async () => {
  const store = vault(await mkdtemp(join(tmpdir(), 'session-channels-')));
  const accounts = new AccountVault(store, async state => ({ ...state, accessExpiresAt: 4102444800 }));
  const api = { step: { ...credentials.step, access: 'independent-api' } };
  await accounts.save(plan, { session, retainOther: true });
  await accounts.save(api, { session: undefined, retainOther: true });
  assert.equal(await accounts.renew(), true);
  assert.deepEqual(await accounts.load(), api);
  assert.equal(accounts.status(), 'present');
  const saved = accounts.savedChannel()!;
  assert.equal(saved.userId, 'A');
  assert.equal(JSON.stringify(saved).includes(marker), false);
  const blocked = new AccountVault({ load: () => store.load(), save: async () => { throw new Error('disk'); } }, async () => null);
  await blocked.load();
  const rev = blocked.savedChannel()!.revision;
  await assert.rejects(blocked.save(blocked.activation(rev), { activate: rev }), /disk/);
  assert.equal(blocked.savedChannel()!.revision, rev);
  await accounts.save(accounts.activation(saved.revision), { activate: saved.revision });
  await assert.rejects(accounts.forget(saved.revision), /changed/);
  assert.deepEqual(runtimeAuth(await accounts.load()), plan);
  assert.equal(accounts.status(), 'present');
  const key = accounts.savedChannel()!;
  assert.equal(key.profile, 'platform_cn');
  await accounts.save(accounts.activation(key.revision), { activate: key.revision });
  await accounts.forget(accounts.savedChannel()!.revision);
  assert.equal(accounts.status(), 'missing');
  const active = await store.load();
  assert.equal(envelopeOf(active), undefined);
  assert.deepEqual(runtimeAuth(active), api);
});

test('legacy domestic Plan credentials survive connecting an API key; damaged bindings never carry over', async () => {
  for (const profile of ['step', undefined]) {
    const store = vault(await mkdtemp(join(tmpdir(), 'legacy-host-')));
    const original = withPluginHostAccount({ step: { ...plan.step, profile } });
    await store.save(original);
    const accounts = new AccountVault(store, async () => null);
    const active = await accounts.load();
    assert.deepEqual(runtimeAuth(active), plan);
    const id = pluginHostAccount(active)!.binding.id;
    assert.equal(id, (original[PLUGIN_HOST_ACCOUNT_FIELD] as { id: string }).id);
    await accounts.save(withPluginHostAccount(credentials), { session: undefined, retainOther: true });
    const record = await store.load();
    assert.deepEqual(runtimeAuth(record), credentials);
    const envelope = envelopeOf(record) as { spareHost: { credential: string } };
    envelope.spareHost.credential = 'mismatch';
    await store.save(record);
    await accounts.load();
    const next = accounts.activation(accounts.savedChannel()!.revision);
    assert.deepEqual(runtimeAuth(next), plan);
    assert.notEqual(pluginHostAccount(next)!.binding.id, id);
  }
});

test('saved channels recover only their own host bindings, never old tickets or snapshots', async () => {
  const store = vault(await mkdtemp(join(tmpdir(), 'host-channels-')));
  const accounts = new AccountVault(store, async () => null);
  let auth = withPluginHostAccount(plan);
  const worker = { id: 'fixture' } as SessionRuntime;
  const provider = new StepPluginHostProvider({ workers: new Map([[worker.id, worker]]) },
    () => auth, () => false, async () => { throw new Error('Unexpected request'); });
  const swap = async () => {
    const activate = accounts.savedChannel()!.revision;
    const next = accounts.activation(activate);
    provider.invalidateAccount();
    await accounts.save(next, { activate });
    auth = next;
  };
  const login = { session: undefined, retainOther: true };
  await accounts.save(auth, { ...login, session });
  const original = pluginHostAccount(auth)!.binding;
  const ticket = provider.choice()!.ticket;
  const snapshot = await provider.read(worker, {}, original);
  provider.invalidateAccount();
  auth = withPluginHostAccount(credentials);
  await accounts.save(auth, login);
  const api = pluginHostAccount(auth)!.binding;
  assert.notEqual(api.id, original.id);
  assert.equal(provider.accountStatus(original), 'account-changed');
  await assert.rejects(provider.read(worker, {}, original));
  auth = await accounts.load();
  assert.deepEqual(runtimeAuth(auth), credentials);
  await swap();
  assert.equal(provider.accountStatus(original), undefined);
  assert.equal(provider.accountStatus(api), 'account-changed');
  assert.equal(provider.select(ticket), undefined);
  await assert.rejects(provider.invoke(snapshot, {} as never, AbortSignal.abort()), /STALE_CONTEXT/);
  await swap();
  assert.deepEqual(pluginHostAccount(auth)!.binding, api);
  const rev = accounts.savedChannel()!.revision;
  const stale = accounts.activation(rev);
  await accounts.refreshSavedPlan(rev, { ...plan.step, access: 'new' }, new AbortController().signal);
  await assert.rejects(accounts.save(stale, { activate: rev }), /changed/);
  await swap();
  assert.deepEqual(pluginHostAccount(auth)!.binding, original);
  await accounts.forget(accounts.savedChannel()!.revision);
  auth = withPluginHostAccount(credentials);
  await accounts.save(auth, login);
  assert.equal(provider.accountStatus(api), 'account-changed');
  auth = withPluginHostAccount(plan);
  await accounts.save(auth, { ...login, session });
  assert.equal(provider.accountStatus(original), 'account-changed');
  await accounts.save({}, { session: undefined });
  assert.deepEqual(await store.load(), {});
});

test('saved Plan allowance refresh never replaces the active key or revives removed credentials', async () => {
  const store = vault(await mkdtemp(join(tmpdir(), 'session-saved-plan-')));
  const accounts = new AccountVault(store, async () => null);
  await accounts.save({ step: { ...plan.step, expires: 1 } }, { session, retainOther: true });
  await accounts.save(credentials, { session: undefined, retainOther: true });
  const rev = accounts.savedChannel()!.revision;
  const updated = { ...plan.step, access: 'renewed-plan-only' };
  const signal = new AbortController().signal;
  await assert.rejects(accounts.refreshSavedPlan(rev, { ...updated, uid: 'B' }, signal));
  await assert.rejects(accounts.refreshSavedPlan(rev, updated, AbortSignal.abort()));
  await accounts.refreshSavedPlan(rev, updated, signal);
  assert.equal(accounts.savedChannel()!.revision, rev);
  assert.deepEqual(await accounts.load(), credentials);
  assert.equal(accounts.status(), 'needs-refresh');
  const restored = accounts.savedChannel()!.revision;
  assert.deepEqual(accounts.requireSaved(restored), updated);
  await accounts.forget(restored);
  await assert.rejects(accounts.refreshSavedPlan(restored, updated, signal));
  assert.deepEqual(await store.load(), credentials);
});

test('explicit renewal reports success only after durable storage and leaves fresh sessions alone by default', async () => {
  const store = vault(await mkdtemp(join(tmpdir(), 'session-renew-')));
  let calls = 0;
  const accounts = new AccountVault(store, async state => {
    calls++;
    return { ...state, accessToken: 'renewed-fixture' };
  });
  await accounts.save(plan, { session: { ...session, accessExpiresAt: 4102444800 } });
  assert.equal(await accounts.renew(), false);
  assert.equal(calls, 0);
  assert.equal(await accounts.renew(true), true);
  assert.equal(calls, 1);
  const saved = envelopeOf(await store.load()) as { state: { accessToken: string } };
  assert.equal(saved.state.accessToken, 'renewed-fixture');
  const blocked = new AccountVault({ load: () => store.load(), save: async () => { throw new Error('write failed'); } },
    async state => ({ ...state, accessToken: 'not-saved' }));
  await blocked.load();
  assert.equal(await blocked.renew(true), false);
  assert.equal(blocked.status(), 'present');
});

test('transient failure preserves the session and unrelated writes survive renewal', async () => {
  const store = vault(await mkdtemp(join(tmpdir(), 'session-update-')));
  const failed = new AccountVault(store, async () => { throw new Error('offline'); });
  await failed.save(plan, { session });
  await failed.renew();
  assert.equal(failed.status(), 'needs-refresh');
  const restored = new AccountVault(store, async state => ({ ...state, accessExpiresAt: 4102444800 }));
  await restored.load();
  await Promise.all([restored.renew(), restored.save({ ...plan, unrelated: true })]);
  assert.equal(restored.status(), 'present');
  assert.deepEqual(await restored.load(), { ...plan, unrelated: true });
  assert.equal(restored.status(), 'present');
});

test('dpapi credentials with an empty plaintext store keep the vault and drop the plaintext', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-empty-plain-'));
  await writeFile(join(root, 'auth.dpapi'), safeStorageMock.encryptString(JSON.stringify(credentials)));
  await writeFile(join(root, 'auth.json'), JSON.stringify({}));
  const data = await vault(root).load();
  assert.deepEqual(data, credentials);
  await assert.rejects(readFile(join(root, 'auth.json')), { code: 'ENOENT' }, 'the leftover plaintext must be removed');
  assert.equal((await readFile(join(root, 'auth.dpapi'))).toString('utf8').includes(marker), false, 'the vault stays encrypted');
});

test('dpapi credentials with different real plaintext credentials still fail closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-conflict-'));
  await vault(root).save(withPluginHostAccount(credentials));
  await writeFile(join(root, 'auth.json'), JSON.stringify({ step: { type: 'oauth', access: 'fixture-only-other-key' } }));
  await assert.rejects(vault(root).load(), /Conflicting desktop credential files/);
});

test('equivalent reordered plaintext preserves the encrypted vault and its private Broker binding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-reordered-'));
  const bound = withPluginHostAccount(credentials);
  const encrypted = safeStorageMock.encryptString(JSON.stringify(bound));
  await writeFile(join(root, 'auth.dpapi'), encrypted);
  await writeFile(join(root, 'auth.json'), JSON.stringify({
    step: { profile: 'platform_cn', expires: Number.MAX_SAFE_INTEGER, refresh: 'fixture', access: marker, type: 'oauth' },
  }));
  assert.deepEqual(await vault(root).load(), bound);
  assert.deepEqual(await readFile(join(root, 'auth.dpapi')), encrypted, 'the encrypted vault must not be rewritten');
  await assert.rejects(readFile(join(root, 'auth.json')), { code: 'ENOENT' });
});

test('plaintext credentials without a vault migrate into the vault and drop the plaintext', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-migrate-'));
  await writeFile(join(root, 'auth.json'), JSON.stringify(credentials));
  const data = await vault(root).load();
  assert.deepEqual(data, credentials);
  await assert.rejects(readFile(join(root, 'auth.json')), { code: 'ENOENT' }, 'the plaintext is removed after migration');
  const stored = safeStorageMock.decryptString(await readFile(join(root, 'auth.dpapi')));
  assert.deepEqual(JSON.parse(stored), credentials, 'the vault holds the same credentials');
});

test('legacy plaintext cannot mint or replace a private Broker binding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-private-binding-'));
  const path = join(root, 'auth.json');
  const forged = withPluginHostAccount(credentials);
  await writeFile(path, JSON.stringify(forged));
  assert.deepEqual(await vault(root).load(), credentials);
  assert.deepEqual(await vault(root).load(), credentials, 'the forged binding was not encrypted');

  const bound = withPluginHostAccount(credentials);
  assert.notDeepEqual(bound[PLUGIN_HOST_ACCOUNT_FIELD], forged[PLUGIN_HOST_ACCOUNT_FIELD]);
  await vault(root).save(bound);
  await writeFile(path, JSON.stringify(forged));
  assert.deepEqual(await vault(root).load(), bound);
  assert.deepEqual(await vault(root).load(), bound, 'the encrypted binding was not replaced');
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});

test('no vault and no plaintext returns an empty store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-empty-'));
  assert.deepEqual(await vault(root).load(), {});
});

test('a whitespace-only plaintext file counts as an empty store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-vault-blank-'));
  await writeFile(join(root, 'auth.dpapi'), safeStorageMock.encryptString(JSON.stringify(credentials)));
  await writeFile(join(root, 'auth.json'), '\n  \n');
  const data = await vault(root).load();
  assert.deepEqual(data, credentials);
  await assert.rejects(readFile(join(root, 'auth.json')), { code: 'ENOENT' }, 'the blank plaintext is removed');
});
