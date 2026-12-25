import type { BigIntStats } from 'node:fs';
import { storageLocations, type StorageLocation, type StorageLocations } from '../src/device-storage';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { deviceStorageAreas, deviceStorageCleanupIds, deviceStorageFolderIds, type DeviceStorageAreaId, type DeviceStorageCleanupId,
  type DeviceStorageCleanupResult, type DeviceStorageFolderId, type DeviceStorageMeasure, type DeviceStorageSnapshot } from '../src/device-storage';

type BrowserProfile = 'personal' | 'agent';
type BrowserCache = { getCacheSize: () => Promise<number>; clearCache: () => Promise<void> };
type StorageRoot = { base: string; path: string };
type AreaRoots = Record<DeviceStorageAreaId, StorageRoot[]>;
type DirectoryRef = { path: string; identity: BigIntStats };
type FileRef = { path: string; identity: BigIntStats; bytes: number };
type FileCleanup = { root: StorageRoot; matches: (name: string) => boolean; olderThan?: number };

// Electron's virtual filesystem treats app.asar as a directory. Count the archive once on disk.
const { lstat, opendir, realpath, unlink }: typeof fs = process.versions.electron
  ? createRequire(process.execPath)('original-fs').promises : fs;
const scanMs = 3000;
const scanEntries = 50_000;
const scanDepth = 64;
const cleanupEntries = 10_000;
const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
const imageCaches = new Set(['image-preview.png', 'image-preview.jpg', 'image-preview.webp']);
const crashLog = /^crash-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}\.log$/u;
const empty = (): DeviceStorageMeasure => ({ bytes: 0, limited: false });
const unavailable = (): DeviceStorageMeasure => ({ bytes: null, limited: true });
const pathKey = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;
const sameIdentity = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const safeBytes = (bytes: number) => Number.isSafeInteger(bytes) && bytes >= 0;

async function directoryChain({ base, path }: StorageRoot): Promise<DirectoryRef[] | undefined> {
  const offset = relative(base, path);
  if (isAbsolute(offset) || offset.split(sep)[0] === '..') throw new Error('Invalid storage root');
  const chain: DirectoryRef[] = [];
  let current = base;
  for (const part of ['', ...(offset ? offset.split(sep) : [])]) {
    current = part ? join(current, part) : current;
    try {
      const identity = await lstat(current, { bigint: true });
      if (!identity.isDirectory() || identity.isSymbolicLink()
        || (current === base && pathKey(await realpath(current)) !== pathKey(current))) throw new Error('Unavailable storage root');
      chain.push({ path: current, identity });
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
  }
  if (pathKey(await realpath(path)) !== pathKey(path)) throw new Error('Redirected storage root');
  return chain;
}

async function measureTrees(roots: StorageRoot[], excludedPaths: string[] = []): Promise<DeviceStorageMeasure> {
  const excluded = new Set(excludedPaths.map(pathKey));
  const end = performance.now() + scanMs;
  let entries = 0, bytes = 0, observed = false, limited = false;
  const bounded = () => entries >= scanEntries || performance.now() >= end;
  const walk = async (directory: string, depth: number) => {
    if (depth > scanDepth || bounded()) { limited = true; return; }
    try {
      const handle = await opendir(directory);
      observed = true;
      for await (const entry of handle) {
        if (bounded()) { limited = true; break; }
        entries++;
        const path = join(directory, entry.name);
        if (excluded.has(pathKey(path))) continue;
        if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) { limited = true; continue; }
        try {
          const info = await lstat(path);
          if (info.isDirectory() && pathKey(await realpath(path)) === pathKey(path)) await walk(path, depth + 1);
          else if (info.isFile() && safeBytes(bytes + info.size)) bytes += info.size;
          else limited = true;
        } catch { limited = true; }
      }
    } catch { limited = true; }
  };
  for (const root of roots) {
    if (bounded()) { limited = true; break; }
    try {
      if (await directoryChain(root)) await walk(root.path, 0);
      else observed = true; // A missing owned location occupies no space.
    } catch { limited = true; }
  }
  return { bytes: observed ? bytes : null, limited };
}

async function inspectFiles(policy: FileCleanup) {
  const files: FileRef[] = [];
  const end = performance.now() + scanMs;
  let entries = 0, bytes = 0, limited = false, observed = false;
  let directories: DirectoryRef[] | undefined;
  try {
    directories = await directoryChain(policy.root);
    if (!directories) return { measure: empty(), files, directories };
    const handle = await opendir(policy.root.path);
    observed = true;
    for await (const entry of handle) {
      if (++entries > cleanupEntries || performance.now() >= end) { limited = true; break; }
      if (!policy.matches(entry.name)) continue;
      const path = join(policy.root.path, entry.name);
      try {
        const info = await lstat(path, { bigint: true });
        if (!info.isFile()) { limited = true; continue; }
        if (policy.olderThan !== undefined && Number(info.mtimeMs) >= policy.olderThan) continue;
        const size = Number(info.size);
        if (info.nlink !== 1n || !safeBytes(bytes + size)) { limited = true; continue; }
        files.push({ path, identity: info, bytes: size });
        bytes += size;
      } catch { limited = true; }
    }
  } catch { limited = true; }
  const measure: DeviceStorageMeasure = { bytes: observed ? bytes : null, limited };
  return { measure, files, directories };
}

