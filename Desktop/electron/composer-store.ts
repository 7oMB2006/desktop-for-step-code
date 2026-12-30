import { randomUUID } from 'node:crypto';
import { imageBatchTooLarge, MAX_ATTACHMENTS } from '../src/attachment-limits';
import { fencedSelection, MAX_ANNOTATION_LENGTH, MAX_PROMPT_LENGTH, MAX_QUOTES, MAX_QUOTE_LENGTH, restoreQuotes } from '../src/chat-quotes';
import { isMermaidFailure, parseMermaidSyntaxDetail } from '../src/mermaid-diagnostics';
import type { ComposerFileAttachment } from '../src/contracts';
import { composerKey, emptyComposer, type ComposerOwner, type ComposerReceipt, type ComposerSnapshot, type ComposerUpdate, type ComposerValue, type ComposerWrite } from '../src/window-conversation';

export function parseComposerOwner(value: unknown): ComposerOwner {
  if (!value || typeof value !== 'object') throw new Error('Invalid composer owner');
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input);
  const key = keys[0];
  if (keys.length !== 1 || !['sessionId', 'draftId'].includes(key)
    || typeof input[key] !== 'string' || !input[key].length || input[key].length > 300)
    throw new Error('Invalid composer owner');
  return { [key]: input[key] } as ComposerOwner;
}
function parseValue(input: ComposerValue): ComposerValue {
  if (!input || typeof input.text !== 'string' || input.text.length > MAX_PROMPT_LENGTH
    || !Array.isArray(input.quotes) || input.quotes.length > MAX_QUOTES
    || !Array.isArray(input.attachments) || input.attachments.length > MAX_ATTACHMENTS)
    throw new Error('Invalid composer value');
  const quotes = input.quotes.map(quote => {
    if (!quote || typeof quote.id !== 'string' || quote.id.length > 100
      || !['user', 'assistant'].includes(quote.role) || !Number.isSafeInteger(quote.messageIndex) || quote.messageIndex < 0
      || typeof quote.text !== 'string' || quote.text.length > MAX_QUOTE_LENGTH
      || typeof quote.markdown !== 'string' || quote.markdown.length > MAX_PROMPT_LENGTH
      || !Number.isSafeInteger(quote.startOffset) || quote.startOffset < 0
      || !Number.isSafeInteger(quote.endOffset) || quote.endOffset < quote.startOffset
      || quote.annotation !== undefined && (typeof quote.annotation !== 'string' || quote.annotation.length > MAX_ANNOTATION_LENGTH)
      || quote.entryId !== undefined && (typeof quote.entryId !== 'string' || quote.entryId.length > 300)
      || quote.sourceText !== undefined && (typeof quote.sourceText !== 'string' || quote.sourceText.length > MAX_PROMPT_LENGTH))
      throw new Error('Invalid composer quote');
    const syntax = quote.diagramSyntax === undefined ? undefined : parseMermaidSyntaxDetail(quote.diagramSyntax, quote.text);
    if (quote.origin !== undefined && quote.origin !== 'btw'
      || quote.blockIndex !== undefined && (!Number.isSafeInteger(quote.blockIndex) || quote.blockIndex < 0)
      || quote.diagramIndex !== undefined && (!Number.isSafeInteger(quote.diagramIndex) || quote.diagramIndex < 0)
      || quote.diagramFailure !== undefined && (quote.diagramIndex === undefined || !isMermaidFailure(quote.diagramFailure))
      || quote.diagramSyntax !== undefined && (!syntax || quote.diagramFailure !== 'syntax' || quote.markdown !== fencedSelection(quote.text, 'mermaid')))
      throw new Error('Invalid composer quote source');
    return { id: quote.id, role: quote.role, messageIndex: quote.messageIndex, text: quote.text, markdown: quote.markdown,
      startOffset: quote.startOffset, endOffset: quote.endOffset, entryId: quote.entryId, sourceText: quote.sourceText,
      origin: quote.origin, blockIndex: quote.blockIndex, annotation: quote.annotation,
      ...(quote.diagramIndex !== undefined ? { diagramIndex: quote.diagramIndex } : {}),
      ...(quote.diagramFailure !== undefined ? { diagramFailure: quote.diagramFailure } : {}),
      ...(syntax ? { diagramSyntax: syntax } : {}) };
  });
  const attachments = input.attachments.map(attachment => {
    if (!attachment || typeof attachment.name !== 'string' || attachment.name.length > 255)
      throw new Error('Invalid composer attachment');
    if (attachment.kind === 'file') {
      if (typeof attachment.id !== 'string' || attachment.id.length > 100
        || !Number.isSafeInteger(attachment.size) || attachment.size < 0
        || attachment.source !== undefined && attachment.source !== 'paste')
        throw new Error('Invalid composer file');
      return { kind: 'file' as const, id: attachment.id, name: attachment.name, size: attachment.size,
        ...(attachment.source === 'paste' ? { source: attachment.source } : {}) };
    }
    if (attachment.kind !== 'image' || attachment.content?.type !== 'image'
      || !['image/png', 'image/jpeg', 'image/webp'].includes(attachment.content.mimeType ?? '')
      || typeof attachment.content.data !== 'string' || attachment.content.data.length > 14_000_000)
      throw new Error('Invalid composer image');
    return { kind: 'image' as const, name: attachment.name, content: {
      type: 'image', mimeType: attachment.content.mimeType, data: attachment.content.data,
    } };
  });
  if (imageBatchTooLarge(attachments.flatMap(item => item.kind === 'image' ? [item.content] : [])))
    throw new Error('Total image size exceeds 20 MiB');
  return { text: input.text, quotes, attachments };
}

