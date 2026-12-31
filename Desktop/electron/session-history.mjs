import { constants, createReadStream } from 'node:fs';
import { open, realpath, stat, lstat, mkdir, writeFile, readFile, link, unlink } from 'node:fs/promises';
import { relative, isAbsolute, join, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';

export const MAX_HISTORY_PREVIEW_BYTES = 12 * 1024 * 1024;
export const MAX_HISTORY_SOURCE_BYTES = 32 * 1024 * 1024;
export const MAX_HISTORY_RESPONSE_BYTES = 24 * 1024 * 1024;

export class HistoryReadError extends Error {
  constructor(reason) { super(`history:${reason}`); this.reason = reason; }
}
const identity = value => ({
  dev: value.dev, ino: value.ino, size: value.size, mtimeMs: value.mtimeMs, ctimeMs: value.ctimeMs,
});
const sameFile = (a, b) => Object.keys(a).every(key => a[key] === b[key]);
export async function assertHistoryUnchanged(root, file, source) {
  const [directory, canonical] = await Promise.all([realpath(root), realpath(file)]);
  if (directory !== source.directory || canonical !== source.canonical
    || !sameFile(source.identity, identity(await stat(canonical)))) throw new HistoryReadError('changed');
}

// The upstream open/load helpers may migrate or repair files. Preview only reads
// bytes and uses the upstream in-memory migration and context projection.
export async function readHistorySource(upstream, root, file, sessionId, maxBytes = MAX_HISTORY_SOURCE_BYTES, includeContext = true, cwd, preview = false) {
  if (!root || typeof file !== 'string' || typeof sessionId !== 'string') throw new Error('Invalid history request');
  const [directory, canonical] = await Promise.all([realpath(root), realpath(file)]);
  const rel = relative(directory, canonical);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\'))
    throw new Error('History is outside Desktop storage');
  const handle = await open(canonical, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new HistoryReadError('unavailable');
    if (before.size > Math.min(maxBytes, MAX_HISTORY_SOURCE_BYTES)) throw new HistoryReadError('source-limit');
    const buffer = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const after = await handle.stat();
    if (length !== before.size || !sameFile(identity(before), identity(after))) throw new HistoryReadError('changed');
    const source = { directory, canonical, identity: identity(before) };
    await assertHistoryUnchanged(root, file, source);
    const bytes = buffer.subarray(0, length);
    let values = upstream.parseSessionEntries(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const header = values[0];
    if (header?.type !== 'session' || header.id !== sessionId || typeof header.cwd !== 'string')
      throw new Error('History identity changed');
    if (header.version > upstream.CURRENT_SESSION_VERSION) throw new HistoryReadError('future-format');
    if (hasRawSessionImages(values)) {
      if (typeof upstream.hydrateSessionImageEntries !== 'function') throw new HistoryReadError('attachment-format');
      // Use the authorized requested path, not a canonicalized alias that might
      // hide a redirect. The worker receives the project from Electron main.
      try {
        values = upstream.hydrateSessionImageEntries(values, { root, file, cwd: cwd ?? header.cwd, sessionId },
          Math.min(maxBytes, MAX_HISTORY_RESPONSE_BYTES));
      } catch (error) {
        if (!preview || error?.reason !== 'attachment-limit') throw error;
        // Keep the original branch and block indices. Never send unresolved file
        // references to the renderer or use substitutes for copy/resume.
        for (const entry of values) {
          const content = entry?.type === 'message' ? entry.message?.content
            : entry?.type === 'custom_message' ? entry.content : undefined;
          if (!Array.isArray(content)) continue;
          for (const [index, block] of content.entries()) {
            if (block?.type === 'dfsc_image_ref' || block?.type === 'image')
              content[index] = { type: 'image', mimeType: 'desktop/deferred-image' };
          }
        }
      }
    }
    upstream.migrateSessionEntries(values);
    const entries = values.filter(value => value.type !== 'session');
    const byId = new Map();
    for (const entry of entries) {
      if (typeof entry.id !== 'string' || byId.has(entry.id)) throw new Error('Invalid history identity');
      byId.set(entry.id, entry);
    }
    const leafId = entries.at(-1)?.id ?? null;
    const visited = new Set();
    for (let id = leafId; id;) {
      if (visited.has(id) || !byId.has(id)) throw new Error('Invalid history branch');
      visited.add(id);
      id = byId.get(id).parentId;
    }
    const result = {
      sessionId, cwd: header.cwd, header, entries, leafId, source,
      version: createHash('sha256').update(bytes).digest('hex'),
      ...(includeContext ? { messages: upstream.buildSessionContext(entries, leafId, byId).messages } : {}),
    };
    return result;
  } finally { await handle.close(); }
}

export function hasRawSessionImages(entries) {
  return entries.some(entry => {
    const content = entry?.type === 'message' ? entry.message?.content
      : entry?.type === 'custom_message' ? entry.content : undefined;
    return Array.isArray(content) && content.some(block => block?.type === 'dfsc_image_ref'
      || (block?.type === 'image' && 'attachment' in block));
  });
}

const key = path => process.platform === 'win32' ? path.toLowerCase() : path;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const scopeFor = (cwd, sessionId, suffix) =>
  digest(JSON.stringify([key(cwd), sessionId, key(suffix.split(sep).join('/'))]));

// Text histories keep their original headers. Scan without buffering a
// potentially oversized transcript or losing a marker at a chunk boundary.
async function hasImageMarker(file) {
  const marker = Buffer.from('"dfsc_image_ref"');
  let tail = Buffer.alloc(0);
  for await (const chunk of createReadStream(file)) {
    const bytes = Buffer.concat([tail, chunk]);
    if (bytes.includes(marker) || bytes.includes('"attachment"')) return true;
    tail = bytes.subarray(1 - marker.length);
  }
  return false;
}

// A renamed directory has no realpath. Only an explicit project relocation
// can supply its former canonical name. Mirror session-images.ts v1 for this
// source only; the runtime always authenticates the complete destination.
async function readRelocatedImage(directory, scope, block) {
  if (block.scope !== scope) throw new Error('attachment-scope');
  if (block.version !== 1 || typeof block.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(block.sha256)
    || typeof block.mimeType !== 'string' || !/^image\/(?:png|jpeg|gif|webp)$/.test(block.mimeType)
    || !Number.isSafeInteger(block.bytes) || block.bytes <= 0 || block.bytes > 12 * 1024 * 1024
    || 'data' in block || 'attachment' in block) throw new Error('attachment-invalid');
  try {
    for (const part of ['.dfsc-images-v1', scope]) {
      directory = join(directory, part);
      if (!(await lstat(directory)).isDirectory() || key(await realpath(directory)) !== key(directory))
        throw new Error('attachment-scope');
    }
    const path = join(directory, block.sha256);
    const before = await lstat(path, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || key(await realpath(path)) !== key(path))
      throw new Error('attachment-scope');
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const current = await handle.stat({ bigint: true });
      if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino
        || current.nlink !== 1n || key(await realpath(path)) !== key(path)) throw new Error('attachment-scope');
      if (current.size !== BigInt(block.bytes)) throw new Error('attachment-corrupt');
      const data = Buffer.alloc(block.bytes);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
        if (!bytesRead) throw new Error('attachment-corrupt');
        offset += bytesRead;
      }
      if ((await handle.stat()).size !== data.length) throw new Error('attachment-corrupt');
      return data;
    } finally { await handle.close(); }
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('attachment-missing');
    throw error;
  }
}