async function clearFiles(policy: FileCleanup, assertCurrent?: () => void): Promise<DeviceStorageCleanupResult> {
  const initial = await inspectFiles(policy);
  if (initial.measure.bytes === null) return { status: 'failed', removedBytes: null, remaining: initial.measure };
  const end = performance.now() + scanMs;
  let removedBytes = 0, limited = initial.measure.limited, started = false;
  for (const file of initial.files) {
    if (performance.now() >= end) { limited = true; break; }
    try {
      const chain = await directoryChain(policy.root);
      if (!chain || !initial.directories || chain.length !== initial.directories.length
        || !chain.every(({ identity }, index) => sameIdentity(identity, initial.directories![index].identity))) {
        limited = true;
        break;
      }
      const current = await lstat(file.path, { bigint: true });
      if (!current.isFile() || current.nlink !== 1n || !sameIdentity(current, file.identity)
        || current.size !== file.identity.size || current.mtimeNs !== file.identity.mtimeNs
        || current.ctimeNs !== file.identity.ctimeNs) { limited = true; continue; }
    } catch (error) { if (!missing(error)) limited = true; continue; }
    if (!started) {
      assertCurrent?.();
      started = true;
    }
    try {
      await unlink(file.path);
      removedBytes += file.bytes;
    } catch (error) { if (!missing(error)) limited = true; }
  }
  const { measure: remaining } = await inspectFiles(policy);
  const status = !limited && !remaining.limited && remaining.bytes === 0 ? 'cleared'
    : removedBytes > 0 ? 'partial' : 'failed';
  return { status, removedBytes, remaining };
}

async function browserMeasure(cache: BrowserCache): Promise<DeviceStorageMeasure> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<number>(settle => { timer = setTimeout(() => settle(-1), scanMs); });
    const bytes = await Promise.race([cache.getCacheSize(), deadline]);
    return safeBytes(bytes) ? { bytes, limited: false } : unavailable();
  } catch { return unavailable(); }
  finally { clearTimeout(timer); }
}

export class DeviceStorage {
  private readonly profileRoot: string;
  private readonly runtimeRoot: string;
  private readonly installRoot?: string;
  private readonly now: () => number;
  private scan?: Promise<DeviceStorageSnapshot>;
  private previewQueue = Promise.resolve();
  private cleanupQueue = Promise.resolve();

  constructor(private readonly options: {
    profileRoot: string; installRoot?: string; runtimeRoot: string;
    browserCache: (profile: BrowserProfile) => BrowserCache; now?: () => number;
  }) {
    this.profileRoot = resolve(options.profileRoot);
    this.runtimeRoot = resolve(options.runtimeRoot);
    this.installRoot = options.installRoot ? resolve(options.installRoot) : undefined;
    this.now = options.now ?? Date.now;
  }

