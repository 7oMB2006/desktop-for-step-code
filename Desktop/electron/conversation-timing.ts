import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Message, MessageTiming, RuntimeEvent } from '../src/contracts';
import type { SessionRuntime } from './session-runtimes';
import { reviewActive } from '../src/completion-review';
import { taskOutcome } from './task-outcome';
import { guardInput } from './guard-recovery';

type RecordSet = Record<string, MessageTiming>;
type LiveRun = { startedAt: number; records: RecordSet };
const guardRequest = { version: 1, source: 'local-guard-action' } as const;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
type GuardReceipts = Record<string, typeof guardRequest & { digest: string }>;

// Desktop-owned observations, never appended to upstream messages or model context.
export class ConversationTiming {
  private live = new Map<string, LiveRun>();
  private records = new Map<string, RecordSet>();
  private requests = new Map<string, GuardReceipts>();
  private writes: Promise<void> = Promise.resolve();
  constructor(private root: string, private onError: (error: unknown) => void = () => {}) {}
  private file(sessionId: string) {
    return join(this.root, `${createHash('sha256').update(sessionId).digest('hex')}.json`);
  }
  async decorate(sessionId: string, messages: Message[]): Promise<Message[]> {
    if (!this.records.has(sessionId)) {
      let records: RecordSet = {};
      const requests: GuardReceipts = {};
      try {
        const value = JSON.parse(await readFile(this.file(sessionId), 'utf8'));
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          for (const [key, timing] of Object.entries(value)) {
            if (/^guard:\d+$/.test(key) && timing && typeof timing === 'object'
              && 'version' in timing && timing.version === 1 && 'source' in timing && timing.source === guardRequest.source
              && 'digest' in timing && typeof timing.digest === 'string' && /^[a-f0-9]{64}$/.test(timing.digest)) {
              requests[key] = { ...guardRequest, digest: timing.digest };
              continue;
            }
            const item = timing as MessageTiming;
            const valid = (time: { startedAt?: number; endedAt?: number }) => time
              && Number.isFinite(time.startedAt) && Number.isFinite(time.endedAt) && time.endedAt! >= time.startedAt!;
            if (valid(item?.run) && item.thinking && Object.values(item.thinking).every(valid)) {
              records[key] = { run: item.run, thinking: item.thinking, ...(item.completed === true ? { completed: true } : {}) };
            }
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.onError(error);
      }
      // Live events may have arrived while reading the sidecar.
      this.records.set(sessionId, { ...records, ...this.records.get(sessionId) });
      this.requests.set(sessionId, { ...requests, ...this.requests.get(sessionId) });
    }
    const records = this.records.get(sessionId)!;
    const requests = this.requests.get(sessionId);
    return messages.map(message => {
      if (message.role === 'assistant' && message.timestamp !== undefined && records[String(message.timestamp)])
        return { ...message, desktopTiming: records[String(message.timestamp)] };
      if (message.role !== 'user') return message;
      const receipt = requests?.[`guard:${message.timestamp}`];
      const text = receipt && guardInput(message);
      if (text && receipt.digest === digest(text))
        return { ...message, desktopGuardRequest: guardRequest };
      if (!message.desktopGuardRequest) return message;
      const { desktopGuardRequest: _untrusted, ...plain } = message;
      return plain;
    });
  }
  event(worker: SessionRuntime, event: RuntimeEvent, now = Date.now()): RuntimeEvent {
    const sessionId = worker.state?.sessionId;
    if (!sessionId) return event;
    // Only a local dispatch can claim its first real user event. Store the receipt,
    // not the instruction, alongside the other Desktop-owned turn observations.
    const pending = worker.guardInput;
    if (pending && event.message?.role === 'user' && ['message_start', 'message_end'].includes(event.type)) {
      const timestamp = event.message.timestamp;
      if (Number.isSafeInteger(timestamp) && guardInput(event.message) === pending.text
        && (pending.timestamp === undefined || pending.timestamp === timestamp)) {
        pending.timestamp = timestamp;
        event = { ...event, message: { ...event.message, desktopGuardRequest: guardRequest } };
        if (event.type === 'message_end') {
          const requests = this.requests.get(sessionId) ?? {};
          requests[`guard:${timestamp}`] = { ...guardRequest, digest: digest(pending.text) };
          this.requests.set(sessionId, requests);
          this.save(sessionId);
        }
      } else worker.guardInput = undefined;
      if (event.type === 'message_end') worker.guardInput = undefined;
    }
    if (event.type === 'agent_settled' || event.type === 'desktop_exit') worker.guardInput = undefined;
    if (event.type === 'agent_start' && !event.desktopReviewContinuation && !event.desktopRecoveryContinuation)
      this.live.set(worker.id, { startedAt: now, records: {} });
    const live = this.live.get(worker.id);
    if (!live) return event;
    const records = this.records.get(sessionId) ?? {};
    this.records.set(sessionId, records);
    const closeThinking = (timing: MessageTiming, before = Infinity) => {
      for (const [key, time] of Object.entries(timing.thinking)) {
        if (Number(key) < before && time.endedAt === undefined) timing.thinking[key] = { ...time, endedAt: now };
      }
    };
    const message = event.message ? event.message.role === 'assistant' ? event.message as Message : undefined
      : worker.messages.at(-1)?.role === 'assistant' ? worker.messages.at(-1) : undefined;
    if (['message_start', 'message_update', 'message_end'].includes(event.type) && message?.timestamp !== undefined) {
      const key = String(message.timestamp);
      const previous = live.records[key];
      const timing: MessageTiming = previous
        ? { run: { ...previous.run }, thinking: { ...previous.thinking } }
        : { run: { startedAt: live.startedAt }, thinking: {} };
      const delta = event.assistantMessageEvent;
      const index = delta?.contentIndex;
      if (Number.isInteger(index) && index >= 0 && index <= 10000) {
        if (['thinking_start', 'thinking_delta', 'thinking_end'].includes(delta.type)) {
          closeThinking(timing, index);
          timing.thinking[index] ??= { startedAt: now };
          if (delta.type === 'thinking_end') timing.thinking[index] = { ...timing.thinking[index], endedAt: now };
        } else if (['text_start', 'text_delta', 'toolcall_start'].includes(delta.type)) closeThinking(timing);
      }
      // Some providers send authoritative snapshots rather than start/delta events.
      if (Array.isArray(event.message?.content)) event.message.content.forEach((block: { type: string }, part: number) => {
        if (block.type === 'thinking' && !timing.thinking[part]) timing.thinking[part] = { startedAt: now };
        if (block.type === 'text' || block.type === 'toolCall') closeThinking(timing, part);
      });
      if (event.type === 'message_end') closeThinking(timing);
      live.records[key] = records[key] = timing;
      event = { ...event, desktopTimings: { [key]: timing },
        ...(event.message ? { message: { ...event.message, desktopTiming: timing } } : {}) };
    }
    if (event.type === 'agent_end' && !event.desktopReviewPending && !event.desktopRecoveryPending
      || event.desktopRecoverySettled && !reviewActive(worker.launch?.review) || event.type === 'desktop_exit'
      || event.type === 'desktop_completion_review' && !reviewActive(event.review)) {
      const completed = event.type !== 'desktop_exit' && !worker.failed && !worker.interrupted
        && (event.type !== 'desktop_completion_review' || event.completed === true)
        && taskOutcome(worker.messages) === 'completed'
        ? worker.messages.at(-1)?.timestamp : undefined;
      for (const [key, previous] of Object.entries(live.records)) {
        const timing: MessageTiming = { run: { ...previous.run, endedAt: now }, thinking: { ...previous.thinking },
          ...(completed !== undefined && key === String(completed) ? { completed: true } : {}) };
        closeThinking(timing);
        records[key] = live.records[key] = timing;
      }
      event = { ...event, desktopTimings: { ...live.records } };
      this.live.delete(worker.id);
      this.save(sessionId);
    }
    return event;
  }
  private save(sessionId: string) {
    const contents = JSON.stringify({ ...this.records.get(sessionId), ...this.requests.get(sessionId) });
    this.writes = this.writes.then(async () => {
      await mkdir(this.root, { recursive: true });
      const file = this.file(sessionId);
      await writeFile(`${file}.tmp`, contents, 'utf8');
      await rename(`${file}.tmp`, file);
    }).catch(error => {
      try { this.onError(error); } catch { /* reporting must not poison the queue */ }
    });
  }
  async flush() { await this.writes; }
  async remove(sessionId: string) {
    await this.flush();
    this.records.delete(sessionId);
    this.requests.delete(sessionId);
    try {
      await rm(this.file(sessionId), { force: true });
    } catch (error) {
      try { this.onError(error); } catch { /* best effort cleanup */ }
    }
  }
}
