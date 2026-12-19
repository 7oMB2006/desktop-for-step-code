import { spawn } from 'node:child_process';
import { JsonLines } from './runtime';
import { publicBrowserSite } from './public-browser-policy';
import { publicBrowserEndpoint } from './public-browser-proxy';
import { fetchSiteFavicon } from './link-preview';
import type { SiteIssue, SiteResult, StepSite, StepSiteDetail, StepSiteVersion } from '../src/contracts';

type Tools = {
  page_list_sites: Record<string, never>;
  page_get_site: { site: string };
  page_list_versions: { site: string };
  page_preview_mint: { site: string; version: string };
};
type Call = <K extends keyof Tools>(tool: K, args: Tools[K]) => Promise<Record<string, unknown>>;
type Access = { key: string } | { issue: SiteIssue };
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const maxRecord = 1024 * 1024;
const maxRows = 2000;
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const str = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const timestamp = (value: unknown) => {
  const number = typeof value === 'string' && /^\d{1,16}$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 && number <= 8.64e15 ? number : undefined;
};
export const siteId = (value: unknown) => typeof value === 'string' && /^[1-9][0-9]{0,29}$/.test(value)
  ? value : typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
export const siteWebUrl = (value: unknown) => {
  if (typeof value !== 'string' || value.length > 8192 || !publicBrowserSite(value)) return;
  return new URL(value).href;
};
class SiteFailure extends Error {
  constructor(readonly issue: SiteIssue) { super(issue); }
}
const fail = (issue: SiteIssue): never => { throw new SiteFailure(issue); };

function site(value: unknown): StepSite {
  const item = record(value);
  const id = siteId(item?.siteId);
  if (!id || !item) return fail('invalid-response');
  const slug = str(item.slug, 128), name = str(item.name, 200) || slug || id;
  const liveUrl = siteWebUrl(item.liveUrl), liveVersionId = siteId(item.liveVersionId);
  const state = !item.liveUrl || !liveVersionId ? 'unpublished'
    : item.status == null || item.status === 0 || item.status === 1 ? 'published' : 'offline';
  return { id, name, slug, liveUrl, liveVersionId, state, updatedAt: timestamp(item.updatedAt) };
}
function version(value: unknown): StepSiteVersion {
  const item = record(value), id = siteId(item?.versionId);
  if (!item || !id) return fail('invalid-response');
  return { id, label: str(item.label, 120) || id, live: item.isLive === true, revoked: item.revoked === true,
    createdAt: timestamp(item.createdAt) };
}
function rows<T extends { id: string }>(value: unknown, project: (row: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > maxRows) return fail('invalid-response');
  const output = value.map(project);
  if (new Set(output.map(row => row.id)).size !== output.length) return fail('invalid-response');
  return output;
}

export function siteMcpEnvironment(home: string, key: string, parent = process.env): NodeJS.ProcessEnv {
  return {
    SYSTEMROOT: parent.SYSTEMROOT, WINDIR: parent.WINDIR,
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home,
    XDG_DATA_HOME: home, XDG_CACHE_HOME: home, TEMP: home, TMP: home, TMPDIR: home,
    STEPFUN_API_KEY: key,
  };
}

function toolPayload(value: unknown) {
  const result = record(value);
  if (!result) return fail('invalid-response');
  const content = Array.isArray(result.content) ? result.content : [];
  const firstText = content.map(record).find(item => item?.type === 'text')?.text;
  if (result.isError === true) {
    const message = str(firstText, 2048);
    if (/STEPFUN_API_KEY|API key|unauthori[sz]ed|forbidden|\b(?:401|403)\b|未授权|密钥|权限不足/i.test(message))
      return fail('authorization');
    if (/\b404\b|not found|不存在/i.test(message)) return fail('not-found');
    return fail('unavailable');
  }
  const structured = record(result.structuredContent);
  if (structured) return structured;
  if (typeof firstText !== 'string') return fail('invalid-response');
  try { return record(JSON.parse(firstText)) ?? fail('invalid-response'); }
  catch { return fail('invalid-response'); }
}

