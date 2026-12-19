import { useRef, useState } from 'react';
import { MAX_ATTACHMENTS, MAX_PASTED_TEXT_BYTES } from './attachment-limits';
import type { ComposerAttachment, DesktopBridge } from './contracts';
import type { WindowComposerClient } from './use-window-composer';
import { composerKey, type ComposerOwner } from './window-conversation';

type PastedFile = Extract<ComposerAttachment, { kind: 'file' }>;
type PasteJob = {
  owner: ComposerOwner;
  original: string;
  phase: 'saving' | 'discarding' | 'size' | 'full' | 'failed' | 'waiting';
  file?: PastedFile;
};
type PasteBridge = Pick<DesktopBridge, 'setPasteRecovery' | 'importPastedText' | 'discardPastedText'>;

export function usePastedText(bridge: PasteBridge | undefined, composer: WindowComposerClient) {
  const jobs = useRef(new Set<PasteJob>());
  const [, refresh] = useState(0);
  const changed = () => refresh(version => version + 1);
  const find = (owner?: ComposerOwner) => {
    if (!owner) return;
    const key = composerKey(composer.resolveOwner(owner));
    for (const job of jobs.current) if (composerKey(composer.resolveOwner(job.owner)) === key) return job;
  };
  const phase = (job: PasteJob, value: PasteJob['phase']) => { job.phase = value; changed(); };
  const finish = (job: PasteJob) => {
    jobs.current.delete(job);
    void bridge?.setPasteRecovery?.(job.owner, false).catch(() => {});
    changed();
  };
  const contains = ({ file, owner }: PasteJob) => Boolean(file && composer.peek(owner)?.attachments
    .some(item => item.kind === 'file' && item.id === file.id));
  const processing = (job: PasteJob) => job.phase === 'saving' || job.phase === 'discarding';
  const save = async (job: PasteJob) => {
    if (processing(job)) return;
    if (!bridge) return phase(job, 'failed');
    if (!contains(job) && (composer.peek(job.owner)?.attachments.length ?? 0) >= MAX_ATTACHMENTS) return phase(job, 'full');
    phase(job, 'saving');
    try {
      const file = job.file ??= await bridge.importPastedText(job.owner, job.original);
      if (!contains(job)) {
        if ((composer.peek(job.owner)?.attachments.length ?? 0) >= MAX_ATTACHMENTS) return phase(job, 'full');
        composer.update(job.owner, value => ({ ...value, attachments: [...value.attachments, file] }));
      }
      await composer.flush(job.owner);
      if (!contains(job)) return phase(job, 'failed');
      finish(job);
    } catch {
      phase(job, 'failed');
    }
  };
  const accept = (owner: ComposerOwner, original: string, ready: boolean) => {
    if (find(owner)) return false;
    const job: PasteJob = { owner, original, phase: 'waiting' };
    jobs.current.add(job);
    void bridge?.setPasteRecovery?.(owner, true).catch(() => {});
    if (original.length > MAX_PASTED_TEXT_BYTES || new TextEncoder().encode(original).byteLength > MAX_PASTED_TEXT_BYTES)
      phase(job, 'size');
    else if (ready) void save(job);
    else changed();
    return true;
  };
  const release = async (owner: ComposerOwner, id: string) => {
    // The host must see the composer removal before it can release staged bytes.
    await composer.flush(owner);
    await bridge?.discardPastedText(owner, id);
  };
  const discard = async (job: PasteJob) => {
    if (processing(job)) return;
    if (!job.file) { finish(job); return; }
    const id = job.file.id;
    phase(job, 'discarding');
    if (contains(job)) composer.update(job.owner, value => ({
      ...value, attachments: value.attachments.filter(item => item.kind !== 'file' || item.id !== id),
    }));
    try {
      await release(job.owner, id);
      if (contains(job)) return phase(job, 'failed');
      finish(job);
    } catch {
      phase(job, 'failed');
    }
  };
  return { find, accept, save, discard, release, processing };
}
