import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { valid } from 'semver';
import type { NativeStepMarketPackage, NativeStepMarketRevision } from '../src/native-step-market';
import { npmName } from './native-step-dependencies';
import {
  digestPattern, nativeStepLaunch, packageDigest, packageFiles, readLocalFile, realDirectory, samePath,
  sessionHeader, sessionIdPattern, writePackage, type SessionTarget,
} from './native-step-extension';

export interface MarketSession {
  id: string;
  path: string;
  cwd: string;
}

interface PackageRecord {
  id: string;
  name: string;
  current: string;
  revisions: NativeStepMarketRevision[];
  binding?: MarketSession;
  enabled: boolean;
}

interface State { format: 1; generation: string; packages: PackageRecord[] }

const maxPackages = 24;
const maxRevisions = 12;
const invalidState = () => new Error('Native Step marketplace data is invalid');

function packageVersion(files: ReturnType<typeof packageFiles>) {
  const { name, version } = JSON.parse(files.get('package.json')!.toString('utf8'));
  if (typeof name !== 'string' || name.length > 214 || !npmName.test(name)
    || typeof version !== 'string' || !valid(version)) {
    throw new Error('The Step package needs an npm package name and a valid version');
  }
  return { name: name as string, version: version as string };
}

function validRevision(value: NativeStepMarketRevision) {
  return value && typeof value.sha256 === 'string' && digestPattern.test(value.sha256) &&
    typeof value.version === 'string' && valid(value.version) &&
    typeof value.source === 'string' && value.source.length <= 8192 && isAbsolute(value.source);
}

function current(pkg: PackageRecord) {
  return pkg.revisions.find(revision => revision.sha256 === pkg.current)!;
}

export class NativeStepMarket {
  private readonly root: string;
  private readonly file: string;

  constructor(userData: string, private readonly sessions: string,
    private readonly assertReleased: (target: MarketSession) => void) {
    this.root = join(userData, 'native-step-market');
    this.file = join(this.root, 'packages.json');
  }

  private ensureRoot() {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    return realDirectory(this.root);
  }

  private read(): State {
    try { realDirectory(this.root); }
    catch (error) {
      // A dangling redirect is not an empty marketplace.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      try { lstatSync(this.root); }
      catch (missing) {
        if ((missing as NodeJS.ErrnoException).code === 'ENOENT') return { format: 1, generation: '', packages: [] };
        throw missing;
      }
      throw invalidState();
    }
    let contents: Buffer;
    try { contents = readLocalFile(this.file, 2 * 1024 * 1024); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { format: 1, generation: '', packages: [] };
      throw error;
    }
    const state: State = JSON.parse(contents.toString('utf8'));
    if (!state || state.format !== 1 || typeof state.generation !== 'string' || !sessionIdPattern.test(state.generation)
      || !Array.isArray(state.packages) || state.packages.length > maxPackages) throw invalidState();
    const names = new Set<string>(), ids = new Set<string>(), bindings = new Set<string>();
    for (const pkg of state.packages) {
      if (!pkg || typeof pkg.name !== 'string' || pkg.name.length > 214 || !npmName.test(pkg.name) || names.has(pkg.name)
        || typeof pkg.id !== 'string' || !sessionIdPattern.test(pkg.id) || ids.has(pkg.id)
        || !Array.isArray(pkg.revisions) || pkg.revisions.length > maxRevisions || !pkg.revisions.every(validRevision)
        || new Set(pkg.revisions.map(item => item.sha256)).size !== pkg.revisions.length || !current(pkg)
        || typeof pkg.enabled !== 'boolean' || pkg.enabled && !pkg.binding) throw invalidState();
      const target = pkg.binding;
      if (target !== undefined) {
        if (!target || typeof target.id !== 'string' || !sessionIdPattern.test(target.id) || bindings.has(target.id)
          || typeof target.path !== 'string' || !isAbsolute(target.path)
          || typeof target.cwd !== 'string' || !isAbsolute(target.cwd)) throw invalidState();
        bindings.add(target.id);
      }
      names.add(pkg.name);
      ids.add(pkg.id);
    }
    return state;
  }

