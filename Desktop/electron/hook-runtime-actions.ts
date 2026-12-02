import { createHash } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { addAbortListener } from 'node:events';
import { lstat, open, realpath } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { isAbsolute, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { HookRecord, HookRuntimeResourceDraft } from '../src/hook-runtime-contract';
import { hookObject, parseHookFieldNames } from './hook-runtime-schema.mjs';
import { publicAddress } from './link-preview';

const controls = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const executableLimit = 128 * 1024 * 1024;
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
export type HookResource = { id: string; revision: string } & (
  | Extract<HookRuntimeResourceDraft, { kind: 'command.runRecipe' }> & { executable: string; sha256: string }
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

function sameFile(a: Awaited<ReturnType<typeof lstat>>, b: Awaited<ReturnType<typeof lstat>>) {
  return a.dev === b.dev && a.ino === b.ino && a.ctimeMs === b.ctimeMs && a.mtimeMs === b.mtimeMs && a.size === b.size;
}

export async function inspectHookExecutable(path: string, signal?: AbortSignal) {
  if (!safeHookText(path, 4096) || !isAbsolute(path)) hookFail('invalid-executable');
  const executable = await realpath(path);
  if (process.platform === 'win32' && !/\.exe$/iu.test(executable)) hookFail('invalid-executable');
  const info = await lstat(executable);
  if (!info.isFile() || info.size > executableLimit || process.platform !== 'win32' && !(info.mode & 0o111))
    hookFail('invalid-executable');
  const handle = await open(executable, 'r');
  try {
    if (!sameFile(info, await handle.stat())) hookFail('stale-executable');
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      signal?.throwIfAborted();
      size += (chunk as Buffer).length;
      if (size > executableLimit) hookFail('invalid-executable');
      hash.update(chunk);
    }
    if (size !== info.size || !sameFile(info, await handle.stat()) || !sameFile(info, await lstat(executable))
      || resolve(await realpath(path)) !== executable) hookFail('stale-executable');
    return { executable, sha256: hash.digest('hex') };
  } finally { await handle.close(); }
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
