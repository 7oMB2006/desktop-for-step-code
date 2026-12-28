import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import { createRequire } from 'node:module';
import { createConnection, createServer } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { planContext, planPath } from './plan-context.mjs';
import { mkdtemp, removeTestProfile, retainTestProfile } from './test-profile.mjs';
import { deploymentCommand, probeDeployment } from '../electron/ssh-deploy.ts';

// This fixture runs inside WSL. Its only externally reachable listener is
// loopback SSH using a throwaway host key and one explicitly supplied public key.
const [source, ssh2Path, clientKey, digest] = process.argv.slice(2);
assert.ok(process.platform === 'linux' && process.arch === 'x64' && process.getuid() !== 0);
assert.ok(isAbsolute(source) && isAbsolute(ssh2Path));
assert.match(clientKey, /^ssh-ed25519 [A-Za-z0-9+/]{68}$/);
const { Server: SshServer, utils } = createRequire(import.meta.url)(ssh2Path);
const acceptedKey = utils.parseKey(clientKey);
assert.ok(!(acceptedKey instanceof Error));
const runtime = await realpath(source);
const manifest = JSON.parse(await readFile(join(runtime, 'manifest.json'), 'utf8'));
assert.equal(manifest.layout, 'dfsc-ssh-host-v1');
assert.equal(manifest.platform, 'linux');
assert.equal(manifest.arch, 'x64');
const node = join(runtime, 'node/node');
const entry = join(runtime, 'ssh-host.cjs');
process.umask(0o077);
const scratch = await mkdtemp('/var/tmp/dfsc-ssh-case.');
const profile = join(scratch, 'profile');
const workspace = join(scratch, 'same-project');
const otherWorkspace = join(scratch, 'other-project');
const home = join(scratch, 'home');
const fresh = join(scratch, 'new');
const managedProject = join(fresh, 'demo $(false)');
const managedEntry = join(fresh, '.local/share/dfsc-ssh/connect');
const managedSocket = join(fresh, '.local/share/dfsc-ssh/profile/dfsc.sock');
const base = join(home, '.local/share/dfsc-ssh');
const config = join(base, 'host.json');
const connectEntry = join(base, 'connect');
const username = 'dfsc-fixture';
const bridgeCommand = 'exec "$HOME/.local/share/dfsc-ssh/connect"';
const previewBody = 'dfsc isolated remote preview';
const previewSentinel = `fixture-only-${randomUUID()}`;
const env = { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1',
  XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'), TMPDIR: scratch };
const encode = value => `${JSON.stringify(value)}\n`;
const report = { model: {}, aborted: [], openedPreviews: 0, submitActions: {}, historyOpens: [], failedSignIns: 0, signedIn: 0,
  droppedAck: null, modelError: null, terminalWrites: 0, heldTerminalAck: null };
const children = new Set();
const socketSet = new Set();
const modelStates = new Map();
const serving = [];
let rotate = false;
let probeBanner = '';
let dropAck = false;
let holdTerminalAck = false;
let heldTerminalClient;
let supervisor;
let closing = false;

function child(program, args, environment = env, cwd) {
  const processRef = spawn(program, args, { cwd, env: environment, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(processRef);
  processRef.once('close', () => children.delete(processRef));
  processRef.on('error', () => {});
  processRef.stdin.on('error', () => {});
  return processRef;
}

async function listening(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  serving.push(server);
  return server.address().port;
}

async function stopManagedFixture() {
  const socket = createConnection(managedSocket);
  socket.setTimeout(5000, () => socket.destroy());
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const call = async (op, args = {}) => {
    const id = randomUUID();
    socket.write(encode({ id, op, args }));
    const reply = JSON.parse((await lines.next()).value);
    assert(reply.ok && reply.id === id);
    return reply.value;
  };
  try {
    const { epoch, managed } = await call('hello');
    assert(managed);
    await call('host.stop', { epoch });
    for (let i = 0; i < 100 && await lstat(managedSocket).catch(() => undefined); i++) await wait(50);
  } finally { socket.destroy(); }
}

async function shutdown() {
  if (closing) return;
  closing = true;
  for (const socket of socketSet) socket.destroy();
  const done = [...children].map(processRef => once(processRef, 'close').catch(() => {}));
  for (const processRef of children) processRef.kill('SIGTERM');
  await Promise.all([...done, ...serving.map(server => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections?.();
  }))]);
  if (await lstat(managedSocket).catch(() => undefined)) await stopManagedFixture().catch(() => {});
  if (await lstat(managedSocket).catch(() => undefined)) {
    retainTestProfile(scratch);
    throw new Error('Managed test host still running');
  }
  await removeTestProfile(scratch);
}

const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'ssh-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
  choices: [{ index: 0, delta, finish_reason }],
  ...(finish_reason === 'stop' ? { usage: { prompt_tokens: 320, completion_tokens: 24, total_tokens: 344 } } : {}),
})}\n\n`;
const messageText = message => typeof message?.content === 'string' ? message.content
  : Array.isArray(message?.content) ? message.content.filter(item => item.type === 'text').map(item => item.text).join('\n') : '';

const provider = httpServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/chat/completions');
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const payload = JSON.parse(Buffer.concat(body).toString('utf8'));
    const latest = messageText(payload.messages.findLast(m => m.role === 'user')).trim();
    const tag = latest === '/init' ? 'INIT' : latest.startsWith('以下是用户选取的对话原文') ? 'QUOTES'
      : payload.messages.some(m => messageText(m).includes('DFSC-GOAL')) ? 'GOAL'
      : payload.messages.map(m => m.role === 'user' && (messageText(m).includes('DFSC-TEMPLATE 变更范围')
        ? 'TEMPLATE' : messageText(m).includes('DFSC-SKILL') && messageText(m).includes('最近提交') ? 'SKILL'
        : messageText(m).startsWith('请检查项目里的配置')
        ? 'FILES' : messageText(m).match(/^DFSC-(APPROVAL|PLAN|STOP|AFTER|QUEUED|REVIEW)$/)?.[1])).filter(Boolean).at(-1);
    assert.ok(tag, 'The latest prompt must be a known fixture prompt');
    const callNumber = report.model[tag] = (report.model[tag] ?? 0) + 1;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const finish = text => res.end(frame({ role: 'assistant', content: text }) + frame({}, 'stop') + 'data: [DONE]\n\n');
    const tool = (name, args, prefix) => {
      assert.ok(payload.tools?.some(item => item.function.name === name), `Native tool ${name} is missing`);
      res.end((prefix ? frame({ role: 'assistant', content: prefix }) : '') + frame({ tool_calls: [{
        index: 0, id: `fixture-${tag}-${callNumber}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
      }] }) + frame({}, 'tool_calls') + 'data: [DONE]\n\n');
    };
    if (tag === 'TEMPLATE' || tag === 'SKILL' || tag === 'INIT') {
      assert.equal(callNumber, 1);
      if (tag === 'INIT') {
        assert.ok(payload.messages.some(m => m.role === 'system' && messageText(m).includes('Mode: create.')));
        assert.ok(payload.tools.some(t => t.function.name === 'desktop_create_project_instructions'));
        assert.ok(!payload.tools.some(t => t.function.name === 'write_file'));
      }
      finish({ TEMPLATE: '已按模板梳理变更范围。', SKILL: '已检查最近提交。', INIT: '已检查项目规则。' }[tag]);
    } else if (tag === 'QUOTES') {
      assert.match(latest, /> 已检查最近提交。/);
      assert.match(latest, /> 已检查项目规则。/);
      assert.match(latest, /\| 这里优先确认已有规则是否保留。/);
      assert.ok(latest.endsWith('请结合这两处，列出下一步要验证的内容。'));
      assert.doesNotMatch(latest, /draft on endpoint|DFSC-SKILL|DFSC-TEMPLATE/);
      finish('先核对最近提交，再确认已有项目规则没有被覆盖。');
    } else if (tag === 'REVIEW') {
      if (callNumber === 2) assert.ok(payload.messages.some(m => messageText(m).includes('Final self-review:')));
      finish(callNumber === 1 ? 'Task complete.' : 'Review complete.');
    } else if (tag === 'GOAL') {
      if (callNumber === 1) tool('update_goal', { status: 'complete' }, 'Checked the test goal.');
      else finish('Goal complete.');
    } else if (tag === 'FILES') {
      const message = payload.messages.findLast(m => m.role === 'user' && messageText(m).startsWith('请检查项目里的配置'));
      assert.match(messageText(message), /approved\.txt/);
      assert.match(messageText(message), /ssh-attachments\/[^/]+\/notes\.txt/);
      assert.ok(Array.isArray(message.content) && message.content.some(block => block.type === 'image_url' &&
        /^data:image\/(png|jpeg|webp);base64,.{100,}/.test(block.image_url.url)), 'Missing native image input');
      finish('已收到项目文件、截图和笔记。');
    } else if (tag === 'QUEUED') {
      finish('Queued follow-up completed.');
    } else if (tag === 'APPROVAL') {
      if (callNumber === 1) {
        res.write(frame({ role: 'assistant', content: 'Remote stream first. ' }));
        const deliver = () => { if (!res.destroyed) tool('write_file', { path: 'approved.txt', content: 'remote approved content\n' }); };
        modelStates.set('deliverApproval', deliver);
        res.once('close', () => modelStates.delete('deliverApproval'));
      } else {
        assert.equal(callNumber, 2, 'A retry must not submit another prompt');
        assert.ok(payload.messages.at(-1).role === 'tool');
        finish('Remote approval completed.');
      }
    } else if (tag === 'PLAN') {
      const context = planContext(payload.messages);
      if (callNumber <= 3) assert.match(context, /# Plan Mode/);
      if (callNumber === 1) tool('write_file', { path: 'must-not-write.txt', content: 'Plan must block this' });
      else if (callNumber === 2) {
        const path = planPath(context);
        assert.ok(path, 'The native Plan context supplies the allowlisted plan file');
        tool('write_file', { path, content: '# Remote proposal\n\nWrite the approved marker.' });
      } else if (callNumber === 3) tool('exit_plan_mode', {});
      else {
        assert.equal(callNumber, 4);
        assert.match(context, /# Collaboration Mode: Default/);
        finish('Remote plan approved.');
      }
    } else if (tag === 'STOP') {
      assert.equal(callNumber, 1);
      res.write(frame({ role: 'assistant', content: 'Remote slow stream. ' }));
      const timer = setInterval(() => res.write(frame({ content: 'tick ' })), 300);
      res.once('close', () => { clearInterval(timer); report.aborted.push(tag); });
    } else {
      assert.equal(callNumber, 1);
      finish('Remote follow-up completed.');
    }
  } catch (error) {
    report.modelError ??= error.message;
    res.end();
  }
});

