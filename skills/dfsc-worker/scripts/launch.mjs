import { spawn } from 'node:child_process';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { access } from 'node:fs/promises';

// The operator must verify the installation independently. Structural checks
// do not turn an untrusted JSON snippet into a trusted executable.
export async function readLaunch() {
  const check = ok => { if (!ok) throw new Error('invalid configuration'); };
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    raw += chunk;
    check(raw.length <= 32768);
  }
  const input = JSON.parse(raw.replace(/^\uFEFF/u, ''));
  const servers = input.mcpServers ? Object.values(input.mcpServers) : [input];
  check(servers.length === 1);
  const [{ command, args, type }] = servers;
  check((type === undefined || type === 'stdio') && Array.isArray(args) && args.every(a => typeof a === 'string'));
  const [entry, mode] = args;
  const connection = args.at(-1);
  check(['mcp', 'acp', 'run'].includes(mode) && (!input.mcpServers || mode === 'mcp'));
  check(args.length === (mode === 'run' ? 5 : 4) && args.at(-2) === '--connection' && (mode !== 'run' || args[2] === '--json'));
  check([command, entry, connection].every(p => isAbsolute(p) && !/^[\\/]{2}/u.test(p)) && basename(entry) === 'dfsc.cjs'
    && ['workers', 'dist'].includes(basename(dirname(entry))) && /^[a-f0-9-]{36}\.json$/iu.test(basename(connection)));
  const root = dirname(dirname(entry));
  check(resolve(command) === join(root, 'runtime', 'node', 'node.exe'));
  return { command, args, mode, root, files: async () => Promise.all([command, entry, connection].map(path => access(path))) };
}

export function launch({ command, args, root }, timeout = 30000) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(SystemRoot|WINDIR|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|SystemDrive)$/iu.test(k)));
  const child = spawn(command, args, { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout });
  child.stdin.on('error', () => child.stdout.destroy());
  return child;
}