  private save(state: State) {
    const temporary = join(this.ensureRoot(), randomUUID() + '.json');
    writeFileSync(temporary, JSON.stringify({ ...state, generation: randomUUID() }), { flag: 'wx', mode: 0o600 });
    try { renameSync(temporary, this.file); }
    finally { rmSync(temporary, { force: true }); }
  }

  private location(pkg: PackageRecord) {
    return realDirectory(join(realDirectory(this.root), pkg.id));
  }

  private verify(pkg: PackageRecord, revision = current(pkg)) {
    const path = join(this.location(pkg), revision.sha256);
    const files = packageFiles(path, true);
    if (packageDigest(files) !== revision.sha256) throw new Error('The stored native Step package no longer matches its SHA-256');
    return path;
  }

  private verifySession(target: MarketSession) {
    if (!sessionIdPattern.test(target.id) || extname(target.path).toLowerCase() !== '.jsonl')
      throw new Error('Choose a saved local conversation');
    const root = realDirectory(this.sessions);
    const path = realpathSync.native(target.path);
    const inside = relative(root, path);
    if (!samePath(path, target.path) || !inside || inside === '..' || inside.startsWith('..' + sep)
      || isAbsolute(inside) || !lstatSync(path).isFile())
      throw new Error('Native Step extensions require a saved conversation in this Desktop profile');
    const cwd = realDirectory(target.cwd);
    const header = sessionHeader(path);
    if (header.sessionId !== target.id || !samePath(header.cwd, cwd))
      throw new Error('The saved conversation or its original workspace changed');
    return { id: target.id, path, cwd };
  }

  list(): NativeStepMarketPackage[] {
    return this.read().packages.map(pkg => ({
      name: pkg.name, current: current(pkg), history: pkg.revisions.filter(item => item.sha256 !== pkg.current),
      enabled: pkg.enabled, sessionId: pkg.binding?.id,
    }));
  }

  private selected(state: State, name: string, sha256: string) {
    const pkg = state.packages.find(item => item.name === name);
    if (!pkg || pkg.current !== sha256) throw new Error('The selected native Step revision changed; refresh and try again');
    return pkg;
  }

  install(source: string) {
    const path = realDirectory(resolve(source));
    const files = packageFiles(path, true);
    const { name, version } = packageVersion(files);
    const sha256 = packageDigest(files);
    const state = this.read();
    let pkg = state.packages.find(item => item.name === name);
    if (pkg?.revisions.some(item => item.sha256 === sha256)) {
      this.verify(pkg, pkg.revisions.find(item => item.sha256 === sha256));
      return;
    }
    if (pkg?.binding) this.assertReleased(pkg.binding);
    if (pkg ? pkg.revisions.length >= maxRevisions : state.packages.length >= maxPackages)
      throw new Error('The local native Step package or revision limit has been reached');

    const root = this.ensureRoot();
    if (!pkg) {
      pkg = { id: randomUUID(), name, revisions: [], current: sha256, enabled: false };
      mkdirSync(join(root, pkg.id), { mode: 0o700 });
      state.packages.push(pkg);
    }
    const directory = this.location(pkg);
    const staging = mkdtempSync(join(directory, '.install-'));
    try {
      writePackage(staging, files);
      if (packageDigest(packageFiles(staging, true)) !== sha256) throw new Error('Native Step package changed during installation');
      // A previous interrupted install may have already materialized these exact bytes.
      try {
        if (packageDigest(packageFiles(join(directory, sha256), true)) !== sha256) throw invalidState();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        renameSync(staging, join(directory, sha256));
      }
      pkg.revisions.push({ version, sha256, source: path });
      pkg.current = sha256;
      pkg.enabled = false;
      pkg.binding = undefined;
      this.save(state);
    } finally { rmSync(staging, { recursive: true, force: true }); }
  }

