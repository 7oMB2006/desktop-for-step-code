import { createPublicKey, randomUUID, verify, type KeyObject } from 'node:crypto';

export type RetentionTarget = {
  caller: string; revision: string; taskId: string; attemptId: string; projectId: string;
  version: string; worker: string;
};
type Channel = { key: KeyObject; publicKey: string; revision: string };
type Challenge = { channel: Channel; text: string; expires: number; issued: number; deadline: number };
const lifetime = 120000;
const stale = (): never => { throw new Error('worker:stale'); };

// Only the desktop may pin a verifier. No signer or signing secret belongs to
// the worker transport. Trust and challenges deliberately do not survive exit.
export class RetentionApprovals {
  private channels = new Map<string, Channel>();
  private pending = new Map<string, Challenge>();
  constructor(private now = Date.now, private elapsed = () => performance.now()) {}

  pin(caller: string, revision: string, publicKey: string) {
    if (!publicKey) { this.clear(caller); return; }
    const bytes = Buffer.from(publicKey, 'base64url');
    if (bytes.length !== 32 || bytes.toString('base64url') !== publicKey) throw new Error('worker:invalid-input');
    const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: publicKey } });
    this.clear(caller);
    this.channels.set(caller, { revision, publicKey, key });
  }

  clear(caller: string) {
    const channel = this.channels.get(caller);
    this.channels.delete(caller);
    for (const [nonce, pending] of this.pending) if (pending.channel === channel) this.pending.delete(nonce);
  }

  invalidate(caller: string) {
    const channel = this.channels.get(caller);
    this.clear(caller);
    if (channel) this.channels.set(caller, { ...channel });
  }

  trusted(caller: string, revision: string) {
    const channel = this.channels.get(caller);
    return channel?.revision === revision ? channel.publicKey : undefined;
  }

  private text(t: RetentionTarget, nonce: string, expires: number) {
    return JSON.stringify({ protocol: 'dfsc-approval-v1', action: 'retain', caller: t.caller, revision: t.revision,
      taskId: t.taskId, attemptId: t.attemptId, projectId: t.projectId, worker: t.worker, version: t.version, nonce, expires });
  }

  challenge(target: RetentionTarget) {
    const channel = this.channels.get(target.caller);
    if (!channel || channel.revision !== target.revision) return { route: 'local' as const };
    const issued = this.now(), expires = issued + lifetime, start = this.elapsed();
    let count = 0;
    for (const [nonce, item] of this.pending) {
      if (issued >= item.expires || issued < item.issued || start >= item.deadline) this.pending.delete(nonce);
      else if (item.channel === channel) {
        if (item.text === this.text(target, nonce, item.expires))
          return { route: 'signed' as const, nonce, text: item.text, expires: item.expires };
        count++;
      }
    }
    if (count >= 16) return { route: 'local' as const };
    const nonce = randomUUID(), text = this.text(target, nonce, expires);
    this.pending.set(nonce, { channel, text, expires, issued, deadline: start + lifetime });
    return { route: 'signed' as const, nonce, text, expires };
  }

  consume(target: RetentionTarget, nonce: string, approve: boolean, signature: string) {
    const item = this.pending.get(nonce);
    if (!item || item.channel !== this.channels.get(target.caller)
      || item.text !== this.text(target, nonce, item.expires)) return stale();
    let valid = true;
    const current = () => {
      const now = this.now();
      valid &&= this.channels.get(target.caller) === item.channel
        && now >= item.issued && now < item.expires && this.elapsed() < item.deadline;
      if (!valid) this.pending.delete(nonce);
      return valid;
    };
    const bytes = Buffer.from(signature, 'base64url');
    if (!current() || bytes.length !== 64 || bytes.toString('base64url') !== signature
      || !verify(null, Buffer.from(`${item.text}\n${approve ? 'approve' : 'reject'}`), item.channel.key, bytes)) return stale();
    this.pending.delete(nonce);
    return current;
  }
}