// Only the host can request this operation.
export async function stageSessionMove(upstream, root, { file, sessionId, cwd, destination, token, relocation }) {
  if (!/^[a-f0-9-]{36}$/.test(token) || !isAbsolute(destination) || !isAbsolute(cwd))
    throw new Error('attachment-invalid');
  if (!upstream.hydrateSessionImageEntries) throw new Error('attachment-format');
  const directory = await realpath(root);
  const suffix = relative(directory, file);
  if (!suffix || isAbsolute(suffix) || suffix.split(sep)[0] === '..' || !file.endsWith('.jsonl')
    || suffix.split(sep)[0].toLowerCase() === '.dfsc-images-v1'
    || key(await realpath(file)) !== key(file)) throw new Error('attachment-scope');
  const before = await lstat(file);
  if (!before.isFile() || before.nlink !== 1) throw new Error('attachment-scope');
  if (relocation && !await hasImageMarker(file)) return null;
  if (before.size > 64 * 1024 * 1024) throw new Error('attachment-limit');
  const bytes = await readFile(file);
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split(/(?<=\n)/);
  const rows = [];
  const indices = [];
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    rows.push(JSON.parse(line));
    indices.push(i);
  }
  const header = rows[0];
  if (header?.type !== 'session' || header.id !== sessionId || typeof header.cwd !== 'string'
    || rows.slice(1).some(row => row.type === 'session')) throw new Error('attachment-scope');
  if (header.version > upstream.CURRENT_SESSION_VERSION) throw new Error('attachment-format');
  const auth = { root, file, sessionId, cwd };
  if (relocation && !hasRawSessionImages(rows)) return null;
  let missing = false;
  if (relocation) {
    try { await lstat(cwd); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      missing = true;
    }
  }
  if (missing && (key(header.cwd) !== key(cwd) || key(resolve(cwd)) !== key(cwd)))
    throw new Error('attachment-scope');
  const originalScope = missing ? scopeFor(cwd, sessionId, suffix) : undefined;
  const hydrated = missing ? undefined : upstream.hydrateSessionImageEntries(rows, auth);
  if (header.cwd === destination) return null;
  const rewrite = i => {
    const index = indices[i];
    lines[index] = JSON.stringify(rows[i]) + (lines[index].match(/\r?\n$/)?.[0] ?? '');
  };
  header.cwd = destination;
  rewrite(0);
  if (hydrated !== rows) {
    // Matches session-images.ts v1. Never use a transcript-supplied path.
    const scope = scopeFor(await realpath(destination), sessionId, suffix);
    let dir = directory;
    for (const part of ['.dfsc-images-v1', scope]) {
      dir = join(dir, part);
      try { await mkdir(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (!(await lstat(dir)).isDirectory() || key(await realpath(dir)) !== key(dir)) throw new Error('attachment-scope');
    }
    const content = row => row.type === 'message' ? row.message?.content : row.type === 'custom_message' ? row.content : undefined;
    let remaining = 64 * 1024 * 1024;
    for (const [i, row] of rows.entries()) {
      if (!Array.isArray(content(row)) || hydrated?.[i] === row) continue;
      let changed = false;
      for (const [j, block] of content(row).entries()) {
        if (block?.type === 'image' && 'attachment' in block) throw new Error('attachment-invalid');
        if (block?.type !== 'dfsc_image_ref') continue;
        const data = missing ? await readRelocatedImage(directory, originalScope, block)
          : Buffer.from(content(hydrated[i])[j].data, 'base64');
        remaining -= Math.ceil(data.length / 3) * 4;
        if (remaining < 0) throw new Error('attachment-limit');
        const hash = digest(data);
        if (hash !== block.sha256) throw new Error('attachment-corrupt');
        const path = join(dir, hash);
        const existing = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (!existing) {
          const temp = join(dir, `.move-${token}`);
          await writeFile(temp, data, { flag: 'wx', mode: 0o600, flush: true });
          try { await link(temp, path); }
          finally { await unlink(temp); }
        }
        block.scope = scope;
        changed = true;
      }
      if (changed) rewrite(i);
    }
    upstream.hydrateSessionImageEntries(rows, { ...auth, cwd: destination });
  }
  const next = lines.join('');
  await assertHistoryUnchanged(root, file, { directory, canonical: file, identity: identity(before) });
  await writeFile(`${file}.${token}`, next, { flag: 'wx', mode: 0o600, flush: true });
  return { original: digest(bytes), moved: digest(next) };
}

export async function prepareSelectedSessionCopy(upstream, root, { sessionPath, sessionId, cwd, kind, entryId, leafId }) {
  if (kind !== 'fork' && kind !== 'clone') throw new Error('Unsupported branch operation');
  let history;
  try {
    history = await readHistorySource(upstream, root, sessionPath, sessionId, undefined, false, cwd);
  } catch (error) {
    // Only a decline before any copy was made can use the old source route.
    if ((error instanceof HistoryReadError && error.reason === 'source-limit')
      || error?.reason === 'attachment-limit') return null;
    throw error;
  }
  if (history.leafId !== leafId) throw new Error('Session history changed; reopen it and try again');
  const entries = new Map(history.entries.map(entry => [entry.id, entry]));
  let selected, lastMessage;
  for (let id = leafId; id;) {
    const entry = entries.get(id);
    if (entry.type === 'message') {
      lastMessage ??= entry;
      if (id === entryId) selected = entry;
    }
    id = entry.parentId;
  }
  if (selected?.message?.role !== (kind === 'fork' ? 'user' : 'assistant')) throw new Error('Invalid branch point');
  if (kind === 'clone' && lastMessage !== selected) throw new Error('Only the latest reply can be branched');
  await assertHistoryUnchanged(root, sessionPath, history.source);
  const copy = upstream.SessionManager.branchFromSnapshot(history.source.canonical, cwd, history.source.directory,
    [history.header, ...history.entries], kind === 'fork' ? selected.parentId : leafId);
  return { path: copy.getSessionFile(), id: copy.getSessionId() };
}

// Preserve the existing small-history management/search API. Larger projections
// must use the isolated reader, never expand the shared management frame.
export async function readSessionHistory(upstream, root, file, sessionId, maxBytes = MAX_HISTORY_PREVIEW_BYTES, cwd) {
  try {
    const { source, header: _header, ...result } = await readHistorySource(upstream, root, file, sessionId,
      Math.min(maxBytes, MAX_HISTORY_PREVIEW_BYTES), true, cwd, true);
    await assertHistoryUnchanged(root, file, source);
    return Buffer.byteLength(JSON.stringify(result), 'utf8') <= MAX_HISTORY_RESPONSE_BYTES ? result : null;
  } catch (error) {
    if (cwd && typeof error?.reason === 'string' && error.reason.startsWith('attachment-'))
      return { sessionId, unavailable: error.reason };
    if (error instanceof HistoryReadError) return null;
    throw error;
  }
}