  withImagePreviews<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.previewQueue.then(fn);
    this.previewQueue = result.then(() => {}, () => {});
    return result;
  }

  private profile(...parts: string[]): StorageRoot {
    return { base: this.profileRoot, path: join(this.profileRoot, ...parts) };
  }

  snapshot(): Promise<DeviceStorageSnapshot> {
    if (this.scan) return this.scan;
    const scan = this.scanStorage().finally(() => {
      if (this.scan === scan) this.scan = undefined;
    });
    this.scan = scan;
    return scan;
  }

  private areaRoots(): AreaRoots {
    return {
      app: this.installRoot ? [{ base: this.installRoot, path: this.installRoot }] : [],
      runtime: [{ base: this.runtimeRoot, path: this.runtimeRoot }],
      sessions: [this.profile('step-runtime', 'sessions')],
      plugins: [this.profile('step-runtime', 'plugins'), this.profile('step-runtime', 'marketplaces')],
      workspaces: [this.profile('workspaces', 'independent')],
      worktrees: [this.profile('task-worktrees')],
      workers: [this.profile('workers-v1')],
      'runtime-cache': [this.profile('step-runtime', 'compile-cache')],
      updates: [this.profile('app-updates', 'download-cache')],
      other: [this.profile()],
    };
  }

  private cleanupRoot(id: 'image-previews' | 'crash-logs') {
    return id === 'image-previews' ? this.profile('cache', 'image-previews') : this.profile('logs');
  }

  private async existingFolder(id: DeviceStorageFolderId, roots: AreaRoots) {
    let root = id === 'image-previews' || id === 'crash-logs' ? this.cleanupRoot(id) : roots[id][0];
    if (!root) return;
    // Opening a .app bundle launches the app. Contents is an actual folder in that bundle.
    if (id === 'app' && process.platform === 'darwin') root = { ...root, path: join(root.path, 'Contents') };
    try {
      if (await directoryChain(root)) return root.path;
    } catch { /* A redirected or inaccessible root must not be sent to the system opener. */ }
  }

  async resolveFolder(value: unknown) {
    const id = deviceStorageFolderIds.find(folder => folder === value);
    if (!id) throw new Error('Unknown device storage folder');
    return this.existingFolder(id, this.areaRoots());
  }

  // Keep display paths out of the general usage snapshot. Open by ID only, after a fresh check.
  async locations(local: string): Promise<StorageLocations> {
    const roots = this.areaRoots();
    const original = this.profile('local-plugins');
    const entries: Record<StorageLocation, StorageRoot | undefined> = {
      app: roots.app[0], profile: this.profile(), installed: roots.plugins[0], markets: roots.plugins[1],
      'local-plugins': local === original.path ? original : { base: local, path: local },
      sessions: roots.sessions[0], workspaces: roots.workspaces[0], worktrees: roots.worktrees[0],
    };
    const result: StorageLocations = {};
    await Promise.all(storageLocations.map(async id => {
      let root = entries[id];
      if (!root) return;
      if (id === 'app' && process.platform === 'darwin') root = { ...root, path: join(root.path, 'Contents') };
      const available = Boolean(await directoryChain(root).catch(() => undefined));
      result[id] = { path: root.path, available, custom: id === 'local-plugins' && local !== original.path };
    }));
    return result;
  }

  private async scanStorage(): Promise<DeviceStorageSnapshot> {
    const roots = this.areaRoots();
    const profileExclusions = [this.runtimeRoot, ...(this.installRoot ? [this.installRoot] : [])];
    const categorizedProfilePaths = deviceStorageAreas.filter(id => id !== 'app' && id !== 'runtime' && id !== 'other')
      .flatMap(id => roots[id].map(root => root.path));
    const [areas, cleanups, folders] = await Promise.all([
      Promise.all(deviceStorageAreas.map(async id => {
        if (id === 'app' && !this.installRoot) return [id, { bytes: null, limited: false }] as const;
        const excluded = id === 'app' ? [this.runtimeRoot, this.profileRoot]
          : id === 'runtime' ? [this.profileRoot]
          : id === 'other' ? [...profileExclusions, ...categorizedProfilePaths, this.profile('worker-launch-v1', 'resources').path]
          : profileExclusions;
        return [id, await measureTrees(roots[id], excluded)] as const;
      })),
      Promise.all(deviceStorageCleanupIds.map(async id => [id, await this.measureCleanup(id)] as const)),
      Promise.all(deviceStorageFolderIds.map(async id => (await this.existingFolder(id, roots)) ? id : undefined)),
    ]);
    return { scannedAt: this.now(), areas: Object.fromEntries(areas) as DeviceStorageSnapshot['areas'],
      cleanups: Object.fromEntries(cleanups) as DeviceStorageSnapshot['cleanups'], folders: folders.filter(id => id !== undefined) };
  }

  private files(id: 'image-previews' | 'crash-logs'): FileCleanup {
    const root = this.cleanupRoot(id);
    return id === 'image-previews'
      ? { root, matches: name => imageCaches.has(name) }
      : { root, matches: name => crashLog.test(name), olderThan: this.now() - sevenDaysMs };
  }

  private async measureCleanup(id: DeviceStorageCleanupId): Promise<DeviceStorageMeasure> {
    if (id === 'image-previews' || id === 'crash-logs') return (await inspectFiles(this.files(id))).measure;
    try { return await browserMeasure(this.options.browserCache(id === 'browser-personal' ? 'personal' : 'agent')); }
    catch { return unavailable(); }
  }

  async clear(id: unknown, assertCurrent?: () => void): Promise<DeviceStorageCleanupResult> {
    if (!deviceStorageCleanupIds.some(item => item === id)) throw new Error('Unknown device storage cleanup');
    const result = this.cleanupQueue.then(async () => {
      assertCurrent?.();
      try { return await this.clearSelected(id as DeviceStorageCleanupId, assertCurrent); }
      finally { this.scan = undefined; }
    });
    this.cleanupQueue = result.then(() => {}, () => {});
    return result;
  }

  private async clearSelected(id: DeviceStorageCleanupId, assertCurrent?: () => void): Promise<DeviceStorageCleanupResult> {
    if (id === 'image-previews') return this.withImagePreviews(() => {
      assertCurrent?.();
      return clearFiles(this.files(id), assertCurrent);
    });
    if (id === 'crash-logs') return clearFiles(this.files(id), assertCurrent);
    // Chromium owns live HTTP cache files; never remove a partition or site data.
    let cache: BrowserCache;
    try { cache = this.options.browserCache(id === 'browser-personal' ? 'personal' : 'agent'); }
    catch { return { status: 'failed', removedBytes: null, remaining: unavailable() }; }
    const before = await browserMeasure(cache);
    assertCurrent?.();
    try { await cache.clearCache(); }
    catch { return { status: 'failed', removedBytes: null, remaining: await browserMeasure(cache) }; }
    const remaining = await browserMeasure(cache);
    return { status: remaining.bytes === 0 ? 'cleared' : 'partial',
      removedBytes: before.bytes === null || remaining.bytes === null ? null : Math.max(0, before.bytes - remaining.bytes), remaining };
  }
}
