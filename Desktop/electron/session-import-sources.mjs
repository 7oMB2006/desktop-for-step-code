import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdtemp, open, readdir, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { constants, zstdDecompressSync } from 'node:zlib';
import yauzl from 'yauzl';

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_SESSIONS = 500;
class BusyDatabaseError extends Error {}
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const string = (value, max = 4096) => typeof value === 'string' ? value.replace(/\0/gu, '').slice(0, max) : '';
const list = value => Array.isArray(value) ? value : [];
const digest = value => createHash('sha256').update(value).digest('hex');
const epoch = value => {
  const time = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? time : 0;
};
const inside = (root, path) => {
  const suffix = relative(root, path);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`);
};
const zeroUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });

function transcript(source, meta) {
  const sessionId = string(meta.id, 256);
  if (!sessionId) throw new Error('Missing source session');
  const entries = [], warnings = new Map();
  const result = { sessionId, title: string(meta.title, 120), cwd: string(meta.cwd), version: string(meta.version, 80),
    archived: Boolean(meta.archived), child: Boolean(meta.child), entries, warnings: [] };
  const warn = (code, n = 1) => { if (n) warnings.set(code, (warnings.get(code) ?? 0) + n); };
  const calls = new Map();
  function append(role, content, time, itemId, fields = {}) {
    if (!content.length) return;
    if (!result.title && role === 'user') result.title = content.filter(part => part.type === 'text')
      .map(part => part.text).join(' ').slice(0, 120);
    const timestamp = epoch(time);
    const message = { role, content, timestamp, ...fields };
    if (role === 'assistant') Object.assign(message, {
      provider: source, api: 'imported', model: 'historical', usage: zeroUsage(),
      stopReason: content.some(block => block.type === 'toolCall') ? 'toolUse' : 'stop',
    });
    entries.push({ type: 'message', id: randomUUID().replace(/-/gu, '').slice(0, 16),
      parentId: entries.at(-1)?.id ?? null, timestamp: new Date(timestamp).toISOString(), message,
      imported: { source, sessionId, itemId: string(itemId, 256) || String(entries.length) } });
  }
  const content = (blocks, role) => {
    if (typeof blocks === 'string') return blocks ? [{ type: 'text', text: blocks }] : [];
    const out = [];
    for (const block of list(blocks)) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text) out.push({ type: 'text', text: block.text });
      else if (block?.type === 'image' && role !== 'assistant' && /^image\/(?:png|jpeg|gif|webp)$/u.test(block.mimeType)
        && typeof block.data === 'string' && block.data.length <= 20_000_000 && /^[A-Za-z0-9+/=\r\n]+$/u.test(block.data))
        out.push({ type: 'image', data: block.data, mimeType: block.mimeType });
      else if (['file', 'image'].includes(block?.type)) warn('attachment_missing');
      else warn('unsupported_content');
    }
    return out;
  };
  function call(id, name, args) {
    id = string(id, 256);
    name = string(name, 100);
    if (!id || !name) { warn('unsupported_content'); return; }
    if (calls.has(id)) { warn('unsupported_content'); return; }
    const value = { type: 'toolCall', id: `history-${randomUUID()}`, name, arguments: object(args) };
    calls.set(id, { ...value, resolved: false });
    return value;
  }
  function output(id, blocks, time, itemId, isError) {
    const match = calls.get(string(id, 256));
    if (!match || match.resolved) { warn('tool_call_missing'); return; }
    match.resolved = true;
    const normalized = content(blocks, 'toolResult');
    append('toolResult', normalized.length ? normalized : [{ type: 'text', text: '' }],
      time, itemId, { toolCallId: match.id, toolName: match.name, isError: isError === true });
  }
  function finish() {
    if (!entries.some(entry => entry.message.role === 'user')) throw new Error('Source has no supported user transcript');
    warn('tool_result_missing', [...calls.values()].filter(value => !value.resolved).length);
    result.warnings = [...warnings].map(([code, count]) => ({ code, count }));
    return result;
  }
  return { append, call, content, output, warn, finish, result };
}

function jsonl(bytes) {
  const lines = bytes.toString('utf8').replace(/^\uFEFF/u, '').split(/\r?\n/u).filter(line => line.trim());
  if (!lines.length || lines.length > 200_000) throw new Error('Invalid record count');
  return lines.map(line => JSON.parse(line));
}

export function parseNativeSession(source, bytes) {
  const [header, ...records] = jsonl(bytes);
  if (header?.type !== 'session' || header.version !== 3 || typeof header.timestamp !== 'string'
    || typeof header.cwd !== 'string' || header.parentSession || header.origin === 'subagent')
    throw new Error('Not a native v3 conversation');
  const byId = new Map();
  for (const entry of records) {
    if (!entry || typeof entry.id !== 'string' || byId.has(entry.id)
      || entry.parentId !== null && typeof entry.parentId !== 'string') throw new Error('Invalid native branch');
    byId.set(entry.id, entry);
  }
  const chain = [], seen = new Set();
  for (let current = records.at(-1); current;) {
    if (seen.has(current.id)) throw new Error('Cycle in native branch');
    seen.add(current.id); chain.push(current);
    const next = byId.get(current.parentId);
    if (current.parentId && !next) throw new Error('Native branch parent is missing');
    current = next;
  }
  const tx = transcript(source, { ...header, version: 'JSONL v3' });
  tx.warn('inactive_branches_excluded', records.length - chain.length);
  for (const entry of chain.reverse()) {
    if (entry.type === 'session_info') tx.result.title = string(entry.name, 120) || tx.result.title;
    else if (entry.type === 'compaction' || entry.type === 'branch_summary') tx.warn('source_compaction');
    else if (entry.type === 'message') {
      const m = object(entry.message);
      if (m.role === 'user') tx.append('user', tx.content(m.content, 'user'), m.timestamp ?? entry.timestamp, entry.id);
      else if (m.role === 'assistant') {
        const blocks = list(m.content).flatMap(block => block?.type === 'toolCall'
          ? [tx.call(block.id, block.name, block.arguments)].filter(Boolean) : tx.content([block], 'assistant'));
        tx.append('assistant', blocks, m.timestamp ?? entry.timestamp, entry.id);
      } else if (m.role === 'toolResult') tx.output(m.toolCallId, m.content, m.timestamp ?? entry.timestamp, entry.id, m.isError);
      else tx.warn('source_instructions_excluded');
    } else if (entry.type === 'custom_message') tx.warn('source_instructions_excluded');
  }
  return tx.finish();
}

export function parsePartsSession(source, envelope) {
  const { info, messages } = object(envelope);
  if (!info || typeof info.id !== 'string' || typeof info.directory !== 'string' || typeof info.version !== 'string'
    || !Array.isArray(messages) || info.parentID || messages.length > 40_000)
    throw new Error('Not a root conversation export');
  const tx = transcript(source, { id: info.id, cwd: info.directory, title: info.title, version: info.version, archived: info.time?.archived });
  const boundary = object(info.revert);
  let foundBoundary = false;
  const messagesSeen = new Set();
  for (const item of messages) {
    const m = object(item?.info);
    if (typeof m.id !== 'string' || messagesSeen.has(m.id) || !Array.isArray(item.parts)
      || m.sessionID && m.sessionID !== info.id) throw new Error('Invalid conversation message');
    messagesSeen.add(m.id);
    const revertHere = m.id === boundary.messageID;
    if (revertHere && !boundary.partID) { foundBoundary = true; break; }
    if (!['user', 'assistant'].includes(m.role)) { tx.warn('unsupported_item'); continue; }
    if (m.system) tx.warn('source_instructions_excluded');
    let blocks = [];
    let sequence = 0;
    const flush = () => { tx.append(m.role, blocks, m.time?.created, `${m.id}:${sequence++}`); blocks = []; };
    for (const part of item.parts) {
      if (revertHere && part?.id === boundary.partID) { foundBoundary = true; break; }
      if (part?.type === 'tool' && m.role === 'assistant') {
        const state = object(part.state);
        const tool = tx.call(part.callID, part.tool, state.input);
        if (tool) {
          blocks.push(tool); flush();
          if (state.status === 'completed' || state.status === 'error')
            tx.output(part.callID, string(state.output ?? state.error, 1_000_000), state.time?.end ?? m.time?.created, part.id, state.status === 'error');
          tx.warn('attachment_missing', list(state.attachments).length);
        }
      } else if (part?.type === 'file' && m.role === 'user') {
        const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/u.exec(string(part.url, 20_000_100));
        if (match) blocks.push({ type: 'image', mimeType: match[1], data: match[2] });
        else tx.warn('attachment_missing');
      } else if (part?.type === 'subtask') tx.warn('child_history_excluded');
      else if (part?.type === 'compaction') tx.warn('source_compaction');
      else if (!['step-start', 'step-finish', 'snapshot', 'patch'].includes(part?.type))
        blocks.push(...tx.content([part], m.role));
    }
    flush();
    if (revertHere) break;
  }
  if (boundary.messageID) {
    if (!foundBoundary) throw new Error('Invalid rollback boundary');
    tx.warn('rolled_back_history');
  }
  return tx.finish();
}

export function parseDshSession(bytes, omitted = {}, skipChild = false) {
  const [header, ...events] = jsonl(bytes);
  if (header?.type !== 'session' || ![0, 4].includes(header.version) || !Number.isSafeInteger(header.createdAt)
    || !Number.isSafeInteger(header.delegationDepth) || header.delegationDepth < 0)
    throw new Error('Not a supported DSH session artifact');
  if (header.delegationDepth !== 0 || header.parentSession || header.origin === 'subagent') {
    if (skipChild) return;
    throw new Error('Not a DSH root session');
  }
  const tx = transcript('dsh', { ...header, version: `JSONL v${header.version}` });
  tx.warn('child_history_excluded', omitted.children ?? 0);
  tx.warn('attachment_missing', omitted.media ?? 0);
  for (const entry of events) {
    const data = object(entry?.data);
    if (entry?.type === 'session/title') {
      tx.result.title = string(data.title, 120) || tx.result.title;
    } else if (entry?.type === 'user/message' && data.role === 'user') {
      if (entry.surfaceOp && entry.surfaceOp !== 'append' || data.source?.kind !== 'user') { tx.warn('source_instructions_excluded'); continue; }
      tx.append('user', tx.content(data.content, 'user'), entry.time, String(entry.seq));
    } else if (entry?.type === 'assistant/message') {
      if (entry.surfaceOp && entry.surfaceOp !== 'append' || data.message?.role !== 'assistant') { tx.warn('unsupported_item'); continue; }
      const parts = list(data.message.content);
      tx.append('assistant', tx.content(parts, 'assistant'), entry.time, String(entry.seq));
    } else if (entry?.type === 'tool/call') {
      let args;
      try { args = JSON.parse(data.arguments); } catch { args = { raw: string(data.arguments) }; tx.warn('tool_arguments_as_text'); }
      const tool = tx.call(data.callId, data.name, args);
      if (tool) tx.append('assistant', [tool], entry.time, String(entry.seq));
    } else if (entry?.type === 'tool/result') {
      tx.output(data.message?.toolCallId ?? data.message?.callId ?? data.callId,
        data.message?.content ?? data.content ?? string(data.output), entry.time, String(entry.seq),
        Boolean(data.error) || data.message?.isError === true || data.isError === true);
    } else if (entry?.type?.startsWith('compaction/')) tx.warn('source_compaction');
    else if (entry?.type === 'request/header') tx.warn('source_instructions_excluded');
  }
  return tx.finish();
}

async function stableRead(path, limit = MAX_BYTES) {
  if (await realpath(path) !== path) throw new Error('Source moved');
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.size > limit) throw new Error('Source size or type not supported');
  const file = await open(path, 'r');
  const same = info => info.ino === before.ino && info.dev === before.dev && info.size === before.size
    && info.mtimeMs === before.mtimeMs;
  try {
    if (!same(await file.stat())) throw new Error('Source changed');
    const bytes = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== before.size || !same(await file.stat()) || !same(await lstat(path)) || await realpath(path) !== path)
      throw new Error('Source changed');
    return { bytes: bytes.subarray(0, offset), modified: before.mtime.toISOString() };
  } finally { await file.close(); }
}

async function collect(stream, maximum = MAX_BYTES) {
  let size = 0;
  const chunks = [];
  for await (const bytes of stream) {
    size += bytes.length;
    if (size > maximum) throw new Error('Expanded source exceeds limit');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size);
}

async function zipDshArtifact(bytes) {
  const zip = await new Promise((yes, no) => yauzl.fromBuffer(bytes, { lazyEntries: true, strictFileNames: true }, (error, zip) => error ? no(error) : yes(zip)));
  return new Promise((yes, no) => {
    let root, count = 0, children = 0, media = 0;
    const finish = (error, value) => { zip.close(); if (error) no(error); else yes(value); };
    zip.on('error', error => finish(error));
    zip.on('entry', entry => {
      if (++count > 5000) { finish(new Error('Too many DSH archive entries')); return; }
      const name = entry.fileName;
      if (name.startsWith('subagents/') && !name.endsWith('/')) children++;
      else if (name.startsWith('media/') && !name.endsWith('/')) media++;
      else if (/^[^/]+\.jsonl(?:\.zstd)?$/iu.test(name)) {
        if (root || entry.uncompressedSize > MAX_BYTES) { finish(new Error('Invalid DSH root artifact')); return; }
        root = entry;
      }
      zip.readEntry();
    });
    zip.on('end', () => {
      if (!root) { finish(new Error('Missing DSH root artifact')); return; }
      zip.openReadStream(root, (error, stream) => {
        if (error) { finish(error); return; }
        void collect(stream).then(data => finish(null, { data, name: root.fileName, children, media }), finish);
      });
    });
    zip.readEntry();
  });
}

function decodeDshFrames(bytes) {
  let offset = 0, size = 0;
  const frames = [];
  // The Node API decodes only the first frame. DSH appends standard, independent frames.
  while (offset < bytes.length) {
    const from = offset;
    if (frames.length >= 65_536 || bytes.readUInt32LE(offset) !== 0xfd2fb528)
      throw new Error('Invalid DSH frame format');
    offset += 4;
    const descriptor = bytes.readUInt8(offset++);
    if (descriptor & 0x18) throw new Error('Reserved DSH frame flags');
    const single = Boolean(descriptor & 0x20);
    const width = descriptor >>> 6;
    offset += (single ? 0 : 1) + [0, 1, 2, 4][descriptor & 3] + (width ? 2 ** width : Number(single));
    let last = false;
    while (!last) {
      const block = bytes.readUIntLE(offset, 3);
      const kind = (block >>> 1) & 3;
      if (kind === 3) throw new Error('Reserved DSH block type');
      offset += 3 + (kind === 1 ? 1 : block >>> 3);
      last = Boolean(block & 1);
    }
    if (descriptor & 4) offset += 4;
    if (offset > bytes.length) throw new Error('Incomplete DSH frame');
    const frame = zstdDecompressSync(bytes.subarray(from, offset), {
      maxOutputLength: Math.max(1, MAX_BYTES - size),
      params: { [constants.ZSTD_d_windowLogMax]: 26 },
    });
    size += frame.length;
    if (size > MAX_BYTES) throw new Error('Expanded source exceeds limit');
    frames.push(frame);
  }
  return Buffer.concat(frames, size);
}

async function readDsh(path, bytes, skipChild) {
  const artifact = /\.zip$/iu.test(path) ? await zipDshArtifact(bytes) : { data: bytes, name: path };
  const data = /\.zstd$/iu.test(artifact.name) ? decodeDshFrames(artifact.data) : artifact.data;
  return { parsed: parseDshSession(data, artifact, skipChild), fingerprint: digest(data) };
}

async function noDatabaseJournal(path) {
  for (const suffix of ['-wal', '-journal']) {
    const info = await lstat(path + suffix).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info && (info.size || !info.isFile() || info.isSymbolicLink())) throw new BusyDatabaseError();
  }
}

function immutableDatabase(path) {
  const url = pathToFileURL(path);
  url.searchParams.set('immutable', '1');
  return new DatabaseSync(url, { readOnly: true, allowExtension: false });
}

const databaseTables = db => new Set(db.prepare(
  "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'").all().map(row => row.name));

async function readZcode(path, query) {
  await noDatabaseJournal(path);
  const { bytes, modified } = await stableRead(path);
  await noDatabaseJournal(path);
  if (bytes.subarray(0, 16).toString('ascii') !== 'SQLite format 3\0') throw new Error('Not a SQLite database');
  // SQLite never receives the source path, even in read-only WAL mode.
  const temp = await mkdtemp(join(tmpdir(), 'dfsc-zcode-migration-'));
  const snapshot = join(temp, 'snapshot.sqlite');
  let db;
  try {
    await writeFile(snapshot, bytes, { flag: 'wx', mode: 0o600 });
    db = immutableDatabase(snapshot);
    db.exec('PRAGMA trusted_schema = OFF');
    const tables = databaseTables(db);
    if (!['schema_migration', 'session_entry', 'session', 'message', 'part'].every(name => tables.has(name))
      || !db.prepare("SELECT 1 FROM schema_migration WHERE id = '0001_base_session_store'").get())
      throw new Error('Not a supported ZCode CLI database');
    return query(db, modified);
  } finally {
    db?.close();
    await unlink(snapshot).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(temp);
  }
}

async function readOpenCodeDatabase(path, query) {
  await noDatabaseJournal(path);
  if (await realpath(path) !== path) throw new Error('Source moved');
  const before = await lstat(path, { bigint: true });
  if (!before.isFile()) throw new Error('Invalid OpenCode database');
  // Immutable prevents creating sidecars. Discard reads if an external writer
  // touches the database or leaves journal data before the read settles.
  const db = immutableDatabase(path);
  let result;
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    const tables = databaseTables(db);
    if (!['__drizzle_migrations', 'session', 'message', 'part'].every(name => tables.has(name)))
      throw new Error('Not a supported OpenCode database');
    result = query(db, before.mtime.toISOString());
  } finally { db.close(); }
  const after = await lstat(path, { bigint: true });
  await noDatabaseJournal(path);
  if (await realpath(path) !== path || ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some(key => before[key] !== after[key]))
    throw new BusyDatabaseError();
  return result;
}

const databaseSessionInfo = row => ({
  id: row.id, directory: row.directory, title: row.title, version: row.version,
  time: { created: row.time_created, updated: row.time_updated, archived: row.time_archived },
  revert: row.revert ? JSON.parse(row.revert) : undefined,
});
const sessionColumns = 'id, directory, title, version, time_created, time_updated, time_archived, revert';
const databaseTranscript = (source, db, id) => {
  const row = db.prepare(`SELECT ${sessionColumns} FROM session WHERE id = ? AND parent_id IS NULL`).get(id);
  if (!row) throw new Error('Session no longer exists');
  let remaining = MAX_BYTES;
  function* readRows(table) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(col => col.name);
    const order = columns.includes('sequence') ? 'sequence IS NULL, sequence, time_created, id' : 'time_created, id';
    const rows = db.prepare(`SELECT id, time_created, length(CAST(data AS BLOB)) AS bytes${table === 'part' ? ', message_id' : ''}
      FROM ${table} WHERE session_id = ? ORDER BY ${order} LIMIT 40001`);
    const data = db.prepare(`SELECT data FROM ${table} WHERE id = ? AND session_id = ?`);
    let count = 0;
    for (const item of rows.iterate(id)) {
      if (++count > 40_000 || !Number.isSafeInteger(item.bytes) || (remaining -= item.bytes) < 0)
        throw new Error('Transcript exceeds record or byte limit');
      yield { ...item, data: data.get(item.id, id).data };
    }
  }
  const parts = new Map();
  for (const part of readRows('part')) {
    const items = parts.get(part.message_id) ?? [];
    items.push({ ...object(JSON.parse(part.data)), id: part.id });
    parts.set(part.message_id, items);
  }
  const envelope = { info: databaseSessionInfo(row), messages: Array.from(readRows('message'), item => ({
    info: { ...object(JSON.parse(item.data)), id: item.id, time: { created: item.time_created } }, parts: parts.get(item.id) ?? [],
  })) };
  return { parsed: parsePartsSession(source, envelope), fingerprint: digest(JSON.stringify(envelope)) };
};

export async function discoverExternalSessions(source, input, activeSessionRoot) {
  const error = code => ({ source, code, message: 'Unreadable source, unsupported format, or source limit reached.' });
  const root = await realpath(input).catch(cause => {
    if (cause.code !== 'ENOENT' && cause.code !== 'ENOTDIR') throw cause;
  });
  if (!root) return { files: [], errors: [error('not-found')] };
  const active = await realpath(activeSessionRoot).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return resolve(activeSessionRoot);
  });
  if (inside(root, active) || inside(active, root)) throw new Error('Select an external session source');
  const errors = [], files = [];
  const databaseFile = /\.(?:sqlite|db)$/iu;
  const match = source === 'zcode' ? databaseFile : source === 'opencode' ? /\.(?:json|sqlite|db)$/iu
    : source === 'dsh' ? /\.(?:zip|jsonl(?:\.zstd)?)$/iu : /\.jsonl$/iu;
  const add = (path, metadata, read) => {
    const candidate = { id: randomUUID(), source, ...metadata, requiresDestination: true };
    files.push({ candidate, path, root, read });
  };
  let visited = 0, budget = 256 * 1024 * 1024;
  async function inspect(path, inDirectory = false) {
    if (!match.test(path)) return;
    const openCodeDb = source === 'opencode' && databaseFile.test(path);
    if (openCodeDb && inDirectory && basename(path).toLowerCase() !== 'opencode.db') return;
    const info = await lstat(path);
    const scanBytes = openCodeDb ? 4096 : info.size;
    if (scanBytes > budget) { errors.push(error()); budget = 0; return; }
    budget -= scanBytes;
    try {
      if (source === 'zcode' || openCodeDb) {
        const readDatabase = openCodeDb ? readOpenCodeDatabase : readZcode;
        const { rows, modified } = await readDatabase(path, (db, modified) => ({
          rows: db.prepare(`SELECT id, title, directory, version, time_archived, time_updated FROM session
            WHERE parent_id IS NULL ORDER BY time_updated DESC, id DESC LIMIT ?`).all(MAX_SESSIONS - files.length + 1),
          modified,
        }));
        if (rows.length > MAX_SESSIONS - files.length) errors.push(error());
        for (const row of rows.slice(0, MAX_SESSIONS - files.length)) {
          const time = epoch(row.time_updated);
          add(path, { sessionId: row.id, title: string(row.title, 120) || basename(path), cwd: string(row.directory),
            archived: row.time_archived !== null, modified: time ? new Date(time).toISOString() : modified, version: string(row.version) },
          () => readDatabase(path, db => databaseTranscript(source, db, row.id)));
        }
      } else {
        const read = async (skipChild = false) => {
          const { bytes, modified } = await stableRead(path);
          if (source === 'dsh') return { ...await readDsh(path, bytes, skipChild), modified };
          const parsed = source === 'opencode' ? parsePartsSession(source, JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')))
            : parseNativeSession(source, bytes);
          return { parsed, fingerprint: digest(bytes), modified };
        };
        const { parsed, modified } = await read(inDirectory);
        if (!parsed) return;
        add(path, { sessionId: parsed.sessionId, title: parsed.title || basename(path), cwd: parsed.cwd,
          archived: parsed.archived, version: parsed.version, modified }, read);
      }
    } catch (cause) {
      if (errors.length < 100) errors.push(error(cause instanceof BusyDatabaseError ? 'database-busy' : undefined));
    }
  }
  async function walk(path, depth) {
    if (depth > 12 || files.length >= MAX_SESSIONS || visited >= 6000 || budget <= 0) { if (!errors.length) errors.push(error()); return; }
    if (await realpath(path) !== path) return;
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries) {
      if (++visited > 6000 || files.length >= MAX_SESSIONS || budget <= 0) { if (!errors.length) errors.push(error()); break; }
      if (entry.isSymbolicLink()) continue;
      const file = join(path, entry.name);
      if (entry.isDirectory() && !/^(\.|node_modules$|attachments$|subagents$|media$)/iu.test(entry.name))
        await walk(file, depth + 1);
      else if (entry.isFile()) await inspect(file, true);
    }
  }
  const info = await lstat(root);
  if (info.isDirectory()) await walk(root, 0);
  else if (info.isFile() && match.test(root)) await inspect(root);
  else errors.push(error());
  return { files, errors };
}
