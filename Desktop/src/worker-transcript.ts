import type { WorkerTimelineEvent, WorkerTimelinePage } from './worker-management';

export type WorkerLine =
  | { seq: number; kind: 'request' | 'reply' | 'state'; text: string; time: number }
  | { seq: number; kind: 'tool'; id: string; action: string; status: string; time: number };

export function mergeWorkerPage(previous: WorkerTimelineEvent[], page: WorkerTimelinePage) {
  if (page.cleared || !page.recorded) return [];
  const after = previous.at(-1)?.seq ?? 0;
  const events = previous.concat(page.events.filter(e => e.seq > after));
  return page.recycled ? events.filter(e => e.kind !== 'reply') : events;
}

export function workerLines(events: WorkerTimelineEvent[]): WorkerLine[] {
  const lines: WorkerLine[] = [];
  const tools = new Map<string, Extract<WorkerLine, { kind: 'tool' }>>();
  for (const event of events) {
    const { seq, kind, text, time } = event;
    const last = lines.at(-1);
    if (kind === 'state' && last?.kind === 'state' && (
      last.text === 'control:taking' && text === 'control:local'
      || last.text === 'control:returning' && text === 'control:returned'
      || last.text === 'edit:applying' && text === 'edit:applied')) lines.pop();
    if (kind === 'reply' && last?.kind === 'reply') last.text += text;
    else if (kind !== 'tool') lines.push({ seq, kind, text, time });
    else {
      const { id, action, status } = JSON.parse(text);
      if (typeof id !== 'string' || !['read', 'list', 'search', 'check', 'cases', 'propose'].includes(action)
        || !['in_progress', 'completed', 'failed'].includes(status)) throw new Error('worker:invalid-event');
      const tool = tools.get(id);
      if (tool && tool.action === action && tool.status === 'in_progress') tool.status = status;
      else {
        const line = { seq, kind, id, action, status, time } as const;
        tools.set(id, line);
        lines.push(line);
      }
    }
  }
  return lines;
}

export type ToolLine = Extract<WorkerLine, { kind: 'tool' }>;
export function groupWorkerLines(lines: WorkerLine[], group: boolean) {
  const result: (Exclude<WorkerLine, ToolLine> | { kind: 'tools'; seq: number; items: ToolLine[] })[] = [];
  for (const line of lines) {
    const last = result.at(-1);
    if (line.kind !== 'tool') result.push(line);
    else if (group && last?.kind === 'tools') last.items.push(line);
    else result.push({ kind: 'tools', seq: line.seq, items: [line] });
  }
  return result;
}
