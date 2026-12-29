// Serialized by Playwright and executed in the fixture's Electron main process.
// Keep all helpers local and retain only fixed labels, counts and booleans.
export function installNativeStepFirstSendTrace({ ipcMain, app }) {
  const channel = 'desktop';
  const handlers = ipcMain._invokeHandlers;
  const original = handlers?.get(channel);
  if (!handlers || !original) return false;
  const calls = {};
  const classify = error => {
    const message = error instanceof Error ? error.message : '';
    if (/STARTUP_NOT_READY|not ready|initializ.*deadline/i.test(message)) return 'runtime-readiness';
    if (/ENOENT|EACCES|EPERM|ENAMETOOLONG|access is denied/i.test(message)) return 'filesystem';
    if (/timed out|deadline/i.test(message)) return 'timeout';
    if (/runtime exited|worker:unconfirmed|job.*(failed|unconfirmed)|resident.*(failed|refused|unconfirmed)/i.test(message)) return 'runtime-process';
    if (/workspace|project directory|worktree/i.test(message)) return 'workspace';
    if (/model|provider/i.test(message)) return 'model';
    if (/draft|context changed|selection changed/i.test(message)) return 'draft-selection';
    if (/permission|approval|full.access/i.test(message)) return 'permission';
    if (/composer|receipt|paste/i.test(message)) return 'composer';
    return 'other';
  };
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
      stats.lastFailure = classify(error);
      throw error;
    }
  };
  handlers.set(channel, wrapped);
  Reflect.set(app, Symbol.for('native-step-first-send-trace'), () => {
    if (handlers.get(channel) === wrapped) handlers.set(channel, original);
    return calls;
  });
  return true;
}
