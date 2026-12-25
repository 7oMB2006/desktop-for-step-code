const { DatabaseSync } = require('node:sqlite');
const { createHash, randomUUID } = require('node:crypto');
const { existsSync, mkdirSync, renameSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const databases = new Map();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const label = value => typeof value === 'string' && /^[\w./:@+-]{1,160}$/.test(value) ? value : null;
const validId = value => typeof value === 'string' && /^[\w-]{1,200}$/.test(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const counters = values => Array.isArray(values) && values.length === 4
  && values.every(n => Number.isSafeInteger(n) && n >= 0)
  && Number.isSafeInteger(values.reduce((a, b) => a + b));
const validFact = f => f && hex(f.id) && Number.isSafeInteger(f.at) && Number.isFinite(new Date(f.at).getTime())
  && (f.session === null || hex(f.session)) && ['assistant', 'maintenance'].includes(f.category)
  && (f.provider === null || label(f.provider)) && (f.model === null || label(f.model))
  && (f.usage === null || counters(f.usage));

function ledger(root) {
  if (databases.has(root)) return databases.get(root);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(root, 'usage.sqlite'), { timeout: 5000 });
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS usage_fact (
        id TEXT PRIMARY KEY, at INTEGER NOT NULL, session TEXT, category TEXT NOT NULL,
        provider TEXT, model TEXT, input INTEGER, output INTEGER, cached INTEGER, written INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS usage_fact_at ON usage_fact(at);
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    `);
    const insert = db.prepare(`
      INSERT INTO usage_fact SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ? > coalesce((SELECT cast(value AS INTEGER) FROM metadata WHERE key = 'clearedAt'), -1)
      ON CONFLICT(id) DO UPDATE SET
        provider = coalesce(usage_fact.provider, excluded.provider),
        model = coalesce(usage_fact.model, excluded.model),
        input = coalesce(usage_fact.input, excluded.input),
        output = coalesce(usage_fact.output, excluded.output),
        cached = coalesce(usage_fact.cached, excluded.cached),
        written = coalesce(usage_fact.written, excluded.written)
    `);
    const get = db.prepare('SELECT value FROM metadata WHERE key = ?');
    const set = db.prepare('INSERT OR REPLACE INTO metadata VALUES (?, ?)');
    const enrich = db.prepare('UPDATE usage_fact SET provider = coalesce(provider, ?), model = coalesce(model, ?) WHERE id = ?');
    const result = {
      get: key => get.get(key)?.value,
      set: (key, value) => set.run(key, value),
      add(fact) {
        const { id, at, session, category, provider, model, usage } = fact;
        insert.run(id, at, session, category, provider, model, ...(usage ?? [null, null, null, null]), at);
      },
      enrich({ id, provider, model }) { return enrich.run(label(provider), label(model), id).changes; },
      close() { db.close(); databases.delete(root); },
      transaction(fn) {
        db.exec('BEGIN IMMEDIATE');
        try { const value = fn(); db.exec('COMMIT'); return value; }
        catch (error) { db.exec('ROLLBACK'); throw error; }
      },
      range: db.prepare('SELECT * FROM usage_fact WHERE at >= ? AND at < ?'),
    };
    databases.set(root, result);
    return result;
  } catch (error) { db.close(); throw error; }
}

function entryFact(session, entry, provenance, subagent = false) {
  if (!validId(session) || !validId(entry.id) || entry.imported) return;
  const msg = entry.message;
  const assistant = entry.type === 'message' && msg?.role === 'assistant';
  const clm = entry.type === 'custom' && entry.customType === 'step-auto-clm-usage' && entry.data?.sessionId === session
    ? entry.data : undefined;
  let raw, category;
  if (assistant) { raw = msg.usage; category = 'assistant'; }
  else if (entry.type === 'message' && msg?.role === 'toolResult') raw = msg.usage;
  else if (entry.type === 'compaction' || entry.type === 'branch_summary') raw = entry.usage;
  else if (clm) raw = clm.usage;
  else return;
  if (!assistant && !clm && raw === undefined) return;
  const timestamp = entry.data?.startedAt ?? msg?.timestamp ?? entry.timestamp;
  const at = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
  if (!Number.isSafeInteger(at) || !Number.isFinite(new Date(at).getTime())) return;
  const values = raw && [raw.input, raw.output, raw.cacheRead, raw.cacheWrite];
  const usage = counters(values) ? values : null;
  // Providers can synthesize all-zero counters for a failed call that never reported usage.
  const failedWithoutUsage = (clm?.missingUsage || ['error', 'aborted'].includes(msg?.stopReason ?? clm?.stopReason))
    && usage?.every(n => n === 0);
  return {
    id: digest([session, entry.id]), at,
    session: assistant && !subagent && !/^(subagent|workflow)-/.test(session) ? digest(session) : null,
    category: category ?? 'maintenance',
    provider: label(msg?.provider ?? clm?.provider ?? clm?.requestedProvider ?? provenance?.requestedProvider),
    model: label(msg?.responseModel ?? msg?.model ?? clm?.model ?? clm?.requestedModel ?? provenance?.requestedModel),
    usage: failedWithoutUsage ? null : usage,
  };
}

function recordEntry(root, session, entry, subagent) {
  if (!validId(session) || entry.imported) return;
  const fact = entryFact(session, entry, undefined, subagent);
  const p = entry.type === 'custom' && entry.customType === 'step.usage_provenance' ? entry.data : undefined;
  const target = p?.usageEntryId ?? p?.summaryEntryId;
  const labels = p?.originSessionId === session && validId(target) ? {
    id: digest([session, target]), provider: label(p.requestedProvider), model: label(p.requestedModel),
  } : undefined;
  if (!fact && !labels) return;
  const pending = join(root, 'pending');
  try {
    const db = ledger(root);
    if (fact) return db.add(fact);
    // The fact can still be in the outbox when SQLite comes back online.
    if (db.enrich(labels) || !existsSync(pending)) return;
  } catch {}
  try {
    const key = randomUUID();
    mkdirSync(pending, { recursive: true, mode: 0o700 });
    const temporary = join(pending, `${key}.tmp`);
    writeFileSync(temporary, JSON.stringify(fact ?? labels), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temporary, join(pending, `${key}${fact ? '' : '.labels'}.json`));
  } catch {
    // Do not turn an already completed provider request into an agent retry.
    try { writeFileSync(join(root, 'write-incomplete'), '', { flag: 'a', mode: 0o600 }); } catch {}
    process.stderr.write('Desktop usage ledger: could not save a usage record\n');
  }
}

module.exports = { ledger, entryFact, recordEntry, validId, validFact, label };
