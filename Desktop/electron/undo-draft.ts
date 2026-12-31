import { createHash, randomUUID } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { ComposerOwner, ComposerValue } from '../src/window-conversation';
import type { ComposerStore } from './composer-store';
import { activeHistory, type HistoryEntry } from './session-branching';
import type { SessionRuntime } from './session-runtimes';

type Target = { sessionId: string; sessionFile: string; entryId: string; expectedLeaf: string };
type Journal = HistoryEntry & { customType?: string; data?: {
  operationId?: string; scope?: string; files?: unknown[]; entryId?: string; previousLeafId?: string;
} };
type Storage = { isEncryptionAvailable(): boolean; encryptString(text: string): Buffer; decryptString(data: Buffer): string };

// Only an explicit Desktop undo creates a recovery record. Never take draft content from a transcript.
export class UndoDrafts {
  private active = new Map<string, string>();
  constructor(private root: string, private storage: Storage) {}
  private file(sessionId: string) {
    return join(this.root, createHash('sha256').update(sessionId).digest('hex') + '.enc');
  }
  discard(owner: ComposerOwner) {
    if (!('sessionId' in owner)) return;
    const path = this.active.get(owner.sessionId);
    if (path) this.remove(owner.sessionId);
  }
  remove(sessionId: string) {
    try { unlinkSync(this.file(sessionId)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    this.active.delete(sessionId);
  }
  async prepare(target: Target, value: ComposerValue) {
    if (!this.storage.isEncryptionAvailable()) throw new Error('Encrypted undo recovery unavailable');
    const bytes = this.storage.encryptString(JSON.stringify({ ...target, value }));
    await mkdir(this.root, { recursive: true });
    const path = this.file(target.sessionId), tmp = `${path}.${randomUUID()}`;
    await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600, flush: true });
    try { await rename(tmp, path); }
    catch (error) { await unlink(tmp).catch(() => {}); throw error; }
    return {
      cancel: () => unlink(path),
      published: () => this.active.set(target.sessionId, path),
    };
  }
  async recover(worker: SessionRuntime, composers: ComposerStore, check: () => void) {
    const { sessionId, sessionFile, desktopPromptUndo } = worker.state ?? {};
    if (!sessionId || !sessionFile || desktopPromptUndo !== 1 || this.active.has(sessionId)) return;
    const path = this.file(sessionId);
    const bytes = await readFile(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!bytes) return;
    const saved: Target & { value: ComposerValue } = JSON.parse(this.storage.decryptString(bytes));
    if (saved.sessionId !== sessionId || saved.sessionFile !== sessionFile) return;
    check();
    const rpc = worker.rpc;
    const { entries, leafId } = await rpc.request('get_entries');
    check();
    if (worker.rpc !== rpc || worker.state?.sessionId !== sessionId || !leafId) return;
    const branch = activeHistory<Journal>(entries, leafId);
    let index = branch.length - 1;
    while (index >= 0 && !(branch[index].type === 'custom' && branch[index].customType === 'prompt-undo')) index--;
    const record = branch[index]?.data;
    if (!record?.operationId || record.entryId !== saved.entryId || record.previousLeafId !== saved.expectedLeaf
      || record.scope !== 'conversation' || !Array.isArray(record.files) || record.files.length) return;
    const tail = branch.slice(index + 1);
    const pending = !tail.some(e => e.type === 'custom' && e.customType === 'prompt-undo-acked' && e.data?.operationId === record.operationId);
    if (pending) {
      await rpc.request('desktop_prompt_undo', { action: 'recover', sessionId, entryId: saved.entryId, expectedLeaf: leafId });
      check();
      if (worker.rpc !== rpc || worker.state?.sessionId !== sessionId) return;
    }
    const owner = { sessionId };
    if (tail.some(e => e.message?.role === 'user')) {
      this.remove(sessionId);
      return pending;
    }
    if (composers.hasInput(owner) || composers.hasPasteRecovery(owner)) return pending;
    const draft = composers.read(owner);
    composers.reserveUndo({ owner, revision: draft.revision, value: saved.value }).publish();
    this.active.set(sessionId, path);
    return pending;
  }
}
