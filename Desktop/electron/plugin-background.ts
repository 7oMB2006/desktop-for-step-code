import { createHash, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { workspaceBackgroundScheme, type BackgroundOptions, type PluginBackgroundState } from '../src/custom-background';
import { FrontendFailure, isFrontendId } from './plugin-frontend-broker';
import { adjustmentKey, type CustomBackgroundStore } from './custom-background';
import { MAX_THEME_IMAGE_BYTES, validateThemeImage, type ThemeImage } from './theme-images';

export const backgroundPermission = 'appearance.background.apply';
export const backgroundScheme = workspaceBackgroundScheme;
const maxVideoBytes = 256 * 1024 * 1024;
type Format = 'png' | 'jpeg' | 'mp4';
type Intent = { operation: 'apply'; offer: string; format: Format; title: string }
  | { operation: 'restore'; revision: string };
export type BackgroundSource = {
  pluginId: string;
  instance: string;
  current(): boolean;
  claim(offer: string): { directory: string; identity: Stats };
};

export function backgroundIntent(value: unknown): Intent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FrontendFailure('INVALID_REQUEST');
  const input = value as Record<string, unknown>;
  if (input.operation === 'restore' && Object.keys(value).length === 2 && isFrontendId(input.revision))
    return { operation: 'restore', revision: input.revision };
  if (input.operation === 'apply' && Object.keys(value).length === 4 && isFrontendId(input.offer)
    && (input.format === 'png' || input.format === 'jpeg' || input.format === 'mp4')
    && typeof input.title === 'string' && input.title.trim() && input.title.length <= 100
    && !/[\p{C}\p{Zl}\p{Zp}]/u.test(input.title))
    return { operation: 'apply', offer: input.offer, format: input.format, title: input.title.trim() };
  throw new FrontendFailure('INVALID_REQUEST');
}

const sameIdentity = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
const sameFile = (a: Stats, b: Stats) => b.isFile() && b.nlink === 1 && sameIdentity(a, b)
  && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const ownedFile = (info: Stats) => info.isFile() && info.nlink === 1;
const identityRecord = (directory: Stats, media: Stats) => JSON.stringify([directory.dev, directory.ino, media.dev, media.ino]);
const cacheRoot = (profile: string) => join(profile, 'plugin-background-cache-v1');
async function checkDirectory(path: string, expected: Stats) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || !sameIdentity(info, expected) || await realpath(path) !== path)
    throw new FrontendFailure('STALE_CONTEXT');
}

