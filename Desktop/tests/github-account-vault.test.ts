import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGitHubAccountVault } from '../electron/github-account-vault.ts';

const alpha = 'synthetic_alpha_123';
const alpha2 = 'synthetic_alpha_456';
const beta = 'synthetic_beta_123';
const bad = 'synthetic_denied_123';

test('links distinct synthetic accounts; persists encrypted; revision-safe rotate and disconnect', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dfsc-gh-account-proof-'));
  let enabled = true;
  const key = randomBytes(32);
  const storage = {
    isEncryptionAvailable: () => enabled,
    encryptString(value: string) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
    },
    decryptString(value: Buffer) {
      const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
  const options = {
    directory: dir, storage,
    async verifyActor(token: string) {
      if (token === alpha) return { id: 1, login: 'alpha' };
      if (token === alpha2) return { id: 1, login: 'alpha-renamed' };
      if (token === beta) return { id: 2, login: 'beta' };
      throw new Error(token);
    },
  };
  try {
    const vault = createGitHubAccountVault(options);
    const [a,b] = await Promise.all([vault.connect(alpha), vault.connect(beta)]);
    assert.notEqual(a.accountKey, b.accountKey);
    assert.equal(a.accountId, 1);
    assert.equal(b.accountId, 2);
    assert(!('token' in a));
    await assert.rejects(vault.connect(alpha2), { code: 'ALREADY_LINKED' });
    await assert.rejects(vault.connect(bad), (e: unknown) => {
      assert(e instanceof Error);
      assert.equal(e.message, 'NOT_VERIFIED');
      assert(!('cause' in e));
      return true;
    });
    const file = join(dir, 'github-accounts-v1.enc');
    const encrypted = await readFile(file);
    assert(!encrypted.includes(alpha) && !encrypted.includes(beta));
    const restarted = createGitHubAccountVault(options); // use one live writer as in production
    assert.equal((await restarted.list()).length, 2);
    assert.equal((await restarted.resolveCredential(a.accountKey))?.token, alpha);
    await assert.rejects(restarted.reconnect(a.accountKey, a.revision, beta), { code: 'ACCOUNT_CHANGED' });
    const rotations = await Promise.allSettled([
      restarted.reconnect(a.accountKey, a.revision, alpha2),
      restarted.reconnect(a.accountKey, a.revision, alpha2),
    ]);
    assert.equal(rotations[0].status, 'fulfilled');
    assert.equal(rotations[1].status, 'rejected');
    assert.equal(rotations[1].reason.code, 'ACCOUNT_CHANGED');
    const updated = rotations[0].value;
    assert.equal(updated.accountKey, a.accountKey);
    assert.notEqual(updated.revision, a.revision);
    assert.equal(updated.login, 'alpha-renamed');
    assert.equal((await restarted.resolveCredential(a.accountKey))?.token, alpha2);
    await assert.rejects(restarted.disconnect(a.accountKey, a.revision), { code: 'ACCOUNT_CHANGED' });
    await restarted.disconnect(a.accountKey, updated.revision);
    assert.equal(await restarted.resolveCredential(a.accountKey), undefined);
    assert.equal((await restarted.resolveCredential(b.accountKey))?.token, beta);
    const renewal = { clientId: 'fixtureClientID', refreshToken: 'fixture-refresh-token', expiresAt: 1 };
    let refreshed = 0;
    const rotating = createGitHubAccountVault({ ...options, async refresh(previous) {
      assert.deepEqual(previous, renewal);
      refreshed++;
      return { token: alpha2, renewal: { ...previous, refreshToken: 'fixture-refresh-token-2', expiresAt: Date.now() + 3600000 } };
    } });
    const linked = await rotating.connect(alpha, '', undefined, 'read', renewal);
    assert.ok(!('renewal' in linked) && !(await readFile(file)).includes(renewal.refreshToken));
    const pair = await Promise.all([rotating.resolveCredential(linked.accountKey), rotating.resolveCredential(linked.accountKey)]);
    assert.equal(refreshed, 1);
    for (const item of pair) {
      assert.ok(item && !('renewal' in item));
      assert.equal(item.token, alpha2);
      assert.equal(item.mode, 'read');
      assert.equal(item.revision, linked.revision);
    }
    await rotating.reconnect(linked.accountKey, linked.revision, alpha);
    assert.ok(!storage.decryptString(await readFile(file)).includes('refreshToken'));
    enabled = false;
    await assert.rejects(restarted.list(), { code: 'UNAVAILABLE' });
    enabled = true;
    await writeFile(file, 'malformed');
    await assert.rejects(restarted.list(), { code: 'UNAVAILABLE' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
