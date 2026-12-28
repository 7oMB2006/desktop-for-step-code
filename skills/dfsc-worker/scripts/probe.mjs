// Only feed trusted launch JSON copied directly from the local DFSC panel.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { isAbsolute, basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { access } from 'node:fs/promises';

let stage = 'configuration';
const check = ok => { if (!ok) throw new Error(stage); };
const pass = next => { console.log(`OK ${stage}`); stage = next; };
let child;
try {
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
  check([command, entry, connection].every(isAbsolute) && basename(entry) === 'dfsc.cjs'
    && ['workers', 'dist'].includes(basename(dirname(entry))) && /^[a-f0-9-]{36}\.json$/iu.test(basename(connection)));
  const root = dirname(dirname(entry));
  check(resolve(command) === join(root, 'runtime', 'node', 'node.exe'));
  pass('local files');
  await Promise.all([command, entry, connection].map(path => access(path)));
  pass('launch');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(SystemRoot|WINDIR|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|SystemDrive)$/iu.test(k)));
  child = spawn(command, args, { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 30000 });
  child.stdin.on('error', () => child.stdout.destroy());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  await once(child, 'spawn');
  pass(mode === 'run' ? 'discover' : 'initialize');
  async function read() {
    const line = await lines.next();
    check(!line.done);
    return JSON.parse(line.value);
  }
  const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  async function rpc(id, method, params) {
    send(id, method, params);
    const reply = await read();
    check(reply.id === id && reply.result && !reply.result.isError);
    return reply.result;
  }
  function catalog(data) {
    check(Array.isArray(data.projects) && Array.isArray(data.workers));
    console.log(`Projects: ${data.projects.length}; workers: ${data.workers.length}`);
  }
  if (mode === 'run') {
    child.stdin.end(JSON.stringify({ protocol: 'dfsc-workers-v1', method: 'discover', params: {} }));
    const response = await read();
    check(response.ok === true);
    catalog(response.result);
  } else if (mode === 'mcp') {
    const version = '2025-11-25';
    const init = await rpc(1, 'initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'dfsc-probe', version: '1' } });
    check(init.protocolVersion === version && init.capabilities.tools);
    send(undefined, 'notifications/initialized', {});
    pass('tools/list');
    check((await rpc(2, 'tools/list', {})).tools.some(tool => tool.name === 'dfsc_discover'));
    pass('dfsc_discover');
    const data = await rpc(3, 'tools/call', { name: 'dfsc_discover', arguments: {} });
    catalog(JSON.parse(data.content[0].text));
  } else {
    check((await rpc(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })).protocolVersion === 1);
    pass('session/new (run from the authorized project root)');
    check((await rpc(2, 'session/new', { cwd: process.cwd(), mcpServers: [] })).sessionId);
  }
  pass('done');
} catch {
  console.error(`FAILED ${stage}. No task submitted.`);
  process.exitCode = 1;
} finally {
  child?.stdin.end();
  if (child?.exitCode === null && child.pid) child.kill();
}