  prepareEnable(name: string, sha256: string, session: MarketSession) {
    const state = this.read();
    const pkg = this.selected(state, name, sha256);
    const target = this.verifySession(session);
    const authorize = (candidate: State) => {
      const selected = this.selected(candidate, name, sha256);
      if (candidate.generation !== state.generation) throw new Error('Native Step packages changed during confirmation');
      if (candidate.packages.some(item => item !== selected && item.binding &&
        (item.binding.id === target.id || samePath(item.binding.path, target.path))))
        throw new Error('This conversation is already assigned to a native Step package');
      if (selected.binding) this.assertReleased(selected.binding);
      this.assertReleased(target);
      this.verify(selected);
      return selected;
    };
    authorize(state);
    return {
      revision: current(pkg),
      enable: () => {
        const next = this.read();
        const selected = authorize(next);
        selected.binding = this.verifySession(target);
        this.runtimeFolder(selected);
        selected.enabled = true;
        this.save(next);
      },
    };
  }

  change(name: string, sha256: string, action: 'disable' | 'uninstall' | 'select', revision?: string) {
    const state = this.read();
    const pkg = this.selected(state, name, sha256);
    if (pkg.binding) this.assertReleased(pkg.binding);
    if (action === 'select') {
      const next = pkg.revisions.find(item => item.sha256 === revision);
      if (!next) throw new Error('Unknown native Step revision');
      this.verify(pkg, next);
      pkg.current = next.sha256;
    }
    if (action === 'uninstall') {
      const directory = this.location(pkg);
      state.packages = state.packages.filter(item => item !== pkg);
      // Commit revocation before deleting snapshots so a crash cannot leave a
      // registered package pointing at a half-deleted tree.
      this.save(state);
      try { rmSync(realDirectory(directory), { recursive: true, force: true }); }
      catch { throw new Error('Uninstalled the native Step package, but could not remove all of its stored snapshots'); }
      return;
    }
    pkg.enabled = false;
    pkg.binding = undefined;
    this.save(state);
  }

  private runtimeFolder(pkg: PackageRecord) {
    const settings = join(this.ensureRoot(), 'runtime');
    mkdirSync(settings, { recursive: true, mode: 0o700 });
    const folder = join(realDirectory(settings), pkg.id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const runtime = realDirectory(folder);
    try {
      writeFileSync(join(runtime, 'config.toml'), 'permissionPreset = "ask"\n[telemetry]\nenabled = false\n', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      readLocalFile(join(runtime, 'config.toml'), 1024 * 1024);
    }
    return runtime;
  }

  settingsFolder(name: string, sha256: string) {
    return this.runtimeFolder(this.selected(this.read(), name, sha256));
  }

  launch(target: SessionTarget, parent: NodeJS.ProcessEnv = process.env) {
    if (!target.sessionId && !target.sessionPath) return;
    const pkg = this.read().packages.find(({ enabled, binding }) => enabled && binding &&
      (binding.id === target.sessionId || target.sessionPath && samePath(binding.path, target.sessionPath)));
    if (!pkg) return;
    const binding = pkg.binding!;
    if (!target.local || target.sessionId && target.sessionId !== binding.id || !target.sessionPath ||
      !samePath(binding.path, target.sessionPath) || !samePath(realDirectory(target.cwd), binding.cwd))
      throw new Error('The native Step package requires its exact saved local conversation and workspace');
    const session = this.verifySession(binding);
    const revision = current(pkg);
    const entry = this.verify(pkg);
    const launch = nativeStepLaunch({ name: pkg.name, sha256: revision.sha256, version: revision.version, market: true },
      session.id, session.path, entry, this.runtimeFolder(pkg), realDirectory(this.sessions), parent);
    launch.env.STEP_PERMISSION_PRESET = 'ask';
    return launch;
  }
}