// One bounded stdio connection per operation. The renderer never supplies a tool name,
// transport, address, environment, or raw MCP arguments.
export async function withSiteMcp<T>(options: { node: string; bundle: string; home: string; key: string; timeout?: number },
  work: (call: Call) => Promise<T>): Promise<T> {
  const child = spawn(options.node, [options.bundle], { cwd: options.home, windowsHide: true,
    env: siteMcpEnvironment(options.home, options.key), stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  let sequence = 0, fault: SiteFailure | undefined;
  let pending: { id: number; resolve(value: unknown): void; reject(error: Error): void } | undefined;
  const stop = (issue: SiteIssue) => {
    fault ??= new SiteFailure(issue);
    pending?.reject(fault);
    pending = undefined;
    if (!child.killed && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  const lines = new JsonLines(value => {
    const response = record(value);
    if (!response || response.jsonrpc !== '2.0') throw new SiteFailure('invalid-response');
    if (!pending || response.id !== pending.id) return;
    const request = pending;
    pending = undefined;
    if (Object.hasOwn(response, 'result') && !Object.hasOwn(response, 'error')) request.resolve(response.result);
    else request.reject(new SiteFailure('unavailable'));
  }, maxRecord);
  child.stdout.on('data', chunk => { try { lines.push(chunk); } catch { stop('invalid-response'); } });
  child.stdin.on('error', () => stop('unavailable'));
  child.on('error', () => stop('unavailable'));
  child.on('exit', () => stop('unavailable'));
  const timer = setTimeout(() => stop('unavailable'), options.timeout ?? 20_000);
  const send = (value: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
  const request = (method: string, params: object) => new Promise<unknown>((resolve, reject) => {
    if (fault) return reject(fault);
    if (pending) return reject(new SiteFailure('unavailable'));
    const id = ++sequence;
    pending = { id, resolve, reject };
    send({ id, method, params });
  });
  try {
    const initialized = record(await request('initialize', { protocolVersion: versions[0], capabilities: {},
      clientInfo: { name: 'dfsc-sites', version: '1.0.0' } }));
    if (!initialized || !versions.includes(String(initialized.protocolVersion)) || !record(record(initialized.capabilities)?.tools))
      return fail('invalid-response');
    send({ method: 'notifications/initialized' });
    return await work(async (name, args) => toolPayload(await request('tools/call', { name, arguments: args })));
  } finally {
    clearTimeout(timer);
    child.stdin.destroy();
    child.stdout.destroy();
    stop('unavailable');
    await closed;
  }
}

export class SiteService {
  private active = 0;
  private listRevision = 0;
  private faviconSites = new Map<string, string>();
  private faviconCache = new Map<string, { expires: number; value: Promise<string | undefined> }>();
  private faviconActive = 0;
  private faviconQueue: (() => void)[] = [];
  constructor(private ready: () => Promise<boolean>, private access: () => Promise<Access>,
    private connect: <T>(key: string, work: (call: Call) => Promise<T>) => Promise<T>,
    private loadFavicon = (page: URL, signal: AbortSignal) => fetchSiteFavicon(page, signal, publicBrowserEndpoint)) {}
  private async run<T>(work: (call: Call) => Promise<T>): Promise<SiteResult<T>> {
    if (this.active >= 3) return { ok: false, issue: 'unavailable' };
    this.active++;
    try {
      const access = await this.access();
      if ('issue' in access && (access.issue === 'disabled' || access.issue === 'configuration')) return { ok: false, issue: access.issue };
      if (!await this.ready()) return { ok: false, issue: 'setup' };
      if ('issue' in access) return { ok: false, issue: access.issue };
      return { ok: true, value: await this.connect(access.key, work) };
    } catch (error) {
      return { ok: false, issue: error instanceof SiteFailure ? error.issue : 'unavailable' };
    } finally { this.active--; }
  }
  async list() {
    const revision = ++this.listRevision;
    const result = await this.run(async call => rows((await call('page_list_sites', {})).sites, site));
    if (revision === this.listRevision) {
      this.faviconSites.clear();
      if (result.ok) for (const item of result.value) {
        if (item.state !== 'published' || !item.liveUrl) continue;
        const address = new URL(item.liveUrl);
        address.search = address.hash = '';
        this.faviconSites.set(item.id, address.href);
      }
    }
    return result;
  }
  async favicon(id: string) {
    const address = this.faviconSites.get(id);
    if (!address) return;
    let entry = this.faviconCache.get(address);
    if (!entry || entry.expires <= Date.now()) {
      if (this.faviconQueue.length >= 64) return;
      if (!entry && this.faviconCache.size >= 128) this.faviconCache.delete(this.faviconCache.keys().next().value!);
      let finish: (source?: string) => void = () => {};
      const pending = { expires: Infinity, value: new Promise<string | undefined>(resolve => { finish = resolve; }) };
      this.faviconCache.set(address, pending);
      const start = () => {
        this.faviconActive++;
        void (async () => {
          let source: string | undefined;
          try {
            if ([...this.faviconSites.values()].includes(address))
              source = await this.loadFavicon(new URL(address), AbortSignal.timeout(6500));
          } catch { /* An unavailable icon must not affect the site list. */ }
          finally {
            pending.expires = Date.now() + (source ? 600_000 : 60_000);
            finish(source);
            this.faviconActive--;
            this.faviconQueue.shift()?.();
          }
        })();
      };
      if (this.faviconActive < 4) start(); else this.faviconQueue.push(start);
      entry = pending;
    }
    const source = await entry.value;
    return this.faviconSites.get(id) === address ? source : undefined;
  }
  private async readSite(call: Call, id: string) {
    const result = site(await call('page_get_site', { site: id }));
    return result.id === id ? result : fail('invalid-response');
  }
  private async readVersions(call: Call, id: string) {
    return rows((await call('page_list_versions', { site: id })).versions, version)
      .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0));
  }
  detail(id: string): Promise<SiteResult<StepSiteDetail>> {
    return this.run(async call => ({ site: await this.readSite(call, id), versions: await this.readVersions(call, id) }));
  }
  address(id: string, version?: string): Promise<SiteResult<string>> {
    return this.run(async call => {
      const item = await this.readSite(call, id);
      if (version === undefined) return item.state === 'published' && item.liveUrl ? item.liveUrl : fail('preview');
      const selected = (await this.readVersions(call, id)).find(row => row.id === version);
      if (!selected || selected.revoked) return fail('preview');
      return siteWebUrl((await call('page_preview_mint', { site: id, version })).previewUrl) ?? fail('preview');
    });
  }
}
