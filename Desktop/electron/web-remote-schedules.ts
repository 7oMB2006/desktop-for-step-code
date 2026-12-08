import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { CronHistoryEntry, CronHost, CronOverview, CronTask } from '../src/contracts';
import { cronRevision } from '../src/cron-revision';
import type { WebRemoteCatalog } from '../src/web-remote';
import type { RemoteScheduleHistory, RemoteSchedules, RemoteScheduleWrite } from '../src/web-remote-project-tools';
import { webPathKey } from './web-remote-scope';

export type RemoteCronOverview = CronOverview & { entries: CronHistoryEntry[] };
export const remoteCronRevision = (job: CronTask) => job.revision ?? cronRevision(job);
export const schedulePermission = (host: Pick<CronHost, 'permission'>, autoApprove: boolean) =>
  host.permission === 'ask' || autoApprove && host.permission === 'approve-for-me';

export async function assertRemoteCronStorage(workspace: string) {
  const paths = ['.stepcode', 'cron', 'tasks.json'];
  for (let i = 0; i < paths.length; i++) {
    const path = join(workspace, ...paths.slice(0, i + 1));
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink() || (i === 2 ? !info.isFile() || info.nlink > 1 : !info.isDirectory())
        || webPathKey(await realpath(path)) !== webPathKey(path)) throw new Error('Cron storage is outside the project');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const token = /^[\w-]{43}$/u;
export function parseScheduleWrite(value: Record<string, unknown>): RemoteScheduleWrite | undefined {
  const { requestId, kind, host, task, revision, cron, prompt, recurring, durable, paused } = value;
  if (typeof requestId !== 'string' || !uuid.test(requestId)) return;
  const only = (keys: string[]) => Object.keys(value).every(key => key === 'kind' || key === 'requestId' || keys.includes(key));
  const isCron = (text: unknown): text is string => typeof text === 'string' && text.length <= 100
    && /^[0-9*,/-]+(?:[ \t]+[0-9*,/-]+){4}$/u.test(text.trim());
  const isPrompt = (text: unknown): text is string => typeof text === 'string' && text.length <= 4000
    && !!text.trim() && !text.includes('\0');
  if (kind === 'create') {
    if (only(['host', 'cron', 'prompt', 'recurring', 'durable']) && typeof host === 'string' && token.test(host)
      && isCron(cron) && isPrompt(prompt) && typeof recurring === 'boolean' && typeof durable === 'boolean')
      return { requestId, kind, host, cron: cron.trim(), prompt: prompt.trim(), recurring, durable };
    return;
  }
  if (typeof task !== 'string' || !token.test(task) || typeof revision !== 'string' || !token.test(revision)) return;
  if (kind === 'delete' && only(['task', 'revision'])) return { requestId, kind, task, revision };
  if (kind !== 'update' || !only(['task', 'revision', 'cron', 'prompt', 'paused'])
    || (cron === undefined && prompt === undefined && paused === undefined)
    || (cron !== undefined && !isCron(cron)) || (prompt !== undefined && !isPrompt(prompt))
    || (paused !== undefined && typeof paused !== 'boolean')) return;
  return { requestId, kind, task, revision, ...(cron === undefined ? {} : { cron: cron.trim() }),
    ...(prompt === undefined ? {} : { prompt: prompt.trim() }), ...(paused === undefined ? {} : { paused }) };
}

export function remoteSchedules(overview: RemoteCronOverview, workspace: string, write: boolean, autoApprove: boolean,
  sign: (fields: string[]) => string, session: (id: string) => WebRemoteCatalog['sessions'][number] | undefined,
  label: (value: string) => string) {
  const same = (cwd: string) => webPathKey(cwd) === webPathKey(workspace);
  const hosts = new Map(overview.hosts.filter(host => host.sessionId && same(host.workspace)).map(host => [host.runtimeId, host]));
  const writable = (host: CronHost) => write && schedulePermission(host, autoApprove);
  const hostToken = (host: CronHost) => sign(['host', host.runtimeId, host.sessionId!, host.model ?? '', host.permission ?? '', String(host.trusted)]);
  const history = (row: CronHistoryEntry): RemoteScheduleHistory => ({
    id: sign(['history', row.id]), state: row.state, updatedAt: row.updatedAt, reviewedAt: row.reviewedAt,
    session: session(row.sessionId),
  });
  const entries = overview.entries.slice(0, 30);
  const tasks = overview.tasks.filter(task => same(task.workspace));
  const taskToken = (task: CronTask) => sign(['task', task.key, String(task.createdAt)]);
  const revision = (task: CronTask, host: CronHost) => sign(['revision', taskToken(task), hostToken(host), remoteCronRevision(task)]);
  const editable = (task: CronTask, host: CronHost) => writable(host) && !host.busy && (!task.durable || host.trusted)
    && (!task.scheduling || task.scheduling === 'paused');
  const view: RemoteSchedules = {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    issues: [...new Set(overview.issues.filter(issue => same(issue.workspace)).map(issue => issue.reason))],
    ...(tasks.length > 100 ? { limited: true } : {}),
    hosts: [...hosts.values()].map(host => ({ id: hostToken(host), name: label(host.name), trusted: host.trusted, busy: host.busy,
      permission: host.permission, model: host.model && label(host.model), ...(writable(host) ? { writable: true } : {}) })),
    tasks: tasks.slice(0, 100).map(task => {
      const host = task.runtimeId ? hosts.get(task.runtimeId) : undefined;
      return { id: taskToken(task), cron: task.cron, prompt: task.prompt, recurring: task.recurring, durable: task.durable,
        createdAt: task.createdAt, nextFireAt: task.nextFireAt, autoExpireAt: task.autoExpireAt, desktopPausedAt: task.desktopPausedAt,
        intervalHours: task.intervalHours, runAt: task.runAt, scheduling: task.scheduling,
        online: !!host, hostId: host && hostToken(host), hostName: host && label(host.name),
        hostSession: host?.sessionId ? session(host.sessionId) : undefined,
        associatedSession: task.association ? session(task.association.sessionId) : undefined,
        revision: host && editable(task, host) ? revision(task, host) : undefined,
        history: entries.filter(row => row.jobId === task.id && row.createdAt === task.createdAt).map(history) };
    }),
    history: entries.map(history),
  };
  return { view, select(input: RemoteScheduleWrite): { host: CronHost; task?: CronTask } | undefined {
    if (input.kind === 'create') {
      const host = [...hosts.values()].find(host => writable(host) && !host.busy && (!input.durable || host.trusted)
        && hostToken(host) === input.host);
      return host ? { host } : undefined;
    }
    const task = tasks.find(task => taskToken(task) === input.task);
    const host = task?.runtimeId ? hosts.get(task.runtimeId) : undefined;
    if (!task || !host || !editable(task, host) || revision(task, host) !== input.revision) return;
    if (input.kind === 'update' && (input.cron !== undefined && (task.intervalHours !== undefined || task.runAt !== undefined)
      || input.paused === false && task.runAt !== undefined && task.runAt <= Date.now())) return;
    return { task, host };
  } };
}
