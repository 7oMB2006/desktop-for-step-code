import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { addAbortListener } from 'node:events';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { isAbsolute, resolve } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import type { HookRecord, HookRuntimeResourceDraft } from '../src/hook-runtime-contract';
import { hookObject, parseHookFieldNames } from './hook-runtime-schema.mjs';
import { publicAddress } from './link-preview';

const controls = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const executableLimit = 128 * 1024 * 1024;
const executableReadFlags = constants.O_RDONLY
  | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
const exec = promisify(execFile);
export const hookHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
export const hookUuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
export function safeHookText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !controls.test(value);
}
export function hookFail(code: string): never { throw new Error(`hooks:${code}`); }
export function hookArgs(value: unknown) {
  if (!Array.isArray(value) || value.length > 24
    || Array.from(value).some(arg => arg !== '' && !safeHookText(arg, 1024))) hookFail('invalid-arguments');
  return value.slice() as string[];
}
export interface HookRecipeExecutable { executable: string; sha256: string }
export type HookResource = { id: string; revision: string } & (
  | Extract<HookRuntimeResourceDraft, { kind: 'command.runRecipe' }> & HookRecipeExecutable
  | Extract<HookRuntimeResourceDraft, { kind: 'http.postProfile' }>
);

export function parseHookResourceDraft(value: unknown): HookRuntimeResourceDraft {
  if (!hookObject(value) || !hookHash(value.projectRef) || !safeHookText(value.name, 80)) hookFail('invalid-resource');
  const { name, projectRef } = value;
  if (value.kind === 'command.runRecipe') return { name, projectRef, kind: value.kind, args: hookArgs(value.args) };
  if (value.kind === 'http.postProfile') return {
    name, projectRef, kind: value.kind, url: parseHookEndpoint(value.url).href, fields: parseHookFieldNames(value.fields),
  };
  return hookFail('invalid-resource');
}

export function parseHookResource(value: unknown): HookResource {
  if (!hookObject(value) || !hookUuid(value.id) || !hookUuid(value.revision)) hookFail('invalid-resource');
  const draft = parseHookResourceDraft(value);
  const identity = { id: value.id, revision: value.revision };
  if (draft.kind === 'http.postProfile') return { ...draft, ...identity };
  if (!safeHookText(value.executable, 4096) || !isAbsolute(value.executable) || !hookHash(value.sha256)) hookFail('invalid-resource');
  return { ...draft, ...identity, executable: value.executable, sha256: value.sha256 };
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return b.isFile() && a.dev === b.dev && a.ino === b.ino && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.size === b.size;
}

async function checkRecipeLaunchMetadata(path: string, signal?: AbortSignal) {
  // A byte snapshot cannot carry these native download/quarantine restrictions.
  if (process.platform === 'win32') {
    try { await lstat(`${path}:Zone.Identifier`); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    hookFail('quarantined-executable');
  } else if (process.platform === 'darwin') {
    const { stdout } = await exec('/usr/bin/xattr', [path], {
      encoding: 'utf8', maxBuffer: 64 * 1024, timeout: 1_000, signal, env: { LANG: 'C' },
    });
    if (stdout.split('\n').includes('com.apple.quarantine')) hookFail('quarantined-executable');
  }
}

async function readHookExecutable(path: string, signal?: AbortSignal, destination?: FileHandle): Promise<HookRecipeExecutable> {
  if (!safeHookText(path, 4096) || !isAbsolute(path)) hookFail('invalid-executable');
  signal?.throwIfAborted();
  const executable = await realpath(path);
  if (destination && executable !== path) hookFail('stale-executable');
  if (process.platform === 'win32' && !/\.exe$/iu.test(executable)) hookFail('invalid-executable');
  const info = await lstat(executable, { bigint: true });
  if (!info.isFile() || info.size < 1n || info.size > executableLimit || process.platform !== 'win32' && !(info.mode & 0o111n))
    hookFail('invalid-executable');
  signal?.throwIfAborted();
  const handle = await open(executable, executableReadFlags);
  try {
    if (!sameFile(info, await handle.stat({ bigint: true }))) hookFail('stale-executable');
    await checkRecipeLaunchMetadata(executable, signal);
    const hash = createHash('sha256');
    const size = Number(info.size), buffer = Buffer.allocUnsafe(Math.min(size, 1024 * 1024));
    for (let offset = 0; offset < size;) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
      if (!bytesRead) hookFail('stale-executable');
      hash.update(buffer.subarray(0, bytesRead));
      if (destination) {
        // The launcher will use exactly the bytes that participated in this digest.
        for (let written = 0; written < bytesRead;) {
          signal?.throwIfAborted();
          const { bytesWritten } = await destination.write(buffer, written, bytesRead - written, offset + written);
          if (!bytesWritten) hookFail('unavailable');
          written += bytesWritten;
        }
      }
      offset += bytesRead;
    }
    if (destination) await checkRecipeLaunchMetadata(executable, signal);
    if (!sameFile(info, await handle.stat({ bigint: true })) || !sameFile(info, await lstat(executable, { bigint: true }))
      || resolve(await realpath(path)) !== executable) hookFail('stale-executable');
    signal?.throwIfAborted();
    return { executable, sha256: hash.digest('hex') };
  } finally { await handle.close(); }
}

