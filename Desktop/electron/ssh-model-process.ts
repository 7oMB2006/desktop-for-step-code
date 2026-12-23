import { fork } from 'node:child_process';
import type { SshModelServices } from '../src/ssh-workspace';

// Keep credentials off command lines, stdout, diagnostics and operation receipts.
export function runModelAdmin(runtime: { node: string; environment: NodeJS.ProcessEnv }, script: string,
  request: Record<string, unknown>, login?: { signal: AbortSignal; ready: (flowId: string) => void }) {
  return new Promise<Omit<SshModelServices, 'locked'> | null>((resolve, reject) => {
    const child = fork(script, [], { execPath: runtime.node, cwd: runtime.environment.STEPCODE_STORAGE_ROOT_DIR,
      env: runtime.environment, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    let result: Omit<SshModelServices, 'locked'> | null | undefined;
    let force: NodeJS.Timeout | undefined;
    const cancel = () => {
      if (force || child.exitCode !== null || child.signalCode !== null) return;
      // Leave IPC open for the child's final reply and close notification.
      force = setTimeout(() => child.kill('SIGKILL'), 3000);
      child.kill('SIGTERM');
    };
    const timer = setTimeout(cancel, login ? 300000 : 18000);
    login?.signal.addEventListener('abort', cancel, { once: true });
    child.on('message', (message: { ok?: boolean; value?: Omit<SshModelServices, 'locked'> | null; flowId?: string }) => {
      if (login && typeof message.flowId === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(message.flowId)) login.ready(message.flowId);
      if (message.ok === true) result = message.value;
    });
    child.once('error', cancel);
    child.once('close', code => {
      clearTimeout(timer); clearTimeout(force);
      login?.signal.removeEventListener('abort', cancel);
      if (code === 0 && result !== undefined) resolve(result);
      else reject(new Error('Model service operation failed'));
    });
    if (login?.signal.aborted) cancel();
    else child.send(request, error => { if (error) cancel(); });
  });
}
