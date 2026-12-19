import { STEP_5_MODEL, type Step5CatalogUnavailable } from '../src/step-host-catalog';
import type { StepAccount } from './step-model-account';

export class AccountCatalogError extends Error {
  constructor(readonly reason: Exclude<Step5CatalogUnavailable, 'model-not-listed'>) { super(reason); }
}

type CatalogFetch = (input: string, init: RequestInit) => Promise<Response>;

export async function readPluginAccountModels(account: StepAccount, request: CatalogFetch, parent?: AbortSignal) {
  const timeout = AbortSignal.timeout(8_000);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  try {
    signal.throwIfAborted();
    const response = await request(`${account.endpoint}/models`, {
      method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', signal,
      headers: { authorization: `Bearer ${account.key}`, accept: 'application/json' },
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new AccountCatalogError([401, 403].includes(response.status) ? 'account-catalog-denied'
        : [404, 405, 501].includes(response.status) ? 'account-catalog-missing' : 'account-catalog-failed');
    }
    if (!response.body) throw new AccountCatalogError('account-catalog-failed');
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 256 * 1024) throw new AccountCatalogError('account-catalog-failed');
        chunks.push(value);
      }
      signal.throwIfAborted();
      const { data } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!Array.isArray(data) || data.length > 2048) throw new AccountCatalogError('account-catalog-failed');
      return [...new Set<string>(data.map(item => {
        if (typeof item?.id !== 'string' || !/^[\w./:-]{1,160}$/u.test(item.id))
          throw new AccountCatalogError('account-catalog-failed');
        return item.id;
      }))];
    } finally { void reader.cancel().catch(() => {}); }
  } catch (error) {
    parent?.throwIfAborted();
    if (error instanceof AccountCatalogError) throw error;
    throw new AccountCatalogError('account-catalog-failed');
  }
}

export async function checkStep5Catalog(account: StepAccount, request: CatalogFetch,
  signal?: AbortSignal): Promise<Step5CatalogUnavailable | undefined> {
  try {
    if (!(await readPluginAccountModels(account, request, signal)).includes(STEP_5_MODEL)) return 'model-not-listed';
  } catch (error) {
    if (error instanceof AccountCatalogError) return error.reason;
    throw error;
  }
}
