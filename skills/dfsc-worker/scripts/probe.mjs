// Only feed trusted launch JSON copied directly from the local DFSC panel.
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { launch, readLaunch } from './launch.mjs';

let stage = 'configuration';
const check = ok => { if (!ok) throw new Error(stage); };
const pass = next => { console.log(`OK ${stage}`); stage = next; };
let child;
try {
  const config = await readLaunch();
  const { mode } = config;
  pass('local files');
  await config.files();
  pass('launch');
  child = launch(config);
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
