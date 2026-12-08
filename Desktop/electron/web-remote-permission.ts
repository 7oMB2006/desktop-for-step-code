import { randomBytes } from 'node:crypto';
import type { WebRemotePermissionAnswer, WebRemotePermissionChoice, WebRemotePermissionPrompt } from '../src/web-remote';

export interface MobilePermissionInteraction {
  signal: AbortSignal;
  prompt(timeout: number, signal: AbortSignal): Promise<WebRemotePermissionChoice>;
}

export function parseMobilePermissionAnswer(body: Record<string, unknown>): WebRemotePermissionAnswer | undefined {
  const { id, token, choice } = body;
  if (Object.keys(body).length !== (token === undefined ? 2 : 3)
    || typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(id)
    || choice !== 'session' && choice !== 'remember' && choice !== 'cancel'
    || (token === undefined ? choice !== 'cancel' : typeof token !== 'string' || !/^[\w-]{43}$/u.test(token))) return;
  return { id, choice, ...(typeof token === 'string' ? { token } : {}) };
}

// One native consent prompt for one authenticated edit or first-send receipt.
export class MobilePermissionConsent implements MobilePermissionInteraction {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private announce!: () => void;
  private readonly offered = new Promise<void>(resolve => { this.announce = resolve; });
  private requested = false;
  private current?: { token: string; deadline: number; finish(choice: WebRemotePermissionChoice): void };

  constructor(private now = Date.now) {}

  get confirmation(): WebRemotePermissionPrompt | undefined {
    if (!this.current) return;
    const remainingMs = this.current.deadline - this.now();
    if (remainingMs > 0) return { token: this.current.token, remainingMs };
    this.current.finish('cancel');
  }

  prompt(timeout: number, lifetime: AbortSignal): Promise<WebRemotePermissionChoice> {
    const signal = AbortSignal.any([lifetime, this.signal]);
    if (this.requested || signal.aborted) return Promise.resolve('cancel');
    this.requested = true;
    return new Promise(resolve => {
      const cancel = () => finish('cancel');
      const finish = (choice: WebRemotePermissionChoice) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        this.current = undefined;
        resolve(choice);
      };
      const timer = setTimeout(cancel, timeout).unref();
      this.current = { token: randomBytes(32).toString('base64url'), deadline: this.now() + timeout, finish };
      signal.addEventListener('abort', cancel, { once: true });
      this.announce();
    });
  }

  answer({ token, choice }: WebRemotePermissionAnswer) {
    if (this.signal.aborted) return false;
    if (token === undefined && choice === 'cancel') { this.cancel(); return true; }
    if (this.confirmation?.token !== token || !this.current) return false;
    this.current.finish(choice);
    return true;
  }

  cancel() { this.controller.abort(); }

  async untilPromptOrSettled(operation: Promise<void>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Cold startup can take longer than an Android request; observe via the same receipt.
    const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, 5000).unref(); });
    try { await Promise.race([operation, this.offered, deadline]); }
    finally { clearTimeout(timer); }
  }
}