export function inspectHookExecutable(path: string, signal?: AbortSignal) {
  return readHookExecutable(path, signal);
}

export async function copyHookExecutable(approved: HookRecipeExecutable, destination: FileHandle, signal: AbortSignal) {
  const actual = await readHookExecutable(approved.executable, signal, destination);
  if (actual.sha256 !== approved.sha256) hookFail('stale-executable');
}

function parseHookEndpoint(value: unknown) {
  if (!safeHookText(value, 1024)) hookFail('invalid-endpoint');
  let url: URL;
  try { url = new URL(value); } catch { return hookFail('invalid-endpoint'); }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.username || url.password || url.hash || url.search
    || !(url.protocol === 'https:' && (!url.port || loopback) || url.protocol === 'http:' && loopback)) hookFail('invalid-endpoint');
  return url;
}

type HookLookup = (host: string, options: { all: true }) => Promise<LookupAddress[]>;
const hookLookupLimit = 2;
let pendingHookLookups = 0;

async function resolveHookAddresses(host: string, signal: AbortSignal, resolveHost: HookLookup) {
  signal.throwIfAborted();
  const systemLookup = !isIP(host);
  if (systemLookup && pendingHookLookups >= hookLookupLimit) hookFail('dns-busy');
  if (systemLookup) pendingHookLookups++;
  // Cancelling the action cannot cancel getaddrinfo. Hold the slot until it settles.
  const pending = (async () => {
    try { return await resolveHost(host, { all: true }); }
    finally { if (systemLookup) pendingHookLookups--; }
  })();
  let listener: ReturnType<typeof addAbortListener> | undefined;
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      listener = addAbortListener(signal, () => reject(signal.reason));
    })]);
  } finally { listener?.[Symbol.dispose](); }
}

export async function hookPost(profile: Extract<HookResource, { kind: 'http.postProfile' }>, fields: HookRecord,
  signal: AbortSignal, current: () => boolean, resolveHost: HookLookup = lookup) {
  if (Object.keys(fields).some(field => !profile.fields.includes(field))) hookFail('invalid-fields');
  const url = parseHookEndpoint(profile.url), host = url.hostname.replace(/^\[|\]$/gu, '');
  const local = ['127.0.0.1', '::1'].includes(host);
  if (isIP(host) && !local && !publicAddress(host)) hookFail('invalid-endpoint');
  const body = Buffer.from(JSON.stringify(fields), 'utf8');
  if (body.length > 4096) hookFail('invalid-fields');
  if (!current()) hookFail('cancelled');
  const addresses = await resolveHookAddresses(host, signal, resolveHost);
  if (!addresses.length || addresses.some(item => local ? item.address !== host : !publicAddress(item.address))) hookFail('invalid-endpoint');
  const address = addresses[0];
  if (!current()) hookFail('cancelled');
  signal.throwIfAborted();
  await new Promise<void>((done, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      agent: false, signal, method: 'POST', family: address.family,
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, 'User-Agent': 'DFSC-Hooks/1' },
      lookup: (_host, _options, callback) => callback(null, address.address, address.family),
    }, res => {
      let bytes = 0;
      res.on('error', reject);
      res.on('data', (data: Buffer) => {
        bytes += data.length;
        if (bytes > 16_384) res.destroy(new Error('hooks:response-limit'));
      });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) done();
        else reject(new Error('hooks:delivery-failed'));
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

export async function hookExecutableCurrent(resource: Extract<HookResource, { kind: 'command.runRecipe' }>, signal: AbortSignal) {
  return isDeepStrictEqual(await inspectHookExecutable(resource.executable, signal),
    { executable: resource.executable, sha256: resource.sha256 });
}
