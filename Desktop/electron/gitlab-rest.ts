export class GitLabError extends Error {
  constructor(readonly code: string, readonly definitiveWriteRejection = false) { super(`gitlab:${code}`); }
}
export const fail = (code: string): never => { throw new GitLabError(code); };
export const gitlabId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
export const gitlabSha = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value);
export function gitlabOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 300 || !/^https:\/\/[^\\/\s%?#@]+\/?$/iu.test(value)) return;
  try {
    const url = new URL(value);
    if (!url.hostname || url.hostname.endsWith('.') || ['github.com', 'www.github.com', 'gist.github.com'].includes(url.hostname)) return;
    return url.origin;
  } catch { return undefined; }
}
export const gitlabToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_.~-]{16,512}$/u.test(value);
export function gitlabRepository(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 500 && value.includes('/')
    && value.split('/').every(segment => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u.test(segment)
      && !segment.endsWith('.') && !segment.includes('..'));
}
export function gitlabText(value: unknown, token?: string): string {
  if (typeof value !== 'string') return '';
  return (token ? value.replaceAll(token, '[redacted]') : value)
    .replace(/gl(?:pat|ptt|rt|cbt|dt|ft|soat|agent|imt)-[A-Za-z0-9_.~-]{12,}/giu, '[redacted]')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, '');
}
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('UNVERIFIED_RESPONSE');
  return value as Record<string, unknown>;
}
export function nativeId(value: unknown): number {
  if (!gitlabId(value)) return fail('UNVERIFIED_RESPONSE');
  return value;
}
const maxResponse = 4 * 1024 * 1024;
async function readJson(res: Response): Promise<unknown> {
  if (!res.body || Number(res.headers.get('content-length')) > maxResponse) return fail('UNVERIFIED_RESPONSE');
  const stream = res.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', size = 0;
  try {
    while (true) {
      const next = await stream.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxResponse) return fail('UNVERIFIED_RESPONSE');
      text += decoder.decode(next.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch { return fail('UNVERIFIED_RESPONSE'); }
  finally { await stream.cancel().catch(() => undefined); }
}
export function gitlabApi(origin: string, token: string, fetcher: typeof fetch = fetch, guard?: () => void) {
  if (gitlabOrigin(origin) !== origin || !gitlabToken(token)) return fail('BAD_INPUT');
  async function request(path: string, init: { method: 'POST' | 'PUT'; payload: Record<string, unknown> } | undefined,
    valid?: () => void) {
    const url = new URL(`/api/v4/${path}`, origin);
    if (url.origin !== origin || !url.pathname.startsWith('/api/v4/')) return fail('BAD_INPUT');
    const headers: Record<string, string> = { Accept: 'application/json', 'PRIVATE-TOKEN': token };
    if (init) headers['Content-Type'] = 'application/json';
    let response: Response;
    guard?.();
    valid?.();
    try {
      response = await fetcher(url, { method: init?.method, headers, redirect: 'error',
        signal: AbortSignal.timeout(15_000), body: init ? JSON.stringify(init.payload) : undefined });
    } catch { return fail(init ? 'OUTCOME_UNKNOWN' : 'UNAVAILABLE'); }
    if (response.status >= 300 && response.status < 400) return fail(init ? 'OUTCOME_UNKNOWN' : 'UNAVAILABLE');
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      const reject = (code: string): never => { throw new GitLabError(code, Boolean(init)); };
      switch (response.status) {
        case 400: return reject('BAD_INPUT');
        case 401:
        case 403: return reject('FORBIDDEN');
        case 404: return reject('NOT_FOUND');
        case 405:
        case 409:
        case 422: return reject('PLATFORM_REJECTED');
        case 429: return reject('RATE_LIMITED');
        default: return fail(init ? 'OUTCOME_UNKNOWN' : 'UNAVAILABLE');
      }
    }
    if (response.redirected || (response.url && new URL(response.url).origin !== origin)) return fail('OUTCOME_UNKNOWN');
    const value = await readJson(response);
    return { value, headers: response.headers };
  }
  return {
    get: async (path: string) => (await request(path, undefined)).value,
    page: async (path: string, page: number, query?: Record<string, string>) => {
      const params = new URLSearchParams({ ...query, page: String(page), per_page: '30' });
      const { value, headers } = await request(`${path}?${params}`, undefined);
      if (!Array.isArray(value) || value.length > 30) return fail('UNVERIFIED_RESPONSE');
      const next = headers.get('x-next-page');
      // GitLab.com may omit pagination headers, especially for large collections.
      const complete = next === '' || (next === null && value.length < 30 && !headers.get('link')?.includes('rel="next"'));
      return { items: value, complete };
    },
    write: async (path: string, method: 'POST' | 'PUT', payload: Record<string, unknown>, valid: () => void) =>
      await request(path, { method, payload }, valid).then(response => response.value),
  };
}
