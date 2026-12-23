import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isIP } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { sshId, type SshHost, type SshHostInput } from '../src/ssh-workspace';

const exec = promisify(execFile);
const hostName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/i;
const fingerprint = /^SHA256:[A-Za-z0-9+/]{43}$/;
const ed25519Prefix = Buffer.from('0000000b7373682d6564323535313900000020', 'hex');
const maxHosts = 64;
const probeLifetime = 5 * 60_000;
export type PinnedSshHost = SshHost & { publicKey: string };

export function sshExecutable(name: 'ssh' | 'ssh-keyscan') {
  return process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', `${name}.exe`)
    : `/usr/bin/${name}`;
}

export function sshFingerprint(key: string) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9+/]{68}$/.test(key)) throw new Error('SSH_INVALID_HOST_KEY');
  const bytes = Buffer.from(key, 'base64');
  if (bytes.length !== ed25519Prefix.length + 32 || !bytes.subarray(0, ed25519Prefix.length).equals(ed25519Prefix))
    throw new Error('SSH_INVALID_HOST_KEY');
  return `SHA256:${createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '')}`;
}

export function sshHostInput(value: unknown): SshHostInput {
  if (!value || typeof value !== 'object') throw new Error('SSH_INVALID_HOST');
  const { label, hostname, port, username, identityFile } = value as Partial<SshHostInput>;
  if (typeof label !== 'string' || !label.trim() || label.length > 96 || /[\x00-\x1f\x7f]/.test(label)
    || typeof hostname !== 'string' || hostname.length > 253 || !(isIP(hostname) || hostName.test(hostname))
    || !Number.isInteger(port) || port! < 1 || port! > 65535
    || typeof username !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(username)
    || identityFile !== undefined && (typeof identityFile !== 'string' || identityFile.length > 2048
      || !isAbsolute(identityFile) || /[\x00-\x1f\x7f"$%]/.test(identityFile)
      || process.platform === 'win32' && !/^[a-z]:[/\\]/i.test(identityFile))) throw new Error('SSH_INVALID_HOST');
  return { label: label.trim(), hostname: hostname.toLowerCase(), port: port!, username, identityFile };
}

function runKeyscan(exe: string, host: SshHostInput, seconds: number) {
  return exec(exe, ['-T', String(seconds), '-p', String(host.port), '-t', 'ed25519', '--', host.hostname],
    { windowsHide: true, timeout: (seconds + 2) * 1000, maxBuffer: 16 * 1024, encoding: 'utf8' });
}

function scanFailure(error: unknown, elapsed: number, seconds: number) {
  const failure = error as { code?: number | string; stdout?: string; stderr?: string; killed?: boolean } | null;
  if (failure?.code === 'ENOENT') return 'SSH_OPENSSH_MISSING';
  if (failure?.stdout === '' && failure.code === 1 && /^choose_kex: unsupported KEX method /m.test(failure.stderr ?? ''))
    return 'SSH_KEYSCAN_INCOMPATIBLE';
  // OpenSSH can print the server identification before timing out, on either stream.
  const noKey = (text?: string) => text === '' || !!text && /^# \S+:\d+ SSH-[\d.]+-[^\r\n]+\r?\n?$/.test(text);
  if ((failure?.code === 1 || failure?.killed) && elapsed >= seconds * 1000 - 100
    && noKey(failure.stdout) && noKey(failure.stderr)) return 'SSH_KEYSCAN_TIMEOUT';
  return 'SSH_HOST_KEY_UNAVAILABLE';
}

const programFiles = process.platform === 'win32' ? process.env.ProgramFiles : undefined;
const gitKeyscan = programFiles && isAbsolute(programFiles) ? join(programFiles, 'Git', 'usr', 'bin', 'ssh-keyscan.exe') : undefined;

export async function scanSshKey(host: SshHostInput, {
  run = runKeyscan, fallback = gitKeyscan, now = () => performance.now(),
}: {
  run?: (exe: string, host: SshHostInput, seconds: number) => Promise<{ stdout: string }>;
  fallback?: string | null;
  now?: () => number;
} = {}) {
  const scan = async (exe: string, seconds: number) => {
    const started = now();
    try { return await run(exe, host, seconds); }
    catch (error) { throw new Error(scanFailure(error, now() - started, seconds)); }
  };
  const { stdout } = await scan(sshExecutable('ssh-keyscan'), 5).catch(async error => {
    if (!fallback || !['SSH_KEYSCAN_INCOMPATIBLE', 'SSH_KEYSCAN_TIMEOUT'].includes(error.message)) throw error;
    // Only retry a failed probe with no key. Never replace ambiguous or malformed output.
    return scan(fallback, 16).catch(retry => { throw retry.message === 'SSH_OPENSSH_MISSING' ? error : retry; });
  });
  try {
    const keys = new Set(stdout.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
      const fields = line.trim().split(/\s+/);
      if (fields.length !== 3 || fields[1] !== 'ssh-ed25519') throw new Error('invalid key');
      sshFingerprint(fields[2]);
      return fields[2];
    }));
    if (keys.size !== 1) throw new Error('expected a single key');
    return [...keys][0];
  } catch {
    throw new Error('SSH_HOST_KEY_UNAVAILABLE');
  }
}

