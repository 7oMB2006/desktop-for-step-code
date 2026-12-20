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
const report = { model: {}, aborted: [], openedPreviews: 0, submitActions: {}, failedSignIns: 0, signedIn: 0,
  droppedAck: null, modelError: null, terminalWrites: 0, heldTerminalAck: null };
const children = new Set();
const socketSet = new Set();
const modelStates = new Map();
const serving = [];
let rotate = false;
let dropAck = false;
let holdTerminalAck = false;
let heldTerminalClient;
let supervisor;
let closing = false;

function child(program, args, environment = env) {
  const processRef = spawn(program, args, { env: environment, stdio: ['pipe', 'pipe', 'pipe'] });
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
  if (await lstat(managedSocket).catch(() => undefined)) {
    retainTestProfile(scratch);
    throw new Error('Managed test host still running');
  }
  await removeTestProfile(scratch);
}

const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({
  id: 'ssh-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
  choices: [{ index: 0, delta, finish_reason }],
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
    const tag = payload.messages.map(m => m.role === 'user' && messageText(m).match(/^DFSC-(APPROVAL|PLAN|STOP|AFTER)$/)?.[1]).filter(Boolean).at(-1);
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
    if (tag === 'APPROVAL') {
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
    report.modelError = error.message;
    res.end();
  }
});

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
  await writeFile(join(workspace, 'settings.json'), JSON.stringify({ service: { apiKey: previewSentinel } }));
  await writeFile(join(scratch, 'private-marker.txt'), 'outside workspace');
  git('init', '--quiet');
  git('add', '--', 'approved.txt', 'settings.json');
  git('-c', 'user.name=Isolated Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture baseline');
  const providerPort = await listening(provider);
  const step = join(profile, 'step');
  await writeFile(join(step, 'config.toml'), 'defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
  await writeFile(join(step, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${providerPort}/v1`, api: 'openai-completions', apiKey: 'isolated-fixture',
    models: [{ id: 'fixture', name: 'Offline SSH fixture', contextWindow: 32768, maxTokens: 2048 }],
  } } }));
  await writeFile(config, JSON.stringify({ profile, runtime, workspaces: [workspace, otherWorkspace],
    terminalHost: join(runtime, 'terminal-runtime/host.cjs') }));
  supervisor = child(node, [entry, 'serve', '--config', config]);
  let stderr = '';
  supervisor.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2048); });
  const [ready] = await Promise.race([
    once(createInterface({ input: supervisor.stdout }), 'line'),
    once(supervisor, 'close').then(() => { throw new Error(`Supervisor failed to start: ${stderr}`); }),
  ]);
  assert.equal(ready, 'DFSC SSH host ready.');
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
  if (digest) for (const script of [probeDeployment, deploymentCommand('linux-x64', digest)])
    allowed.set(`exec /bin/sh -c '${script.replaceAll("'", "'\\''")}'`, script);
  const serverFor = (key, managed = false) => new SshServer({ hostKeys: [key.privateKey] }, client => {
    const requests = new Map();
    client.on('error', () => {});
    client.on('authentication', ctx => {
      if (ctx.method === 'publickey' && ctx.username === username && ctx.key.algo === acceptedKey.type &&
        acceptedKey.getPublicSSH().equals(ctx.key.data)) {
        if (!ctx.signature) { ctx.accept(); return; }
        if (acceptedKey.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true) { report.signedIn++; ctx.accept(); return; }
      }
      if (ctx.method !== 'none') report.failedSignIns++;
      ctx.reject(['publickey']);
    });
    client.on('session', accept => {
      const session = accept();
      session.on('exec', (accept, reject, info) => {
        if (managed) {
          const script = allowed.get(info.command);
          if (!script && info.command !== bridgeCommand && info.command !== `${bridgeCommand} attach`) { reject(); return; }
          const stream = accept();
          const env2 = { ...env, HOME: fresh };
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
  const endpoint = () => listening(createServer(socket => {
    socketSet.add(socket);
    socket.once('close', () => socketSet.delete(socket));
    (rotate ? changed : original).injectSocket(socket);
  }));
  const sshPort = await endpoint(), secondPort = await endpoint();
  const managed = serverFor(firstKey, true);
  const managedPort = digest && await listening(createServer(socket => {
    socketSet.add(socket);
    socket.once('close', () => socketSet.delete(socket));
    managed.injectSocket(socket);
  }));
  return { sshPort, secondPort, managedPort, managedProject, previewPort, unavailablePort, workspace, username, previewBody, previewSentinel, publicKey: firstKey.publicKey,
    fingerprint: firstKey.fingerprint, rotatedFingerprint: rotatedKey.fingerprint, platform: manifest.platform,
    commit: manifest.commit, node: process.version };
}

try {
  process.stdout.write(encode({ ready: await setup() }));
  const requests = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of requests) {
    const { id, op, value } = JSON.parse(line);
    let result;
    if (op === 'stats') result = report;
    else if (op === 'managed-running') result = Boolean(await lstat(managedSocket).catch(() => undefined));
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
