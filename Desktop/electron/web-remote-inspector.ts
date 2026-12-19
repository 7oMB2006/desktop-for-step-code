import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { BackgroundLaneActivity, Message, SessionSummary, SummaryTask } from '../src/contracts';
import { cronMessage } from '../src/cron-message';
import { redactDiffText, sensitiveDiffPath } from '../src/review-source';
import { summaryAgents } from '../src/summary-activity';
import { summaryTasks } from '../src/summary-tasks';
import { turnChanges, type TurnChanges } from '../src/turn-changes';
import { isUserMessage } from '../src/user-message';
import type { WebRemoteAgentGroup, WebRemoteTasks } from '../src/web-remote';
import { webPathKey } from './web-remote-scope';

const privateKey = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const clean = (value: string, max: number) => privateKey.test(value) ? '[redacted]' : redactDiffText(value).slice(0, max)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, '').replace(/[\ud800-\udfff]/gu, '\ufffd');

export function webTasks(summary: SessionSummary, messages: Message[], outcome: WebRemoteTasks['outcome']): WebRemoteTasks {
  const { tasks, history } = summaryTasks(summary, messages);
  let remaining = 60, truncated = false;
  const project = (rows: SummaryTask[], scope: number) => {
    if (rows.length > remaining) truncated = true;
    const visible = rows.slice(0, remaining);
    remaining -= visible.length;
    return visible.map(({ id, subject, description, status }) => ({
      id: `${scope}:${id}`, subject: clean(subject, 240), description: clean(description, 480), status,
    }));
  };
  return { ...(summary.plan ? { plan: clean(summary.plan.title, 200) } : {}), tasks: project(tasks, 0),
    history: history.flatMap((plan, index) => {
      const rows = project(plan.tasks, index + 1);
      return rows.length ? [{ id: String(index), title: clean(plan.title, 200), tasks: rows }] : [];
    }), truncated, outcome };
}

export function webTaskAgentActivity(messages: Message[], busy: boolean, activity?: BackgroundLaneActivity): WebRemoteAgentGroup[] {
  const groups: WebRemoteAgentGroup[] = [{ kind: 'subagent', counts: {} }, { kind: 'workflow', counts: {} }];
  // Share Desktop's turn ownership and lifecycle, but not child prompts, labels or IDs.
  for (const agent of summaryAgents(messages, busy, activity)) {
    const { counts } = groups[agent.target.type === 'subagent' ? 0 : 1];
    counts[agent.status] = (counts[agent.status] ?? 0) + 1;
  }
  return groups.filter(group => Object.keys(group.counts).length > 0);
}

// Only project existing tool receipts. Do not read the file, run Git, or accept
// a file path from the device. A receipt is not the current worktree diff.
export async function webTurnChanges(messages: Message[], cwd: string, signal: AbortSignal): Promise<TurnChanges> {
  let start = messages.length - 1;
  while (start >= 0 && !isUserMessage(messages[start]) && cronMessage(messages[start])?.kind !== 'fire') start--;
  const value: TurnChanges = { files: [], added: 0, removed: 0, incomplete: false };
  if (start < 0) return value;
  const entries = messages.slice(start + 1);
  const changes = turnChanges(entries.slice(-512).flatMap((message, index) =>
    message.display === false ? [] : [{ message, index }]), process.platform);
  value.incomplete = changes.incomplete || entries.length > 512 || changes.files.length > 24;
  let budget = 112 * 1024;
  for (const file of changes.files.slice(0, 24)) {
    signal.throwIfAborted();
    const target = resolve(cwd, file.path);
    const path = relative(cwd, target);
    if (!path || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)
      || /[:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(path) || path.length > 512
      || path.split(sep).some(part => part.toLowerCase() === '.git') || sensitiveDiffPath(path)) {
      value.incomplete = true; continue;
    }
    try {
      const info = await lstat(target);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1
        || webPathKey(await realpath(target)) !== webPathKey(target)) throw new Error('Unsupported receipt path');
    } catch { value.incomplete = true; continue; }
    const edits = file.edits.flatMap((edit, index) => {
      if (edit.rows.some(row => privateKey.test(row.text))) { value.incomplete = true; return []; }
      const rows = edit.rows.slice(0, 240).map(row => ({ ...row, text: clean(row.text, 1200) }));
      if (rows.length < edit.rows.length || edit.rows.some(row => row.text.length > 1200)) value.incomplete = true;
      const result = { ...edit, id: String(index), rows };
      budget -= Buffer.byteLength(JSON.stringify(result));
      if (budget < 0) { value.incomplete = true; return []; }
      return [result];
    });
    if (edits.length) {
      const added = edits.reduce((sum, edit) => sum + edit.added, 0);
      const removed = edits.reduce((sum, edit) => sum + edit.removed, 0);
      value.files.push({ path: path.split(sep).join('/'), added, removed, edits });
      value.added += added; value.removed += removed;
    }
    if (budget < 0) break;
  }
  signal.throwIfAborted();
  return value;
}
