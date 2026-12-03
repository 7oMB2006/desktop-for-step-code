import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TerminalSessions, terminateTerminalHost } from '../electron/terminal-sessions';
import type { TerminalEvent } from '../src/contracts';

const waitFor = async (predicate: () => boolean) => {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > 5000) throw new Error('Terminal fixture timed out');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
test('terminal sessions scope, replay bounds, exit, and cleanup', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'terminal-sessions-'));
  const events: TerminalEvent[] = [];
  const sessions = new TerminalSessions(process.execPath, resolve('tests/fixtures/terminal-host.cjs'), event => events.push(event));
  try {
    const terminal = await sessions.create(cwd);
    assert.equal(terminal.status, 'running');
    assert.equal(sessions.list(cwd).length, 1);
    assert.equal(sessions.list(join(cwd, 'other')).length, 0);
    assert.throws(() => sessions.write('missing', 'hello'), /Unknown terminal/);
    assert.throws(() => sessions.ack(terminal.id, 1), /acknowledgement/);
    sessions.write(terminal.id, 'output');
    await waitFor(() => sessions.list(cwd)[0].chunks.at(-1)?.seq === 5);
    assert.equal(sessions.list(cwd)[0].chunks.length, 4);
    sessions.ack(terminal.id, 5);
    sessions.resize(terminal.id, 120, 40);
    assert.equal(sessions.list(cwd)[0].cols, 120);
    sessions.write(terminal.id, 'exit');
    await waitFor(() => sessions.list(cwd)[0].status === 'exited');
    assert.equal(sessions.list(cwd)[0].exitCode, 7);
    assert.throws(() => sessions.write(terminal.id, 'hello'), /not running/);
    await sessions.close(terminal.id);
    assert.equal(sessions.list(cwd).length, 0);
    assert.ok(events.some(event => event.type === 'closed' && event.id === terminal.id));
    await sessions.stopAll();
    await assert.rejects(sessions.create(cwd), /shutting down/);
  } finally { await sessions.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});
test('closing a starting terminal settles creation rather than leaving it pending', async () => {
  const root = await mkdtemp(join(tmpdir(), 'terminal-start-'));
  const cwd = join(root, 'delayed'); await mkdir(cwd);
  let id = '';
  const sessions = new TerminalSessions(process.execPath, resolve('tests/fixtures/terminal-host.cjs'),
    event => { if (event.type === 'state') id = event.terminal.id; });
  try {
    const creation = sessions.create(cwd);
    const rejected = assert.rejects(creation, /closed/);
    await sessions.close(id);
    await rejected;
    assert.equal(sessions.list(cwd).length, 0);
  } finally { await sessions.stopAll(); await rm(root, { recursive: true, force: true }); }
});
test('terminal exit before the host announces readiness rejects creation', { timeout: 5000 }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'terminal-early-exit-'));
  const host = join(cwd, 'host.cjs');
  await writeFile(host, `process.once('message', () => process.send({ type: 'exit', exitCode: 1 }, () => process.disconnect()));\n`);
  const sessions = new TerminalSessions(process.execPath, host, () => {});
  try {
    await assert.rejects(sessions.create(cwd), /before it was ready/);
    assert.equal(sessions.list(cwd)[0].status, 'exited');
  } finally { await sessions.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});
test('terminal count is bounded per directory and failures do not cross directories', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'terminal-count-'));
  const other = join(cwd, 'other'); await mkdir(other);
  const sessions = new TerminalSessions(process.execPath, resolve('tests/fixtures/terminal-host.cjs'), () => {});
  try {
    await Promise.all(Array.from({ length: 8 }, () => sessions.create(cwd)));
    await assert.rejects(sessions.create(cwd), /limit/);
    await sessions.create(other);
    assert.equal(sessions.list(other).length, 1);
    assert.equal(sessions.list(cwd).length, 8);
  } finally { await sessions.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});
test('unsuccessful termination retains ownership and supports a confirmed retry', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'terminal-kill-failure-'));
  const events: TerminalEvent[] = [];
  let deny = true;
  // Real retries use the production platform budget; only injected failures expire early.
  const sessions = new TerminalSessions(process.execPath, resolve('tests/fixtures/terminal-host.cjs'),
    event => events.push(event), child => terminateTerminalHost(child, deny ? async () => false : undefined, deny ? 50 : undefined));
  try {
    const terminal = await sessions.create(cwd);
    await assert.rejects(sessions.close(terminal.id), /Could not terminate/);
    assert.equal(sessions.list(cwd)[0].status, 'failed');
    assert.equal(events.some(event => event.type === 'closed'), false);
    await assert.rejects(sessions.stopAll(), /Could not terminate/);
    assert.equal(sessions.list(cwd).length, 1);
    deny = false;
    await sessions.close(terminal.id);
    assert.equal(sessions.list(cwd).length, 0);
    assert.equal(events.filter(event => event.type === 'closed').length, 1);
  } finally { deny = false; await sessions.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});
test('a reported taskkill success still requires host exit confirmation', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'terminal-kill-confirm-'));
  let fakeSuccess = true;
  const sessions = new TerminalSessions(process.execPath, resolve('tests/fixtures/terminal-host.cjs'), () => {},
    child => terminateTerminalHost(child, fakeSuccess ? async () => true : undefined, fakeSuccess ? 50 : undefined));
  try {
    const terminal = await sessions.create(cwd);
    const closing = sessions.close(terminal.id);
    assert.throws(() => sessions.write(terminal.id, 'output'), /not running/);
    await assert.rejects(closing, /did not exit/);
    assert.equal(sessions.list(cwd).length, 1);
    fakeSuccess = false;
    await Promise.all([sessions.close(terminal.id), sessions.close(terminal.id)]);
    assert.equal(sessions.list(cwd).length, 0);
  } finally { fakeSuccess = false; await sessions.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});
test('Windows default termination allows a slow OS cleanup but still confirms host exit', { skip: process.platform !== 'win32' }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'terminal-slow-cleanup-'));
  let slow = true;
  let confirmed = false;
  const sessions = new TerminalSessions(process.execPath, resolve('tests/fixtures/terminal-host.cjs'), () => {},
    child => slow ? terminateTerminalHost(child, async () => {
      await new Promise(resolve => setTimeout(resolve, 3200));
      child.disconnect();
      return true;
    }).then(() => { confirmed = child.exitCode !== null || child.signalCode !== null; }) : terminateTerminalHost(child));
  try {
    const terminal = await sessions.create(cwd);
    await sessions.close(terminal.id);
    assert.equal(confirmed, true);
    assert.equal(sessions.list(cwd).length, 0);
  } finally { slow = false; await sessions.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});

test('Linux terminal directories retain case-sensitive identity', { skip: process.platform !== 'linux' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'terminal-case-'));
  const upper = join(root, 'Project'); const lower = join(root, 'project');
  await mkdir(upper); await mkdir(lower);
  const sessions = new TerminalSessions(process.execPath, resolve('tests/fixtures/terminal-host.cjs'), () => {});
  try {
    const first = await sessions.create(upper);
    const second = await sessions.create(lower);
    assert.equal(first.title.endsWith(' 1'), true);
    assert.equal(second.title.endsWith(' 1'), true);
    assert.equal(sessions.list(upper)[0].id, first.id);
    assert.equal(sessions.list(lower)[0].id, second.id);
    assert.equal(sessions.list(upper).length, 1);
    assert.equal(sessions.list(lower).length, 1);
  } finally { await sessions.stopAll(); await rm(root, { recursive: true, force: true }); }
});
