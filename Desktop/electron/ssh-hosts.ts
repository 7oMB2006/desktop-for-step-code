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

export function unsupportedWindowsKeyscan(error: unknown) {
  const failure = error as { code?: number; stdout?: string; stderr?: string } | null;
  return failure?.code === 1 && failure.stdout === ''
    && /^choose_kex: unsupported KEX method /m.test(failure.stderr ?? '');
}

export async function scanSshKey(host: SshHostInput) {
  try {
    const scan = (exe: string) => exec(exe, ['-T', '5', '-p', String(host.port), '-t', 'ed25519', '--', host.hostname],
      { windowsHide: true, timeout: 7000, maxBuffer: 16 * 1024, encoding: 'utf8' });
    const { stdout } = await scan(sshExecutable('ssh-keyscan')).catch(async error => {
      // Some Windows keyscan builds fail negotiation even when system ssh works.
      const root = process.env.ProgramFiles;
      if (process.platform !== 'win32' || !root || !isAbsolute(root) || !unsupportedWindowsKeyscan(error)) throw error;
      return scan(join(root, 'Git', 'usr', 'bin', 'ssh-keyscan.exe')).catch(() => { throw error; });
    });
    const keys = new Set(stdout.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
      const fields = line.trim().split(/\s+/);
      if (fields.length !== 3 || fields[1] !== 'ssh-ed25519') throw new Error('invalid key');
      sshFingerprint(fields[2]);
      return fields[2];
    }));
    if (keys.size !== 1) throw new Error('expected a single key');
    return [...keys][0];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('SSH_OPENSSH_MISSING');
    throw new Error('SSH_HOST_KEY_UNAVAILABLE');
  }
}

const sameEndpoint = (a: SshHostInput, b: SshHostInput) => a.hostname === b.hostname && a.port === b.port && a.username === b.username;
const displayHost = ({ publicKey: _publicKey, ...host }: PinnedSshHost): SshHost => host;

// Suggestions only. Do not invoke ssh -G (Match exec), resolve Include, or
// silently turn a proxied alias into a direct connection.
export function sshCandidates(text: string, home: string): SshHostInput[] {
  const results: SshHostInput[] = [];
  const seen = new Set<string>();
  let current: SshHostInput | undefined;
  const finish = () => {
    if (!current || results.length >= maxHosts) return;
    try {
      const host = sshHostInput(current);
      if (!seen.has(host.label.toLowerCase())) results.push(host);
      seen.add(host.label.toLowerCase());
    } catch { /* Incomplete or dynamic entries require manual input. */ }
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(\w+)(?:\s*=\s*|\s+)(.+)$/.exec(line);
    if (!match) { current = undefined; continue; }
    const key = match[1].toLowerCase(), value = match[2].replace(/\s+#.*$/, '').replace(/^"([^"]+)"$/, '$1');
    if (key === 'host' || key === 'match') {
      finish();
      current = key === 'host' && hostName.test(value) ? { label: value, hostname: value, username: '', port: 22 } : undefined;
    } else if (['include', 'proxyjump', 'proxycommand', 'localcommand', 'remotecommand'].includes(key)) {
      if (!current) return [];
      current = undefined;
    } else if (current) {
      if (key === 'hostname') current.hostname = value;
      if (key === 'user') current.username = value;
      if (key === 'port') current.port = /^\d+$/.test(value) ? Number(value) : 0;
      if (key === 'identityfile') current.identityFile = /^~[/\\]/.test(value) ? join(home, value.slice(2)) : value;
    }
  }
  finish();
  return results;
}

export async function readSshCandidates() {
  const path = join(homedir(), '.ssh', 'config');
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile() || info.size > 256 * 1024) return [];
  return sshCandidates(await readFile(path, 'utf8'), homedir());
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

  saveHost(probeId: string, expected: string, replaceId?: string) {
    return this.mutate(async () => {
      const probe = this.probes.get(probeId);
      if (!probe || probe.expires < Date.now()) throw new Error('SSH_HOST_PROBE_EXPIRED');
      if (typeof expected !== 'string' || !fingerprint.test(expected) || expected !== probe.fingerprint)
        throw new Error('SSH_FINGERPRINT_MISMATCH');
      const hosts = await this.read();
      const replacing = hosts.find(host => host.id === replaceId);
      if (replaceId !== undefined && !replacing) throw new Error('SSH_HOST_NOT_FOUND');
      if (hosts.some(host => host.id !== replaceId && sameEndpoint(host, probe.input))) throw new Error('SSH_HOST_ALREADY_SAVED');
      if (!replacing && hosts.length >= maxHosts) throw new Error('SSH_HOST_LIMIT');
      const unchanged = replacing && sameEndpoint(replacing, probe.input) && replacing.publicKey === probe.key;
      // A different endpoint or key must not inherit the old host's session bookmarks.
      const host = { ...probe.input, id: unchanged ? replacing.id : randomUUID(),
        fingerprint: probe.fingerprint, publicKey: probe.key };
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
