import type { ColdSubmissionFailure, ColdSubmissionStatus, ColdSubmissionUpdate } from '../src/contracts';
import type { ComposerReceipt } from '../src/window-conversation';
import type { ComposerStore } from './composer-store';

export type ColdSubmission = {
  sessionId: string;
  issuer: string;
  receipt: ComposerReceipt;
  phase: 'waiting' | 'submitting' | 'uncertain';
  dispatched: boolean;
  failure: ColdSubmissionFailure;
  abort: AbortController;
};

/** The send boundary is a native runtime dispatch, never a renderer event. */
export class ColdSubmissions {
  private pending = new Map<string, ColdSubmission>();
  constructor(private composers: ComposerStore, private publish: (value: ColdSubmissionUpdate) => void) {}
  get count() { return this.pending.size; }
  state(sessionId: string): ColdSubmissionUpdate | undefined {
    const item = this.pending.get(sessionId);
    if (item) return { sessionId, status: item.phase };
  }
  reserve(sessionId: string, revision: number, issuer: string, check: (value: ComposerReceipt['value']) => void) {
    if (this.pending.has(sessionId)) throw new Error('This conversation already has a pending submission');
    check(this.composers.read({ sessionId }).value);
    // Managed separately from ordinary composer receipts: renderer teardown
    // cancels pending work but cannot restore already dispatched input.
    const taken = this.composers.take({ sessionId }, revision);
    const item: ColdSubmission = { sessionId, receipt: taken.receipt, issuer, phase: 'waiting',
      dispatched: false, failure: 'binding', abort: new AbortController() };
    this.pending.set(sessionId, item);
    this.publish({ sessionId, status: 'waiting' });
    return { item, snapshot: taken.snapshot };
  }
  private finish(item: ColdSubmission, status: ColdSubmissionStatus) {
    if (this.pending.get(item.sessionId) !== item) return;
    this.pending.delete(item.sessionId);
    this.publish({ sessionId: item.sessionId, status, ...(status === 'failed' ? { reason: item.failure } : {}) });
  }
  async run(item: ColdSubmission, prepare: () => Promise<void>, send: (dispatched: () => void) => Promise<unknown>) {
    const { sessionId, receipt, abort } = item;
    try {
      await prepare();
      abort.signal.throwIfAborted();
      await this.composers.submit(receipt.token, receipt.owner, async () => {
        await send(() => {
          abort.signal.throwIfAborted();
          item.dispatched = true;
          item.phase = 'submitting';
          this.publish({ sessionId, status: 'submitting' });
        });
        if (!item.dispatched) throw new Error('Submission never reached the runtime');
      }, () => item.dispatched);
      this.finish(item, 'accepted');
    } catch {
      if (item.dispatched) {
        item.phase = 'uncertain';
        this.publish({ sessionId, status: 'uncertain' });
      } else {
        // submit() may already have restored a known pre-dispatch rejection.
        this.composers.restorePending(receipt);
        this.finish(item, abort.signal.aborted ? 'cancelled' : 'failed');
      }
    }
  }
  cancel(sessionId: string, issuer: string) {
    const item = this.pending.get(sessionId);
    if (item?.issuer !== issuer || item.dispatched) return;
    item.abort.abort();
    // A command may be waiting at an async authorization point. It is now
    // fenced there; defer restoration until that command unwinds.
    if (this.composers.restorePending(item.receipt)) this.finish(item, 'cancelled');
  }
  detach(issuer: string) {
    for (const item of this.pending.values()) this.cancel(item.sessionId, issuer);
  }
  resolve(sessionId: string, restore: boolean) {
    const item = this.pending.get(sessionId);
    if (!item || item.phase !== 'uncertain') return;
    if (restore) this.composers.restorePending(item.receipt);
    else this.composers.settle(item.receipt.token);
    this.finish(item, restore ? 'restored' : 'discarded');
  }
}