const sameEndpoint = (a: SshHostInput, b: SshHostInput) => a.hostname === b.hostname && a.port === b.port && a.username === b.username;
const displayHost = ({ publicKey: _publicKey, ...host }: PinnedSshHost): SshHost => host;

// Suggestions only. Do not invoke ssh -G (Match exec), resolve Include, or
// silently turn a proxied alias into a direct connection.
export function sshCandidates(text: string, home: string): SshHostInput[] {
  type Options = { hostname?: string; user?: string; port?: string; identityfile?: string; skip?: boolean };
  const defaults: Options = {};
  const aliases = new Map<string, { label: string; options: Options }>();
  let current = defaults;
  // Unknown Match/pattern blocks may apply to any alias. Never execute them or
  // use their values as defaults; mark only options they might have supplied.
  let conditional = false;
  const unknown = '\0';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(\w+)(?:\s*=\s*|\s+)(.+)$/.exec(line);
    if (!match) { current.skip = true; continue; }
    const key = match[1].toLowerCase(), value = match[2].replace(/\s+#.*$/, '').replace(/^"([^"]+)"$/, '$1');
    if (key === 'host' || key === 'match') {
      conditional = key === 'match' || (value !== '*' && !hostName.test(value));
      current = defaults;
      if (!conditional && value !== '*') {
        const id = value.toLowerCase();
        current = { ...defaults, ...aliases.get(id)?.options };
        if (defaults.identityfile && defaults.identityfile !== current.identityfile) current.skip = true;
        aliases.set(id, { label: aliases.get(id)?.label ?? value, options: current });
      }
      continue;
    }
    if (key === 'include') return [];
    if ((key === 'canonicalizehostname' && value.toLowerCase() !== 'no')
      || ['proxyjump', 'proxycommand', 'localcommand', 'remotecommand', 'identityagent', 'certificatefile'].includes(key)) {
      current.skip = true;
    } else if (key === 'identityfile') {
      // OpenSSH accumulates identities. The editor can only represent one.
      const path = /^~[/\\]/.test(value) ? join(home, value.slice(2)) : value;
      if (conditional || (current.identityfile !== undefined && current.identityfile !== path)) current.skip = true;
      current.identityfile = path;
    } else if (key === 'hostname' || key === 'port' || key === 'user') {
      current[key] ??= conditional ? unknown : value;
    }
  }

  const results: SshHostInput[] = [];
  for (const { label, options } of aliases.values()) {
    if (results.length >= maxHosts) break;
    if (defaults.skip || options.skip || (defaults.identityfile && options.identityfile
      && defaults.identityfile !== options.identityfile)) continue;
    // Earlier defaults were copied when the alias appeared. Later defaults
    // fill only fields still unset, including between repeated Host blocks.
    const { hostname = label, port = '22', user, identityfile } = { ...defaults, ...options };
    if (!/^\d+$/.test(port)) continue;
    try {
      results.push(sshHostInput({ label, hostname, username: user, port: Number(port),
        identityFile: identityfile?.toLowerCase() === 'none' ? undefined : identityfile }));
    } catch { /* Incomplete or dynamic entries require manual input. */ }
  }
  return results;
}

export async function readSshCandidates(home = homedir()) {
  const path = join(home, '.ssh', 'config');
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 256 * 1024) throw new Error();
    return sshCandidates(await readFile(path, 'utf8'), home);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('SSH_CONFIG_UNAVAILABLE');
  }
}

export class SshHosts {
  private readonly probes = new Map<string, { input: SshHostInput; key: string; fingerprint: string; expires: number }>();
  private scanning = false;
  private writing = Promise.resolve();
  private readonly file: string;
  constructor(private readonly root: string, private readonly scan = scanSshKey) {
    this.file = join(root, 'hosts.json');
  }

