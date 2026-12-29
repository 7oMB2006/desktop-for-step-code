// Serialized by Playwright and executed in the fixture's Electron main process.
// Keep all helpers local and retain only fixed labels, counts and booleans.
export function installNativeStepFirstSendTrace({ ipcMain, app }) {
  const channel = 'desktop';
  const handlers = ipcMain._invokeHandlers;
  const original = handlers?.get(channel);
  if (!handlers || !original) return false;
  const calls = {};
  const knownMessages = new Map([
    ['Invalid runtime JSONL', 'invalid-runtime-jsonl'],
    ['Runtime is not connected', 'runtime-not-connected'],
    ['Runtime already started or still stopping', 'runtime-already-started'],
    ['Session operation cancelled', 'replacement-cancelled'],
    ['Session replacement requires a new runtime generation', 'immutable-session-binding'],
    ['Desktop startup protocol acknowledgment missing', 'startup-ack-missing'],
    ['Desktop startup target binding failed', 'startup-target-binding-failed'],
    ['Desktop startup model restoration failed', 'startup-model-restoration-failed'],
    ['Could not establish the new session identity', 'session-identity-missing'],
    ['Session changed during startup', 'session-identity-changed'],
    ['Session history identity changed', 'saved-session-identity-changed'],
    ['Persisted session is missing a session file', 'session-file-missing'],
    ['capability:release-unconfirmed', 'job-release-unconfirmed'],
    ['Desktop runtime job failed.', 'job-launch-failed'],
  ]);
  const errno = message => /\b(ENOENT|EACCES|EPERM|ENAMETOOLONG|EPIPE|EBUSY|EINVAL|ENOSPC|EMFILE|ERR_STREAM_DESTROYED)\b/.exec(message)?.[1];
  const commands = new Set(['get_state', 'new_session', 'switch_session', 'get_messages', 'get_available_models',
    'get_commands', 'set_model', 'desktop_startup', 'desktop_clm_status']);
  const classify = error => {
    const message = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
    if (knownMessages.has(message)) return knownMessages.get(message);
    const command = /^Runtime timed out: (\w+)$/.exec(message)?.[1];
    if (commands.has(command)) return 'rpc-timeout:' + command;
    const code = errno(message);
    if (code) return 'os:' + code;
    if (/STARTUP_NOT_READY|not ready|initializ.*deadline/i.test(message)) return 'runtime-readiness';
    if (/ENOENT|EACCES|EPERM|ENAMETOOLONG|access is denied/i.test(message)) return 'filesystem';
    if (/timed out|deadline/i.test(message)) return 'timeout';
    if (/runtime exited|worker:unconfirmed|job.*(failed|unconfirmed)|resident.*(failed|refused|unconfirmed)/i.test(message)) return 'runtime-process';
    if (/workspace|project directory|worktree/i.test(message)) return 'workspace';
    if (/model|provider/i.test(message)) return 'model';
    if (/draft|context changed|selection changed/i.test(message)) return 'draft-selection';
    if (/permission|approval|full.access/i.test(message)) return 'permission';
    if (/composer|receipt|paste/i.test(message)) return 'composer';
    return 'unmatched';
  };
  let sourceMap;
  const frames = stack => {
    if (typeof stack !== 'string') return [];
    const found = [];
    for (const line of stack.split('\n', 24)) {
      const match = /[\\/]dist[\\/]main\.cjs:(\d{1,7}):(\d{1,7})\)?$/.exec(line);
      if (!match || !/^\s+at /.test(line)) continue;
      const generated = { line: Number(match[1]), column: Number(match[2]) };
      if (sourceMap === undefined) {
        sourceMap = null;
        try {
          const { readFileSync } = process.getBuiltinModule('node:fs');
          const { join } = process.getBuiltinModule('node:path');
          const { SourceMap } = process.getBuiltinModule('node:module');
          sourceMap = new SourceMap(JSON.parse(readFileSync(join(app.getAppPath(), 'dist/main.cjs.map'), 'utf8')));
        } catch { /* Generated positions remain available without a map. */ }
      }
      const entry = sourceMap?.findEntry(generated.line - 1, generated.column - 1);
      const source = /(?:^|[\\/])electron[\\/](main|session-runtimes|runtime|resident-runtime|project-memory|session-workspaces|workspace-settings)\.ts$/.exec(entry?.originalSource ?? '');
      found.push(source ? { generated, source: 'electron/' + source[1] + '.ts',
        line: entry.originalLine + 1, column: entry.originalColumn + 1 } : { generated });
      if (found.length === 6) break;
    }
    return found;
  };
  const describe = error => {
    const name = error?.constructor?.name;
    const type = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'RpcCommandError',
      'WorkspaceDirectoryError', 'UnavailableModelError', 'RpcManagementStopError'].includes(name) ? name : 'unlisted';
    const cause = error?.cause;
    const jobCause = ['timeout', 'job-not-empty', 'invalid-job-name', 'job-query-failed', 'helper-compile-failed', 'helper-failed'].includes(cause) ? cause : undefined;
    return { type, code: classify(error), osCode: errno(typeof error?.code === 'string' ? error.code : ''),
      jobCause, frames: frames(error?.stack) };
  };
  const workers = [];
  const followWorker = (child, job) => {
    if (workers.length >= 3 || !child.stdout) return;
    const worker = { jobExpected: Boolean(job), jobAcknowledged: false, responses: [] };
    workers.push(worker);
    let pending = '';
    const onData = chunk => {
      const lines = (pending + chunk.toString('utf8')).split('\n');
      pending = lines.pop();
      if (pending.length > 256 * 1024) pending = '';
      for (const line of lines) {
        if (!line || line.length > 256 * 1024) continue;
        try {
          const value = JSON.parse(line);
          if (job && value.type === 'dfsc_runtime_job' && value.job === job && Number.isSafeInteger(value.pid))
            worker.jobAcknowledged = true;
          if (value.type === 'response' && commands.has(value.command) && worker.responses.length < 20)
            worker.responses.push({ command: value.command, success: value.success === true,
              failure: value.success === true ? undefined : classify(value.error) });
        } catch { /* The application remains responsible for protocol errors. */ }
      }
    };
    child.stdout.on('data', onData);
    child.once('close', () => child.stdout.off('data', onData));
    child.once('exit', (code, signal) => {
      worker.exitCode = Number.isSafeInteger(code) ? code : null;
      worker.signalled = Boolean(signal);
    });
  };
  const workerKey = Symbol.for('native-step-first-send-worker');
  const originalErrorKey = Symbol.for('native-step-first-send-original-error');
  let originalDraftFailure;
  Reflect.set(app, workerKey, followWorker);
  Reflect.set(app, originalErrorKey, error => { originalDraftFailure = describe(error); });
  const wrapped = async function (event, method, ...args) {
    const name = method === 'command' && args[0] === 'prompt' ? 'prompt' : method;
    if (!['createDraftSession', 'sessionStartup', 'composerTake', 'prompt'].includes(name))
      return original.call(this, event, method, ...args);
    const stats = calls[name] ??= { entered: 0, completed: 0, rejected: 0 };
    stats.entered++;
    try {
      const value = await original.call(this, event, method, ...args);
      stats.completed++;
      return value;
    } catch (error) {
      stats.rejected++;
      stats.lastFailure = method === 'createDraftSession' && originalDraftFailure
        ? originalDraftFailure : describe(error);
      throw error;
    }
  };
  handlers.set(channel, wrapped);
  Reflect.set(app, Symbol.for('native-step-first-send-trace'), () => {
    if (handlers.get(channel) === wrapped) handlers.set(channel, original);
    Reflect.deleteProperty(app, workerKey);
    Reflect.deleteProperty(app, originalErrorKey);
    return { calls, workers };
  });
  return true;
}
