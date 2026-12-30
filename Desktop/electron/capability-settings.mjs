// Desktop adapter for the upstream MVP's user-scope management operations.
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { link, lstat, mkdir, mkdtemp, readFile, realpath, readdir, rename, rm, rmdir, cp, writeFile, open, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { dataOnlyThemeFingerprint, installationReceipt, isAgentTeamOriginalReceipt, object, optionalFile,
  packageFingerprint, plainFile, readReceipts, recordedPackageFingerprint, scanInstalled, sourceIdentity, writePrivateData,
  writePrivateJson, writeReceipts } from './plugin-files.mjs';
import { applyPluginUpdate, inspectPluginUpdate, updateBinding } from './plugin-update.mjs';
import { PluginConfigurationStore } from './plugin-configuration.mjs';
import { compareConfigurationSchemas, compareHostedConfigurationSchemas, migrateConfigurationSnapshot, parseConfigurationJson, strictConfigurationSchema,
  validateConfigurationSnapshot } from './plugin-schema-update.mjs';
import { capabilityFailureCode, capabilityFailureDetails, marketplaceFailureCode } from './capability-failure.mjs';
import { auditPluginRelease } from './plugin-release.mjs';
import { hasPluginHooks, readPluginHooks } from './plugin-hooks.mjs';

const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKILL_TEXT_LIMIT = 128 * 1024;
const SKILL_ID = /^[a-f0-9]{64}$/u;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const unlinkIfPresent = path => unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
const inside = (root, target) => {
  const rel = relative(resolve(root), resolve(target));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};
export class CapabilityError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function text(value, max, optional = false) {
  if (typeof value !== 'string' || value.length > max || /[\0]/u.test(value) || (!optional && !value.trim()))
    throw new CapabilityError('invalid-input');
  return value.trim();
}
function name(value) {
  if (!NAME.test(value)) throw new CapabilityError('invalid-input');
  return value;
}
function skillName(value) {
  const result = text(value, 64);
  if (!SKILL_NAME.test(result) || WINDOWS_DEVICE.test(result)) throw new CapabilityError('invalid-input');
  return result;
}
function boolean(value) {
  if (typeof value !== 'boolean') throw new CapabilityError('invalid-input');
  return value;
}
function skillText(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || /[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(value)
    || Buffer.byteLength(value, 'utf8') > SKILL_TEXT_LIMIT)
    throw new CapabilityError('invalid-input');
  return value;
}
function validSkillPath(path) {
  return typeof path === 'string' && path.length <= 180 && path.split('/').every(part =>
    /^[\p{L}\p{N}][\p{L}\p{N}_. -]*$/u.test(part) && !/[. ]$/u.test(part) && !WINDOWS_DEVICE.test(part)
    && !/^(?:skill\.md|node_modules|credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?)$/iu.test(part)
    && !/\.(?:key|pem|ppk|pfx|p12|jks|kdbx)$/iu.test(part));
}
function decodeSkillText(bytes) {
  try {
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return /[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(source) ? undefined : source;
  } catch { return undefined; }
}
function revisionMatch(value, expected, optional = false) {
  if (optional && expected === undefined) return;
  if (typeof expected !== 'string' || !SKILL_ID.test(expected)) throw new CapabilityError('invalid-input');
  if (!value || hash(value) !== expected) throw new CapabilityError('stale');
}
function skillFrontmatter(upstream, source) {
  const result = upstream.parseFrontmatter(source);
  if (!record(result.frontmatter)) throw new CapabilityError('invalid-input');
  return result;
}
function editSkillDocument(upstream, source, changes, instructions) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const bom = source.startsWith('\uFEFF') ? '\uFEFF' : '';
  const front = /^\uFEFF?---[ \t]*(?:\r?\n)((?:[\s\S]*?\r?\n)?)---[ \t]*(?:\r?\n|$)/u.exec(source);
  let header = front?.[1] ?? '';
  let suffix = front ? source.slice(front[0].length) : source.slice(bom.length);
  const parse = (head, body = suffix) => skillFrontmatter(upstream, `${bom}---${eol}${head}---${eol}${body}`);
  let before;
  try { before = skillFrontmatter(upstream, source); }
  catch { throw new CapabilityError('invalid-input'); }
  const desired = { ...before.frontmatter, ...changes };
  // Keep other keys, anchors, comments and formatting in the existing YAML.
  // Only accept a splice that the pinned parser proves has the intended effect.
  for (const [key, value] of Object.entries(changes)) {
    const current = parse(header);
    if (isDeepStrictEqual(current.frontmatter[key], value)) continue;
    const expected = { ...current.frontmatter, [key]: value };
    const line = new RegExp(`^([ \\t]*)(?:${key}|"${key}"|'${key}')[ \\t]*:`, 'u');
    const lines = header.split(/(?<=\n)/u);
    let next;
    let attempts = 0;
    const accepts = candidate => {
      try { return isDeepStrictEqual(parse(candidate).frontmatter, expected); }
      catch { return false; }
    };
    for (let i = 0; i < lines.length; i++) {
      const match = line.exec(lines[i]);
      if (!match) continue;
      if (++attempts > 32) break;
      const indent = match[1];
      const replacement = `${indent}${key}: ${JSON.stringify(value)}${eol}`;
      let end = i + 1;
      for (let j = end; j < lines.length; j++) {
        if (!lines[j].trim()) continue;
        if (!lines[j].startsWith(`${indent} `)) break;
        end = j + 1;
      }
      for (const stop of new Set([i + 1, end])) {
        const candidate = lines.slice(0, i).join('') + replacement + lines.slice(stop).join('');
        if (accepts(candidate)) { next = candidate; break; }
      }
      if (next !== undefined) break;
    }
    if (next === undefined && !Object.hasOwn(current.frontmatter, key)) {
      const candidate = `${header}${key}: ${JSON.stringify(value)}${eol}`;
      if (accepts(candidate)) next = candidate;
    }
    if (next === undefined) throw new CapabilityError('invalid-input');
    header = next;
  }
  if (instructions !== undefined && instructions !== before.body) {
    suffix = `${eol}${instructions.replace(/\r?\n/gu, eol)}${instructions.endsWith('\n') ? '' : eol}`;
  }
  const result = `${bom}---${eol}${header}---${eol}${suffix}`;
  let checked;
  try { checked = skillFrontmatter(upstream, result); }
  catch { throw new CapabilityError('invalid-input'); }
  if (!isDeepStrictEqual(checked.frontmatter, desired)
    || checked.body !== (instructions === undefined || instructions === before.body ? before.body : instructions.trim().replace(/\r\n?/gu, '\n')))
    throw new CapabilityError('invalid-input');
  return skillText(result);
}
// Errors and declarations may contain credentials; only bounded presentation text leaves this process.
export function capabilityText(value, max = 2048) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, '')
    .replace(/https?:\/\/[^\s"'<>]+/giu, raw => {
      try { const url = new URL(raw); return `${url.origin}${url.pathname}${url.search ? '?[redacted]' : ''}`; }
      catch { return '[redacted URL]'; }
    }).replace(/((?:api[-_]?key|access[-_]?token|secret|password|authorization)\s*[:=]\s*)[^\s,;]+/giu, '$1[redacted]')
    .slice(0, max);
}
const warnings = list => (list ?? []).slice(0, 100).map(item => capabilityText(item));
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
export function pluginRepository(value) {
  const raw = typeof value === 'string' ? value : record(value) ? value.url : undefined;
  if (typeof raw !== 'string' || raw.length > 2048) return undefined;
  try {
    const url = new URL(raw.replace(/^git\+/u, ''));
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port
      || url.username || url.password || url.search || url.hash
      || !/^\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/?$/iu.test(url.pathname)) return undefined;
    return `${url.origin}${url.pathname.replace(/\/$/u, '').replace(/\.git$/u, '')}`;
  } catch { return undefined; }
}

