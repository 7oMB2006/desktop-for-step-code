import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { isolatedEnvironment } from './runtime.ts';
import { managedSessionFile } from './session-deletion.ts';
import { validateNativeStepDependencies } from './native-step-dependencies.ts';
import type { NativeStepExtensionStatus } from '../src/contracts';

export const nativeStepProfileVariable = 'DFSC_NATIVE_STEP_EXTENSION_PROFILE';

export const digestPattern = /^[a-f0-9]{64}$/;
export const sessionIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const maxExtensionBytes = 1024 * 1024;
const maxPackageBytes = 4 * maxExtensionBytes;
const maxPackageEntries = 128;
const osVariables = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|LANG|LC_ALL)$/i;

interface Revision {
  kind: 'file' | 'package';
  name: string;
  sha256: string;
}

type LocalSource = { revision: Revision; file: Buffer } | { revision: Revision; files: Map<string, Buffer | null> };

interface Selection {
  sessionPath: string;
  sessionId: string;
  cwd: string;
  enabled: boolean;
  current: Revision;
  previous?: Revision;
}

interface ProfileState {
  version: 1;
  selection?: Selection;
}

export interface NativeStepLaunch {
  sessionId: string;
  extension: NativeStepExtensionStatus;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface SessionTarget {
  cwd: string;
  sessionPath?: string;
  sessionId?: string;
  local: boolean;
}

export function samePath(left: string, right: string) {
  return relative(left, right) === '';
}

export function realDirectory(path: string) {
  const canonical = realpathSync.native(path);
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(path, canonical))
    throw new Error('The native extension profile requires real directories without redirects');
  return canonical;
}

export function readLocalFile(file: string, limit: number) {
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || !samePath(file, realpathSync.native(file)))
    throw new Error('Select a regular local file without links');
  if (info.size > limit) throw new Error('Local file exceeds its size limit');
  const fd = openSync(file, 'r');
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== info.ino || opened.dev !== info.dev)
      throw new Error('Local file changed while opening');
    const bytes = readFileSync(fd);
    if (bytes.length !== info.size) throw new Error('Local file changed while reading');
    return bytes;
  } finally { closeSync(fd); }
}

