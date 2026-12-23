import { existsSync } from 'node:fs';
import { open, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { entryFact, label, ledger, validFact, validId } from './usage-ledger.cjs';

async function* sessionFiles(dir) {
  let files;
  try { files = await readdir(dir, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const file of files) {
    const path = join(dir, file.name);
    if (file.isDirectory()) yield* sessionFiles(path);
    else if (file.isFile() && file.name.endsWith('.jsonl')) yield path;
  }
}

async function migrateFile(path, db, cutoff) {
  const file = await open(path);
  const origins = new Map(), provenance = new Map(), candidates = [];
  let header, subagent = false, incomplete = false, imported = false;
  try {
    for await (const line of file.readLines()) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { incomplete = true; continue; }
      if (!header) {
        if (e?.type !== 'session' || !validId(e.id)) return false;
        header = e;
        subagent = header.origin === 'subagent';
        if (Date.parse(header.timestamp) > cutoff) return true;
        continue;
      }
      if (!e || typeof e !== 'object') { incomplete = true; continue; }
      if (e.imported) continue;
      const d = e.data;
      switch (e.customType) {
        case 'stepcode.session-import': imported = true; break;
        case 'step.activity_capabilities':
          if (d?.sessionId === header.id && d.sessionRole === 'subagent') subagent = true;
          break;
        case 'step.usage_provenance':
          if (d?.originSessionId === header.id && validId(d.usageEntryId ?? d.summaryEntryId))
            provenance.set(d.usageEntryId ?? d.summaryEntryId, d);
          break;
        case 'step.usage_lineage':
          if (d?.version === 1 && d.sessionId === header.id && d.origins) {
            for (const [id, origin] of Object.entries(d.origins))
              if (validId(id) && validId(origin?.sessionId)) origins.set(id, origin.sessionId);
          }
          break;
      }
      const fact = entryFact(header.id, e);
      if (fact && fact.at <= cutoff) candidates.push({ fact, id: e.id, written: Date.parse(e.timestamp) });
    }
  } finally { await file.close(); }
  if (!header) return !incomplete;
  const started = Date.parse(header.timestamp);
  db.transaction(() => {
    for (const { fact, id, written } of candidates) {
      if (origins.has(id) && origins.get(id) !== header.id) continue;
      // Old copies may lack lineage. Do not count their pre-fork/import history as local use.
      if ((header.parentSession || imported) && !(written > started)) {
        incomplete = true;
        continue;
      }
      const p = provenance.get(id);
      if (p) {
        fact.provider ??= label(p.requestedProvider);
        fact.model ??= label(p.requestedModel);
      }
      if (subagent) fact.session = null;
      db.add(fact);
    }
  });
  return !incomplete;
}

export async function migrateUsage(root, sessions) {
  const db = ledger(root);
  if (db.get('migrated')) return;
  const cutoff = Number(db.get('migrationCutoff')) || Date.now();
  db.set('migrationCutoff', String(cutoff));
  let incomplete = false;
  for await (const path of sessionFiles(sessions)) {
    try { if (!await migrateFile(path, db, cutoff)) incomplete = true; }
    catch (error) {
      if (error.code?.startsWith('ERR_SQLITE')) throw error;
      incomplete = true;
    }
  }
  db.set('migrated', incomplete ? 'partial' : 'complete');
}

export async function recoverUsage(root) {
  const dir = join(root, 'pending'), db = ledger(root);
  let files;
  try { files = await readdir(dir, { withFileTypes: true }); }
  catch (error) { return error.code === 'ENOENT'; }
  let complete = true;
  // Drain facts before their optional attribution, regardless of directory order.
  files.sort((a, b) => Number(a.name.endsWith('.labels.json')) - Number(b.name.endsWith('.labels.json')));
  for (const file of files) {
    if (!file.isFile()) continue;
    if (/^[\da-f-]{36}\.tmp$/.test(file.name)) complete = false;
    if (!/^[\da-f-]{36}(\.labels)?\.json$/.test(file.name)) continue;
    const path = join(dir, file.name);
    try {
      const handle = await open(path);
      let fact;
      try {
        if ((await handle.stat()).size > 2048) throw new Error('Oversized pending usage fact');
        fact = JSON.parse(await handle.readFile('utf8'));
      } finally { await handle.close(); }
      if (file.name.endsWith('.labels.json')) {
        if (typeof fact?.id !== 'string' || !/^[a-f0-9]{64}$/.test(fact.id)) throw new Error('Invalid attribution');
        if (!db.enrich(fact) && !complete) continue;
      } else {
        if (!validFact(fact)) throw new Error('Invalid pending usage fact');
        db.add(fact);
      }
      await unlink(path);
    } catch (error) { if (error.code !== 'ENOENT') complete = false; }
  }
  return complete;
}

const dateKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const sets = () => ({ all: new Set(), official: new Set(), custom: new Set() });
const counts = value => Object.fromEntries(Object.entries(value).map(([key, set]) => [key, set.size]));

export function readUsage(root, now = new Date(), recovered = true) {
  const localDay = offset => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  const days = new Map(Array.from({ length: 365 }, (_, i) => {
    const date = dateKey(localDay(i - 364));
    return [date, { date, official: 0, custom: 0, unknown: 0, chats: 0, officialChats: 0,
      customChats: 0, plan: null, api: null, usd: null, samples: [] }];
  }));
  const db = ledger(root), chats = sets(), byDay = new Map(), samples = new Map(), limited = new Set();
  if (db.get('migrated') !== 'complete') limited.add('legacy-incomplete');
  if (!recovered || existsSync(join(root, 'write-incomplete'))) limited.add('write-incomplete');
  for (const row of db.range.iterate(+localDay(-364), +localDay(1))) {
    if (row.input === null) { limited.add('usage-unreported'); continue; }
    const time = new Date(row.at), date = dateKey(time), day = days.get(date);
    if (!day) continue;
    const source = ['step', 'step-api'].includes(row.provider) ? 'official' : row.provider ? 'custom' : 'unknown';
    const total = row.input + row.output + row.cached + row.written;
    if (!Number.isSafeInteger(day.official + day.custom + day.unknown + total)) {
      limited.add('usage-overflow'); continue;
    }
    day[source] += total;
    if (total && source === 'unknown') limited.add('unknown-source');
    if (row.session) {
      const sessionSets = byDay.get(date) ?? sets();
      byDay.set(date, sessionSets);
      for (const group of [chats, sessionSets]) {
        group.all.add(row.session);
        if (source !== 'unknown') group[source].add(row.session);
      }
    }
    const model = row.model ?? '\u672a\u8bb0\u5f55\u6a21\u578b', hour = time.getHours();
    const key = JSON.stringify([date, source, model, hour]);
    let sample = samples.get(key);
    if (!sample) {
      sample = { source, model, hour, input: 0, output: 0, cached: 0, written: 0, total: 0 };
      samples.set(key, sample);
      day.samples.push(sample);
    }
    for (const field of ['input', 'output', 'cached', 'written']) sample[field] += row[field];
    sample.total += total;
  }
  for (const [date, group] of byDay) {
    const day = days.get(date);
    [day.chats, day.officialChats, day.customChats] = [group.all.size, group.official.size, group.custom.size];
  }
  return { days: [...days.values()], chats: counts(chats), scannedAt: Date.now(), limited: [...limited] };
}
