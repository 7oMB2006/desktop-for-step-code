import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

// The v0.1.5 scanner owns inventory, bounded projection, caching and lineage.
// Its private cache v1 retains provider/model/usage but never message content.
// Read only the matching complete cache and reconcile against the public result.
// Only the local Desktop view may fall back to unclassified native totals.
export async function scanDesktopUsage(upstream, sessions, cacheDir, now = new Date(), project) {
  const dates = Array.from({ length: 365 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 364 + i);
    return dateKey(d);
  });
  const roots = [sessions], cwd = project ?? sessions, scope = project === undefined ? 'all' : 'project';
  const native = await upstream.scanUsageOverview(roots, cacheDir, cwd, scope, AbortSignal.timeout(28000));
  if (project !== undefined && (native.days.length !== dates.length || native.days.some((day, i) => day.date !== dates[i])))
    throw new Error('Unexpected project usage range');
  const key = createHash('sha256').update(JSON.stringify([
    roots, cwd, scope, dates[0], dates.at(-1), Intl.DateTimeFormat().resolvedOptions().timeZone, 1,
  ])).digest('hex');
  let files;
  try {
    const path = join(cacheDir, `activity-${key}.jsonl`);
    if ((await stat(path)).size > 32 * 1024 * 1024) throw new Error('Cache limit');
    files = decodeCache(await readFile(path, 'utf8'), key);
  } catch (error) {
    if (project !== undefined) {
      // The native scanner does not write a cache for an initially empty inventory.
      if (error.code === 'ENOENT' && native.chats === 0 && native.days.every(day => day.tokens === 0 && day.chats === 0))
        return projectDesktopUsage(native, [], project);
      throw error;
    }
    return fallback(native);
  }
  // Remote totals require verifiable origins, even when the native project scan
  // counted an old copy whose lineage cannot be resolved. Never use its fallback.
  if (project !== undefined) return projectDesktopUsage(native, files, project);
  try { return projectDesktopUsage(native, files); }
  catch { return fallback(native); }
}

const dateKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const blankDay = date => ({ date, official: 0, custom: 0, unknown: 0, chats: 0,
  officialChats: 0, customChats: 0, samples: [], plan: null, api: null, usd: null });
// Reasoning/skill activity coverage does not limit the Token charts shown here.
const tokenLimits = native => native.limited.filter(reason =>
  !['Reasoning coverage is limited', 'Older sessions did not record activity'].includes(reason));
function fallback(native) {
  return { days: native.days.map(d => ({ ...blankDay(d.date), unknown: d.tokens, chats: d.chats })),
    chats: { all: native.chats, official: 0, custom: 0 }, scannedAt: Date.now(),
    limited: [...tokenLimits(native), 'detail-unavailable'] };
}
export function decodeCache(text, key) {
  const files = new Map();
  let matching = false, complete = false, count = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const frame = JSON.parse(line), d = frame.data;
    if (frame.type === 'usage-cache-meta') {
      if (d?.version !== 1 || d.key !== key) throw new Error('Cache identity');
      matching = true;
      complete = d.complete === true;
    } else {
      if (!matching || complete || frame.type !== 'usage-cache-file' || typeof d?.path !== 'string'
        || !Array.isArray(d.entries) || (count += d.entries.length) > 25000) throw new Error('Cache schema');
      const previous = files.get(d.path);
      if (d.chunk !== (previous?.chunks ?? 0)) throw new Error('Cache chunk');
      if (previous) { previous.entries.push(...d.entries); previous.chunks++; }
      else files.set(d.path, { ...d, chunks: 1 });
    }
  }
  if (!matching || !complete) throw new Error('Incomplete cache');
  return [...files.values()];
}
const validID = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id);
function normalized(raw) {
  if (!raw || ![raw.input, raw.output, raw.cacheRead, raw.cacheWrite]
    .every(n => Number.isSafeInteger(n) && n >= 0)) return;
  const total = raw.input + raw.output + raw.cacheRead + raw.cacheWrite;
  if (!Number.isSafeInteger(total)) return;
  return { input: raw.input, output: raw.output, cached: raw.cacheRead, written: raw.cacheWrite, total };
}
function picked(entry) {
  if (entry.type === 'message' && ['assistant', 'toolResult'].includes(entry.message?.role)) return entry.message.usage;
  if (['compaction', 'branch_summary'].includes(entry.type)) return entry.usage;
  if (entry.type === 'custom' && entry.customType === 'step-auto-clm-usage') return entry.data?.usage;
}