export function sha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function packageFiles(root: string, market = false) {
  const files = new Map<string, Buffer | null>();
  let count = 0;
  let remaining = maxPackageBytes;
  const walk = (directory: string, prefix: string) => {
    const names = readdirSync(realDirectory(directory)).sort();
    if (market && new Set(names.map(name => name.normalize('NFC').toLowerCase())).size !== names.length)
      throw new Error('Native Step package contains colliding paths');
    for (const name of names) {
      if (market && (/[<>:"|?*\x00-\x1f]|[. ]$/u.test(name) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)))
        throw new Error('Native Step package contains a non-portable path');
      if (++count > maxPackageEntries) throw new Error('Local package has too many entries');
      if (/^\.git$/i.test(name) || /^node_modules$/i.test(name) && (prefix || name !== 'node_modules') || /[:\\]/.test(name))
        throw new Error('Select a local package without Git metadata or nested dependency directories');
      const path = join(directory, name);
      const key = `${prefix}${name}`;
      if (lstatSync(path).isDirectory()) {
        files.set(key, null);
        walk(path, `${key}/`);
      } else {
        const bytes = readLocalFile(path, remaining);
        files.set(key, bytes);
        remaining -= bytes.length;
      }
    }
  };
  walk(root, '');
  const manifest = JSON.parse(files.get('package.json')?.toString('utf8') ?? 'null');
  const entries: unknown = manifest?.pi?.extensions;
  if (!Array.isArray(entries) || !entries.length || entries.some(entry => typeof entry !== 'string'
    || !entry.replace(/^[!+-]/, '') || /^[!+-]?[/\\]/.test(entry) || /[:\\\0]|\.\./.test(entry)))
    throw new Error('The local package must declare package-relative pi.extensions paths');
  if (['skills', 'prompts', 'themes'].some(key => manifest.pi[key] !== undefined &&
    !(Array.isArray(manifest.pi[key]) && manifest.pi[key].length === 0)))
    throw new Error('This prototype accepts extension-only packages');
  validateNativeStepDependencies(files, manifest, market);
  return files;
}

export function packageDigest(files: ReadonlyMap<string, Buffer | null>) {
  const content = Array.from(files, ([name, bytes]) => [name, bytes === null ? null : sha256(bytes)]);
  return sha256(Buffer.from(JSON.stringify(content)));
}

export function writePackage(root: string, files: ReadonlyMap<string, Buffer | null>) {
  for (const [name, bytes] of files) {
    const file = join(root, name);
    if (bytes === null) mkdirSync(file, { mode: 0o700 });
    else writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  }
}

export function nativeStepLaunch(extension: NativeStepExtensionStatus, sessionId: string, session: string,
  entry: string, runtime: string, sessions: string, parent: NodeJS.ProcessEnv): NativeStepLaunch {
  const environment = Object.fromEntries(Object.entries(parent).filter(([key]) => osVariables.test(key)));
  return {
    sessionId, extension,
    args: ['--session', session, '--no-extensions', '--no-approve', '--no-update-check', '--extension', entry],
    env: { ...isolatedEnvironment(runtime, environment), STEP_CODING_AGENT_SESSION_DIR: sessions },
  };
}

function readSource(path: string): LocalSource {
  const name = basename(path);
  if (lstatSync(path).isDirectory()) {
    const files = packageFiles(path);
    return { revision: { kind: 'package', name, sha256: packageDigest(files) }, files };
  }
  if (extname(path) !== '.mjs') throw new Error('Select a standalone .mjs file or a local Step package directory');
  const file = readLocalFile(path, maxExtensionBytes);
  if (!file.length) throw new Error('The native extension file is empty');
  return { revision: { kind: 'file', name, sha256: sha256(file) }, file };
}

export function fingerprintNativeStepSource(path: string) {
  return readSource(resolve(path)).revision;
}

function isRevision(value: unknown): value is Revision {
  if (!value || typeof value !== 'object') return false;
  const { kind, name, sha256 } = value as Partial<Revision>;
  return typeof name === 'string' && name.length <= 255 && basename(name) === name
    && (kind === 'package' || kind === 'file' && extname(name) === '.mjs')
    && typeof sha256 === 'string' && digestPattern.test(sha256);
}

function readState(file: string): ProfileState {
  const state: ProfileState = JSON.parse(readLocalFile(file, 16 * 1024).toString('utf8'));
  if (!state || state.version !== 1) throw new Error('Invalid native extension profile');
  const value = state.selection;
  if (value !== undefined && (!value || typeof value.enabled !== 'boolean'
    || typeof value.sessionId !== 'string' || !sessionIdPattern.test(value.sessionId)
    || typeof value.sessionPath !== 'string' || !isAbsolute(value.sessionPath)
    || typeof value.cwd !== 'string' || !isAbsolute(value.cwd)
    || !isRevision(value.current) || value.previous !== undefined && !isRevision(value.previous)))
    throw new Error('Invalid native extension selection');
  return state;
}

export function sessionHeader(file: string) {
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(16 * 1024);
    const bytes = buffer.subarray(0, readSync(fd, buffer));
    const end = bytes.indexOf(10);
    if (end === -1) throw new Error('Missing Step session header');
    const { type, id, cwd } = JSON.parse(bytes.subarray(0, end).toString('utf8'));
    if (type !== 'session' || typeof id !== 'string' || !sessionIdPattern.test(id)
      || typeof cwd !== 'string' || !isAbsolute(cwd)) throw new Error('Invalid Step session header');
    return { sessionId: id, cwd: realpathSync.native(cwd) };
  } finally { closeSync(fd); }
}

export function createNativeStepProfile(path: string) {
  const root = resolve(path);
  mkdirSync(root, { mode: 0o700 });
  for (const name of ['desktop', 'runtime', 'revisions']) mkdirSync(join(root, name), { mode: 0o700 });
  writeFileSync(join(root, 'runtime', 'config.toml'), 'permissionPreset = "ask"\n[telemetry]\nenabled = false\n', { flag: 'wx', mode: 0o600 });
  writeFileSync(join(root, 'native-step-extension.json'), JSON.stringify({ version: 1 }), { flag: 'wx', mode: 0o600 });
  return new NativeStepProfile(realpathSync.native(root));
}

export class NativeStepProfile {
  readonly root: string;
  readonly desktop: string;
  readonly runtime: string;
  readonly sessions: string;
  private readonly revisions: string;
  private readonly file: string;

  constructor(path: string) {
    this.root = realDirectory(resolve(path));
    this.desktop = realDirectory(join(this.root, 'desktop'));
    this.runtime = realDirectory(join(this.root, 'runtime'));
    this.sessions = join(this.desktop, 'step-runtime', 'sessions');
    this.revisions = realDirectory(join(this.root, 'revisions'));
    this.file = join(this.root, 'native-step-extension.json');
    readState(this.file);
  }

  lock() {
    const path = join(this.root, 'native-step-extension.lock');
    let fd: number;
    try { fd = openSync(path, 'wx', 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      throw new Error('The native extension profile is in use. Close its Desktop window before making changes.');
    }
    try { writeFileSync(fd, `${process.pid}\n`); }
    catch (error) { unlinkSync(path); throw error; }
    finally { closeSync(fd); }
    return () => unlinkSync(path);
  }

  assertLauncher(pid: number) {
    if (readLocalFile(join(this.root, 'native-step-extension.lock'), 64).toString('utf8') !== `${pid}\n`)
      throw new Error('Open this profile with the native-extension launch command');
  }

  status() { return readState(this.file).selection; }

  private save(selection: Selection) {
    const temporary = join(this.root, `${randomUUID()}.json`);
    writeFileSync(temporary, JSON.stringify({ version: 1, selection } satisfies ProfileState, null, 2), { flag: 'wx', mode: 0o600 });
    try { renameSync(temporary, this.file); }
    catch (error) { unlinkSync(temporary); throw error; }
  }

  private entry(revision: Revision) {
    return join(this.revisions, revision.kind === 'file' ? `${revision.sha256}.mjs` : revision.sha256);
  }

  private verify(revision: Revision) {
    const file = this.entry(revision);
    const actual = readSource(file).revision;
    if (actual.kind !== revision.kind || actual.sha256 !== revision.sha256)
      throw new Error('Native extension content changed. Disable it or install a new reviewed revision.');
    return file;
  }

  async install(session: string, source: string, expected: string) {
    if (!digestPattern.test(expected)) throw new Error('Install expects a reviewed lowercase SHA-256');
    const sessionPath = await managedSessionFile(realDirectory(this.sessions), resolve(session));
    const { sessionId, cwd } = sessionHeader(sessionPath);
    if (!lstatSync(cwd).isDirectory()) throw new Error('The saved Step session workspace is unavailable');
    const state = this.status();
    if (state && (state.sessionId !== sessionId || !samePath(state.sessionPath, sessionPath) || !samePath(state.cwd, cwd)))
      throw new Error('This developer profile is already bound to another session or workspace');
    const snapshot = readSource(resolve(source));
    const current = snapshot.revision;
    if (current.sha256 !== expected) throw new Error('Native extension source does not match the reviewed SHA-256');
    const staging = mkdtempSync(join(this.revisions, '.install-'));
    try {
      let staged = staging;
      if ('file' in snapshot) {
        staged = join(staging, 'extension.mjs');
        writeFileSync(staged, snapshot.file, { mode: 0o600 });
        const syntax = spawnSync(process.execPath, ['--check', staged], { env: {}, stdio: 'ignore', timeout: 10000, windowsHide: true });
        if (syntax.status !== 0) throw new Error('Native extension has invalid JavaScript syntax or could not be checked');
      } else writePackage(staging, snapshot.files);
      try { this.verify(current); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        renameSync(staged, this.entry(current));
      }
      this.verify(current);
    } finally { rmSync(staging, { force: true, recursive: true }); }
    if (state?.current.kind === current.kind && state.current.sha256 === expected) return;
    this.save({ sessionPath, sessionId, cwd, enabled: false, current, previous: state?.current });
  }

  setEnabled(enabled: boolean) {
    const state = this.status();
    if (!state) throw new Error('Install a reviewed extension first');
    if (enabled) this.verify(state.current);
    this.save({ ...state, enabled });
  }

  rollback() {
    const state = this.status();
    if (!state?.previous) throw new Error('No previous native extension revision is recorded');
    this.verify(state.previous);
    this.save({ ...state, enabled: false, current: state.previous, previous: state.current });
  }

  async launch(target: SessionTarget, parent: NodeJS.ProcessEnv = process.env): Promise<NativeStepLaunch | undefined> {
    const state = this.status();
    if (!state?.enabled) return;
    const matchesPath = target.sessionPath && samePath(state.sessionPath, target.sessionPath);
    if (target.sessionId !== state.sessionId && !matchesPath) return;
    if (!target.local || !matchesPath || target.sessionId && target.sessionId !== state.sessionId
      || !samePath(realpathSync.native(target.cwd), state.cwd))
      throw new Error('The native extension requires its exact saved local session and workspace');
    const session = await managedSessionFile(realDirectory(this.sessions), state.sessionPath);
    const header = sessionHeader(session);
    if (header.sessionId !== state.sessionId || !samePath(header.cwd, state.cwd))
      throw new Error('The native extension session identity changed');
    const entry = this.verify(state.current);
    return nativeStepLaunch({ name: state.current.name, sha256: state.current.sha256 },
      state.sessionId, session, entry, this.runtime, this.sessions, parent);
  }
}
