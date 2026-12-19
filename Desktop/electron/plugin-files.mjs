import { createHash, randomUUID } from 'node:crypto';
import * as filesystem from 'node:fs/promises';
import { lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseThemeComposition } from './theme-composition.mjs';

export class PluginFileError extends Error {
  constructor(code) { super(`capability:${code}`); this.code = code; }
}
export const digest = value => createHash('sha256').update(value).digest('hex');
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function packagePath(value) {
  if (typeof value !== 'string' || !value || value.length > 256 || /[:\\\0?#]/u.test(value)
    || isAbsolute(value) || value.split('/').some(part => !part || part === '.' || part === '..'))
    throw new PluginFileError('invalid-path');
  return value;
}
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
export async function plainFile(root, path, limit = 65536) {
  const base = resolve(root), target = resolve(base, packagePath(path));
  const canonicalBase = await realpath(base);
  if (resolve(canonicalBase) !== base) throw new PluginFileError('invalid-path');
  const rel = relative(base, target);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new PluginFileError('invalid-path');
  let current = base;
  if (!(await lstat(base)).isDirectory() || (await lstat(base)).isSymbolicLink()) throw new PluginFileError('invalid-path');
  for (const part of rel.split(sep)) {
    current = join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new PluginFileError('invalid-path');
  }
  const before = await lstat(target);
  const canonical = await realpath(target);
  if (resolve(canonical) !== target || !before.isFile() || before.size > limit) throw new PluginFileError('too-large');
  const handle = await open(target, 'r');
  try {
    if (!same(before, await handle.stat())) throw new PluginFileError('stale');
    const bytes = Buffer.alloc(before.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== before.size || !same(before, await handle.stat())
      || !same(before, await lstat(target)) || await realpath(target) !== canonical
      || await realpath(base) !== canonicalBase) throw new PluginFileError('stale');
    // Recheck ancestors after reading, including junction swaps on Windows.
    current = base;
    if ((await lstat(current)).isSymbolicLink()) throw new PluginFileError('invalid-path');
    for (const part of rel.split(sep)) {
      current = join(current, part);
      if ((await lstat(current)).isSymbolicLink()) throw new PluginFileError('invalid-path');
    }
    return bytes.subarray(0, bytesRead);
  } finally { await handle.close(); }
}
export async function optionalFile(root, path, limit) {
  try { return await plainFile(root, path, limit); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}
async function readPackage(root, { entryLimit = 10000, byteLimit = 128 * 1024 * 1024,
  fileLimit = () => byteLimit } = {}, snapshot, onFile) {
  const hash = createHash('sha256');
  const files = [];
  let entries = 0, bytes = 0;
  async function visit(path = '') {
    const directory = path ? join(root, path) : root;
    if ((await lstat(directory)).isSymbolicLink()) throw new PluginFileError('invalid-path');
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (++entries > entryLimit) throw new PluginFileError('too-large');
      const child = path ? `${path}/${entry.name}` : entry.name;
      packagePath(child);
      if (entry.isSymbolicLink()) throw new PluginFileError('invalid-path');
      if (entry.isDirectory()) {
        snapshot?.directories.push(child);
        await visit(child);
      } else {
        const info = await lstat(join(root, child));
        if (info.isSymbolicLink()) throw new PluginFileError('invalid-path');
        if (!info.isFile() || info.size > fileLimit(child) || (bytes += info.size) > byteLimit)
          throw new PluginFileError('too-large');
        files.push({ path: child, size: info.size });
      }
    }
  }
  await visit();
  // Bound reads and retained buffers, but keep the original DFS hash order.
  for (let index = 0; index < files.length; index += 8) {
    const batch = files.slice(index, index + 8);
    const results = await Promise.allSettled(batch.map(file => plainFile(root, file.path, file.size)));
    for (let offset = 0; offset < results.length; offset++) {
      const result = results[offset];
      if (result.status === 'rejected') throw result.reason;
      const { path } = batch[offset];
      hash.update(JSON.stringify([path, result.value.length])).update(result.value);
      snapshot?.files.set(path, result.value);
      onFile?.(path, result.value);
    }
  }
  return hash.digest('hex');
}
export async function packageFingerprint(root, onFile) {
  return readPackage(root, undefined, undefined, onFile);
}

const agentTeamOriginalFingerprint = 'b6121b0f8b6d029174fba51bf6e917fdb6961275fbcfb9c13c661c8c5973fd7b';
const agentTeamStateFile = /^teams\.json(?:\.lock|\.[0-9]+\.tmp|\.corrupt-[0-9]+)?$/u;
const agentTeamLimit = 128 * 1024 * 1024;
const samePath = (a, b) => relative(a, b) === '';
const sameAgentTeamEntry = (a, b) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode
  && a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
// Directory nlink can change with its entries on APFS; the held handle pins the inode.
const sameDirectoryIdentity = (a, b) => a.isDirectory() && b.isDirectory()
  && a.dev === b.dev && a.ino === b.ino && a.mode === b.mode;
const staleAgentTeam = () => new PluginFileError('stale');

export const isAgentTeamOriginalFingerprint = fingerprint => fingerprint === agentTeamOriginalFingerprint;
export const isAgentTeamOriginalReceipt = (id, fingerprint) =>
  id === 'agent-team' && isAgentTeamOriginalFingerprint(fingerprint);

async function agentTeamStateDirectory(target) {
  const info = await lstat(target, { bigint: true });
  if (!info.isDirectory() || !samePath(target, await realpath(target))) throw staleAgentTeam();
  const handle = await open(target, 'r');
  const state = { target, info, handle };
  try {
    await checkAgentTeamStateDirectory(state);
    return state;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function checkAgentTeamStateDirectory(state) {
  if (!sameDirectoryIdentity(state.info, await lstat(state.target, { bigint: true }))
    || !sameDirectoryIdentity(state.info, await state.handle.stat({ bigint: true }))
    || !samePath(state.target, await realpath(state.target))) throw staleAgentTeam();
}

async function checkAgentTeamStateFile(target, limit) {
  const validate = info => {
    if (!info.isFile() || info.nlink !== 1 || !Number.isSafeInteger(info.size) || info.size < 0 || info.size > limit)
      throw staleAgentTeam();
  };
  const check = async () => {
    const info = await lstat(target);
    validate(info);
    if (!samePath(target, await realpath(target))) throw staleAgentTeam();
    return info.size;
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return Math.max(await check(), await check()); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const current = await lstat(target).catch(next => {
        if (next.code !== 'ENOENT') throw next;
        return undefined;
      });
      if (!current) return 0;
      validate(current);
    }
  }
  throw staleAgentTeam();
}

async function scanAgentTeamState(state, countEntry) {
  await checkAgentTeamStateDirectory(state);
  let entries = 0, bytes = 0;
  for await (const entry of await filesystem.opendir(state.target, { encoding: 'utf8' })) {
    countEntry?.();
    if (++entries > 1024 || entry.name.length + 'state/'.length > 256 || !agentTeamStateFile.test(entry.name))
      throw staleAgentTeam();
    bytes += await checkAgentTeamStateFile(join(state.target, entry.name), agentTeamLimit - bytes);
  }
  await checkAgentTeamStateDirectory(state);
}

async function agentTeamPackageFingerprint(root) {
  root = resolve(root);
  const hash = createHash('sha256'), snapshots = [];
  let entries = 0, bytes = 0, state;
  const readStable = async target => {
    const before = await lstat(target);
    if (!before.isFile() || before.nlink !== 1 || !Number.isSafeInteger(before.size)
      || before.size < 0 || before.size > agentTeamLimit - bytes || !samePath(target, await realpath(target)))
      throw staleAgentTeam();
    const handle = await open(target, 'r');
    try {
      if (!sameAgentTeamEntry(before, await handle.stat())) throw staleAgentTeam();
      const value = Buffer.alloc(before.size + 1);
      let length = 0;
      while (length < value.length) {
        const { bytesRead } = await handle.read(value, length, value.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length !== before.size || !sameAgentTeamEntry(before, await handle.stat())
        || !sameAgentTeamEntry(before, await lstat(target)) || !samePath(target, await realpath(target)))
        throw staleAgentTeam();
      snapshots.push({ target, info: before });
      return value.subarray(0, length);
    } finally { await handle.close(); }
  };
  const visit = async path => {
    const directory = join(root, path), before = await lstat(directory);
    if (!before.isDirectory() || !samePath(directory, await realpath(directory))) throw staleAgentTeam();
    snapshots.push({ target: directory, info: before });
    const children = [];
    for await (const entry of await filesystem.opendir(directory, { encoding: 'utf8' })) {
      if (++entries > 10000 || /[:\\\0?#]/u.test(entry.name)) throw staleAgentTeam();
      children.push(entry);
    }
    for (const entry of children.sort((a, b) => a.name.localeCompare(b.name))) {
      const child = path ? `${path}/${entry.name}` : entry.name;
      if (child.length > 256) throw staleAgentTeam();
      if (child === 'state') {
        if (!entry.isDirectory()) throw staleAgentTeam();
        state = await agentTeamStateDirectory(join(root, child));
        await scanAgentTeamState(state, () => { if (++entries > 10000) throw staleAgentTeam(); });
      } else if (entry.isDirectory()) await visit(child);
      else {
        if (!entry.isFile()) throw staleAgentTeam();
        const value = await readStable(join(root, child));
        bytes += value.length;
        hash.update(JSON.stringify([child, value.length])).update(value);
      }
    }
    if (!sameAgentTeamEntry(before, await lstat(directory)) || !samePath(directory, await realpath(directory)))
      throw staleAgentTeam();
  };
  try {
    await visit('');
    for (const snapshot of snapshots) {
      if (!sameAgentTeamEntry(snapshot.info, await lstat(snapshot.target))
        || !samePath(snapshot.target, await realpath(snapshot.target))) throw staleAgentTeam();
    }
    if (state) await scanAgentTeamState(state);
    return hash.digest('hex');
  } finally { await state?.handle.close(); }
}

// This exception is valid only for a recorded installation with these exact bytes.
export async function recordedPackageFingerprint(root, id, fingerprint) {
  return isAgentTeamOriginalReceipt(id, fingerprint)
    ? agentTeamPackageFingerprint(root) : packageFingerprint(root);
}
export async function packageSnapshot(root, limits) {
  const snapshot = { directories: [], files: new Map() };
  const fingerprint = await readPackage(root, limits, snapshot);
  return { fingerprint, ...snapshot };
}
export async function dataOnlyThemeFingerprint(root, id) {
  try {
    const fingerprint = await packageFingerprint(root);
    const manifest = JSON.parse((await plainFile(root, 'step.plugin.json', 32768)).toString('utf8'));
    const theme = JSON.parse((await plainFile(root, 'dfsc.theme.json', 32768)).toString('utf8'));
    const presentation = await optionalFile(root, 'dfsc.plugin.json', 65536);
    if (presentation && Object.hasOwn(JSON.parse(presentation.toString('utf8')), 'frontends')) return;
    let recognizedTheme = false;
    // Preserve the legacy header proof; rendering validity is checked separately.
    if (object(theme) && theme.schemaVersion === 1) recognizedTheme = theme.renderer === 'stellar-v1';
    else if (object(theme) && theme.schemaVersion === 2) {
      parseThemeComposition(theme);
      recognizedTheme = true;
    }
    // Unknown declarations fail closed, including future executable capabilities.
    const metadata = new Set(['id', 'name', 'version', 'description', 'icon', 'repository']);
    const resources = new Set(['skills', 'commands', 'agents']);
    if (!object(manifest) || manifest.id !== id || !recognizedTheme
      // Omission enables upstream's conventional directory discovery.
      || [...resources].some(key => !Array.isArray(manifest[key]) || manifest[key].length !== 0)
      || Object.entries(manifest).some(([key, value]) => metadata.has(key) ? false
        : resources.has(key) ? !Array.isArray(value) || value.length !== 0
        : key === 'mcpServers' ? !object(value) || Object.keys(value).length !== 0 : true)
      || await packageFingerprint(root) !== fingerprint) return;
    return fingerprint;
  } catch { return; }
}
export async function scanInstalled(root) {
  const directory = join(root, 'plugins'), entries = [];
  try {
    if ((await lstat(directory)).isSymbolicLink()) throw new PluginFileError('invalid-path');
    const children = await readdir(directory, { withFileTypes: true });
    if (children.length > 1000) throw new PluginFileError('too-large');
    for (const item of children) {
      if (!item.isDirectory() && !item.isSymbolicLink()) continue;
      if (item.isSymbolicLink()) throw new PluginFileError('invalid-path');
      try {
        const manifest = JSON.parse((await plainFile(join(directory, item.name), 'step.plugin.json', 512 * 1024)).toString('utf8'));
        const id = typeof manifest.id === 'string' ? manifest.id.trim() : '';
        if (/^[a-z0-9][a-z0-9._-]*$/iu.test(id)) entries.push({ folder: item.name, id });
      } catch (error) { if (error instanceof PluginFileError) throw error; }
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return entries;
}
export async function readReceipts(root) {
  const bytes = await optionalFile(root, 'desktop-plugins/installations.json', 1024 * 1024);
  if (!bytes) return { version: 1, installations: [] };
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { throw new PluginFileError('storage'); }
  if (!object(value) || value.version !== 1 || !Array.isArray(value.installations) || value.installations.length > 1000
    || value.installations.some(item => !object(item) || typeof item.instance !== 'string'
      || !/^[a-f0-9-]{36}$/u.test(item.instance) || typeof item.id !== 'string'
      || typeof item.source !== 'string' || typeof item.marketplace !== 'string'
      || !['pending', 'installed', 'removing'].includes(item.state)
      || typeof item.fingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(item.fingerprint)
      || typeof item.folder !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/u.test(item.folder)))
    throw new PluginFileError('storage');
  if (new Set(value.installations.map(item => item.instance)).size !== value.installations.length
    || new Set(value.installations.map(item => item.folder.toLowerCase())).size !== value.installations.length)
    throw new PluginFileError('storage');
  return value;
}
export async function writeReceipts(root, value) {
  return writePrivateJson(root, 'installations.json', value);
}
export async function writePrivateJson(root, filename, value) {
  if (!/^[a-z-]+\.json$/u.test(filename)) throw new PluginFileError('invalid-path');
  return writePrivateData(root, `desktop-plugins/${filename}`, value);
}
export async function writePrivateData(root, path, value, options = {}) {
  packagePath(path);
  if (!path.startsWith('desktop-plugins/')) throw new PluginFileError('invalid-path');
  const directory = dirname(join(root, path));
  let current = resolve(root);
  const directories = [];
  const remember = async target => {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isDirectory() || resolve(await realpath(target)) !== target)
      throw new PluginFileError('invalid-path');
    directories.push({ target, info });
  };
  await remember(current);
  for (const part of relative(current, directory).split(sep)) {
    current = join(current, part);
    try { await mkdir(current); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    await remember(current);
  }
  if (options.temporaryName !== undefined && !/^update-[a-f0-9-]{36}\.tmp$/u.test(options.temporaryName))
    throw new PluginFileError('invalid-path');
  const temporary = `${relative(root, directory).split(sep).join('/')}/${options.temporaryName ?? `${randomUUID()}.tmp`}`;
  const temporaryPath = join(root, temporary), destination = join(root, path);
  const handle = await open(temporaryPath, 'wx', 0o600);
  let identity;
  let committed = false;
  const assertOwned = async target => {
    for (const { target, info } of directories) {
      const now = await lstat(target);
      if (now.isSymbolicLink() || !now.isDirectory() || now.dev !== info.dev || now.ino !== info.ino
        || resolve(await realpath(target)) !== target) throw new PluginFileError('stale');
    }
    const actual = await handle.stat();
    if (!actual.isFile() || identity.dev !== actual.dev || identity.ino !== actual.ino
      || !same(actual, await lstat(target)) || resolve(await realpath(target)) !== target)
      throw new PluginFileError('stale');
  };
  try {
    // wx rejects an existing leaf, not a replaced parent. Check the opened handle
    // before writing secrets, and keep it available to erase any failed snapshot.
    identity = await handle.stat();
    await assertOwned(temporaryPath);
    await handle.writeFile(`${JSON.stringify(value)}\n`);
    await handle.sync();
    await assertOwned(temporaryPath);
    await optionalFile(root, path, 1024 * 1024);
    await assertOwned(temporaryPath);
    options.beforeCommit?.();
    await rename(temporaryPath, destination);
    await assertOwned(destination);
    committed = true;
  } finally {
    try {
      if (!committed) { await handle.truncate(0); await handle.sync(); }
    } finally {
      try { await handle.close(); }
      finally { await rm(temporaryPath, { force: true }); }
    }
  }
}
export function sourceIdentity(source) {
  // Local paths stay inside the private receipt; only their digest crosses IPC.
  return source.desktopIdentity ?? digest(JSON.stringify([source.kind, source.origin ?? resolve(source.path)]));
}
export function installationReceipt(entry, source, manifest, fingerprint) {
  return { instance: randomUUID(), folder: entry.name, id: manifest.id, source: sourceIdentity(source),
    marketplace: source.name, fingerprint, state: 'pending' };
}
