import { toolPresentation, toolSubject, type IndexedMessage, type ResponseItem } from './conversation-presentation';
import { groupableTool, ordinaryToolFailure, toolGroupLabel, type HistoricalToolGroup } from './tool-groups';

export function hideOrdinaryProcess<T extends ResponseItem | HistoricalToolGroup>(
  content: readonly T[], active: boolean, awaiting: readonly string[] = [],
): T[] {
  return content.filter(item => item.type === 'historical-tool-group' || item.type !== 'thinking' && !groupableTool(item, active, awaiting));
}

/** A stopped stream, a model message ending on tools, and a settled run are different boundaries. */
export function settledTurnProcess(items: IndexedMessage[], content: ResponseItem[], active: boolean,
  awaiting: readonly string[] = []) {
  if (active || awaiting.length && content.some(item => item.type === 'tool'
    && (item.call?.id && awaiting.includes(item.call.id)
      || item.result?.toolCallId && awaiting.includes(item.result.toolCallId)))) return;
  const final = [...items].reverse().find(({ message }) => message.role === 'assistant');
  const run = final?.message.desktopTiming?.run;
  if (!final || final.message.desktopImported || final.message.incomplete || final.message.stopReason !== 'stop'
    || final.message.desktopTiming?.completed !== true
    || !run || !Number.isFinite(run.startedAt) || run.endedAt === undefined
    || !Number.isFinite(run.endedAt) || run.endedAt < run.startedAt
    || !content.some(item => item.index === final.index && item.type === 'text' && item.block.text?.trim())
    || content.some(item => item.index === final.index && item.type === 'tool')) return;

  const sameRun = new Map(items.filter(({ message }) => message.role === 'assistant' && !message.desktopImported
    && !message.incomplete && message.desktopTiming?.run.startedAt === run.startedAt
    && message.desktopTiming.run.endedAt === run.endedAt).map(item => [item.index, item.message]));
  const keys = new Set<string>();
  let failures = 0;
  for (const item of content) {
    if (!sameRun.has(item.index)) continue;
    const failed = ordinaryToolFailure(item, awaiting);
    if (failed) failures++;
    if (item.type === 'thinking' || groupableTool(item, false, awaiting) || failed
      || (item.type === 'text' && item.block.text?.trim() && item.index !== final.index && sameRun.get(item.index)?.stopReason === 'toolUse')) {
      keys.add(item.key);
    }
  }
  if (keys.size) return { keys, failures, duration: run.endedAt - run.startedAt };
}

export type ProcessItem = Extract<ResponseItem, { type: 'tool' }> | (ResponseItem & { type: 'thinking' });
export type ProcessGroup = { type: 'process-group'; key: string; index: number; items: ProcessItem[]; running: boolean; failedToolKeys: ReadonlySet<string> };

/** Only the last nonempty thinking block can still be receiving thought deltas. */
export function liveThinkingKey(content: readonly (ResponseItem | HistoricalToolGroup)[], active: boolean): string | undefined {
  if (!active) return;
  const tail = [...content].reverse().find(item => item.type !== 'text' || Boolean(item.block.text?.trim()));
  return tail?.type === 'thinking' ? tail.key : undefined;
}

export function thinkingPreview(text: string, running: boolean): string {
  const paragraphs = text.split(/\r?\n[\t ]*\r?\n/).map(value => value.trim()).filter(Boolean);
  const paragraph = running ? paragraphs.at(-1) : paragraphs[0];
  return (paragraph?.split(/\r?\n/, 1)[0] ?? '').replaceAll('**', '').replace(/\s+/gu, ' ').trim();
}

/** A reply, attachment or dedicated interaction closes the current process range. */
export function groupProcesses<T extends ResponseItem | HistoricalToolGroup>(content: readonly T[], active: boolean, awaiting: readonly string[] = [],
  options?: { simple: true; foldableKeys?: ReadonlySet<string> }): (T | ProcessGroup)[] {
  const result: (T | ProcessGroup)[] = [];
  let pending: ProcessItem[] = [];
  let failedToolKeys = new Set<string>();
  const liveThought = liveThinkingKey(content, active);
  const flush = () => {
    if (!pending.length) return;
    const first = pending[0];
    result.push({
      type: 'process-group', key: `process:${first.type}:${first.key}`, index: first.index, items: pending, failedToolKeys,
      running: pending.some(item => item.key === liveThought
        || (active && item.type === 'tool' && (!item.result || item.result.desktopToolPending))),
    });
    pending = [];
    failedToolKeys = new Set<string>();
  };
  const foldable = options?.foldableKeys;
  const append = (item: ProcessItem, failed = false) => {
    // A foldable run must not also hide adjacent records from other runs.
    if (pending.length && foldable?.has(pending[0].key) !== foldable?.has(item.key)) flush();
    pending.push(item);
    if (failed) failedToolKeys.add(item.key);
  };
  for (const item of content) {
    if (item.type === 'historical-tool-group') {
      flush();
      result.push(item);
    } else if (item.type === 'thinking') append({ ...item, type: 'thinking' });
    else if (options?.simple && ordinaryToolFailure(item, awaiting)) append(item, true);
    else if (groupableTool(item, active, awaiting)) append(item);
    else {
      // Empty streaming placeholders are not actual prose boundaries.
      if (item.type === 'text' && !item.block.text?.trim()) continue;
      flush();
      result.push(item);
    }
  }
  flush();
  return result;
}

export function processFailureLabel(count: number, language: 'zh' | 'en'): string {
  return language === 'zh' ? `${count} 项工具操作失败` : `${count} tool ${count === 1 ? 'operation' : 'operations'} failed`;
}

export function processGroupSummary(group: ProcessGroup, language: 'zh' | 'en'): { label: string; detail: string } {
  const zh = language === 'zh';
  const failures = group.failedToolKeys.size;
  const failureLabel = failures ? processFailureLabel(failures, language) : '';
  const withFailures = (label: string) => failures ? `${failureLabel} · ${label}` : label;
  const tools = group.items.filter(item => item.type === 'tool');
  const current = group.running ? [...tools].reverse().find(item => !item.result || item.result.desktopToolPending) : undefined;
  if (current) {
    const name = current.call?.name ?? current.result?.toolName ?? '';
    return { label: withFailures(toolPresentation(name, current.result, true, language).label), detail: toolSubject(current.call) };
  }
  if (group.running) {
    const thought = [...group.items].reverse().find(item => item.type === 'thinking');
    return { label: withFailures(zh ? '正在思考' : 'Thinking'), detail: thought?.type === 'thinking' ? thinkingPreview(thought.block.thinking ?? '', true) : '' };
  }
  const completed = tools.filter(item => !group.failedToolKeys.has(item.key));
  return { label: failures ? failureLabel : completed.length ? toolGroupLabel(completed, language)
    : zh ? '已完成思考' : 'Thinking completed', detail: '' };
}
