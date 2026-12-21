// This binding lives in the host. Neither the native turn nor a control lease
// can be supplied by a protocol client.
export interface WorkerTurn {
  readonly sessionId: string;
  readonly turn: string;
  current(): boolean;
  interrupt(sessionId: string, turn: string): Promise<boolean>;
}

type RequestId = string | number;
type CancelResult = 'stale' | 'stopped' | 'unconfirmed';
type Dispatch = {
  readonly requestId: RequestId;
  readonly attemptId: string;
  readonly turn: WorkerTurn;
  cancellation?: Promise<CancelResult>;
};

// One registry per authenticated transport generation. Protocol request IDs
// are not globally unique; the host owns the shared native writer reservation.
export class WorkerDispatches {
  private readonly requests = new Map<RequestId, Dispatch>();
  private readonly sessions = new Map<string, Dispatch>();
  private closed = false;

  admit(requestId: RequestId, attemptId: string, turn: WorkerTurn) {
    if (this.closed || !attemptId || !turn.sessionId || !turn.turn || this.requests.has(requestId)
      || this.sessions.has(turn.sessionId) || !turn.current()) throw new Error('worker:unavailable');
    const entry: Dispatch = { requestId, attemptId, turn };
    this.requests.set(requestId, entry);
    this.sessions.set(turn.sessionId, entry);
    // Called only after native settlement. A late callback cannot release a successor.
    return () => {
      if (this.requests.get(requestId) !== entry) return;
      this.requests.delete(requestId);
      this.sessions.delete(turn.sessionId);
    };
  }

  cancelRequest(id: RequestId) {
    return this.cancel(this.requests.get(id));
  }

  cancelAttempt(sessionId: string, attemptId: string) {
    const entry = this.sessions.get(sessionId);
    return this.cancel(entry?.attemptId === attemptId ? entry : undefined);
  }

  private async cancel(entry?: Dispatch): Promise<CancelResult> {
    if (this.closed || !entry) return 'stale';
    return entry.cancellation ??= Promise.resolve().then(async (): Promise<CancelResult> => {
      const { turn } = entry;
      if (this.closed || this.requests.get(entry.requestId) !== entry || !turn.current()) return 'stale';
      try {
        return await turn.interrupt(turn.sessionId, turn.turn) ? 'stopped' : 'unconfirmed';
      } catch {
        // Never retry with a session-wide abort. The host must reconcile ownership.
        return 'unconfirmed';
      }
    });
  }

  revoke() {
    this.closed = true;
  }
}