/** Session-owned input, not runtime history. Every write and consume is compare-and-swap. */
export class ComposerStore {
  private records = new Map<string, ComposerSnapshot>();
  private aliases = new Map<string, ComposerOwner>();
  private receipts = new Map<string, { owner: ComposerOwner; value: ComposerValue; issuer?: number; submitting?: boolean }>();
  private pasteRecoveries = new Map<number, Set<string>>();
  private reserved = new Map<string, ComposerValue>();
  constructor(private publish: (value: ComposerUpdate) => void,
    private acceptsPaste: (owner: ComposerOwner, attachment: ComposerFileAttachment) => boolean = () => false,
    private discardUndo?: (owner: ComposerOwner) => void) {}
  owner(input: ComposerOwner): ComposerOwner {
    const owner = parseComposerOwner(input);
    return this.aliases.get(composerKey(owner)) ?? owner;
  }
  private current(input: ComposerOwner): ComposerSnapshot {
    const owner = this.owner(input), key = composerKey(owner);
    let record = this.records.get(key);
    if (!record) {
      if (this.records.size >= 512) throw new Error('Draft cache is full; restart the app after saving pending input');
      record = { owner, revision: 0, value: emptyComposer() }; this.records.set(key, record);
    }
    return record;
  }
  read(input: ComposerOwner) { return structuredClone(this.current(input)); }
  hasInput(input: ComposerOwner) {
    const value = this.records.get(composerKey(this.owner(input)))?.value;
    return Boolean(value && (value.text || value.quotes.length || value.attachments.length));
  }
  setPasteRecovery(input: ComposerOwner, issuer: number, pending: boolean) {
    const owner = this.owner(input), key = composerKey(owner);
    const tracked = this.pasteRecoveries.get(issuer);
    if (!pending) {
      if (tracked?.delete(key) && !tracked.size) this.pasteRecoveries.delete(issuer);
      return;
    }
    this.current(owner);
    if (tracked) tracked.add(key);
    else this.pasteRecoveries.set(issuer, new Set([key]));
  }
  hasPasteRecovery(input: ComposerOwner) {
    const key = composerKey(this.owner(input));
    for (const tracked of this.pasteRecoveries.values()) if (tracked.has(key)) return true;
    return false;
  }
  assertNoPasteRecovery(owner: ComposerOwner) {
    if (this.hasPasteRecovery(owner)) throw new Error('Resolve the pending paste in its original window before sending');
  }
  hasPastedText(owner: ComposerOwner, id: string) {
    const key = composerKey(this.owner(owner));
    return containsPaste(this.records.get(key)?.value, id) || [...this.receipts.values()].some(receipt =>
      composerKey(this.owner(receipt.owner)) === key && containsPaste(receipt.value, id));
  }
  submittingPastedText(token: string, owner: ComposerOwner, id: string) {
    const receipt = this.receipts.get(token);
    return Boolean(receipt?.submitting && composerKey(this.owner(receipt.owner)) === composerKey(this.owner(owner))
      && containsPaste(receipt.value, id));
  }
  private commit(owner: ComposerOwner, value: ComposerValue, patch?: Partial<ComposerValue>) {
    const previous = this.current(owner);
    if (this.reserved.has(composerKey(previous.owner))) throw new Error('Undo in progress');
    if (patch && !value.text && !value.attachments.length && !value.quotes.length) this.discardUndo?.(previous.owner);
    const record = { owner: previous.owner, revision: previous.revision + 1, value };
    this.records.set(composerKey(record.owner), record);
    this.publish(structuredClone(patch ? { ...record, baseRevision: previous.revision, value: patch } : record));
    return record;
  }
  private validate(input: ComposerWrite) {
    const current = this.current(input.owner);
    if (!Number.isSafeInteger(input.revision) || input.revision !== current.revision || this.reserved.has(composerKey(current.owner))) return;
    if (!input.value || typeof input.value !== 'object'
      || Object.keys(input.value).some(key => !['text', 'quotes', 'attachments'].includes(key)))
      throw new Error('Invalid composer patch');
    const value = parseValue({ ...current.value, ...input.value });
    if (value.attachments.some(item => item.kind === 'file' && item.source === 'paste' && !this.acceptsPaste(current.owner, item)))
      throw new Error('Pasted text attachment is unavailable');
    const patch = Object.fromEntries(Object.keys(input.value).map(key => [key, value[key as keyof ComposerValue]]));
    const size = (value: ComposerValue) => value.text.length * 2 + JSON.stringify(value.quotes).length * 2
      + value.attachments.reduce((sum, item) => sum + (item.kind === 'image' ? item.content.data!.length * 2 : 512) + item.name.length * 2, 1024);
    const total = [...this.records.values()].reduce((sum, record) =>
      sum + (composerKey(record.owner) === composerKey(current.owner) ? 0 : size(record.value)), size(value))
      + [...this.receipts.values()].reduce((sum, receipt) => sum + size(receipt.value), 0)
      + [...this.reserved.values()].reduce((sum, pending) => sum + size(pending), 0);
    if (total > 128 * 1024 * 1024) throw new Error('Draft attachments exceed the shared memory limit; remove unused attachments');
    return { current, value, patch };
  }
  reserveUndo(input: ComposerWrite) {
    const prepared = this.validate(input);
    if (!prepared) throw new Error('Draft changed before undo');
    const { current, value } = prepared;
    const key = composerKey(current.owner);
    this.assertNoPasteRecovery(current.owner);
    if ([...this.receipts.values()].some(r => composerKey(this.owner(r.owner)) === key)) throw new Error('Submission pending');
    this.reserved.set(key, value);
    return {
      cancel: () => { if (this.reserved.get(key) === value) this.reserved.delete(key); },
      publish: () => {
        if (this.reserved.get(key) !== value || this.current(current.owner) !== current) throw new Error('Draft changed during undo');
        this.reserved.delete(key);
        this.commit(current.owner, value);
      },
    };
  }
  write(input: ComposerWrite) {
    const prepared = this.validate(input);
    if (!prepared) return { accepted: false, snapshot: this.read(input.owner) };
    const { current, value, patch } = prepared;
    const record = this.commit(current.owner, value, patch);
    return { accepted: true, snapshot: structuredClone({ ...record, baseRevision: current.revision, value: patch }) };
  }
  take(owner: ComposerOwner, revision: number, issuer?: number) {
    const current = this.read(owner);
    if (current.revision !== revision) throw new Error('Composer changed in another window; review the current draft before sending');
    this.assertNoPasteRecovery(owner);
    if (!current.value.text.trim() && !current.value.quotes.length && !current.value.attachments.length)
      throw new Error('This draft has already been sent or cleared');
    if (this.receipts.size >= 64) throw new Error('Too many pending submissions');
    const token = randomUUID();
    // Outstanding receipts retain only in-flight input and expire after settlement.
    const snapshot = structuredClone(this.commit(current.owner, emptyComposer()));
    this.receipts.set(token, { owner: current.owner, value: current.value, issuer });
    return { snapshot, receipt: { owner: current.owner, token, value: current.value } };
  }
  settle(token: string) {
    const receipt = this.receipts.get(token);
    this.receipts.delete(token);
    if (receipt) this.discardUndo?.(receipt.owner);
  }
  recover(issuer: number) {
    this.pasteRecoveries.delete(issuer);
    for (const [token, receipt] of this.receipts) {
      if (receipt.issuer === issuer && !receipt.submitting)
        this.restore({ owner: receipt.owner, token, value: receipt.value });
    }
  }
  async submit<T>(token: string, owner: ComposerOwner | undefined, operation: () => Promise<T>, holdOnFailure = () => false): Promise<T> {
    const receipt = this.receipts.get(token);
    if (!receipt || receipt.submitting) throw new Error('This draft submission has expired');
    receipt.submitting = true;
    try {
      if (!owner || composerKey(this.owner(receipt.owner)) !== composerKey(this.owner(owner)))
        throw new Error('Draft submission belongs to a different conversation');
      const result = await operation();
      this.settle(token);
      return result;
    } catch (error) {
      receipt.submitting = false;
      if (!holdOnFailure()) this.restore({ owner: receipt.owner, token, value: receipt.value });
      throw error;
    }
  }
  restorePending(receipt: ComposerReceipt) {
    const saved = this.receipts.get(receipt.token);
    if (!saved || saved.submitting) return false;
    this.restore(receipt);
    return true;
  }
  restore(receipt: ComposerReceipt) {
    if (!receipt || typeof receipt.token !== 'string') throw new Error('Invalid draft restoration');
    const saved = this.receipts.get(receipt.token);
    if (!saved || saved.submitting || composerKey(this.owner(saved.owner)) !== composerKey(this.owner(receipt.owner)))
      throw new Error('This draft restoration has expired');
    this.receipts.delete(receipt.token);
    const current = this.read(saved.owner), original = saved.value;
    const attachmentIds = new Set(current.value.attachments.map(item => item.kind === 'file' ? item.id : `${item.name}:${item.content.data}`));
    const attachments = [...original.attachments.filter(item => !attachmentIds.has(item.kind === 'file' ? item.id : `${item.name}:${item.content.data}`)),
      ...current.value.attachments];
    // Recovery may exceed editor limits; never discard either the sent or newer input.
    return structuredClone(this.commit(current.owner, {
      text: [original.text, current.value.text].filter(Boolean).join('\n'),
      quotes: restoreQuotes(original.quotes, current.value.quotes), attachments,
    }));
  }
  promote(draftId: string, sessionId: string) {
    const source: ComposerOwner = { draftId }, owner: ComposerOwner = { sessionId };
    const previous = this.read(source);
    if (this.aliases.size >= 512) throw new Error('Draft cache is full; restart after saving pending input');
    const draftKey = composerKey(source), sessionKey = composerKey(owner);
    this.aliases.set(draftKey, owner);
    this.records.delete(draftKey);
    for (const tracked of this.pasteRecoveries.values()) {
      if (tracked.delete(draftKey)) tracked.add(sessionKey);
    }
    const record = { owner, revision: previous.revision + 1, value: previous.value };
    this.records.set(sessionKey, record);
    this.publish(structuredClone(record));
  }
}

function containsPaste(value: ComposerValue | undefined, id: string) {
  return Boolean(value?.attachments.some(item => item.kind === 'file' && item.source === 'paste' && item.id === id));
}