async function removeSnapshot(path: string, directory: Stats, media: Stats) {
  // The marker is written before any media bytes. No recursive cleanup or links are followed.
  for (let attempt = 0; attempt <= 4; attempt++) {
    try {
      await checkDirectory(path, directory);
      const file = join(path, 'media'), marker = join(path, 'owner');
      const current = await lstat(file);
      if (!ownedFile(current) || !sameIdentity(current, media)) return;
      await unlink(file);
      await unlink(marker).catch(() => {});
      await rmdir(path).catch(() => {});
      return;
    } catch (error) {
      if (attempt === 4 || !['EBUSY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return;
      await delay(25 * (attempt + 1));
    }
  }
}

export async function recoverBackgroundSnapshots(profile: string) {
  try {
    const root = cacheRoot(await realpath(profile));
    const rootIdentity = await lstat(root);
    await checkDirectory(root, rootIdentity);
    for (const id of await readdir(root)) {
      if (!isFrontendId(id)) continue;
      try {
        await checkDirectory(root, rootIdentity);
        const path = join(root, id);
        const directory = await lstat(path);
        await checkDirectory(path, directory);
        const file = join(path, 'media'), marker = join(path, 'owner');
        const media = await lstat(file), recorded = await lstat(marker);
        if (!ownedFile(media) || !ownedFile(recorded) || recorded.size > 128) continue;
        const record = await open(marker, 'r');
        let matches: boolean;
        try {
          const buffer = Buffer.alloc(128);
          const { bytesRead } = await record.read(buffer, 0, buffer.length, 0);
          matches = sameFile(recorded, await record.stat()) && sameFile(recorded, await lstat(marker))
            && buffer.toString('utf8', 0, bytesRead) === identityRecord(directory, media);
        } finally { await record.close(); }
        if (matches) await removeSnapshot(path, directory, media);
      } catch { /* Unknown or modified entries are left untouched. */ }
    }
  } catch { /* The cache may not exist or may not be available. */ }
}

async function admitVideo(file: FileHandle, length: number) {
  const header = Buffer.alloc(16);
  const { bytesRead } = await file.read(header, 0, header.length, 0);
  const boxLength = header.readUInt32BE(0);
  if (bytesRead !== header.length || header.toString('ascii', 4, 8) !== 'ftyp'
    || boxLength < 16 || boxLength > Math.min(4096, length))
    throw new FrontendFailure('INVALID_REQUEST');
}

type Candidate = {
  digest: string;
  size: number; image?: ThemeImage; video?: (signal: AbortSignal, start: number, end: number) => Promise<Readable>;
  dispose(): Promise<void>;
};

export async function snapshotBackground({ directory, identity }: ReturnType<BackgroundSource['claim']>,
  input: Extract<Intent, { operation: 'apply' }>, profile: string, decode: Parameters<typeof validateThemeImage>[2],
  signal: AbortSignal): Promise<Candidate> {
  const source = join(directory, `${input.offer}.${input.format}`);
  const video = input.format === 'mp4';
  const limit = video ? maxVideoBytes : MAX_THEME_IMAGE_BYTES;
  await checkDirectory(directory, identity);
  const original = await lstat(source);
  if (!original.isFile() || original.nlink !== 1 || original.size < 1 || original.size > limit
    || await realpath(source) !== source) throw new FrontendFailure('INVALID_REQUEST');
  signal.throwIfAborted();
  const from = await open(source, 'r');
  let cache: string | undefined, cacheIdentity: Stats | undefined, destination: FileHandle | undefined;
  let mediaIdentity: Stats | undefined;
  const reads = new Set<Promise<void>>();
  const discard = async () => {
    await Promise.all(reads);
    await destination?.close().catch(() => {});
    if (!cache || !cacheIdentity) return;
    if (mediaIdentity) await removeSnapshot(cache, cacheIdentity, mediaIdentity);
    else await checkDirectory(cache, cacheIdentity).then(() => rmdir(cache!)).catch(() => {});
  };
  try {
    const opened = await from.stat();
    await checkDirectory(directory, identity);
    if (!sameFile(original, opened) || !sameFile(opened, await lstat(source))) throw new FrontendFailure('STALE_CONTEXT');
    if (!video) {
      const bytes = Buffer.alloc(opened.size);
      if ((await from.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length)
        throw new FrontendFailure('STALE_CONTEXT');
      let image: ThemeImage;
      try { image = validateThemeImage(bytes, `background.${input.format === 'png' ? 'png' : 'jpg'}`, decode); }
      catch { throw new FrontendFailure('INVALID_REQUEST'); }
      await checkDirectory(directory, identity);
      if (!sameFile(opened, await from.stat()) || !sameFile(opened, await lstat(source)))
        throw new FrontendFailure('STALE_CONTEXT');
      signal.throwIfAborted();
      return { size: opened.size, digest: createHash('sha256').update(bytes).digest('hex'), image, dispose: async () => {} };
    }
    await admitVideo(from, opened.size);
    const root = cacheRoot(await realpath(profile));
    await mkdir(root, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    await checkDirectory(root, await lstat(root));
    cache = join(root, randomUUID());
    await mkdir(cache, { mode: 0o700 });
    cacheIdentity = await lstat(cache);
    await checkDirectory(cache, cacheIdentity);
    const media = join(cache, 'media');
    destination = await open(media, 'wx+', 0o600);
    mediaIdentity = await destination.stat();
    const record = await open(join(cache, 'owner'), 'wx', 0o600);
    try {
      await record.writeFile(identityRecord(cacheIdentity, mediaIdentity));
      await record.sync();
    } finally { await record.close(); }
    const buffer = Buffer.allocUnsafe(256 * 1024);
    const hash = createHash('sha256');
    for (let offset = 0; offset < opened.size;) {
      signal.throwIfAborted();
      const { bytesRead } = await from.read(buffer, 0, Math.min(buffer.length, opened.size - offset), offset);
      if (!bytesRead) throw new FrontendFailure('STALE_CONTEXT');
      hash.update(buffer.subarray(0, bytesRead));
      for (let written = 0; written < bytesRead;) {
        const part = await destination.write(buffer, written, bytesRead - written, offset + written);
        if (!part.bytesWritten) throw new FrontendFailure('PROVIDER_FAILED');
        written += part.bytesWritten;
      }
      offset += bytesRead;
    }
    await checkDirectory(directory, identity);
    if (!sameFile(opened, await from.stat()) || !sameFile(opened, await lstat(source))
      || (await destination.stat()).size !== opened.size) throw new FrontendFailure('STALE_CONTEXT');
    const copy = await destination.stat();
    await destination.close();
    destination = undefined;
    signal.throwIfAborted();
    return {
      size: opened.size, digest: hash.digest('hex'), dispose: discard,
      video: async (lifetime, start, end) => {
        lifetime.throwIfAborted();
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        reads.add(pending);
        void pending.then(() => reads.delete(pending));
        let reader: FileHandle | undefined;
        try {
          await checkDirectory(cache!, cacheIdentity!);
          lifetime.throwIfAborted();
          reader = await open(media, 'r');
          if (!sameFile(copy, await reader.stat()) || !sameFile(copy, await lstat(media)))
            throw new FrontendFailure('STALE_CONTEXT');
          lifetime.throwIfAborted();
          const stream = reader.createReadStream({ start, end, signal: lifetime });
          stream.once('close', release);
          return stream;
        } catch (error) {
          try { await reader?.close(); } finally { release(); }
          throw error;
        }
      },
    };
  } catch (error) { await discard(); throw error; }
  finally { await from.close().catch(() => {}); }
}

type Active = { owner: BackgroundSource; state: PluginBackgroundState; asset: Candidate; lifetime: AbortController; key: string };
export class PluginBackground {
  private active?: Active;
  private pending = new Set<Promise<unknown>>();
  constructor(private changed: () => void,
    private store?: Pick<CustomBackgroundStore, 'pluginAdjustments' | 'savePluginAdjustments'>) {}
  track<T>(work: Promise<T>) {
    this.pending.add(work);
    const complete = () => this.pending.delete(work);
    void work.then(complete, complete);
    return work;
  }
  async drain() {
    while (this.pending.size) await Promise.allSettled(this.pending);
  }
  state() { return this.active?.state; }
  set(owner: BackgroundSource, title: string, asset: Candidate, options: BackgroundOptions) {
    const old = this.active;
    const key = adjustmentKey(owner, asset.digest);
    const state: PluginBackgroundState = { revision: randomUUID(), kind: asset.video ? 'video' : 'image',
      title, options: { ...options, ...this.store?.pluginAdjustments(key), enabled: true } };
    this.active = { owner, state, asset, key, lifetime: new AbortController() };
    this.dispose(old);
    this.changed();
    return state.revision;
  }
  clear(match: (state: PluginBackgroundState, owner: BackgroundSource) => boolean = () => true) {
    const active = this.active;
    if (!active || !match(active.state, active.owner)) return false;
    this.active = undefined;
    this.dispose(active);
    this.changed();
    return true;
  }
  private dispose(active?: Active) {
    active?.lifetime.abort();
    if (active) this.track(active.asset.dispose());
  }
  owned(revision: unknown, source?: BackgroundSource) {
    return !!source && this.active?.state.revision === revision && this.active?.owner === source;
  }
  async update(revision: unknown, patch: Partial<BackgroundOptions>) {
    const active = this.active;
    if (!active || active.state.revision !== revision) throw new FrontendFailure('STALE_CONTEXT');
    const { enabled: _, ...adjustments } = patch;
    if (!Object.keys(adjustments).length) return;
    if (this.store) await this.track(this.store.savePluginAdjustments(active.key, adjustments));
    // A service stop or replacement during the write must never revive the old revision.
    const current = this.active;
    if (current !== active) return;
    current.state = { ...current.state, options: { ...current.state.options, ...adjustments } };
    this.changed();
  }
  image(revision: unknown) {
    return this.active?.state.revision === revision ? this.active?.asset.image : undefined;
  }
  async response(request: Request) {
    const current = this.active, path = new URL(request.url);
    if (!current?.asset.video || path.href !== `${backgroundScheme}://active/${current.state.revision}`)
      return new Response(null, { status: 404 });
    const { size, video } = current.asset;
    const headers = new Headers({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' });
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers });
    let start = 0, end = size - 1, status = 200;
    const range = request.headers.get('range');
    if (range !== null) {
      const pair = /^bytes=(\d{0,10})-(\d{0,10})$/u.exec(range);
      if (pair?.[1]) {
        start = Number(pair[1]);
        if (pair[2]) end = Math.min(end, Number(pair[2]));
      } else if (pair?.[2]) start = Math.max(0, size - Number(pair[2]));
      if (!pair || !(pair[1] || pair[2]) || start > end) {
        headers.set('Content-Range', `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      status = 206;
      headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    headers.set('Content-Length', String(end - start + 1));
    if (request.method === 'HEAD') return new Response(null, { status, headers });
    try {
      const stream = await video(AbortSignal.any([request.signal, current.lifetime.signal]), start, end);
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers });
    } catch { return new Response(null, { status: 404 }); }
  }
}