async function startSupervisor() {
  supervisor = child(node, [entry, 'serve', '--config', config]);
  let stderr = '';
  supervisor.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2048); });
  const [ready] = await Promise.race([
    once(createInterface({ input: supervisor.stdout }), 'line'),
    once(supervisor, 'close').then(() => { throw new Error(`Supervisor failed to start: ${stderr}`); }),
  ]);
  assert.equal(ready, 'DFSC SSH host ready.');
}

async function setup() {
  await mkdir(managedProject, { recursive: true });
  await mkdir(join(fresh, 'additional'));
  await Promise.all([mkdir(join(profile, 'step/agent'), { recursive: true }), mkdir(workspace), mkdir(otherWorkspace),
    mkdir(base, { recursive: true })]);
  await symlink(runtime, join(base, 'runtime'));
  await writeFile(connectEntry, '#!/bin/sh\nset -eu\nbase="$HOME/.local/share/dfsc-ssh"\n' +
    'exec "$base/runtime/node/node" "$base/runtime/ssh-host.cjs" bridge --config "$base/host.json"\n', { mode: 0o700 });
  const git = (...args) => execFileSync('git', args, { cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'] });
  await writeFile(join(workspace, 'approved.txt'), 'remote baseline\n');
  await writeFile(join(workspace, 'README.md'), '# Workspace\n');
  await mkdir(join(workspace, 'docs'));
  await writeFile(join(workspace, 'docs', 'README.md'), '# Remote project notes\n');
  await writeFile(join(workspace, 'settings.json'), JSON.stringify({ service: { apiKey: previewSentinel } }));
  await writeFile(join(scratch, 'private-marker.txt'), 'outside workspace');
  git('init', '--quiet');
  git('add', '--', 'approved.txt', 'settings.json');
  git('-c', 'user.name=Isolated Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture baseline');
  const providerPort = await listening(provider);
  const step = join(profile, 'step');
  await mkdir(join(step, 'agent', 'skills', 'code-check'), { recursive: true });
  await writeFile(join(step, 'agent', 'skills', 'code-check', 'SKILL.md'), '---\nname: code-check\ndescription: 检查代码改动与测试覆盖\n---\nDFSC-SKILL\n');
  await mkdir(join(step, 'agent', 'prompts'), { recursive: true });
  await writeFile(join(step, 'agent', 'prompts', 'brief.md'), '---\ndescription: 梳理变更内容与影响范围\n---\nDFSC-TEMPLATE $ARGUMENTS\n');
  await writeFile(join(step, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n[mcp_servers.reference-library]\ncommand = "disabled-fixture"\nenabled = false\n');
  await writeFile(join(step, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${providerPort}/v1`, api: 'openai-completions', apiKey: 'isolated-fixture',
    models: [{ id: 'fixture', name: 'Offline SSH fixture', input: ['text', 'image'], contextWindow: 32768, maxTokens: 2048 }],
  } } }));
  await writeFile(config, JSON.stringify({ profile, runtime, workspaces: [workspace, otherWorkspace],
    terminalHost: join(runtime, 'terminal-runtime/host.cjs') }));
  await startSupervisor();
  const previewPort = await listening(httpServer((_req, res) => {
    report.openedPreviews++;
    res.end(previewBody);
  }));
  // A second port exists but the SSH fixture refuses forwarding to it.
  const unavailablePort = providerPort;
  const hostKey = async name => {
    const path = join(scratch, name);
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path], { env });
    const publicKey = (await readFile(`${path}.pub`, 'utf8')).split(/\s+/)[1];
    const fingerprint = `SHA256:${createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('base64url')
      .replace(/-/g, '+').replace(/_/g, '/')}`;
    return { privateKey: await readFile(path), publicKey, fingerprint };
  };
  const [firstKey, rotatedKey] = await Promise.all([hostKey('host-key'), hostKey('rotated-key')]);
  const allowed = new Map();
  for (const script of [probeDeployment, ...(digest ? [deploymentCommand('linux-x64', digest)] : [])])
    allowed.set(`exec /bin/sh -c '${script.replaceAll("'", "'\\''")}'`, script);
  const serverFor = (key, managed = false, authorized = acceptedKey) => new SshServer({ hostKeys: [key.privateKey] }, client => {
    const requests = new Map();
    client.on('error', () => {});
    client.on('authentication', ctx => {
      if (ctx.method === 'publickey' && ctx.username === username && ctx.key.algo === authorized.type &&
        authorized.getPublicSSH().equals(ctx.key.data)) {
        if (!ctx.signature) { ctx.accept(); return; }
        if (authorized.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true) { report.signedIn++; ctx.accept(); return; }
      }
      if (ctx.method !== 'none') report.failedSignIns++;
      ctx.reject(['publickey']);
    });
    client.on('session', accept => {
      const session = accept();
      session.on('exec', (accept, reject, info) => {
        const script = allowed.get(info.command);
        if (managed || script === probeDeployment) {
          if (!script && info.command !== bridgeCommand && info.command !== `${bridgeCommand} attach`) { reject(); return; }
          const stream = accept();
          if (probeBanner && script === probeDeployment) stream.write(probeBanner);
          const env2 = managed ? { ...env, HOME: fresh } : env;
          const relay = script ? child('/bin/sh', ['-c', script], env2)
            : child(managedEntry, info.command === bridgeCommand ? [] : ['attach'], env2);
          stream.on('error', () => {});
          stream.pipe(relay.stdin);
          relay.stdout.pipe(stream, { end: false });
          relay.stderr.pipe(stream.stderr, { end: false });
          relay.once('close', code => { stream.exit(code ?? 1); stream.end(); });
          stream.once('close', () => relay.kill('SIGTERM'));
          return;
        }
        if (info.command !== bridgeCommand) { reject(); return; }
        const stream = accept();
        const relay = child(connectEntry, []);
        stream.on('error', () => {});
        stream.pipe(relay.stdin);
        relay.stderr.pipe(stream.stderr, { end: false });
        createInterface({ input: stream }).on('line', line => {
          const { id, op, args } = JSON.parse(line);
          if (op === 'session.open' && args.sessionId) report.historyOpens.push(args.sessionId);
          if (op === 'session.submit' || op === 'terminal.write') requests.set(id, { op, args });
          if (op === 'session.submit')
            report.submitActions[args.actionId] = (report.submitActions[args.actionId] ?? 0) + 1;
          else if (op === 'terminal.write') report.terminalWrites++;
        });
        createInterface({ input: relay.stdout }).on('line', line => {
          const { id, ok } = JSON.parse(line);
          const request = requests.get(id);
          requests.delete(id);
          if (ok && request?.op === 'session.submit' && dropAck) {
            dropAck = false;
            report.droppedAck = request.args;
            client.end();
          } else if (ok && request?.op === 'terminal.write' && holdTerminalAck) {
            holdTerminalAck = false;
            heldTerminalClient = client;
            report.heldTerminalAck = { seq: request.args.seq, length: request.args.data.length };
          } else stream.write(`${line}\n`);
        });
        relay.once('close', code => { stream.exit(code ?? 1); stream.end(); });
        stream.once('close', () => relay.kill('SIGTERM'));
      });
    });
    client.on('tcpip', (accept, reject, { destIP, destPort }) => {
      if (destIP !== '127.0.0.1' || destPort !== previewPort) { reject(); return; }
      const socket = createConnection({ host: destIP, port: destPort });
      socket.once('error', reject);
      socket.once('connect', () => {
        socket.off('error', reject);
        const stream = accept();
        if (!stream) { socket.destroy(); return; }
        stream.on('error', () => socket.destroy()).once('close', () => socket.destroy());
        socket.on('error', () => stream.destroy()).once('close', () => stream.destroy());
        socket.pipe(stream); stream.pipe(socket);
      });
    });
    client.on('request', (_accept, reject) => reject?.());
  });
  const original = serverFor(firstKey);
  const changed = serverFor(rotatedKey);
  const endpoint = server => listening(createServer(socket => {
    socketSet.add(socket);
    socket.once('close', () => socketSet.delete(socket));
    (server ?? (rotate ? changed : original)).injectSocket(socket);
  }));
  const sshPort = await endpoint(), secondPort = await endpoint();
  const agentIdentity = await hostKey('agent-identity');
  const agentServer = serverFor(firstKey, false, utils.parseKey(`ssh-ed25519 ${agentIdentity.publicKey}`));
  const agentPort = await endpoint(agentServer);
  await writeFile(join(scratch, 'agent-pin'), `dfsc-host ssh-ed25519 ${firstKey.publicKey}\n`, { flag: 'wx' });
  const managed = serverFor(firstKey, true);
  const managedPort = digest && await endpoint(managed);
  return { sshPort, secondPort, agentPort, managedPort, managedProject, previewPort, unavailablePort, workspace, username, previewBody, previewSentinel, publicKey: firstKey.publicKey,
    fingerprint: firstKey.fingerprint, rotatedFingerprint: rotatedKey.fingerprint, platform: manifest.platform,
    commit: manifest.commit, node: process.version };
}

// Only a temporary WSL agent sees this key. Nothing reaches the Windows agent.
async function checkAgent(args, port) {
  assert.deepEqual(args.slice(-7), ['-p', String(port), '-l', username, '--', '127.0.0.1', bridgeCommand]);
  args[args.length - 1] = `exec /bin/sh -c '${probeDeployment.replaceAll("'", "'\\''")}'`;
  const socket = join(scratch, 'agent.sock');
  const agent = child('/usr/bin/ssh-agent', ['-D', '-a', socket]);
  const closed = once(agent, 'close');
  const environment = { ...env, SSH_AUTH_SOCK: socket };
  const connect = async () => {
    const ssh = child('/usr/bin/ssh', args, environment, scratch);
    let stderr = '', stdout = '';
    ssh.stderr.on('data', data => { stderr += data; });
    ssh.stdout.on('data', data => { stdout += data; });
    ssh.stdin.end();
    const [code] = await once(ssh, 'close');
    return { code, stdout, stderr };
  };
  try {
    for (let i = 0; i < 100 && !await lstat(socket).catch(() => undefined); i++) await wait(20);
    assert.ok((await lstat(socket)).isSocket());
    const before = report.signedIn;
    const empty = await connect();
    assert.equal(empty.code, 255);
    assert.match(empty.stderr, /Permission denied/);
    assert.equal(report.signedIn, before);
    execFileSync('/usr/bin/ssh-add', [join(scratch, 'agent-identity')], { env: environment, stdio: 'pipe', timeout: 3000 });
    const signed = await connect();
    assert.equal(signed.code, 0, signed.stderr);
    assert.equal(signed.stdout, 'linux-x64 manual\n');
    assert.equal(report.signedIn, before + 1);
  } finally {
    agent.kill('SIGTERM');
    await closed;
  }
}

try {
  const ready = await setup();
  process.stdout.write(encode({ ready }));
  const requests = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of requests) {
    const { id, op, value } = JSON.parse(line);
    let result;
    if (op === 'stats') result = report;
    else if (op === 'agent') await checkAgent(value, ready.agentPort);
    else if (op === 'noisy-probe') probeBanner = value === 'long' ? 'Welcome\n'.repeat(1024) : value ? 'Welcome to the fixture\n' : '';
    else if (op === 'managed-running') result = Boolean(await lstat(managedSocket).catch(() => undefined));
    else if (op === 'stop-managed') await stopManagedFixture();
    else if (op === 'restart-supervisor') {
      const closed = once(supervisor, 'close');
      supervisor.kill('SIGTERM');
      assert.equal((await closed)[0], 0);
      await startSupervisor();
    }
    else if (op === 'rotate') rotate = value === true;
    else if (op === 'drop-next-submit') dropAck = true;
    else if (op === 'hold-next-terminal-ack') holdTerminalAck = true;
    else if (op === 'drop-terminal-ack') {
      assert.ok(heldTerminalClient, 'A terminal reply must be withheld before dropping its link');
      heldTerminalClient.end();
      heldTerminalClient = undefined;
    }
    else if (op === 'drop-links') {
      for (const socket of socketSet) socket.destroy();
    }
    else if (op === 'deliver-approval') {
      assert.ok(modelStates.has('deliverApproval'), 'Approval stream must have started');
      modelStates.get('deliverApproval')();
    } else if (op === 'files') result = await Promise.all(['approved.txt', 'must-not-write.txt'].map(name =>
      readFile(join(workspace, name), 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; })));
    else if (op === 'stop') break;
    else throw new Error(`Unsupported fixture operation: ${op}`);
    process.stdout.write(encode({ id, result: result ?? null }));
  }
} finally {
  await shutdown();
}
