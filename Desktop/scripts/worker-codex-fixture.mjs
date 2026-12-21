import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';

// Explicit local binary only. No login, model turn, inherited HOME, API keys or user config.
export async function verifyCodex({ exe, profile, cwd, node, entry, connection, expected, message = 'probe' }) {
  assert.ok(isAbsolute(exe));
  const home = join(profile, 'isolated-codex');
  await mkdir(home);
  const args = [entry, 'mcp', '--connection', connection];
  await writeFile(join(home, 'config.toml'), `cli_auth_credentials_store = "file"
check_for_update_on_startup = false
[analytics]
enabled = false
[model_providers.fixture]
name = "Offline fixture"
base_url = "http://127.0.0.1:1/v1"
wire_api = "responses"
[mcp_servers.dfsc]
command = ${JSON.stringify(node)}
args = ${JSON.stringify(args)}
`, { flag: 'wx' });
  const child = spawn(exe, ['app-server', '-c', 'model_provider="fixture"'], {
    windowsHide: true, cwd, env: {
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: join(process.env.SystemRoot, 'System32'),
      CODEX_HOME: home, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home, TEMP: home, TMP: home,
    },
  });
  const closed = once(child, 'close');
  const timer = setTimeout(() => child.kill(), 45000);
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let sequence = 0;
  const request = async (method, params) => {
    const id = ++sequence;
    child.stdin.write(JSON.stringify({ method, params, id }) + '\n');
    for (;;) {
      const line = await lines.next();
      assert.ok(!line.done, `Codex closed during ${method}`);
      const msg = JSON.parse(line.value);
      if (msg.id !== id || msg.method) continue;
      assert.ok(!msg.error, `${method}: ${msg.error?.message}`);
      return msg.result;
    }
  };
  try {
    const info = await request('initialize', { clientInfo: { name: 'dfsc_fixture', version: '1' },
      capabilities: { experimentalApi: true } });
    child.stdin.write('{"method":"initialized"}\n');
    const { thread } = await request('thread/start', { cwd, ephemeral: true, modelProvider: 'fixture',
      sandbox: 'read-only', approvalPolicy: 'never' });
    const { data } = await request('mcpServerStatus/list', { threadId: thread.id, serverName: 'dfsc' });
    const server = data.find(s => s.name === 'dfsc');
    assert.ok(server?.tools.dfsc_dispatch, server?.toolsError ?? 'missing dfsc_dispatch');
    assert.equal(Object.keys(server.tools).length, 10);
    const call = async (tool, input) => {
      const result = await request('mcpServer/tool/call', { threadId: thread.id, server: 'dfsc',
        tool: `dfsc_${tool}`, arguments: input });
      assert.ok(!result.isError, tool);
      return JSON.parse(result.content[0].text);
    };
    const { projects: [project], profiles } = await call('discover', {});
    const { profileRevision, id: worker } = profiles.find(p => p.id === 'explorer') ?? profiles.find(p => p.id === 'default');
    assert.match(profileRevision, /^[a-f0-9]{64}$/u);
    assert.equal(project.alias ?? project.id, 'repo');
    const task = { key: 'codex', worker, workspace: { mode: 'direct', project: 'repo' }, message, profileRevision };
    const ref = await call('dispatch', task);
    assert.deepEqual(await call('dispatch', task), ref);
    for (let cursor = 0, n = 0; n < 16; n++) {
      const update = await call('wait', { ...ref, cursor });
      cursor = update.cursor;
      if (update.stopReason) break;
    }
    const outcome = await call('result', ref);
    assert.equal(outcome.profileRevision, profileRevision);
    assert.equal(outcome.summary, expected);
    assert.equal((await call('accept', ref)).accepted, true);
    const version = info.userAgent.split(' ')[0];
    console.log('Codex MCP: discovery, dispatch, replay, wait, result and acceptance (no Codex model)', version);
    return { ref, version };
  } finally {
    child.stdin.end();
    const status = await closed;
    clearTimeout(timer);
    assert.deepEqual(status, [0, null]);
  }
}