export function createCapabilitySettings(upstream, options) {
  const root = resolve(options.root);
  const agentDir = join(root, 'agent');
  const pluginsDir = join(root, 'plugins');
  const marketplacesDir = join(root, 'marketplaces');
  const settingsManager = () => upstream.createStepSettingsManager(root, agentDir, { configDirName: '.stepcode' });
  const packageManager = async (writable = false) => {
    let settings;
    if (writable) settings = settingsManager();
    else {
      const documents = { global: await readConfig(join(root, 'config.toml')),
        project: await readConfig(join(root, '.stepcode', 'config.toml')) };
      // Keep upstream migrations and scope merging, without creating files or locks.
      settings = upstream.SettingsManager.fromStorage({ withLock(scope, read) {
        const { mcp_servers: ignored, ...value } = documents[scope];
        if (read(JSON.stringify(value)) !== undefined) throw new CapabilityError('read-only');
      } });
    }
    return { settings, packages: new upstream.DefaultPackageManager({
      cwd: root, agentDir, configDirName: '.stepcode', settingsManager: settings,
    }) };
  };
  // All environment-based discovery must already be scoped before the runtime module is imported.
  if (resolve(process.env.HOME ?? '') !== root || resolve(process.env.STEPCODE_STORAGE_ROOT_DIR ?? '') !== root
    || resolve(process.env.STEP_CODING_AGENT_DIR ?? '') !== agentDir)
    throw new CapabilityError('profile-isolation');

  async function plainPath(path, container = root) {
    const target = resolve(path);
    if (!inside(container, target)) throw new CapabilityError('invalid-path');
    const rel = relative(resolve(container), target);
    let current = resolve(container);
    if ((await lstat(current)).isSymbolicLink()) throw new CapabilityError('invalid-path');
    for (const part of rel.split(sep)) {
      current = join(current, part);
      try {
        // lstat can classify a Windows junction as a plain directory; the
        // parent directory entry classifies the same reparse point reliably.
        const linked = (await readdir(dirname(current), { withFileTypes: true }))
          .some(entry => entry.name === part && entry.isSymbolicLink());
        if ((await lstat(current)).isSymbolicLink() || linked) throw new CapabilityError('invalid-path');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return target;
  }
  async function readConfig(path) {
    await plainPath(path);
    try { return upstream.readStepConfig(path); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  }
  async function assertNoPendingUpdate() {
    if (await optionalFile(root, 'desktop-plugins/update-transaction.json', 65536))
      throw new CapabilityError('update-recovery-required');
  }
  async function assertRelease(directory, requireHooks = false) {
    if (!(await auditPluginRelease(directory)).ok) throw new CapabilityError('invalid-release');
    const hooks = await readPluginHooks(directory);
    // Retain the data-only contract across same-source updates, even if the
    // candidate removes the marker. A different extension type needs reinstall.
    if (requireHooks && !hooks) throw new CapabilityError('invalid-hooks');
    return Boolean(hooks);
  }
  async function initialize() {
    await assertNoPendingUpdate();
    await plainPath(marketplacesDir);
    await recoverLocalSource();
    const builtin = await upstream.ensureBuiltinMarketplace({ marketplacesDir });
    return { warnings: warnings(builtin.warnings) };
  }
  async function boundedFile(path, container, limit) {
    const file = await open(await plainPath(path, container), 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > limit) return undefined;
      const bytes = Buffer.alloc(limit + 1);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      return bytesRead <= limit ? bytes.subarray(0, bytesRead) : undefined;
    } finally { await file.close(); }
  }
  const profilePath = path => relative(root, path).split(sep).join('/');
  const sameEntry = (a, b) => a.dev === b.dev && a.ino === b.ino;
  async function skillBytes(path) {
    await plainPath(path);
    const before = await lstat(path);
    if (!before.isFile() || before.nlink !== 1) throw new CapabilityError('invalid-path');
    const bytes = await plainFile(root, profilePath(path), SKILL_TEXT_LIMIT);
    const after = await lstat(path);
    if (after.nlink !== 1 || !sameEntry(before, after)) throw new CapabilityError('stale');
    return bytes;
  }
  async function directoryIdentity(path) {
    if (path !== root) await plainPath(path);
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || resolve(await realpath(path)) !== path)
      throw new CapabilityError('invalid-path');
    return stat;
  }
  async function assertDirectory(path, identity) {
    if (!sameEntry(identity, await directoryIdentity(path))) throw new CapabilityError('stale');
  }
  async function ensureSkillDirectory(base, path, rejectNestedSkills = true) {
    let current = base;
    let identity = await directoryIdentity(current);
    for (const part of relative(base, path).split(sep).filter(Boolean)) {
      await assertDirectory(current, identity);
      const entries = await readdir(current, { withFileTypes: true });
      if (rejectNestedSkills && current !== base && entries.some(entry => /^skill\.md$/iu.test(entry.name)))
        throw new CapabilityError('invalid-path');
      const existing = entries.find(entry => entry.name.normalize('NFC').toLowerCase() === part.normalize('NFC').toLowerCase());
      if (existing && (existing.name !== part || !existing.isDirectory() || existing.isSymbolicLink()))
        throw new CapabilityError('already-exists');
      current = join(current, part);
      if (!existing) {
        try { await mkdir(current); }
        catch (error) { if (error.code === 'EEXIST') throw new CapabilityError('already-exists'); throw error; }
      }
      identity = await directoryIdentity(current);
    }
    if (rejectNestedSkills && current !== base && (await readdir(current)).some(name => /^skill\.md$/iu.test(name)))
      throw new CapabilityError('invalid-path');
    return identity;
  }
  async function replaceSkillFile(path, content, previous, parent) {
    const directory = dirname(path);
    parent ??= await directoryIdentity(directory);
    const temporary = join(directory, `.dfsc-${randomUUID()}.tmp`);
    let identity;
    try {
      await assertDirectory(directory, parent);
      const handle = await open(temporary, 'wx', 0o600);
      try {
        identity = await handle.stat();
        await assertDirectory(directory, parent);
        if (!sameEntry(identity, await lstat(temporary))) throw new CapabilityError('stale');
        await handle.writeFile(content);
        await handle.sync();
      } finally { await handle.close(); }
      if (previous && !(await skillBytes(path)).equals(previous)) throw new CapabilityError('stale');
      await assertDirectory(directory, parent);
      if (!sameEntry(identity, await lstat(temporary))) throw new CapabilityError('stale');
      if (previous) await rename(temporary, path);
      else {
        const entries = await readdir(directory);
        if (entries.some(name => name.normalize('NFC').toLowerCase() === basename(path).normalize('NFC').toLowerCase()))
          throw new CapabilityError('already-exists');
        try { await link(temporary, path); }
        catch (error) { if (error.code === 'EEXIST') throw new CapabilityError('already-exists'); throw error; }
      }
    } finally {
      if (identity) {
        const current = await lstat(temporary).catch(() => undefined);
        if (current && sameEntry(identity, current)) await rm(temporary, { force: true });
      }
    }
  }
  async function removeSkillFile(path, previous) {
    const directory = dirname(path);
    const identity = await directoryIdentity(directory);
    if (!(await skillBytes(path)).equals(previous)) throw new CapabilityError('stale');
    await assertDirectory(directory, identity);
    await rm(path);
  }
  async function supportingFileSnapshot(path) {
    await plainPath(path);
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1) throw new CapabilityError('invalid-path');
    if (info.size <= SKILL_TEXT_LIMIT) {
      const bytes = await skillBytes(path);
      return { revision: hash(bytes), text: decodeSkillText(bytes), bytes };
    }
    // Oversized assets may be removed after explicit confirmation, but never
    // read into the renderer or offered as editable text.
    return { revision: hash([path, info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join('\0')) };
  }
  async function pluginPresentation(directory, iconBudget) {
    let manifest;
    try {
      await plainPath(directory);
      const bytes = await boundedFile(join(directory, 'step.plugin.json'), directory, 512 * 1024);
      if (bytes) manifest = JSON.parse(bytes.toString('utf8'));
    } catch { return {}; }
    const fingerprint = record(manifest) ? hash(JSON.stringify(manifest)) : undefined;
    const metadata = { fingerprint, repository: pluginRepository(manifest?.repository),
      id: typeof manifest?.id === 'string' ? capabilityText(manifest.id, 128) : undefined,
      displayName: typeof manifest?.name === 'string' ? capabilityText(manifest.name, 128) : undefined,
      version: typeof manifest?.version === 'string' ? capabilityText(manifest.version, 64) : undefined };
    // DFSC-only display metadata: never fetch URLs or expose local image paths.
    try {
      if (typeof manifest?.icon !== 'string' || manifest.icon.length > 256
        || !/\.png$/iu.test(manifest.icon) || /[:\0]/u.test(manifest.icon) || isAbsolute(manifest.icon)
        || !inside(directory, resolve(directory, manifest.icon)) || iconBudget.remaining <= 0) return metadata;
      const bytes = await boundedFile(resolve(directory, manifest.icon), directory, Math.min(128 * 1024, iconBudget.remaining));
      if (!bytes || bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)
        || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') return metadata;
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
      if (!width || !height || width > 512 || height > 512) return metadata;
      iconBudget.remaining -= bytes.length;
      return { ...metadata, icon: { kind: 'png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}` } };
    } catch { return metadata; }
  }
  async function installed() {
    await plainPath(pluginsDir);
    const list = await upstream.listInstalledStepPlugins({ userDir: pluginsDir, config: await readConfig(join(root, 'config.toml')) });
    for (const plugin of list.plugins) {
      await plainPath(plugin.rootPath, pluginsDir);
      await plainPath(join(plugin.rootPath, 'step.plugin.json'), pluginsDir);
    }
    return list;
  }
  async function sources() {
    await plainPath(marketplacesDir);
    const entries = await upstream.listMarketplaceSources(marketplacesDir);
    const records = await sourceRecords();
    return Promise.all(entries.map(async source => {
      const stamp = await sourceStamp(source);
      const saved = records.sources.find(item => item.name === source.name);
      const record = saved?.stamp === stamp ? saved : undefined;
      return { ...source, desktopIdentity: record?.generation ?? stamp,
        registrationChanged: Boolean(saved && !saved.local && !record),
        local: source.kind === 'local' ? record?.local : undefined };
    }));
  }
  async function sourceStamp(source, location = source.path) {
    await plainPath(source.path, marketplacesDir);
    const info = await lstat(await plainPath(location));
    if (!info.isDirectory()) throw new CapabilityError('invalid-path');
    return hash(JSON.stringify([source.kind, source.origin ?? null, resolve(source.path), info.dev, info.ino, info.birthtimeMs]));
  }
  async function sourceRecords() {
    const bytes = await optionalFile(root, 'desktop-plugins/sources.json', 256 * 1024);
    if (!bytes) return { version: 1, sources: [] };
    const value = JSON.parse(bytes.toString('utf8'));
    if (!object(value) || value.version !== 1 || !Array.isArray(value.sources) || value.sources.length > 128
      || value.sources.some(item => !object(item) || !NAME.test(item.name) || !/^[a-f0-9]{64}$/u.test(item.stamp)
        || !/^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/u.test(item.generation)
        || item.local !== undefined && (!object(item.local) || !['market', 'folder', 'default'].includes(item.local.type)
          || typeof item.local.path !== 'string' || !isAbsolute(item.local.path) || typeof item.local.watch !== 'boolean'))
      || new Set(value.sources.map(item => item.name)).size !== value.sources.length) throw new CapabilityError('storage');
    return value;
  }
  async function rememberSource(source, local, generation = randomUUID()) {
    const records = await sourceRecords();
    records.sources = records.sources.filter(item => item.name !== source.name);
    if (records.sources.length >= 128) throw new CapabilityError('too-large');
    records.sources.push({ name: source.name, stamp: await sourceStamp(source), generation, local });
    if (Buffer.byteLength(JSON.stringify(records)) > 256 * 1024) throw new CapabilityError('too-large');
    await writePrivateJson(root, 'sources.json', records);
  }
  const localDirectory = join(dirname(root), 'local-plugins');
  // sources.json is the commit point. Only move directories whose original
  // inode and destination-bound stamp match the interrupted transaction.
  const journal = 'desktop-plugins/source-transaction.json';
  async function recoverLocalSource() {
    const bytes = await optionalFile(root, journal, 4096);
    if (!bytes) return;
    const { key, transaction, before, after } = JSON.parse(bytes.toString('utf8'));
    if (typeof key !== 'string' || !NAME.test(key) || key === 'builtin' || WINDOWS_DEVICE.test(key) || key.endsWith('.')
      || typeof transaction !== 'string' || !/^source-[a-z0-9]{6}$/iu.test(transaction) || !/^[a-f0-9]{64}$/u.test(after)
      || before !== null && !/^[a-f0-9]{64}$/u.test(before)) throw new CapabilityError('storage');
    const stage = await plainPath(join(root, 'desktop-plugins', transaction));
    const target = join(marketplacesDir, key), backup = join(stage, '.previous');
    const source = { name: key, path: target, kind: 'local', origin: null };
    const inspect = async path => sourceStamp(source, path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    let current = await inspect(target);
    const committed = (await sourceRecords()).sources.some(item => item.name === key && item.stamp === after);
    if (committed) {
      if (current !== after) throw new CapabilityError('storage');
    } else {
      if (current === after) {
        if (await inspect(join(stage, key)) !== null) throw new CapabilityError('storage');
        await rename(target, join(stage, key));
        current = null;
      }
      if (current === null && before && await inspect(backup) === before) await rename(backup, target);
      if (await inspect(target) !== before) throw new CapabilityError('storage');
    }
    // Only the superseded snapshot belongs to us. Keep the journal until
    // even the empty stage is gone, so interrupted cleanup can be replayed.
    const residue = committed ? backup : join(stage, key);
    const expected = committed ? before : after;
    const entries = await readdir(stage).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    if (entries.length) {
      if (!expected || entries.length !== 1 || entries[0] !== basename(residue)
        || await inspect(residue) !== expected) throw new CapabilityError('storage');
      await rm(residue, { recursive: true, maxRetries: 3 });
    }
    await rmdir(stage).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    await unlinkIfPresent(join(root, journal));
  }
  async function localSnapshot(previous, local, signal) {
    const path = resolve(local.path);
    if (path === root || inside(root, path) || inside(path, root) || path === dirname(path)
      || /^[/\\]{2}/u.test(path)) throw new CapabilityError('invalid-path');
    if (local.type === 'default') {
      if (path !== localDirectory && inside(dirname(root), path)) throw new CapabilityError('invalid-path');
      if (path === localDirectory && !local.identity) await mkdir(path, { recursive: true });
    }
    await plainPath(path, dirname(path));
    const info = await lstat(path);
    if (relative(await realpath(path), path) || !info.isDirectory()) throw new CapabilityError('invalid-path');
    const identity = hash(JSON.stringify([path, info.dev, info.ino, info.birthtimeMs]));
    if (local.identity && local.identity !== identity) throw new CapabilityError('local-missing');
    local = { ...local, identity };
    await rejectLinks(path, { files: 0, bytes: 0, noHardlinks: true });
    const privateDir = await plainPath(join(root, 'desktop-plugins'));
    await plainPath(marketplacesDir);
    await mkdir(privateDir, { recursive: true });
    await mkdir(marketplacesDir, { recursive: true });
    const stage = await mkdtemp(join(privateDir, 'source-'));
    const backup = join(stage, '.previous');
    let journaled = false;
    try {
      const folders = local.type === 'folder' ? [path] : local.type === 'default'
        ? (await readdir(path, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
          .map(entry => join(path, entry.name)) : [];
      const plugins = [];
      for (const folder of folders) {
        const { manifest, errors } = await upstream.readStepPluginManifest(folder);
        if (!manifest || errors.length || !NAME.test(manifest.id) || WINDOWS_DEVICE.test(manifest.id)
          || manifest.id.endsWith('.')) throw new CapabilityError('local-invalid');
        if (plugins.some(item => item.name.toLowerCase() === manifest.id.toLowerCase())) throw new CapabilityError('plugin-conflict');
        plugins.push({ name: manifest.id, source: `./${manifest.id}`, description: manifest.description ?? '' });
      }
      const key = previous?.name ?? name(local.type === 'default' ? 'local-plugins'
        : local.type === 'folder' ? `local-${plugins[0].name}` : basename(path));
      if (key === 'builtin' || WINDOWS_DEVICE.test(key) || key.endsWith('.')) throw new CapabilityError('invalid-input');
      const target = join(marketplacesDir, key);
      const candidate = join(stage, key);
      if (local.type === 'market') {
        await cp(path, candidate, { recursive: true, filter: file => basename(file) !== '.git' });
      } else {
        await mkdir(join(candidate, '.step-plugin'), { recursive: true });
        await writeFile(join(candidate, '.step-plugin/marketplace.json'), JSON.stringify({ name: key, plugins }));
        for (const [index, folder] of folders.entries())
          await cp(folder, join(candidate, plugins[index].name), { recursive: true, filter: file => basename(file) !== '.git' });
      }
      await rejectLinks(candidate, { files: 0, bytes: 0, noHardlinks: true });
      const result = await upstream.listMarketplacePlugins([candidate]);
      const raw = await rawMarketNames({ path: candidate });
      if (local.type !== 'market' && (result.warnings.length || result.entries.length !== raw.length)
        || !result.entries.length && !await optionalFile(candidate, '.step-plugin/marketplace.json', 512 * 1024)
          && !await optionalFile(candidate, '.claude-plugin/marketplace.json', 512 * 1024)) throw new CapabilityError('local-invalid');
      const old = previous ? (await upstream.listMarketplacePlugins([target])).entries : [];
      const revisions = [];
      for (const entry of result.entries) {
        const { manifest, errors } = await upstream.readStepPluginManifest(entry.sourcePath);
        if ((!manifest || errors.length) && (local.type !== 'market'
          || await optionalFile(entry.sourcePath, 'step.plugin.json', 512 * 1024))) throw new CapabilityError('local-invalid');
        const match = old.find(item => item.name === entry.name);
        if (match && (match.marketplace !== entry.marketplace
          || (await upstream.readStepPluginManifest(match.sourcePath)).manifest?.id !== manifest?.id))
          throw new CapabilityError('plugin-conflict');
        if (local.type !== 'market' && manifest.id !== entry.name) throw new CapabilityError('stale');
        if (manifest && !errors.length) revisions.push(await packageFingerprint(entry.sourcePath));
      }
      local.revisions = revisions;
      if (previous && local.type !== 'default' && old.length && !old.some(item => result.entries.some(next => next.name === item.name
        && next.marketplace === item.marketplace))) throw new CapabilityError('plugin-conflict');
      const after = await lstat(path);
      if (relative(await realpath(path), path) || after.dev !== info.dev || after.ino !== info.ino || after.birthtimeMs !== info.birthtimeMs)
        throw new CapabilityError('stale');
      const source = { name: key, path: target, kind: 'local', origin: null };
      signal?.throwIfAborted();
      if (previous) {
        if (previous.kind !== 'local' || previous.path !== target) throw new CapabilityError('invalid-path');
        const current = (await sources()).find(item => item.name === key);
        if (!current || sourceIdentity(current) !== sourceIdentity(previous)) throw new CapabilityError('stale');
      } else {
        try { await lstat(target); throw new CapabilityError('already-exists'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      await writePrivateJson(root, 'source-transaction.json', { key, transaction: basename(stage),
        before: previous ? await sourceStamp(previous) : null, after: await sourceStamp(source, candidate) });
      journaled = true;
      try {
        if (previous) await rename(target, backup);
        await rename(candidate, target);
        await rememberSource(source, local, previous ? sourceIdentity(previous) : undefined);
      } finally {
        await recoverLocalSource();
      }
      return { source, warnings: result.warnings };
    } finally {
      if (!journaled) await rm(stage, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  async function rawMarketNames(source) {
    const manifests = ['.step-plugin/marketplace.json', '.claude-plugin/marketplace.json'];
    const names = [];
    const read = async (prefix = '') => {
      for (const file of manifests) {
        const bytes = await optionalFile(source.path, `${prefix}${file}`, 512 * 1024);
        if (!bytes) continue;
        const manifest = JSON.parse(bytes.toString('utf8'));
        if (!Array.isArray(manifest?.plugins) || manifest.plugins.length > 1000) throw new CapabilityError('too-large');
        names.push(...manifest.plugins.filter(item => typeof item?.name === 'string').map(item => item.name.trim()));
        return true;
      }
      return false;
    };
    if (!await read()) {
      const children = await readdir(source.path, { withFileTypes: true });
      if (children.length > 1000) throw new CapabilityError('too-large');
      for (const child of children) if (child.isDirectory()) await read(`${child.name}/`);
    }
    return names;
  }
  async function gitSnapshot(source, signal, offline) {
    if (source.registrationChanged || !options.refreshMarketplace) throw new CapabilityError('marketplace-source-unavailable');
    const cache = join(marketplacesDir, '.dfsc', source.name, sourceIdentity(source));
    return options.refreshMarketplace(source.path, signal, {
      origin: source.origin, cache, offline, checkPath: path => plainPath(path, marketplacesDir),
      async validate(path, official) {
        await plainPath(path, marketplacesDir);
        await rejectLinks(path, { files: 0, bytes: 0, noHardlinks: true });
        const bytes = await optionalFile(path, '.step-plugin/marketplace.json', 512 * 1024)
          ?? await optionalFile(path, '.claude-plugin/marketplace.json', 512 * 1024);
        let manifest;
        try { manifest = JSON.parse(bytes?.toString('utf8')); } catch {}
        if (!Array.isArray(manifest?.plugins) || manifest.plugins.length > 1000
          || official && manifest.name !== 'dfsc-community') throw new CapabilityError('marketplace-invalid-snapshot');
        const { entries, warnings } = await upstream.listMarketplacePlugins([path]);
        if (warnings.length || entries.length !== manifest.plugins.length
          || entries.some(entry => !inside(path, entry.sourcePath))) throw new CapabilityError('marketplace-invalid-snapshot');
        for (const entry of entries) {
          const { manifest, errors } = await upstream.readStepPluginManifest(entry.sourcePath);
          if ((!manifest || errors.length) && (official || await optionalFile(entry.sourcePath, 'step.plugin.json', 512 * 1024)))
            throw new CapabilityError('marketplace-invalid-snapshot');
        }
      },
    });
  }
  async function marketEntries(markets) {
    if (markets.length > 128) throw new CapabilityError('too-large');
    const results = await Promise.all(markets.map(async source => {
      await plainPath(source.path, marketplacesDir);
      let path = source.path;
      if (source.registrationChanged)
        return { source, entries: [], rawNames: [], warnings: ['marketplace-source-unavailable'] };
      if (source.kind === 'git') {
        try { path = await gitSnapshot(source, undefined, true); }
        catch (error) {
          return { source, entries: [], rawNames: [], warnings: [capabilityFailureCode(error)] };
        }
      }
      const value = await upstream.listMarketplacePlugins([path]);
      let rawNames = [], invalid = false;
      try { rawNames = await rawMarketNames({ path }); } catch { invalid = true; }
      return { source, ...value, rawNames, invalid };
    }));
    const entries = results.flatMap(value => value.entries.map(entry => ({ ...entry, desktopSource: value.source })));
    if (entries.length > 1000) throw new CapabilityError('too-large');
    const conflicts = new Set(entries.filter(entry => entries.filter(other => other.name === entry.name).length > 1).map(entry => entry.name));
    for (const result of results) for (const entry of result.entries)
      if (result.invalid || result.rawNames.filter(value => value === entry.name).length > 1) conflicts.add(entry.name);
    return { entries, conflicts, warnings: results.flatMap(value => value.warnings) };
  }
  async function packageDescriptor(directory, fields, receipt) {
    try {
      await plainPath(directory);
      const legacy = fields.kind === 'installed' && receipt?.state === 'installed'
        && receipt.id === fields.id && isAgentTeamOriginalReceipt(receipt.id, receipt.fingerprint);
      let fingerprint = legacy
        ? await recordedPackageFingerprint(directory, receipt.id, receipt.fingerprint)
        : await packageFingerprint(directory);
      if (legacy && fingerprint !== receipt.fingerprint) fingerprint = await packageFingerprint(directory);
      return { root: directory, fingerprint, ...fields };
    } catch { return undefined; }
  }
  async function userSkills(writable = false) {
    await plainPath(join(agentDir, 'settings.json'));
    await plainPath(join(agentDir, 'skills'));
    const { settings, packages } = await packageManager(writable);
    const resolved = await packages.resolve(async () => 'skip');
    const skills = [];
    for (const resource of resolved.skills) {
      if (resource.metadata.scope !== 'user' || !inside(root, resource.path)) continue;
      await plainPath(resource.path);
      let metadata;
      try {
        const source = decodeSkillText(await skillBytes(resource.path));
        if (source !== undefined) metadata = skillFrontmatter(upstream, source).frontmatter;
      } catch {}
      const owned = [join(agentDir, 'skills'), join(root, '.stepcode', 'skills')]
        .find(dir => inside(dir, resource.path));
      skills.push({ resource, settings, owned, id: hash(resource.path),
        name: capabilityText(typeof metadata?.name === 'string' ? metadata.name : basename(dirname(resource.path)), 128),
        description: capabilityText(metadata?.description, 1024),
        manualOnly: metadata ? metadata['disable-model-invocation'] === true : undefined,
        location: relative(root, resource.path), source: 'user',
        enabled: resource.enabled, toggleable: resource.metadata.origin === 'top-level',
        deletable: Boolean(owned) && resource.metadata.origin === 'top-level' });
    }
    return skills;
  }
  async function pluginSkillEntries(plugins = [], verify = false) {
    const discovered = await upstream.discoverStepPluginResourcePaths({
      userDir: pluginsDir, config: await readConfig(join(root, 'config.toml')),
    });
    const skills = [];
    for (const path of discovered.skillPaths) {
      try {
        await plainPath(path, pluginsDir);
        // The upstream loader follows symlinks during discovery. Do not authorize
        // a renderer detail read from a declared scope with unverified members.
        if (verify) await rejectLinks(path, { files: 0, bytes: 0, noHardlinks: true });
      } catch (error) {
        if (verify && ['invalid-path', 'too-large', 'ENOENT'].includes(error.code)) continue;
        throw error;
      }
      const owner = plugins.find(plugin => inside(plugin.rootPath, path) || resolve(plugin.rootPath) === resolve(path));
      for (const skill of upstream.loadSkillsFromDir({ dir: path, source: 'plugin' }).skills) {
        await plainPath(skill.filePath, pluginsDir);
        const packageRoot = join(pluginsDir, relative(pluginsDir, path).split(sep)[0]);
        skills.push({ id: hash(skill.filePath), filePath: skill.filePath, scope: packageRoot, name: capabilityText(skill.name, 128),
          description: capabilityText(skill.description, 1024), location: relative(root, skill.filePath),
          manualOnly: skill.disableModelInvocation === true,
          source: 'plugin', pluginName: capabilityText(owner?.name, 128),
          enabled: true, toggleable: false, deletable: false });
      }
    }
    return { skills, warnings: discovered.warnings };
  }
  async function mcpEntries(plugins) {
    const configured = (await readConfig(join(root, 'config.toml'))).mcp_servers ?? {};
    const result = [];
    const userNames = new Set();
    for (const [key, value] of Object.entries(configured)) {
      if (!record(value) || (!value.command && !value.url)) continue;
      userNames.add(key);
      result.push({ name: capabilityText(key, 160), source: 'user',
        transport: value.url ? 'http' : 'stdio', enabled: value.enabled !== false,
        configurable: true });
    }
    for (const plugin of plugins) {
      await plainPath(plugin.rootPath, pluginsDir);
      const read = await upstream.readStepPluginManifest(plugin.rootPath);
      let declarations = read.manifest?.mcpServers;
      if (typeof declarations === 'string') {
        const declarationPath = await plainPath(resolve(plugin.rootPath, declarations), plugin.rootPath);
        try {
          const parsed = JSON.parse(await readFile(declarationPath, 'utf8'));
          declarations = record(parsed?.mcpServers) ? parsed.mcpServers : parsed;
        } catch { continue; }
      }
      if (!record(declarations)) continue;
      for (const [key, value] of Object.entries(declarations)) {
        const qualified = `${plugin.id}__${key}`;
        if (!record(value) || (!value.command && !value.url)) continue;
        if (userNames.has(qualified)) {
          Object.assign(result.find(server => server.name === qualified), {
            pluginId: capabilityText(plugin.id, 128), pluginName: capabilityText(plugin.name, 128),
          });
          continue;
        }
        result.push({ name: capabilityText(qualified, 160), source: 'plugin',
          pluginId: capabilityText(plugin.id, 128), pluginName: capabilityText(plugin.name, 128),
          transport: value.url ? 'http' : 'stdio',
          enabled: value.enabled !== false && configured[qualified]?.enabled !== false,
          configurable: value.enabled !== false });
      }
    }
    return result;
  }
  async function hostDescriptor(input) {
    if (!record(input) || typeof input.pluginId !== 'string' || !/^[a-z][a-z0-9_-]{0,127}$/u.test(input.pluginId)
      || typeof input.consumer !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/u.test(input.consumer)
      || typeof input.root !== 'string' || input.root.length > 32768)
      throw new CapabilityError('invalid-input');
    await assertNoPendingUpdate();
    const raw = (await scanInstalled(root)).filter(item => item.id === input.pluginId);
    if (raw.length !== 1) throw new CapabilityError('host-unavailable');
    const directory = await plainPath(join(pluginsDir, raw[0].folder), pluginsDir);
    if (resolve(input.root) !== directory) throw new CapabilityError('host-unavailable');
    const list = await installed();
    const plugins = list.plugins.filter(plugin => plugin.id === input.pluginId && resolve(plugin.rootPath) === directory);
    if (plugins.length !== 1) throw new CapabilityError('host-unavailable');
    // Qualified names can collide across IDs containing "__"; read declarations,
    // but never fingerprint unrelated packages or discover marketplace copies.
    const server = (await mcpEntries(list.plugins)).filter(item => item.name === `${input.pluginId}__${input.consumer}`);
    if (server.length !== 1 || server[0].source !== 'plugin' || server[0].pluginId !== input.pluginId
      || !server[0].enabled || server[0].transport !== 'stdio') throw new CapabilityError('host-unavailable');
    const receipts = await readReceipts(root);
    const receipt = receipts.installations.find(item => item.id === input.pluginId && item.folder === raw[0].folder
      && item.state === 'installed');
    if (!receipt || await recordedPackageFingerprint(directory, receipt.id, receipt.fingerprint) !== receipt.fingerprint)
      throw new CapabilityError('host-unavailable');
    // Startup validates only the native consumer, not marketplace presentation or updates.
    return { root: directory, fingerprint: receipt.fingerprint, kind: 'installed', provenance: 'recorded',
      id: receipt.id, name: receipt.folder, instance: receipt.instance, source: receipt.source, marketplace: receipt.marketplace };
  }
  async function githubInstallation() {
    await assertNoPendingUpdate();
    const candidates = (await scanInstalled(root)).filter(item => item.id === 'dfsc-github');
    if (candidates.length !== 1) return null;
    const receipts = await readReceipts(root);
    const receipt = receipts.installations.find(item => item.id === 'dfsc-github'
      && item.folder === candidates[0].folder && item.state === 'installed');
    if (!receipt) return null;
    const directory = await plainPath(join(pluginsDir, receipt.folder), pluginsDir);
    if (receipt.marketplace !== 'dfsc-community') return null;
    const source = (await sources()).find(item => item.kind === 'git' && sourceIdentity(item) === receipt.source
      && /^https:\/\/github\.com\/7oMB2006\/dfsc-community-plugins(?:\.git)?\/?$/iu.test(item.origin));
    if (!source || await packageFingerprint(directory) !== receipt.fingerprint) return null;
    const read = JSON.parse((await plainFile(directory, 'step.plugin.json', 64 * 1024)).toString('utf8'));
    if (read.id !== 'dfsc-github' || ['commands', 'skills', 'agents'].some(key =>
      !Array.isArray(read[key]) || read[key].length !== 0)
      || (read.mcpServers !== undefined && (!object(read.mcpServers) || Object.keys(read.mcpServers).length))
      || (await installed()).plugins.some(plugin => plugin.id === 'dfsc-github' && resolve(plugin.rootPath) !== directory)) return null;
    return { binding: hash(JSON.stringify([receipt.instance, receipt.fingerprint, receipt.source])) };
  }
  async function selectedSource(directory) {
    const parts = relative(marketplacesDir, directory).split(sep);
    const sourceName = parts[0] === '.dfsc' ? parts[1] : parts[0];
    if (!NAME.test(sourceName)) throw new CapabilityError('stale');
    const checkout = await plainPath(join(marketplacesDir, sourceName), marketplacesDir);
    if (!(await lstat(checkout)).isDirectory()) throw new CapabilityError('stale');
    let git = false;
    try {
      await plainPath(join(checkout, '.git'), checkout);
      await lstat(join(checkout, '.git'));
      git = true;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const kind = sourceName === 'builtin' ? 'builtin' : git ? 'git' : 'local';
    const origin = kind === 'git' ? await new Promise(resolveOrigin => {
      execFile('git', ['-C', checkout, 'remote', 'get-url', 'origin'], { timeout: 10000 },
        (error, stdout) => resolveOrigin(error ? null : stdout.trim() || null));
    }) : null;
    const source = { name: sourceName, path: checkout, kind, origin };
    const stamp = await sourceStamp(source);
    const saved = (await sourceRecords()).sources.find(item => item.name === sourceName);
    if (saved && saved.stamp !== stamp) throw new CapabilityError('stale');
    return { ...source, desktopIdentity: saved?.generation ?? stamp };
  }
  async function targetCatalog(input) {
    const descriptor = input?.descriptor;
    if (!record(input) || !record(descriptor) || input.mcp !== undefined && typeof input.mcp !== 'boolean'
      || !['installed', 'available'].includes(descriptor.kind)
      || !['recorded', 'unknown', 'conflict'].includes(descriptor.provenance)
      || typeof descriptor.root !== 'string' || !descriptor.root || descriptor.root.length > 32768
      || typeof descriptor.fingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(descriptor.fingerprint)
      || typeof descriptor.name !== 'string' || !NAME.test(descriptor.name)
      || descriptor.id !== undefined && (typeof descriptor.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/iu.test(descriptor.id)))
      throw new CapabilityError('invalid-input');
    await assertNoPendingUpdate();
    try {
      const directory = await plainPath(descriptor.root,
        descriptor.kind === 'installed' ? pluginsDir : marketplacesDir);
      if (!(await lstat(directory)).isDirectory()) throw new CapabilityError('stale');
      const raw = await scanInstalled(root), receipts = await readReceipts(root);
      const iconBudget = { remaining: 128 * 1024 };
      const presentation = await pluginPresentation(directory, iconBudget);
      const catalog = { plugins: [], available: [], marketplaces: [], mcp: [], skills: [], warnings: [] };
      if (descriptor.kind === 'installed') {
        if (directory !== join(pluginsDir, descriptor.name) || typeof descriptor.id !== 'string'
          || presentation.id !== descriptor.id) throw new CapabilityError('stale');
        const matches = raw.filter(item => item.id === descriptor.id);
        if (!matches.some(item => item.folder === descriptor.name)
          || (matches.length > 1) !== (descriptor.provenance === 'conflict')) throw new CapabilityError('stale');
        const receipt = receipts.installations.find(item => item.folder === descriptor.name);
        if (descriptor.provenance === 'recorded' && (!receipt || receipt.state !== 'installed'
          || receipt.id !== descriptor.id || receipt.instance !== descriptor.instance
          || receipt.fingerprint !== descriptor.fingerprint || receipt.source !== descriptor.source
          || receipt.marketplace !== descriptor.marketplace)) throw new CapabilityError('stale');
        if (descriptor.provenance === 'unknown' && receipt?.state === 'installed'
          && receipt.id === descriptor.id && receipt.fingerprint === descriptor.fingerprint)
          throw new CapabilityError('stale');
        // Keep unrecorded/conflicting installations read-only. Their issued bytes
        // are verified by the caller, never promoted by this metadata-only read.
        if (descriptor.provenance !== 'recorded'
          && (descriptor.instance !== undefined || descriptor.source !== undefined || descriptor.marketplace !== undefined))
          throw new CapabilityError('stale');
        await plainPath(join(directory, 'step.plugin.json'), directory);
        const read = await upstream.readStepPluginManifest(directory);
        if (!read.manifest || read.errors.length || read.manifest.id !== descriptor.id) throw new CapabilityError('stale');
        const declarations = read.manifest.mcpServers;
        const servers = typeof declarations === 'string' ? [declarations]
          : record(declarations) ? Object.keys(declarations) : [];
        if (servers.length > 1000) throw new CapabilityError('stale');
        catalog.plugins.push({
          id: descriptor.id, name: capabilityText(read.manifest.name ?? descriptor.id, 128),
          version: capabilityText(read.manifest.version, 64) || undefined,
          description: capabilityText(read.manifest.description, 2048),
          mcpServers: servers.map(item => capabilityText(item, 160)),
          warnings: [], icon: presentation.icon, repository: presentation.repository,
          marketplace: descriptor.provenance === 'recorded' ? receipt.marketplace : undefined,
          installationSource: { status: descriptor.provenance,
            marketplaces: descriptor.provenance === 'recorded' ? [receipt.marketplace] : [] },
          packageDescriptor: { root: directory, fingerprint: descriptor.fingerprint, kind: 'installed',
            id: descriptor.id, name: descriptor.name, provenance: descriptor.provenance,
            instance: descriptor.provenance === 'recorded' ? receipt.instance : undefined,
            source: descriptor.provenance === 'recorded' ? receipt.source : undefined,
            marketplace: descriptor.provenance === 'recorded' ? receipt.marketplace : undefined },
        });
      } else {
        if (!['recorded', 'conflict'].includes(descriptor.provenance) || presentation.id !== descriptor.id
          || descriptor.instance !== undefined) throw new CapabilityError('stale');
        const source = await selectedSource(directory);
        if (sourceIdentity(source) !== descriptor.source) throw new CapabilityError('stale');
        const available = await marketEntries([source]);
        const matches = available.entries.filter(entry => entry.name === descriptor.name
          && entry.marketplace === descriptor.marketplace && resolve(entry.sourcePath) === directory);
        if (matches.length !== 1) throw new CapabilityError('stale');
        const entry = matches[0];
        const receipt = receipts.installations.find(item => item.state === 'installed' && item.folder === entry.name
          && item.source === sourceIdentity(source) && raw.some(plugin => plugin.folder === item.folder && plugin.id === item.id));
        const blocked = available.conflicts.has(entry.name)
          || raw.filter(item => item.id === presentation.id).length > 1
          || raw.some(item => item.id === presentation.id || item.folder === entry.name) && !receipt;
        if (descriptor.provenance === 'recorded' && blocked) throw new CapabilityError('stale');
        catalog.available.push({ name: entry.name, marketplace: entry.marketplace,
          description: capabilityText(entry.description, 2048), installed: Boolean(receipt),
          blocked: descriptor.provenance === 'conflict', id: presentation.id,
          displayName: presentation.displayName, version: presentation.version, installedId: receipt?.id,
          packageDescriptor: { root: directory, fingerprint: descriptor.fingerprint, kind: 'available',
            id: presentation.id, source: sourceIdentity(source), marketplace: entry.marketplace,
            name: entry.name, provenance: descriptor.provenance },
          repository: presentation.repository ?? (source.kind === 'builtin' && entry.name === 'playwright'
            ? 'https://github.com/microsoft/playwright-mcp' : undefined),
          icon: presentation.icon ?? (source.kind === 'builtin' ? { kind: 'step' } : undefined) });
      }
      // Collision checks need global declarations, not global package contents.
      if (input.mcp) catalog.mcp = await mcpEntries((await installed()).plugins);
      await assertNoPendingUpdate();
      return catalog;
    } catch (error) {
      if (error.code === 'update-recovery-required') throw error;
      throw new CapabilityError('stale');
    }
  }
  async function desktopCatalog() {
    await assertNoPendingUpdate();
    const [raw, receipts] = await Promise.all([scanInstalled(root), readReceipts(root)]);
    const plugins = [], iconBudget = { remaining: 2 * 1024 * 1024 };
    for (const item of raw) {
      if (raw.filter(other => other.id === item.id).length !== 1) continue;
      const receipt = receipts.installations.find(value =>
        value.folder === item.folder && value.id === item.id && value.state === 'installed');
      if (!receipt) continue;
      const directory = await plainPath(join(pluginsDir, item.folder), pluginsDir);
      try {
        const bytes = await optionalFile(directory, 'dfsc.plugin.json', 65536);
        const metadata = bytes && JSON.parse(bytes.toString('utf8'));
        if (!record(metadata)) continue;
        if (!metadata.desktop && !metadata.frontends?.length && !record(metadata.webui)) continue;
        const presentation = await pluginPresentation(directory, iconBudget);
        // Navigation is inert, bounded data. The receipt supplies the expected
        // fingerprint; opening documents or performing an action still verifies it.
        plugins.push({ id: item.id, name: presentation.displayName ?? capabilityText(item.id, 128),
          version: presentation.version, description: '', mcpServers: [], warnings: [],
          icon: presentation.icon, repository: presentation.repository, marketplace: receipt.marketplace,
          packageDescriptor: { root: directory, fingerprint: receipt.fingerprint,
            kind: 'installed', id: item.id, name: item.folder, provenance: 'recorded',
            instance: receipt.instance, source: receipt.source, marketplace: receipt.marketplace } });
      } catch { /* Malformed optional presentation must not block conversations. */ }
    }
    return { plugins, available: [], marketplaces: [], mcp: [], skills: [], warnings: [] };
  }
  async function draftSkills() {
    const [user, plugins] = await Promise.all([userSkills(), pluginSkillEntries()]);
    const commands = new Map();
    for (const { enabled, name, description } of [...user, ...plugins.skills]) {
      if (enabled && name && !commands.has(name)) commands.set(name, { name: `skill:${name}`, description, source: 'skill' });
    }
    return [...commands.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  async function catalog() {
    let recovery;
    try {
      const pending = await inspectPluginUpdate(root);
      if (pending) recovery = { required: true, pluginId: pending.id };
    } catch { recovery = { required: true }; }
    await plainPath(marketplacesDir);
    let receiptWarning = false;
    const [list, markets, skills, raw, receipts] = await Promise.all([
      installed(), sources(), userSkills(), scanInstalled(root), readReceipts(root).catch(() => {
        receiptWarning = true; return { version: 1, installations: [] };
      }),
    ]);
    const available = await marketEntries(markets);
    const duplicateIds = new Set(raw.filter(item => raw.filter(other => other.id === item.id).length > 1).map(item => item.id));
    const pluginSkills = await pluginSkillEntries(list.plugins);
    const iconBudget = { remaining: 2 * 1024 * 1024 };
    const builtinFingerprints = new Map();
    const availablePlugins = [];
    let builtinStepPage;
    for (const entry of available.entries) {
      const presentation = await pluginPresentation(entry.sourcePath, iconBudget);
      const builtinEntry = markets.some(source => source.kind === 'builtin' && inside(source.path, entry.sourcePath));
      if (builtinEntry && presentation.fingerprint) builtinFingerprints.set(entry.name, presentation.fingerprint);
      const receipt = receipts.installations.find(item => item.state === 'installed' && item.folder === entry.name
        && item.source === sourceIdentity(entry.desktopSource) && raw.some(plugin => plugin.folder === item.folder && plugin.id === item.id));
      const blocked = available.conflicts.has(entry.name) || duplicateIds.has(presentation.id)
        || raw.some(item => item.id === presentation.id || item.folder === entry.name) && !receipt;
      const projected = { name: entry.name, marketplace: entry.marketplace,
        ...(entry.desktopSource.local ? { localSource: entry.desktopSource.name } : {}),
        description: capabilityText(entry.description, 2048), installed: Boolean(receipt), blocked,
        id: presentation.id, displayName: presentation.displayName, version: presentation.version,
        installedId: receipt?.id,
        packageDescriptor: await packageDescriptor(entry.sourcePath, { kind: 'available', id: presentation.id,
          source: sourceIdentity(entry.desktopSource), marketplace: entry.marketplace, name: entry.name,
          provenance: blocked ? 'conflict' : 'recorded' }),
        repository: presentation.repository ?? (builtinEntry && entry.name === 'playwright' ? 'https://github.com/microsoft/playwright-mcp' : undefined),
        icon: presentation.icon ?? (builtinEntry ? { kind: 'step' } : undefined) };
      if (projected.localSource && Array.isArray(entry.desktopSource.local.revisions)
        && entry.desktopSource.local.revisions.includes(projected.packageDescriptor?.fingerprint)) projected.localSnapshot = true;
      availablePlugins.push(projected);
      if (entry.desktopSource.kind === 'builtin' && entry.name === 'steppage' && presentation.id === 'steppage')
        builtinStepPage = projected;
    }
    const plugins = [];
    for (const plugin of list.plugins) {
      const presentation = await pluginPresentation(plugin.rootPath, iconBudget);
      const builtinCopy = presentation.fingerprint
        && builtinFingerprints.get(basename(plugin.rootPath)) === presentation.fingerprint;
      const receipt = receipts.installations.find(item => item.folder === basename(plugin.rootPath) && item.id === plugin.id);
      const descriptor = await packageDescriptor(plugin.rootPath,
        { kind: 'installed', id: plugin.id, name: basename(plugin.rootPath) }, receipt);
      const recoveryBlocked = recovery?.required && (!recovery.pluginId || recovery.pluginId === plugin.id);
      const provenance = duplicateIds.has(plugin.id) ? 'conflict' : recoveryBlocked ? 'unknown'
        : receipt?.state === 'installed' && descriptor?.fingerprint === receipt.fingerprint ? 'recorded' : 'unknown';
      // A byte-identical market copy is display evidence, not an installation receipt.
      const matchingMarkets = descriptor ? [...new Set(availablePlugins.filter(entry =>
        entry.id === plugin.id && entry.packageDescriptor?.fingerprint === descriptor.fingerprint)
        .map(entry => entry.marketplace))].sort() : [];
      plugins.push({
        id: plugin.id, name: capabilityText(plugin.name, 128), version: capabilityText(plugin.version, 64) || undefined,
        description: capabilityText(plugin.description, 2048), mcpServers: plugin.mcpServers.map(item => capabilityText(item, 160)),
        warnings: warnings(plugin.warnings), icon: presentation.icon ?? (builtinCopy ? { kind: 'step' } : undefined),
        repository: presentation.repository ?? (builtinCopy && plugin.id === 'playwright' ? 'https://github.com/microsoft/playwright-mcp' : undefined),
        marketplace: provenance === 'recorded' ? receipt.marketplace : undefined,
        installationSource: { status: provenance === 'unknown' && matchingMarkets.length ? 'matched' : provenance,
          marketplaces: provenance === 'recorded' ? [receipt.marketplace] : matchingMarkets },
        packageDescriptor: descriptor ? { ...descriptor, provenance, instance: provenance === 'recorded' ? receipt.instance : undefined,
          source: provenance === 'recorded' ? receipt.source : undefined,
          marketplace: provenance === 'recorded' ? receipt.marketplace : undefined } : undefined,
      });
    }
    if (builtinStepPage?.blocked && !receiptWarning && !recovery && !available.conflicts.has('steppage')
      && !receipts.installations.some(item => item.id === 'steppage' || item.folder === 'steppage')) {
      const copies = raw.filter(item => item.id === 'steppage' || item.folder === 'steppage');
      const installedStepPage = plugins.find(plugin => plugin.id === 'steppage')?.packageDescriptor;
      if (copies.length === 1 && copies[0].folder === 'steppage' && copies[0].id === 'steppage'
        && installedStepPage && installedStepPage.fingerprint === builtinStepPage.packageDescriptor?.fingerprint) {
        const preinstalled = await optionalFile(pluginsDir, '.stepcode-preinstalled', 16 * 1024)
          .then(bytes => bytes && JSON.parse(bytes.toString('utf8'))).catch(() => undefined);
        // Explain the runtime copy without treating it as a Desktop installation receipt.
        if (Array.isArray(preinstalled) && preinstalled.includes('steppage')) builtinStepPage.runtimePreinstalled = true;
      }
    }
    for (const entry of availablePlugins) if (entry.installedId
      && !plugins.some(plugin => plugin.id === entry.installedId && plugin.packageDescriptor?.provenance === 'recorded')) {
      entry.installed = false; entry.installedId = undefined; entry.blocked = true;
    }
    return {
      ...(recovery ? { recovery } : {}),
      plugins, available: availablePlugins,
      marketplaces: markets.map(source => ({ name: source.name, kind: source.kind,
        ...(source.local ? { localType: source.local.type, watching: source.local.watch } : {}),
        origin: source.origin ? capabilityText(source.origin) : null })),
      mcp: await mcpEntries(list.plugins),
      skills: [...skills.map(({ resource, settings, owned, ...skill }) => skill),
        ...pluginSkills.skills.map(({ filePath, scope, ...skill }) => skill)]
        .sort((a, b) => a.name.localeCompare(b.name)),
      warnings: warnings([
        ...(recovery ? ['Incomplete plugin update; explicit recovery is required. Configuration is unavailable for affected installations.'] : []),
        ...list.warnings, ...available.warnings, ...pluginSkills.warnings,
        ...[...available.conflicts].map(id => `Duplicate marketplace package: ${id}`),
        ...[...duplicateIds].map(id => `Conflicting installed plugin ID: ${id}`),
        ...(receiptWarning ? ['Installation records unavailable; sources remain unconfirmed.'] : []),
        ...receipts.installations.filter(item => item.state !== 'installed').map(() => 'Incomplete plugin operation; configuration binding is unavailable.')]),
    };
  }
  async function flush(settings) {
    await settings.flush();
    if (settings.drainErrors().length) throw new CapabilityError('storage');
  }
  async function skillById(id) {
    if (typeof id !== 'string' || !SKILL_ID.test(id)) throw new CapabilityError('invalid-input');
    const skill = (await userSkills(true)).find(item => item.id === id);
    if (!skill) throw new CapabilityError((await pluginSkillEntries([], true)).skills.some(item => item.id === id) ? 'read-only' : 'not-found');
    return skill;
  }
  async function readableSkill(id) {
    if (typeof id !== 'string' || !SKILL_ID.test(id)) throw new CapabilityError('invalid-input');
    // A pending plugin transaction may have moved an installed resource.
    await assertNoPendingUpdate();
    return (await userSkills()).find(item => item.id === id)
      ?? (await pluginSkillEntries([], true)).skills.find(item => item.id === id)
      ?? (() => { throw new CapabilityError('not-found'); })();
  }
  function skillFolder(skill) {
    const file = skill.resource?.path ?? skill.filePath;
    if (basename(file) !== 'SKILL.md') return undefined;
    const folder = dirname(file);
    // A loose top-level SKILL.md is not permission to enumerate neighboring skills.
    return inside(skill.owned ?? skill.scope ?? root, folder) ? folder : undefined;
  }
  async function supportingFiles(skill) {
    const base = skillFolder(skill);
    if (!base || (skill.source === 'user' && !skill.owned)) return [];
    const files = [];
    let count = 0;
    async function visit(directory, prefix = '') {
      const identity = await directoryIdentity(directory);
      const entries = await readdir(directory, { withFileTypes: true });
      await assertDirectory(directory, identity);
      if (prefix && entries.some(entry => /^skill\.md$/iu.test(entry.name))) return;
      for (const entry of entries) {
        if (++count > 10000) throw new CapabilityError('too-large');
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink() || !validSkillPath(path)) continue;
        const diskPath = join(directory, entry.name);
        if (entry.isDirectory()) await visit(diskPath, path);
        else if (entry.isFile()) {
          const info = await lstat(diskPath);
          if (info.isFile() && info.nlink === 1) files.push({ id: hash(`${skill.id}\0${path}`), path, diskPath });
        }
      }
    }
    await visit(base);
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }
  async function skillDetail(id) {
    const skill = await readableSkill(id);
    let document;
    try {
      const bytes = await skillBytes(skill.resource?.path ?? skill.filePath);
      const text = decodeSkillText(bytes);
      const parsed = text === undefined ? undefined : (() => {
        try { return skillFrontmatter(upstream, text); } catch { return undefined; }
      })();
      document = { revision: hash(bytes), text, body: parsed?.body,
        description: typeof parsed?.frontmatter.description === 'string' ? parsed.frontmatter.description : undefined };
    } catch (error) {
      if (!['ENOENT', 'invalid-path', 'too-large'].includes(error.code)) throw error;
    }
    return { document, files: (await supportingFiles(skill)).map(({ id, path }) => ({ id, path })),
      editable: Boolean(skill.deletable && document?.body !== undefined), manageFiles: Boolean(skill.deletable && skillFolder(skill)) };
  }
  async function findSupportingFile(skill, fileId) {
    if (typeof fileId !== 'string' || !SKILL_ID.test(fileId)) throw new CapabilityError('invalid-input');
    const file = (await supportingFiles(skill)).find(item => item.id === fileId);
    if (!file) throw new CapabilityError('not-found');
    return file;
  }
  async function skillFile(id, fileId) {
    const file = await findSupportingFile(await readableSkill(id), fileId);
    const { text, revision } = await supportingFileSnapshot(file.diskPath);
    return { text, revision };
  }
  async function applySkillPattern(skill, enabled, remove = false) {
    const base = skill.resource.metadata.baseDir ?? agentDir;
    const pattern = relative(base, skill.resource.path);
    const settings = skill.settings;
    const current = settings.getGlobalSettings().skills ?? [];
    const patterns = current.filter(item => (/^[!+-]/u.test(item) ? item.slice(1) : item) !== pattern);
    settings.setSkillPaths(remove ? patterns : [...patterns, `${enabled ? '+' : '-'}${pattern}`]);
    await flush(settings);
  }
  async function sourceOutcome(result) {
    if (!result.source) throw new CapabilityError(marketplaceFailureCode(result.warnings));
    return { warnings: warnings(result.warnings) };
  }
  async function refreshSource(source, signal) {
    await plainPath(source.path, marketplacesDir);
    if (source.kind === 'local') {
      if (!source.local) throw new CapabilityError('local-unbound');
      try { return await localSnapshot(source, source.local, signal); }
      catch (error) {
        if (error.code === 'ENOENT') throw new CapabilityError('local-missing');
        throw error;
      }
    }
    if (source.kind === 'git') {
      await gitSnapshot(source, signal, false);
      return { source, warnings: [] };
    }
    const result = await upstream.updateMarketplaceSource({ name: source.name, marketplacesDir, signal });
    await sourceOutcome(result);
    return result;
  }
  async function mutate(input, signal, preflight = false) {
    if (!record(input)) throw new CapabilityError('invalid-input');
    await assertNoPendingUpdate();
    if (!preflight) await recoverLocalSource();
    switch (input.action) {
      case 'marketplace-local': {
        const previous = input.name && (await sources()).find(item => item.name === input.name);
        if (input.name && previous?.kind !== 'local') throw new CapabilityError('stale');
        if (input.mode === 'reload' && previous?.local?.watch)
          return sourceOutcome(await refreshSource(previous, signal));
        if (input.mode === 'watch' && previous?.local && typeof input.enabled === 'boolean') {
          await rememberSource(previous, { ...previous.local, watch: input.enabled }, sourceIdentity(previous));
          return { warnings: [] };
        }
        if (['scan', 'choose-directory', 'reset-directory'].includes(input.mode)) {
          const existing = (await sources()).find(item => item.name === 'local-plugins');
          if (existing && existing.local?.type !== 'default') throw new CapabilityError('plugin-conflict');
          const path = input.mode === 'choose-directory' ? text(input.path, 4096)
            : input.mode === 'reset-directory' ? localDirectory : existing?.local?.path ?? localDirectory;
          if (!isAbsolute(path) || resolve(path) !== path) throw new CapabilityError('invalid-path');
          const watch = input.mode === 'scan' && Boolean(existing?.local?.watch);
          return sourceOutcome(await localSnapshot(existing, { path, type: 'default', watch }, signal));
        }
        if (!['bind', 'folder'].includes(input.mode) || input.mode === 'bind' && !previous
          || previous?.local?.type === 'default' || input.mode === 'folder' && previous) throw new CapabilityError('invalid-input');
        const path = text(input.path, 4096);
        if (!isAbsolute(path)) throw new CapabilityError('invalid-path');
        return sourceOutcome(await localSnapshot(previous, { type: previous?.local?.type ?? (previous ? 'market' : 'folder'),
          path, watch: false }, signal));
      }
      case 'plugin-check-updates': {
        const notes = [], failures = [];
        for (const source of await sources()) {
          if (source.kind !== 'git' && !source.local) continue;
          signal?.throwIfAborted();
          try {
            const result = await refreshSource(source, signal);
            notes.push(...warnings(result.warnings));
          } catch (error) {
            if (signal?.aborted) throw error;
            failures.push({ code: capabilityFailureCode(error), details: capabilityFailureDetails(error) });
          }
        }
        return { warnings: notes, ...(failures.length ? { failures } : {}) };
      }
      case 'plugin-update': {
        const id = text(input.id, 128), requested = name(text(input.name, 80)), market = name(text(input.marketplace, 80));
        const receipts = await readReceipts(root);
        const previous = receipts.installations.find(item => item.folder === requested && item.id === id && item.state === 'installed');
        if (!previous || previous.fingerprint !== input.expectedOldFingerprint || previous.source !== input.expectedSource
          || previous.instance !== input.expectedInstance || previous.marketplace !== market) throw new CapabilityError('stale');
        const raw = await scanInstalled(root);
        if (raw.filter(item => item.id === id).length !== 1 || raw.find(item => item.id === id)?.folder !== requested)
          throw new CapabilityError('plugin-conflict');
        const target = await plainPath(join(pluginsDir, requested), pluginsDir);
        // This release can create state after a check; replacement cannot safely migrate it yet.
        if (isAgentTeamOriginalReceipt(previous.id, previous.fingerprint))
          throw new CapabilityError('plugin-state-preservation-required');
        if (await packageFingerprint(target) !== previous.fingerprint) throw new CapabilityError('stale');
        const available = await marketEntries(await sources());
        const entry = available.entries.find(item => item.name === requested && item.marketplace === market);
        if (!entry || sourceIdentity(entry.desktopSource) !== previous.source) throw new CapabilityError('stale');
        if (available.conflicts.has(requested)) throw new CapabilityError('plugin-conflict');
        await plainPath(entry.sourcePath, marketplacesDir);
        await rejectLinks(entry.sourcePath);
        const hookRelease = await assertRelease(entry.sourcePath, await hasPluginHooks(target));
        const stagingRoot = await plainPath(join(root, 'desktop-plugins'));
        const transaction = randomUUID(), transactionRoot = join(stagingRoot, `update-${transaction}`);
        await mkdir(transactionRoot);
        let finalized = false;
        try {
          const result = await upstream.installMarketplacePlugin(entry, transactionRoot, { provision: false });
          const snapshot = join(transactionRoot, requested);
          await assertRelease(snapshot, hookRelease);
          const checked = await upstream.readStepPluginManifest(snapshot);
          const old = await upstream.readStepPluginManifest(target);
          if (!checked.manifest || checked.errors.length || !old.manifest || checked.manifest.id !== id
            || checked.manifest.version !== input.expectedVersion || old.manifest.version !== input.expectedOldVersion)
            throw new CapabilityError('stale');
          const fingerprint = await packageFingerprint(snapshot);
          const source = (await sources()).find(item => item.name === entry.desktopSource.name);
          if (!source || sourceIdentity(source) !== previous.source || fingerprint !== input.expectedFingerprint
            || fingerprint === previous.fingerprint) throw new CapabilityError('stale');
          const schema = await optionalFile(target, 'dfsc.settings.json', 65536);
          const nextSchema = await optionalFile(snapshot, 'dfsc.settings.json', 65536);
          const binding = await updateBinding(root, previous);
          const schemaChanged = (schema?.toString('base64') ?? null) !== (nextSchema?.toString('base64') ?? null);
          const firstConfiguration = !schema && !!nextSchema && binding === null;
          let comparison = { status: 'compatible', changes: [] };
          let parsedNext;
          const oldHost = await optionalFile(target, 'dfsc.host.json', 65536);
          const nextHost = await optionalFile(snapshot, 'dfsc.host.json', 65536);
          const hostBinding = await optionalFile(root, `desktop-plugins/host/bindings/${previous.instance}.json`, 65536);
          const hostChanged = oldHost && nextHost && !oldHost.equals(nextHost);
          if (schemaChanged || hostChanged && schema && nextSchema) {
            try {
              if (firstConfiguration) {
                comparison = { status: 'compatible', changes: [{ code: 'configuration-added' }] };
              } else {
                comparison = oldHost || nextHost || hostBinding
                  ? schema && nextSchema && oldHost && nextHost
                    ? compareHostedConfigurationSchemas(parseConfigurationJson(schema), parseConfigurationJson(nextSchema),
                      parseConfigurationJson(oldHost), parseConfigurationJson(nextHost))
                    : { status: 'unsupported', changes: [{ code: 'host-migration-unsupported' }] }
                  : schema && nextSchema
                    ? compareConfigurationSchemas(parseConfigurationJson(schema), parseConfigurationJson(nextSchema))
                    : { status: 'unsupported', changes: [{ code: 'schema-added-or-removed' }] };
              }
              if (nextSchema && comparison.status === 'compatible')
                parsedNext = strictConfigurationSchema(parseConfigurationJson(nextSchema));
            } catch { comparison = { status: 'unsupported', changes: [{ code: 'invalid-schema' }] }; }
          }
          const services = async (directory, manifest, consumer) => {
            let servers = manifest.mcpServers;
            if (typeof servers === 'string') {
              const parsed = JSON.parse((await plainFile(directory, servers, 256 * 1024)).toString('utf8'));
              servers = parsed.mcpServers ?? parsed;
            }
            if (consumer) {
              const server = servers?.[consumer.server];
              if (!object(server) || typeof server.command !== 'string' || server.url
                || server.env?.STEPFUN_API_KEY !== 'DFSC_INDEPENDENT_PLUGIN')
                comparison = { status: 'unsupported', changes: [...comparison.changes, { code: 'consumer-unsupported' }] };
            }
            return Object.entries(servers ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([key, server]) =>
              [key, server.url ? 'http' : 'stdio', server.enabled !== false,
                server.env?.STEPFUN_API_KEY === 'DFSC_INDEPENDENT_PLUGIN']);
          };
          const previousConsumer = schemaChanged && parsedNext && schema
            ? strictConfigurationSchema(parseConfigurationJson(schema)).consumer : undefined;
          const oldServices = await services(target, old.manifest, previousConsumer);
          const nextServices = await services(snapshot, checked.manifest, schemaChanged ? parsedNext?.consumer : undefined);
          let compatibleServices = oldServices;
          if (firstConfiguration && parsedNext) {
            const consumer = parsedNext.consumer.server;
            const before = oldServices.find(([key]) => key === consumer);
            const after = nextServices.find(([key]) => key === consumer);
            if (!before || before[1] !== 'stdio' || !after || after[1] !== 'stdio' || !after[3])
              comparison = { status: 'unsupported', changes: [...comparison.changes, { code: 'consumer-unsupported' }] };
            else {
              // A first configuration may strengthen only its existing stdio consumer's isolation.
              compatibleServices = oldServices.map(([key, transport, enabled, isolated]) =>
                [key, transport, enabled, isolated || key === consumer]);
            }
          }
          if (JSON.stringify(compatibleServices) !== JSON.stringify(nextServices))
            comparison = { status: 'unsupported', changes: [...comparison.changes, { code: 'services-changed' }] };
          const context = binding && !binding.revoked ? await new PluginConfigurationStore(root).context({
            kind: 'installed', provenance: 'recorded', instance: previous.instance, id, name: requested,
            root: target, fingerprint: previous.fingerprint,
          }) : undefined;
          const stamp = hash(JSON.stringify([binding, hostBinding ? hash(hostBinding) : null,
            schema ? hash(schema) : null, nextSchema ? hash(nextSchema) : null,
            (await optionalFile(root, 'config.toml', 1024 * 1024))?.toString('base64') ?? null,
            (await optionalFile(root, '.stepcode/config.toml', 1024 * 1024))?.toString('base64') ?? null]));
          if (schemaChanged && parsedNext && context) validateConfigurationSnapshot(context, parsedNext);
          if (preflight) return { ...comparison, stamp, warnings: warnings(result.warnings) };
          if (input.expectedConfiguration !== undefined && input.expectedConfiguration !== stamp)
            throw new CapabilityError('stale-configuration');
          if (comparison.status !== 'compatible') throw new CapabilityError(comparison.changes.some(change =>
            change.code === 'services-changed') ? 'update-capabilities-changed' : 'configuration-schema-changed');
          let migration;
          if (schemaChanged) {
            const saved = context ? migrateConfigurationSnapshot(context, hash(nextSchema), parsedNext) : undefined;
            migration = { binding: saved ? { ...binding, fingerprint, schemaHash: saved.schemaHash,
              revision: saved.revision, contentHash: hash(JSON.stringify(saved)) } : binding, snapshot: saved };
          }
          signal?.throwIfAborted();
          await rename(snapshot, join(transactionRoot, 'candidate'));
          const notes = await applyPluginUpdate(root, { transaction, previous,
            next: { ...previous, fingerprint }, binding }, { preserveRuntime: input.preserveRuntime === true, migration });
          finalized = true;
          return { warnings: [...warnings(result.warnings), ...notes] };
        } finally {
          // A retained journal owns its rollback files; never erase recovery evidence.
          if (!finalized && !await optionalFile(root, 'desktop-plugins/update-transaction.json', 65536)) {
            await plainPath(transactionRoot);
            await rm(transactionRoot, { recursive: true, force: true, maxRetries: 3 });
          }
        }
      }
      case 'plugin-install': {
        const requested = name(text(input.name, 80));
        const market = name(text(input.marketplace, 80));
        await plainPath(marketplacesDir); await plainPath(pluginsDir);
        const available = await marketEntries(await sources());
        const entry = available.entries.find(item => item.name === requested && item.marketplace === market);
        if (!entry) throw new CapabilityError('not-found');
        if (available.conflicts.has(requested)) throw new CapabilityError('plugin-conflict');
        await plainPath(entry.sourcePath, marketplacesDir);
        await rejectLinks(entry.sourcePath);
        const hookRelease = await assertRelease(entry.sourcePath);
        const stagingRoot = await plainPath(join(root, 'desktop-plugins'));
        await mkdir(stagingRoot, { recursive: true });
        await plainPath(stagingRoot);
        const staging = await mkdtemp(join(stagingRoot, 'install-'));
        try {
          // Native discovery cannot see the incomplete copy. Identity and fingerprint
          // are checked on this same frozen installation before its atomic publication.
          const result = await upstream.installMarketplacePlugin(entry, staging, { provision: false });
          const snapshot = join(staging, requested);
          await rejectLinks(snapshot);
          await assertRelease(snapshot, hookRelease);
          const checked = await upstream.readStepPluginManifest(snapshot);
          if (!checked.manifest || checked.errors.length) throw new CapabilityError('invalid-input');
          const fingerprint = await packageFingerprint(snapshot);
          if (input.preserveRuntime === true && (!input.expectedFingerprint || !input.expectedSource
            || fingerprint !== input.expectedFingerprint))
            throw new CapabilityError('stale');
          const currentSource = (await sources()).find(source => source.name === entry.desktopSource.name);
          if (!currentSource || sourceIdentity(currentSource) !== sourceIdentity(entry.desktopSource)
            || input.expectedFingerprint && input.expectedFingerprint !== fingerprint
            || input.expectedSource && input.expectedSource !== sourceIdentity(currentSource))
            throw new CapabilityError('stale');
          const raw = await scanInstalled(root);
          if (raw.some(plugin => plugin.id === checked.manifest.id || plugin.folder === requested))
            throw new CapabilityError('already-exists');
          try { await lstat(join(pluginsDir, requested)); throw new CapabilityError('already-exists'); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
          const receipts = await readReceipts(root);
          const receipt = installationReceipt(entry, entry.desktopSource, checked.manifest, fingerprint);
          receipt.marketplace = entry.marketplace;
          receipts.installations = receipts.installations.filter(item => item.folder !== requested);
          receipts.installations.push(receipt);
          await writeReceipts(root, receipts);
          await mkdir(pluginsDir, { recursive: true });
          await plainPath(pluginsDir);
          await rename(snapshot, join(pluginsDir, requested));
          if (await packageFingerprint(join(pluginsDir, requested)) !== receipt.fingerprint)
            throw new CapabilityError('stale');
          receipt.state = 'installed';
          await writeReceipts(root, receipts);
          return { warnings: warnings(result.warnings) };
        } finally {
          if (!inside(stagingRoot, staging) || dirname(staging) !== stagingRoot) throw new CapabilityError('invalid-path');
          await rm(staging, { recursive: true, force: true, maxRetries: 3 });
        }
      }
      case 'plugin-remove': {
        const id = text(input.id, 128);
        const targets = (await scanInstalled(root)).filter(item => item.id === id);
        if (targets.length > 1) throw new CapabilityError('plugin-conflict');
        const plugin = (await installed()).plugins.find(item => item.id === id);
        if (!plugin) throw new CapabilityError('not-found');
        await plainPath(plugin.rootPath, pluginsDir);
        const folder = basename(plugin.rootPath);
        if (targets.length && targets[0].folder !== folder) throw new CapabilityError('stale');
        const receipts = await readReceipts(root);
        // Bind revocation to the unique on-disk installation, not every receipt with this runtime ID.
        const receipt = receipts.installations.find(item => item.folder === folder);
        if (receipt && receipt.id !== id) throw new CapabilityError('stale');
        if (input.expectedInstance && receipt?.instance !== input.expectedInstance) throw new CapabilityError('stale');
        if (id === 'agent-team' && (!receipt || receipt.state !== 'installed'
          || isAgentTeamOriginalReceipt(receipt.id, receipt.fingerprint)))
          throw new CapabilityError('plugin-state-preservation-required');
        if (id === 'agent-team' && await packageFingerprint(plugin.rootPath) !== receipt.fingerprint)
          throw new CapabilityError('plugin-state-preservation-required');
        if (input.expectedFingerprint && await packageFingerprint(plugin.rootPath) !== input.expectedFingerprint)
          throw new CapabilityError('stale');
        const recheckTheme = async () => {
          if (input.preserveRuntime === true && (typeof input.expectedFingerprint !== 'string'
            || await dataOnlyThemeFingerprint(plugin.rootPath, id) !== input.expectedFingerprint))
            throw new CapabilityError('stale');
        };
        if (receipt) {
          const path = `desktop-plugins/bindings/${receipt.folder}.json`;
          const bytes = await optionalFile(root, path, 65536);
          if (bytes) {
            const binding = JSON.parse(bytes.toString('utf8'));
            if (!object(binding) || binding.version !== 1 || !binding.revoked
              && (binding.instance !== receipt.instance || binding.id !== receipt.id))
              throw new CapabilityError('stale-configuration');
          }
          if (JSON.stringify(await readReceipts(root)) !== JSON.stringify(receipts)) throw new CapabilityError('stale');
          await recheckTheme();
          receipt.state = 'removing';
          await writeReceipts(root, receipts);
          await writePrivateData(root, path, { version: 1, instance: receipt.instance, id: receipt.id, revoked: true });
        }
        // Keep the removing receipt and revocation if native deletion fails.
        await recheckTheme();
        if (id === 'agent-team' && receipt) {
          await upstream.uninstallPlugin(pluginsDir, folder, { desktopRemoval: {
            instance: receipt.instance, source: receipt.source, fingerprint: receipt.fingerprint,
          } });
        } else await upstream.uninstallPlugin(pluginsDir, folder);
        receipts.installations = receipts.installations.filter(item => item !== receipt);
        await writeReceipts(root, receipts);
        break;
      }
      case 'marketplace-add': {
        const source = text(input.source, 4096);
        await plainPath(marketplacesDir);
        // Reject URL credentials rather than allowing Git output to echo them.
        if (/^[a-z]+:\/\//iu.test(source) && !source.startsWith('file:')) {
          let url;
          try { url = new URL(source); } catch { throw new CapabilityError('invalid-input'); }
          if (url.username || url.password || url.search || url.hash) throw new CapabilityError('invalid-input');
        }
        if (isAbsolute(source) || source.startsWith('.') || source.startsWith('file:')) {
          const { fileURLToPath } = await import('node:url');
          const path = source.startsWith('file:') ? fileURLToPath(source) : resolve(source);
          // rejectLinks walks children; the source root itself must also be
          // classified before anything under it is read.
          await plainPath(path, dirname(path));
          await rejectLinks(path);
          if (!source.startsWith('file:') || !await lstat(join(path, '.git')).catch(error => { if (error.code !== 'ENOENT') throw error; }))
            return sourceOutcome(await localSnapshot(undefined, { type: 'market', path, watch: false }, signal));
        }
        // Upstream registers a market by creating a directory. Keep it invisible until verified.
        const stagingRoot = await plainPath(join(marketplacesDir, '.dfsc'));
        await mkdir(stagingRoot, { recursive: true });
        const stage = await mkdtemp(join(stagingRoot, 'add-'));
        let pendingCache;
        const cleanup = path => rm(path, { recursive: true, force: true, maxRetries: 3 })
          .catch(() => console.warn('Could not remove temporary marketplace data'));
        try {
          const result = await upstream.addMarketplaceSource({ source, marketplacesDir: stage, signal });
          if (!result.source) return sourceOutcome(result);
          const key = name(text(result.source.name, 80));
          const added = (await upstream.listMarketplaceSources(stage)).find(item => item.name === key);
          if (!added || added.path !== join(stage, key) || added.kind !== 'git') throw new CapabilityError('marketplace-failed');
          const target = await plainPath(join(marketplacesDir, key), marketplacesDir);
          const ensureFree = async () => {
            if (await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; }))
              throw new CapabilityError('marketplace-conflict');
          };
          await ensureFree();
          const generation = randomUUID();
          const published = { ...added, path: target };
          const stamp = await sourceStamp(published, added.path);
          const candidate = { ...added, desktopIdentity: generation };
          const cache = await plainPath(join(stagingRoot, key, sourceIdentity(candidate)), marketplacesDir);
          await mkdir(dirname(cache), { recursive: true });
          await mkdir(cache);
          pendingCache = cache;
          // Importing from the checkout is a Git file transport. During explicit
          // registration only, fetch from the origin if local transport is forbidden.
          const protocols = process.env.GIT_ALLOW_PROTOCOL?.split(':');
          await gitSnapshot(candidate, signal, !protocols || protocols.includes('file'));
          await ensureFree();
          signal?.throwIfAborted();
          await rename(added.path, target);
          try {
            if (await sourceStamp(published) !== stamp) throw new CapabilityError('marketplace-conflict');
            await rememberSource(published, undefined, generation);
            pendingCache = undefined;
          } catch (error) {
            if (await sourceStamp(published) === stamp) await rename(target, added.path);
            throw error;
          }
          return sourceOutcome(result);
        } finally {
          if (pendingCache) await cleanup(pendingCache);
          await cleanup(stage);
        }
      }
      case 'marketplace-update':
      case 'marketplace-remove': {
        const sourceName = name(text(input.name, 80));
        const source = (await sources()).find(item => item.name === sourceName);
        if (!source || source.kind === 'builtin') throw new CapabilityError('read-only');
        await plainPath(source.path, marketplacesDir);
        const result = input.action === 'marketplace-update'
          ? await refreshSource(source, signal)
          : await upstream.removeMarketplaceSource({ name: sourceName, marketplacesDir });
        if (result.source && input.action === 'marketplace-remove') {
          const records = await sourceRecords();
          records.sources = records.sources.filter(item => item.name !== sourceName);
          await writePrivateJson(root, 'sources.json', records);
        }
        return sourceOutcome(result);
      }
      case 'plugin-toggle':
      case 'mcp-toggle': {
        const enabled = boolean(input.enabled);
        const plugins = (await installed()).plugins;
        const servers = await mcpEntries(plugins);
        const id = input.action === 'plugin-toggle' ? text(input.id, 128) : undefined;
        const raw = await scanInstalled(root);
        if (raw.some(item => raw.filter(other => other.id === item.id).length > 1
          && (id === item.id || input.name?.startsWith(`${item.id}__`)))) throw new CapabilityError('plugin-conflict');
        if (id && !plugins.some(plugin => plugin.id === id)) throw new CapabilityError('not-found');
        const selected = id ? servers.filter(server => server.pluginId === id)
          : servers.filter(server => server.name === text(input.name, 160));
        if (!selected.length) throw new CapabilityError('not-found');
        if (selected.some(server => !server.configurable)) throw new CapabilityError('read-only');
        // Commit every server override in one upstream read-modify-write operation.
        upstream.updateGlobalMcpConfig(process.env, configured => {
          const next = { ...configured };
          for (const { name } of selected) {
            const { enabled: ignored, ...rest } = next[name] ?? {};
            if (enabled && Object.keys(rest).length === 0) delete next[name];
            else next[name] = enabled ? rest : { ...rest, enabled: false };
          }
          return next;
        });
        break;
      }
      case 'skill-create': {
        const value = skillName(input.name);
        const description = text(input.description, 1024).replace(/\s+/gu, ' ');
        const instructions = text(input.instructions, 128 * 1024, true);
        const directory = await plainPath(join(agentDir, 'skills', value));
        await ensureSkillDirectory(root, dirname(directory), false);
        try { await mkdir(directory); } catch (error) {
          if (error.code === 'EEXIST') throw new CapabilityError('already-exists'); throw error;
        }
        const file = join(directory, 'SKILL.md');
        const identity = await directoryIdentity(directory);
        try {
          await replaceSkillFile(file, skillText(`---\nname: ${value}\ndescription: ${JSON.stringify(description)}\n---\n\n${instructions}\n`), undefined, identity);
        } catch (error) {
          await assertDirectory(directory, identity).then(() => rmdir(directory)).catch(() => {});
          throw error;
        }
        return { warnings: [], skillId: hash(file) };
      }
      case 'skill-toggle': {
        const skill = await skillById(text(input.id, 64));
        if (!skill.toggleable) throw new CapabilityError('read-only');
        await applySkillPattern(skill, boolean(input.enabled));
        break;
      }
      case 'skill-save': {
        const skill = await skillById(input.id);
        if (!skill.deletable) throw new CapabilityError('read-only');
        const path = skill.resource.path;
        const bytes = await skillBytes(path);
        revisionMatch(bytes, input.revision);
        const source = decodeSkillText(bytes);
        if (source === undefined) throw new CapabilityError('read-only');
        const description = text(input.description, 1024);
        const instructions = skillText(input.instructions);
        const next = editSkillDocument(upstream, source, { description }, instructions);
        if (!bytes.equals(Buffer.from(next))) await replaceSkillFile(path, next, bytes);
        break;
      }
      case 'skill-mode': {
        const { mode } = input;
        if (!['auto', 'manual', 'off'].includes(mode)) throw new CapabilityError('invalid-input');
        const skill = await skillById(input.id);
        if (!skill.toggleable) throw new CapabilityError('read-only');
        const path = skill.resource.path;
        if (mode === 'off') {
          if (input.revision !== undefined) revisionMatch(await skillBytes(path), input.revision);
          if (skill.enabled) await applySkillPattern(skill, false);
          break;
        }
        if (!skill.deletable) {
          if (skill.manualOnly !== (mode === 'manual')) throw new CapabilityError('read-only');
          if (input.revision !== undefined) revisionMatch(await skillBytes(path), input.revision);
          if (!skill.enabled) await applySkillPattern(skill, true);
          break;
        }
        const bytes = await skillBytes(path);
        const source = decodeSkillText(bytes);
        if (source === undefined) throw new CapabilityError('read-only');
        let current;
        try { current = skillFrontmatter(upstream, source).frontmatter['disable-model-invocation'] === true; }
        catch { throw new CapabilityError('invalid-input'); }
        revisionMatch(bytes, input.revision, current === (mode === 'manual'));
        // Set the desired visibility before enabling a disabled skill, never expose
        // a newly enabled skill to the model with a stale invocation flag.
        const next = current !== (mode === 'manual')
          ? editSkillDocument(upstream, source, { 'disable-model-invocation': mode === 'manual' }) : source;
        const changed = !bytes.equals(Buffer.from(next));
        if (changed) await replaceSkillFile(path, next, bytes);
        if (!skill.enabled) try { await applySkillPattern(skill, true); }
        catch (error) {
          if (changed) try {
            const state = (await userSkills()).find(item => item.id === skill.id);
            if (state?.enabled !== false) throw new CapabilityError('storage');
            await replaceSkillFile(path, bytes, Buffer.from(next));
          } catch { throw new CapabilityError('settings-committed-unverified'); }
          throw error;
        }
        break;
      }
      case 'skill-file-save': {
        const skill = await skillById(input.id);
        const base = skillFolder(skill);
        if (!skill.deletable || !base) throw new CapabilityError('read-only');
        if (!validSkillPath(input.path)) throw new CapabilityError('invalid-path');
        const content = skillText(input.text);
        const path = join(base, input.path);
        if (input.fileId === undefined) {
          if (input.revision !== undefined) throw new CapabilityError('invalid-input');
          await replaceSkillFile(path, content, undefined, await ensureSkillDirectory(base, dirname(path)));
        } else {
          const file = await findSupportingFile(skill, input.fileId);
          const previous = await skillBytes(file.diskPath);
          revisionMatch(previous, input.revision);
          if (decodeSkillText(previous) === undefined) throw new CapabilityError('read-only');
          if (path === file.diskPath) {
            if (!previous.equals(Buffer.from(content))) await replaceSkillFile(path, content, previous);
          } else {
            await replaceSkillFile(path, content, undefined, await ensureSkillDirectory(base, dirname(path)));
            try { await removeSkillFile(file.diskPath, previous); }
            catch (error) {
              try { await removeSkillFile(path, Buffer.from(content)); }
              catch { throw new CapabilityError('settings-committed-unverified'); }
              throw error;
            }
          }
        }
        break;
      }
      case 'skill-file-remove': {
        const skill = await skillById(input.id);
        if (!skill.deletable) throw new CapabilityError('read-only');
        const file = await findSupportingFile(skill, input.fileId);
        if (typeof input.revision !== 'string' || !SKILL_ID.test(input.revision)) throw new CapabilityError('invalid-input');
        const directory = dirname(file.diskPath);
        const identity = await directoryIdentity(directory);
        if ((await supportingFileSnapshot(file.diskPath)).revision !== input.revision) throw new CapabilityError('stale');
        await assertDirectory(directory, identity);
        await rm(file.diskPath);
        break;
      }
      case 'skill-remove': {
        const skill = await skillById(text(input.id, 64));
        if (!skill.deletable || !skill.owned) throw new CapabilityError('read-only');
        const target = basename(skill.resource.path) === 'SKILL.md' ? dirname(skill.resource.path) : skill.resource.path;
        await plainPath(target, skill.owned);
        const identity = await lstat(target);
        if (identity.isDirectory()) await rejectLinks(target);
        else if (!identity.isFile() || identity.nlink !== 1) throw new CapabilityError('invalid-path');
        if (input.revision !== undefined) revisionMatch(await skillBytes(skill.resource.path), input.revision);
        await plainPath(target, skill.owned);
        if (!sameEntry(identity, await lstat(target))) throw new CapabilityError('stale');
        await rm(target, { recursive: identity.isDirectory(), force: false });
        await applySkillPattern(skill, false, true);
        break;
      }
      default: throw new CapabilityError('invalid-input');
    }
    return { warnings: [] };
  }
  async function importSkill(source) {
    await assertNoPendingUpdate();
    const path = await realpath(source);
    await rejectLinks(path);
    const file = join(path, 'SKILL.md');
    const bytes = await plainFile(path, 'SKILL.md', SKILL_TEXT_LIMIT);
    const sourceText = decodeSkillText(bytes);
    let metadata;
    try { metadata = sourceText !== undefined && skillFrontmatter(upstream, sourceText).frontmatter; }
    catch { throw new CapabilityError('invalid-input'); }
    if (typeof metadata?.description !== 'string' || !metadata.description.trim()) throw new CapabilityError('invalid-input');
    const value = skillName(metadata.name ?? basename(path));
    const target = await plainPath(join(agentDir, 'skills', value));
    try { await lstat(target); throw new CapabilityError('already-exists'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await mkdir(dirname(target), { recursive: true });
    await cp(path, target, { recursive: true, force: false, errorOnExist: true });
    return { warnings: [], skillId: hash(join(target, 'SKILL.md')) };
  }
  const migrationBytesLimit = 24 * 1024 * 1024;
  async function migrationDocument(path) {
    const bytes = await plainFile(path, 'SKILL.md', SKILL_TEXT_LIMIT);
    if ((await lstat(join(path, 'SKILL.md'))).nlink !== 1) throw new CapabilityError('invalid-path');
    const document = decodeSkillText(bytes);
    if (document === undefined) throw new CapabilityError('invalid-input');
    const metadata = skillFrontmatter(upstream, document).frontmatter;
    if (typeof metadata.description !== 'string' || !metadata.description.trim())
      throw new CapabilityError('invalid-input');
    return { bytes, document, name: skillName(metadata.name ?? basename(path)),
      description: capabilityText(metadata.description, 1024) };
  }
  async function migrationSource(input) {
    const path = await realpath(text(input, 4096));
    // Also reject ancestors of the destination, so scanning cannot rediscover the active profile.
    if (path === root || inside(root, path) || inside(path, root)) throw new CapabilityError('invalid-path');
    return path;
  }
  async function migrationNames() {
    const existing = await userSkills();
    const names = new Set([...existing, ...(await pluginSkillEntries()).skills].map(skill => skill.name.toLowerCase()));
    const base = await plainPath(join(agentDir, 'skills'));
    for (const name of await readdir(base).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })) names.add(name.toLowerCase());
    return names;
  }
  async function scanSkillMigration(input) {
    await assertNoPendingUpdate();
    const local = Array.isArray(input);
    const roots = local ? [...new Set(input)] : [input];
    if (!roots.length || roots.length > 4) throw new CapabilityError('invalid-input');
    const names = await migrationNames();
    const candidates = [];
    const visited = new Set();
    let entries = 0, skipped = 0, unreadableRoots = 0;
    async function visit(path, directory, depth) {
      if (depth > 8) { skipped++; return; }
      if (resolve(await realpath(directory)) !== directory) { skipped++; return; }
      if (visited.has(directory)) return;
      visited.add(directory);
      const contents = await readdir(directory, { withFileTypes: true });
      if ((entries += contents.length) > 10000 || candidates.length >= 500)
        throw new CapabilityError('too-large');
      if (contents.some(entry => /^skill\.md$/iu.test(entry.name))) {
        try {
          const { name, description } = await migrationDocument(directory);
          const location = relative(path, directory) || basename(directory);
          candidates.push({ directory, name, description, location: roots.length > 1
            ? join(basename(dirname(path)), basename(path), relative(path, directory)) : location,
            conflict: names.has(name) });
        } catch { skipped++; }
        return;
      }
      for (const entry of contents) {
        if (entry.isSymbolicLink()) { skipped++; continue; }
        if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.'))
          await visit(path, join(directory, entry.name), depth + 1);
      }
    }
    for (const inputPath of roots) {
      try {
        const path = await migrationSource(inputPath);
        // Automatic discovery only reads the named root, not a redirected location.
        if (local && relative(resolve(inputPath), path)) { unreadableRoots++; continue; }
        await visit(path, path, 0);
      } catch (error) {
        if (!local) throw error;
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') unreadableRoots++;
      }
    }
    const counts = new Map();
    for (const item of candidates) counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
    for (const item of candidates) item.conflict ||= counts.get(item.name) > 1;
    return { candidates: candidates.sort((a, b) => a.name.localeCompare(b.name) || a.location.localeCompare(b.location)), skipped, unreadableRoots };
  }
  async function snapshotSkillMigration(input) {
    const path = await migrationSource(input);
    if (path !== input) throw new CapabilityError('stale');
    const doc = await migrationDocument(path);
    const files = [];
    const digest = createHash('sha256').update(doc.bytes);
    let bytes = doc.bytes.length, entries = 0, omitted = 0;
    async function visit(directory, prefix, depth) {
      if (resolve(await realpath(directory)) !== directory) throw new CapabilityError('stale');
      const contents = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
      if ((entries += contents.length) > 10000 || depth > 16) throw new CapabilityError('too-large');
      if (prefix && contents.some(entry => /^skill\.md$/iu.test(entry.name))) { omitted++; return; }
      const names = new Set();
      for (const entry of contents) {
        if (!prefix && entry.name === 'SKILL.md') continue;
        const file = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink() || !validSkillPath(file)) { omitted++; continue; }
        const key = entry.name.toLowerCase();
        if (names.has(key)) throw new CapabilityError('invalid-path');
        names.add(key);
        const diskPath = join(directory, entry.name);
        if (entry.isDirectory()) await visit(diskPath, file, depth + 1);
        else if (entry.isFile() && (await lstat(diskPath)).nlink === 1) {
          const data = await plainFile(path, file, migrationBytesLimit - bytes);
          bytes += data.length;
          digest.update(JSON.stringify([file, data.length])).update(data);
          files.push({ path: file, data, size: data.length });
        } else omitted++;
      }
    }
    await visit(path, '', 0);
    const fingerprint = digest.update(`\0${omitted}`).digest('hex');
    return { ...doc, files, omitted, fingerprint };
  }
  async function previewSkillMigration(path) {
    const { document, files, omitted, fingerprint } = await snapshotSkillMigration(path);
    return { document, files: files.map(({ path, size }) => ({ path, size })), omitted, fingerprint };
  }
  async function fileSkillMigration(path, fingerprint, file) {
    const reviewed = await snapshotSkillMigration(path);
    if (reviewed.fingerprint !== fingerprint) throw new CapabilityError('stale');
    const item = reviewed.files.find(value => value.path === file);
    if (!item) throw new CapabilityError('not-found');
    return item.size <= SKILL_TEXT_LIMIT ? decodeSkillText(item.data) ?? null : null;
  }
  async function applySkillMigration(items) {
    await assertNoPendingUpdate();
    if (!Array.isArray(items) || !items.length || items.length > 50) throw new CapabilityError('invalid-input');
    const names = await migrationNames();
    const base = await plainPath(join(agentDir, 'skills'));
    await plainPath(join(root, 'config.toml'));
    await plainPath(join(root, '.stepcode', 'config.toml'));
    const { settings } = await packageManager(true);
    await mkdir(base, { recursive: true });
    const results = [];
    for (const { id, directory, name: input, fingerprint } of items) {
      let name = input;
      let status = 'failed';
      try {
        name = skillName(input);
        if (names.has(name)) { results.push({ id, name, status: 'conflict' }); continue; }
        const reviewed = await snapshotSkillMigration(directory);
        if (reviewed.fingerprint !== fingerprint) { results.push({ id, name, status: 'changed' }); continue; }
        const target = await plainPath(join(base, name));
        const file = join(target, 'SKILL.md');
        const source = name === reviewed.name ? reviewed.document : editSkillDocument(upstream, reviewed.document, { name });
        await mkdir(target);
        const written = [];
        try {
          for (const { path, data } of reviewed.files) {
            const destination = await plainPath(join(target, path));
            await mkdir(dirname(destination), { recursive: true });
            await writeFile(destination, data, { flag: 'wx', mode: 0o600 });
            written.push(destination);
          }
          await plainPath(join(agentDir, 'settings.json'));
          const pattern = relative(agentDir, file);
          const old = settings.getGlobalSettings().skills ?? [];
          const patterns = old.filter(item => (/^[!+-]/u.test(item) ? item.slice(1) : item) !== pattern);
          settings.setSkillPaths([...patterns, `-${pattern}`]);
          await flush(settings);
          // Publish the entry point only after its disable rule is durable.
          const staged = join(target, `.${randomUUID()}.tmp`);
          try {
            await writeFile(staged, source, { flag: 'wx', mode: 0o600 });
            await link(staged, file);
          } finally { await unlinkIfPresent(staged); }
          names.add(name);
          status = 'imported';
        } catch (error) {
          for (const path of written.reverse()) await unlinkIfPresent(path).catch(() => {});
          // Never recursively remove the target; external changes may have added files.
          const dirs = new Set();
          for (const path of written) for (let parent = dirname(path); inside(target, parent); parent = dirname(parent))
            dirs.add(parent);
          for (const dir of [...dirs].sort((a, b) => b.length - a.length)) await rmdir(dir).catch(() => {});
          await rmdir(target).catch(() => {});
          throw error;
        }
      } catch (error) {
        status = error.code === 'EEXIST' ? 'conflict' : ['stale', 'ENOENT'].includes(error.code) ? 'changed' : 'failed';
      }
      results.push({ id, name, status });
    }
    return results;
  }
  return { catalog, draftSkills, desktopCatalog, hostDescriptor, githubInstallation, targetCatalog, initialize, mutate, importSkill, skillDetail, skillFile,
    scanSkillMigration, previewSkillMigration, fileSkillMigration, applySkillMigration,
    preflightUpdate: (input, signal) => {
      if (input?.action !== 'plugin-update') throw new CapabilityError('invalid-input');
      return mutate(input, signal, true);
    } };
}

async function rejectLinks(root, budget = { files: 0, bytes: 0 }) {
  const info = await lstat(root);
  if (info.isSymbolicLink() || !info.isDirectory() && !info.isFile() || budget.noHardlinks && info.isFile() && info.nlink !== 1)
    throw new CapabilityError('invalid-path');
  if (++budget.files > 10000 || (budget.bytes += info.isFile() ? info.size : 0) > 128 * 1024 * 1024)
    throw new CapabilityError('too-large');
  if (info.isDirectory()) for (const entry of await readdir(root, { withFileTypes: true })) {
    // lstat can classify a Windows junction as a plain directory, so the
    // directory entry itself decides before descending.
    if (entry.isSymbolicLink()) throw new CapabilityError('invalid-path');
    await rejectLinks(join(root, entry.name), budget);
  }
}
