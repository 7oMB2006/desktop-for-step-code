import { satisfies, valid, validRange } from 'semver';

export const npmName = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const sha512 = /^sha512-[a-zA-Z0-9+/]{86}==$/;
const dependencyError = 'Native Step dependencies require a local npm v3 lock and a flat node_modules tree prepared offline with installation scripts disabled';

function record(input: unknown): Record<string, unknown> | undefined {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : undefined;
}

function json(files: ReadonlyMap<string, Buffer | null>, path: string) {
  return record(JSON.parse(files.get(path)?.toString('utf8') ?? 'null'));
}

function dependencies(manifest: Record<string, unknown>) {
  for (const field of ['optionalDependencies', 'bundledDependencies', 'bundleDependencies']) {
    const value = manifest[field];
    if (value && Object.keys(value).length) throw new Error('Optional and bundled dependencies are outside the native Step prototype');
  }
  const values = manifest.dependencies === undefined ? {} : record(manifest.dependencies);
  if (!values || Object.entries(values).some(([name, range]) => !npmName.test(name) || typeof range !== 'string' || !validRange(range)))
    throw new Error('Native Step dependencies must be npm names with semver requirements');
  return values as Record<string, string>;
}

function lockedRequirements(manifest: Record<string, unknown>, pin: Record<string, unknown>) {
  const declared = dependencies(manifest);
  const locked = dependencies(pin);
  if (Object.keys(declared).length !== Object.keys(locked).length
    || Object.keys(declared).some(name => !Object.hasOwn(locked, name)))
    throw new Error('Native Step dependency declarations differ from their lock');
  return { declared, locked };
}

// npm verifies tarball integrity during the separate offline preparation. Here
// the original lock and all materialized bytes become part of the reviewed digest.
export function validateNativeStepDependencies(files: ReadonlyMap<string, Buffer | null>, manifest: Record<string, unknown>, market = false) {
  if (market) {
    rejectLifecycleScripts(manifest);
    for (const path of files.keys()) {
      if (/(?:\.(?:node|dll|dylib|exe|so(?:\.\d+)*|wasm)|(?:^|\/)binding\.gyp)$/iu.test(path))
        throw new Error('Native Step packages must be JavaScript-only; native binaries and build files are unsupported');
    }
  }
  const required = dependencies(manifest);
  if (!Object.keys(required).length && !files.has('node_modules')) return;
  if (!Object.keys(required).length || files.get('node_modules') !== null) throw new Error(dependencyError);
  const lock = json(files, 'package-lock.json');
  const entries = record(lock?.packages);
  const root = record(entries?.['']);
  if (lock?.lockfileVersion !== 3 || !entries || !root || root.name !== manifest.name || root.version !== manifest.version)
    throw new Error(dependencyError);
  const rootRequirements = lockedRequirements(manifest, root);

  const installed = new Map<string, { version: string; required: ReturnType<typeof lockedRequirements> }>();
  for (const [path, value] of Object.entries(entries)) {
    if (!path) continue;
    const name = path.slice('node_modules/'.length);
    const pin = record(value);
    if (!path.startsWith('node_modules/') || !npmName.test(name) || !pin || pin.link || typeof pin.version !== 'string'
      || !valid(pin.version) || typeof pin.integrity !== 'string' || !sha512.test(pin.integrity)
      || typeof pin.resolved !== 'string' || !/^https:\/\/registry\.npmjs\.org\/[^?#]+\.tgz$/.test(pin.resolved))
      throw new Error(dependencyError);
    if (pin.dev === true) continue;
    const metadata = json(files, `${path}/package.json`);
    if (!metadata || metadata.name !== name || metadata.version !== pin.version)
      throw new Error(`Native Step dependency ${name}@${pin.version} is missing or differs from its lock`);
    if (market) rejectLifecycleScripts(metadata);
    if (pin.hasInstallScript === true) throw new Error(`Native Step dependency ${name} requires an installation script`);
    installed.set(name, { version: pin.version, required: lockedRequirements(metadata, pin) });
  }

  const reachable = new Set<string>();
  const check = ({ declared, locked }: ReturnType<typeof lockedRequirements>) => {
    for (const [name, range] of Object.entries(declared)) {
      const dependency = installed.get(name);
      if (!dependency || !satisfies(dependency.version, range))
        throw new Error(`Native Step dependency ${name} is missing or does not satisfy ${range}`);
      if (!satisfies(dependency.version, locked[name]))
        throw new Error(`Native Step dependency ${name} does not satisfy its locked requirement ${locked[name]}`);
      if (reachable.has(name)) continue;
      reachable.add(name);
      check(dependency.required);
    }
  };
  check(rootRequirements);
  if (reachable.size !== installed.size) throw new Error('Native Step dependency lock contains unused runtime packages');

  for (const [path, bytes] of files) {
    if (!path.startsWith('node_modules/') || path === 'node_modules/.package-lock.json') continue;
    const parts = path.slice('node_modules/'.length).split('/');
    const scoped = parts[0].startsWith('@');
    const name = parts.slice(0, scoped ? 2 : 1).join('/');
    if (scoped && parts.length === 1 && bytes === null && [...reachable].some(id => id.startsWith(`${name}/`))) continue;
    if (!reachable.has(name) || /\.node$/i.test(path)) throw new Error('Native Step dependency tree contains unreviewed paths or native binaries');
  }
}

function rejectLifecycleScripts(manifest: Record<string, unknown>) {
  const scripts = record(manifest.scripts);
  if (scripts && Object.keys(scripts).some(name =>
    /^(?:preinstall|install|postinstall|prepublish|prepublishOnly|preprepare|prepare|postprepare|prepack|postpack|dependencies)$/u.test(name)))
    throw new Error('Native Step packages with installation lifecycle scripts are unsupported');
}