export function projectDesktopUsage(native, files, project) {
  const limited = new Set(tokenLimits(native)), days = new Map(native.days.map(d => [d.date, blankDay(d.date)]));
  const meta = new Map(), parents = new Map(), origins = new Map(), resolving = new Set();
  const scoped = project !== undefined;
  const projectKey = cwd => process.platform === 'win32' ? resolve(cwd).toLowerCase() : resolve(cwd);
  const target = scoped ? projectKey(project) : undefined;
  for (const file of files) {
    const sessionId = file.header?.id, manifests = new Map();
    let owned = false;
    for (const e of file.entries) if (e.customType === 'step.usage_lineage'
      && e.data?.version === 1 && e.data.sessionId === sessionId && e.data.origins && typeof e.data.origins === 'object') {
      owned = true;
      for (const [id, origin] of Object.entries(e.data.origins))
        if (origin && validID(origin.sessionId) && typeof origin.cwd === 'string' && ['user', 'subagent'].includes(origin.role))
          manifests.set(id, origin);
    }
    meta.set(file, { cap: file.entries.find(e => e.customType === 'step.activity_capabilities'
      && e.data?.sessionId === sessionId)?.data, ids: new Set(file.entries.map(e => String(e.id))), manifests, owned });
    parents.set(scoped ? projectKey(file.path) : file.path, file);
    for (const alias of file.aliases ?? []) parents.set(scoped ? projectKey(alias) : alias, file);
  }
  // Mirror native origin resolution before aggregating dimensions, then reconcile.
  const originFor = (file, id) => {
    const key = `${file.path}|${id}`;
    if (origins.has(key)) return origins.get(key);
    const m = meta.get(file), sessionId = String(file.header.id), cap = m.cap;
    let origin = { sessionId, cwd: cap?.parentCwd ?? file.header.cwd, role: file.header.origin === 'subagent' || cap?.sessionRole === 'subagent'
      || sessionId.startsWith('subagent-') || sessionId.startsWith('workflow-') ? 'subagent' : 'user' };
    if (resolving.has(key)) return scoped ? { ...origin, cwd: undefined } : origin;
    resolving.add(key);
    if (m.manifests.has(id)) origin = m.manifests.get(id);
    else if (!m.owned && typeof file.header.parentSession === 'string') {
      const parent = parents.get(scoped ? projectKey(file.header.parentSession) : resolve(file.header.parentSession));
      if (parent?.header && meta.get(parent)?.ids.has(id)) origin = originFor(parent, id);
      else if (scoped && !parent?.header) origin.cwd = undefined;
    }
    resolving.delete(key); origins.set(key, origin);
    return origin;
  };
  const seen = new Set(), chats = { all: new Set(), official: new Set(), custom: new Set() };
  const dayChats = new Map(), samples = new Map();
  for (const file of files) {
    if (!validID(file.header?.id)) continue;
    const provenance = new Map(file.entries.filter(e => !e.imported && e.customType === 'step.usage_provenance')
      .map(e => [e.data?.usageEntryId ?? e.data?.summaryEntryId, e.data]));
    for (let i = 0; i < file.entries.length; i++) {
      const e = file.entries[i], id = typeof e.id === 'string' ? e.id : `legacy-${i}`, origin = originFor(file, id);
      if (e.imported) continue;
      if (scoped) {
        if (typeof origin.cwd !== 'string' || !isAbsolute(origin.cwd)) {
          if (typeof file.header.cwd === 'string' && projectKey(file.header.cwd) === target) limited.add('unverified-origin');
          continue;
        }
        if (projectKey(origin.cwd) !== target) continue;
      }
      const rawTime = e.data?.startedAt ?? e.timestamp ?? e.message?.timestamp;
      const time = new Date(typeof rawTime === 'number' || typeof rawTime === 'string' ? rawTime : NaN);
      if (!Number.isFinite(time.getTime())) continue;
      const date = dateKey(time), day = days.get(date);
      if (!day) continue;
      const dc = dayChats.get(date) ?? { all: new Set(), official: new Set(), custom: new Set() };
      dayChats.set(date, dc);
      if (e.message?.role === 'user' && origin.role === 'user') {
        dc.all.add(origin.sessionId); chats.all.add(origin.sessionId);
      }
      const usage = normalized(picked(e)), unique = `${origin.sessionId}|${id}`;
      if (!usage || seen.has(unique)) continue;
      if (e.customType === 'step-auto-clm-usage' && e.data?.sessionId !== origin.sessionId) continue;
      seen.add(unique);
      const p = provenance.get(id);
      const trusted = p?.originSessionId === origin.sessionId ? p : undefined;
      const clm = e.customType === 'step-auto-clm-usage' ? e.data : undefined;
      const provider = e.message?.provider ?? clm?.provider ?? clm?.requestedProvider ?? trusted?.requestedProvider;
      const model = e.message?.responseModel ?? e.message?.model ?? clm?.model ?? clm?.requestedModel ?? trusted?.requestedModel;
      const source = ['step', 'step-api'].includes(provider) ? 'official' : typeof provider === 'string' && provider ? 'custom' : 'unknown';
      const label = typeof model === 'string' && model.trim() ? model.slice(0, 160) : '未记录模型';
      if (scoped && !Number.isSafeInteger(day.official + day.custom + day.unknown + usage.total)) {
        limited.add('token-overflow');
        continue;
      }
      day[source] += usage.total;
      if (source === 'unknown' && usage.total) limited.add('unknown-source');
      if (e.message?.role === 'assistant' && origin.role === 'user') {
        dc.all.add(origin.sessionId); chats.all.add(origin.sessionId);
        if (source !== 'unknown') { dc[source].add(origin.sessionId); chats[source].add(origin.sessionId); }
      }
      if (scoped) continue;
      const sampleKey = JSON.stringify([date, source, label, time.getHours()]);
      const sample = samples.get(sampleKey) ?? { source, model: label, hour: time.getHours(), input: 0, output: 0, cached: 0, written: 0, total: 0 };
      for (const field of ['input', 'output', 'cached', 'written', 'total']) sample[field] += usage[field];
      if (!samples.has(sampleKey)) { samples.set(sampleKey, sample); day.samples.push(sample); }
    }
  }
  for (const d of native.days) {
    const day = days.get(d.date), dc = dayChats.get(d.date);
    if (day.official + day.custom + day.unknown !== d.tokens) {
      if (!scoped) throw new Error('Native usage mismatch');
      limited.add('scope-reconciled');
    }
    day.chats = scoped ? dc?.all.size ?? 0 : d.chats;
    day.officialChats = dc?.official.size ?? 0;
    day.customChats = dc?.custom.size ?? 0;
  }
  return { days: [...days.values()], chats: { all: scoped ? chats.all.size : native.chats,
    official: chats.official.size, custom: chats.custom.size }, scannedAt: Date.now(),
    limited: scoped ? (limited.size ? ['coverage-limited'] : []) : [...limited] };
}