  private async read() {
    let data: string;
    try { data = await readFile(this.file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error('SSH_HOST_STORE_UNAVAILABLE');
    }
    try {
      if (Buffer.byteLength(data) > 256 * 1024) throw new Error();
      const stored = JSON.parse(data);
      if (stored.version !== 1 || !Array.isArray(stored.hosts) || stored.hosts.length > maxHosts) throw new Error();
      const seen = new Set<string>();
      return stored.hosts.map((host: PinnedSshHost) => {
        const target = sshHostInput(host);
        if (!sshId.test(host.id) || seen.has(host.id) || sshFingerprint(host.publicKey) !== host.fingerprint) throw new Error();
        seen.add(host.id);
        return { ...target, id: host.id, fingerprint: host.fingerprint, publicKey: host.publicKey };
      }) as PinnedSshHost[];
    } catch { throw new Error('SSH_HOST_STORE_UNAVAILABLE'); }
  }

  private async write(hosts: PinnedSshHost[]) {
    const temp = join(this.root, `.hosts-${randomUUID()}.tmp`);
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      await writeFile(temp, JSON.stringify({ version: 1, hosts }), { flag: 'wx', mode: 0o600 });
      await rename(temp, this.file);
    } catch {
      await unlink(temp).catch(() => {});
      throw new Error('SSH_HOST_STORE_UNAVAILABLE');
    }
  }

  private mutate<T>(operation: () => Promise<T>) {
    const write = this.writing.then(operation);
    this.writing = write.then(() => {}, () => {});
    return write;
  }

  async hosts() { await this.writing; return (await this.read()).map(displayHost); }

  async require(id: string) {
    if (typeof id !== 'string' || !sshId.test(id)) throw new Error('SSH_HOST_NOT_FOUND');
    await this.writing;
    const host = (await this.read()).find(target => target.id === id);
    if (!host) throw new Error('SSH_HOST_NOT_FOUND');
    return host;
  }

  async inspectHost(value: SshHostInput) {
    const input = sshHostInput(value);
    if (this.scanning) throw new Error('SSH_HOST_PROBE_BUSY');
    this.scanning = true;
    try {
      const key = await this.scan(input);
      for (const [id, probe] of this.probes) if (probe.expires < Date.now()) this.probes.delete(id);
      if (this.probes.size >= 8) this.probes.delete(this.probes.keys().next().value!);
      const probeId = randomUUID(), hint = sshFingerprint(key);
      this.probes.set(probeId, { input, key, fingerprint: hint, expires: Date.now() + probeLifetime });
      return { probeId, fingerprint: hint };
    } finally { this.scanning = false; }
  }

  verifiedProbe(probeId: string, expected: string): PinnedSshHost {
    const probe = this.probes.get(probeId);
    if (!probe || probe.expires < Date.now()) throw new Error('SSH_HOST_PROBE_EXPIRED');
    if (typeof expected !== 'string' || !fingerprint.test(expected) || expected !== probe.fingerprint)
      throw new Error('SSH_FINGERPRINT_MISMATCH');
    return { ...probe.input, id: probeId, fingerprint: probe.fingerprint, publicKey: probe.key };
  }

  saveHost(probeId: string, expected: string, replaceId?: string) {
    return this.mutate(async () => {
      const probe = this.verifiedProbe(probeId, expected);
      const hosts = await this.read();
      const replacing = hosts.find(host => host.id === replaceId);
      if (replaceId !== undefined && !replacing) throw new Error('SSH_HOST_NOT_FOUND');
      if (hosts.some(host => host.id !== replaceId && sameEndpoint(host, probe))) throw new Error('SSH_HOST_ALREADY_SAVED');
      if (!replacing && hosts.length >= maxHosts) throw new Error('SSH_HOST_LIMIT');
      const unchanged = replacing && sameEndpoint(replacing, probe) && replacing.publicKey === probe.publicKey;
      // A different endpoint or key must not inherit the old host's session bookmarks.
      const host = { ...probe, id: unchanged ? replacing.id : randomUUID() };
      await this.write([...hosts.filter(prior => prior.id !== replaceId), host]);
      this.probes.delete(probeId);
      return displayHost(host);
    });
  }

  removeHost(id: string) {
    return this.mutate(async () => {
      const hosts = await this.read();
      if (!hosts.some(host => host.id === id)) throw new Error('SSH_HOST_NOT_FOUND');
      await this.write(hosts.filter(host => host.id !== id));
    });
  }
}
